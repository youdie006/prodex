mod framing;
mod io;
mod protocol;
mod reload;
mod state;

use crate::framing::Lines;
use crate::io::{poll_processes, Fd, Process, ProcessEvent, Signals, Writes};
use crate::reload::Reload;
use crate::state::{Config, Relay, Stop};
use serde_json::Value;
use std::env;
use std::ffi::OsString;
use std::future::{poll_fn, Future};
use std::pin::Pin;
use std::process::Stdio;
use tokio::io::Interest;
use tokio::process::Command;
use tokio::time::{sleep_until, timeout, Duration, Instant};

type Explanation = Pin<Box<dyn Future<Output = Option<String>>>>;

fn parse_args() -> Result<(Config, Vec<OsString>), String> {
    let mut config = Config::default();
    let mut args = env::args_os().skip(1);
    while let Some(flag) = args.next() {
        if flag == "--" {
            return Ok((config, args.collect()));
        }
        let number = |value: &str| {
            value
                .parse::<u64>()
                .map(Duration::from_millis)
                .map_err(|_| format!("{flag:?} needs a non-negative integer."))
        };
        let value = args
            .next()
            .ok_or_else(|| format!("Missing value for {flag:?}."))?;
        let value = value.to_str().ok_or("Invalid relay option value.")?;
        match flag.to_str() {
            Some("--idle-ms") => config.idle = number(value)?,
            Some("--park-grace-ms") => config.park_grace = number(value)?,
            Some("--queue-timeout-ms") => config.queue_timeout = number(value)?,
            Some("--retry-ms") => {
                config.retry = value.split(',').map(number).collect::<Result<_, _>>()?
            }
            _ => return Err(format!("Unknown relay option: {flag:?}.")),
        }
    }
    Err("relay requires -- before Docker arguments.".into())
}

fn explanation() -> Explanation {
    let argv = env::var("PRODEX_RELAY_EXPLAIN")
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok());
    Box::pin(async move {
        let argv = argv.filter(|a| !a.is_empty())?;
        let mut command = Command::new(&argv[0]);
        command
            .args(&argv[1..])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let output = timeout(Duration::from_secs(12), command.output())
            .await
            .ok()?
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let reason = String::from_utf8_lossy(&output.stdout)
            .trim_matches(crate::framing::js_whitespace)
            .to_owned();
        (!reason.is_empty()).then_some(reason)
    })
}

enum Event {
    Input(std::io::Result<usize>),
    Output(std::io::Result<usize>),
    Process(std::io::Result<ProcessEvent>),
    Timer,
    Signal(i32),
    Explained(Option<String>),
}

async fn run(config: Config, args: Vec<OsString>, handover: Option<String>) -> Result<i32, String> {
    let stdin = Fd::stdio(0, Interest::READABLE).map_err(|e| e.to_string())?;
    let stdout = Fd::stdio(1, Interest::WRITABLE).map_err(|e| e.to_string())?;
    let signals = Signals::new().map_err(|e| e.to_string())?;
    let mut reload = Reload::new();
    let mut relay = Relay::new(config);
    if let Some(raw) = handover {
        relay.handover(&raw);
    }
    let mut processes: Vec<Process> = Vec::new();
    let mut input = Lines::default();
    let mut output = Writes::default();
    let mut chunk = [0; 8192];
    let mut explaining: Option<Explanation> = None;
    let mut expired: Vec<Value> = Vec::new();
    relay.start_requested = true;
    loop {
        if relay.start_requested {
            relay.start();
            processes.push(
                Process::spawn(relay.generation, &args)
                    .map_err(|_| "Docker helper could not start.".to_owned())?,
            );
        }
        if let Some(child) = processes
            .iter_mut()
            .find(|p| p.generation == relay.generation)
        {
            for line in relay.server.drain(..) {
                child.writes.push(line);
            }
            if std::mem::take(&mut relay.close_requested) {
                child.close_input();
                if std::mem::take(&mut relay.parked_now) {
                    child.kill_at = Some((Instant::now() + relay.config.park_grace, libc::SIGTERM));
                } else if relay.stopping == Some(Stop::Input) && relay.ready {
                    child.kill_at = Some((Instant::now() + Duration::from_secs(1), libc::SIGTERM));
                }
            }
            if let Some(sig) = relay.signal_requested.take() {
                child.signal(sig);
                if matches!(relay.stopping, Some(Stop::Signal(_))) {
                    child.kill_at = Some((Instant::now() + Duration::from_secs(3), libc::SIGKILL));
                }
            }
        }
        for line in relay.client.drain(..) {
            output.push(line);
        }
        for line in relay.logs.drain(..) {
            eprintln!("{line}");
        }
        if let Some(code) = relay.exit_code {
            if output.is_empty() {
                return Ok(code);
            }
        }
        let deadline = if relay.exit_code.is_none() {
            relay
                .next_deadline()
                .into_iter()
                .chain(processes.iter().filter_map(|p| p.kill_at.map(|t| t.0)))
                .min()
        } else {
            None
        };
        let event = tokio::select! {
            r = stdin.read(&mut chunk), if relay.stopping.is_none() && relay.exit_code.is_none() => Event::Input(r),
            r = stdout.write(output.front()), if !output.is_empty() => Event::Output(r),
            r = poll_fn(|cx| poll_processes(&mut processes, cx)), if !processes.is_empty() && relay.exit_code.is_none() => Event::Process(r),
            _ = async { sleep_until(deadline.unwrap()).await }, if deadline.is_some() => Event::Timer,
            sig = signals.recv() => Event::Signal(sig.map_err(|e| e.to_string())?),
            reason = async { explaining.as_mut().unwrap().await }, if explaining.is_some() && relay.exit_code.is_none() => Event::Explained(reason),
        };
        match event {
            Event::Input(Ok(0)) => relay.stop(Stop::Input),
            Event::Input(Ok(n)) => {
                input.push(&chunk[..n]);
                while let Some(line) = input.next() {
                    let message = relay.capture(&line);
                    let request = message.as_ref().and_then(state::request_id).is_some();
                    if request
                        && relay.quiet(
                            input.is_empty(),
                            output.is_empty() && relay.client.is_empty(),
                        )
                    {
                        if let Some(reload) = &mut reload {
                            reload.try_exec(
                                relay.initialize.as_deref().unwrap(),
                                relay.initialized.as_deref().unwrap(),
                                &line,
                            );
                        }
                    }
                    relay.client_line(line, message);
                    // A wake starts synchronously, like JS, before handling another line in this read.
                    if relay.start_requested {
                        relay.start();
                        processes.push(
                            Process::spawn(relay.generation, &args)
                                .map_err(|_| "Docker helper could not start.".to_owned())?,
                        );
                    }
                }
            }
            Event::Input(Err(e)) | Event::Output(Err(e)) => return Err(e.to_string()),
            Event::Output(Ok(0)) => return Err("Client output closed.".into()),
            Event::Output(Ok(n)) => output.advance(n),
            Event::Process(Ok(ProcessEvent::Data(generation, bytes))) => {
                if let Some(process) = processes.iter_mut().find(|p| p.generation == generation) {
                    process.lines.push(&bytes);
                    while let Some(line) = process.lines.next() {
                        if generation == relay.generation {
                            relay.server_line(line);
                        }
                    }
                }
            }
            Event::Process(Ok(ProcessEvent::Closed(generation, code))) => {
                processes.retain(|p| p.generation != generation);
                if generation == relay.generation {
                    relay.child_closed(code);
                }
            }
            Event::Process(Err(e)) => return Err(e.to_string()),
            Event::Signal(sig) => relay.stop(Stop::Signal(sig)),
            Event::Timer => {
                let now = Instant::now();
                for process in &mut processes {
                    if process.kill_at.is_some_and(|t| t.0 <= now) {
                        let (_, sig) = process.kill_at.take().unwrap();
                        process.signal(sig);
                    }
                }
                expired.extend(relay.expire(now));
                if !expired.is_empty() && explaining.is_none() {
                    explaining = Some(explanation());
                }
                relay.timer(now, output.is_empty());
            }
            Event::Explained(reason) => {
                explaining = None;
                relay.explain_done(std::mem::take(&mut expired), reason);
            }
        }
    }
}

fn main() {
    // Consume before constructing the runtime or starting any helper process.
    let handover = env::var("PRODEX_RELAY_HANDOVER").ok();
    env::remove_var("PRODEX_RELAY_HANDOVER");
    let result = parse_args().and_then(|(config, args)| {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?
            .block_on(run(config, args, handover))
    });
    let code = match result {
        Ok(code) => code,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    };
    std::process::exit(code);
}
