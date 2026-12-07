//! Main-task-owned I/O: no blocking stdin reader may read past an exec handover.
use crate::framing::Lines;
use std::collections::VecDeque;
use std::future::Future;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::pin::Pin;
use std::process::{ExitStatus, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::task::{Context, Poll};
use tokio::io::unix::AsyncFd;
use tokio::io::{AsyncRead, AsyncWrite, Interest, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::Instant;

pub(crate) struct Fd {
    readiness: Option<AsyncFd<Descriptor>>,
    fd: OwnedFd,
}

struct Descriptor(i32);
impl AsRawFd for Descriptor {
    fn as_raw_fd(&self) -> i32 {
        self.0
    }
}

impl Fd {
    // Only called once for each stdio descriptor; Fd owns it for the process lifetime.
    pub(crate) fn stdio(fd: i32, interest: Interest) -> io::Result<Self> {
        // SAFETY: the caller transfers this valid stdio fd once. Descriptor only borrows it.
        let owned = unsafe { OwnedFd::from_raw_fd(fd) };
        // SAFETY: fcntl only reads/changes the flags of our live descriptor.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: Fd owns fd and drops the registration before closing fd; the
        // borrowed descriptor remains valid and unchanged until then.
        let readiness = match unsafe { AsyncFd::register_with_interest(Descriptor(fd), interest) }
            .map_err(io::Error::from)
        {
            Ok(fd) => Some(fd),
            // epoll cannot watch ordinary files (/dev/null included); their I/O never waits.
            Err(e) if e.raw_os_error() == Some(libc::EPERM) => None,
            Err(e) => return Err(e),
        };
        Ok(Self {
            fd: owned,
            readiness,
        })
    }

    pub(crate) async fn read(&self, bytes: &mut [u8]) -> io::Result<usize> {
        loop {
            if let Some(fd) = &self.readiness {
                let mut ready = fd.readable().await?;
                match ready.try_io(|_| self.read_now(bytes)) {
                    Ok(result) => return result,
                    Err(_) => continue,
                }
            } else {
                return self.read_now(bytes);
            }
        }
    }

    fn read_now(&self, bytes: &mut [u8]) -> io::Result<usize> {
        // SAFETY: bytes is a writable buffer of the given length; fd stays live.
        let n = unsafe { libc::read(self.fd.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len()) };
        if n < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(n as usize)
        }
    }

    pub(crate) async fn write(&self, bytes: &[u8]) -> io::Result<usize> {
        loop {
            if let Some(fd) = &self.readiness {
                let mut ready = fd.writable().await?;
                match ready.try_io(|_| self.write_now(bytes)) {
                    Ok(result) => return result,
                    Err(_) => continue,
                }
            } else {
                return self.write_now(bytes);
            }
        }
    }

    fn write_now(&self, bytes: &[u8]) -> io::Result<usize> {
        // SAFETY: bytes is readable for this length; fd stays live.
        let n = unsafe { libc::write(self.fd.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) };
        if n < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(n as usize)
        }
    }
}

#[derive(Default)]
pub(crate) struct Writes {
    lines: VecDeque<Vec<u8>>,
    offset: usize,
}
impl Writes {
    pub(crate) fn push(&mut self, line: String) {
        let mut bytes = line.into_bytes();
        bytes.push(b'\n');
        self.lines.push_back(bytes);
    }
    pub(crate) fn front(&self) -> &[u8] {
        self.lines
            .front()
            .map(|s| &s[self.offset..])
            .unwrap_or_default()
    }
    pub(crate) fn advance(&mut self, n: usize) {
        self.offset += n;
        if self.lines.front().is_some_and(|s| self.offset == s.len()) {
            self.lines.pop_front();
            self.offset = 0;
        }
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }
    fn clear(&mut self) {
        self.lines.clear();
        self.offset = 0;
    }
}

pub(crate) struct Process {
    pub(crate) generation: u64,
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: Option<ChildStdout>,
    pub(crate) writes: Writes,
    pub(crate) lines: Lines,
    closing: bool,
    status: Option<ExitStatus>,
    pub(crate) kill_at: Option<(Instant, i32)>,
}

pub(crate) enum ProcessEvent {
    Data(u64, Vec<u8>),
    Closed(u64, Option<i32>),
}

impl Process {
    pub(crate) fn spawn(generation: u64, args: &[std::ffi::OsString]) -> io::Result<Self> {
        let mut child = Command::new("docker")
            .args(args)
            .env_remove("PRODEX_RELAY_HANDOVER")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        Ok(Self {
            generation,
            child,
            stdin,
            stdout,
            writes: Writes::default(),
            lines: Lines::default(),
            closing: false,
            status: None,
            kill_at: None,
        })
    }

    pub(crate) fn close_input(&mut self) {
        self.closing = true;
    }

    pub(crate) fn signal(&mut self, signal: i32) {
        if let Some(pid) = self.child.id() {
            // SAFETY: pid is our live child. Never signal a process group or another owner.
            unsafe {
                libc::kill(pid as libc::pid_t, signal);
            }
        }
    }

    pub(crate) fn poll_event(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<ProcessEvent>> {
        // A Node 'close' event waits for stdout EOF, so drain even after exit.
        if let Some(stdout) = &mut self.stdout {
            let mut bytes = [0; 8192];
            let mut buf = ReadBuf::new(&mut bytes);
            match Pin::new(stdout).poll_read(cx, &mut buf) {
                Poll::Ready(Ok(())) if !buf.filled().is_empty() => {
                    return Poll::Ready(Ok(ProcessEvent::Data(
                        self.generation,
                        buf.filled().to_vec(),
                    )));
                }
                Poll::Ready(_) => self.stdout = None,
                Poll::Pending => {}
            }
        }
        if let Some(stdin) = &mut self.stdin {
            while !self.writes.is_empty() {
                match Pin::new(&mut *stdin).poll_write(cx, self.writes.front()) {
                    Poll::Ready(Ok(0)) | Poll::Ready(Err(_)) => {
                        self.writes.clear();
                        self.closing = true;
                        break;
                    }
                    Poll::Ready(Ok(n)) => self.writes.advance(n),
                    Poll::Pending => break,
                }
            }
            if self.closing && self.writes.is_empty() {
                self.stdin = None;
            }
        }
        if self.status.is_none() {
            let wait = self.child.wait();
            tokio::pin!(wait);
            if let Poll::Ready(status) = wait.poll(cx) {
                self.status = Some(status?);
            }
        }
        if self.stdout.is_none() {
            if let Some(status) = self.status {
                return Poll::Ready(Ok(ProcessEvent::Closed(self.generation, status.code())));
            }
        }
        Poll::Pending
    }
}

pub(crate) fn poll_processes(
    processes: &mut [Process],
    cx: &mut Context<'_>,
) -> Poll<io::Result<ProcessEvent>> {
    for process in processes {
        if let Poll::Ready(event) = process.poll_event(cx) {
            return Poll::Ready(event);
        }
    }
    Poll::Pending
}

// The handler only transports signal numbers. All lifecycle state belongs to
// the event loop, and a pipe needs neither a helper thread nor socket sends.
static SIGNAL_WRITE_FD: AtomicI32 = AtomicI32::new(-1);

extern "C" fn forward_signal(signal: libc::c_int) {
    // SAFETY: the platform's errno pointer is thread local, including in a handler.
    #[cfg(target_os = "linux")]
    let errno = unsafe { libc::__errno_location() };
    #[cfg(target_os = "macos")]
    let errno = unsafe { libc::__error() };
    // SAFETY: errno is live for this thread. write is async-signal-safe, and
    // Signals keeps its nonblocking write end open while this handler is installed.
    unsafe {
        let saved = *errno;
        let fd = SIGNAL_WRITE_FD.load(Ordering::Relaxed);
        if fd >= 0 {
            let byte = signal as u8;
            libc::write(fd, std::ptr::addr_of!(byte).cast(), 1);
        }
        *errno = saved;
    }
}

pub(crate) struct Signals {
    read: Fd,
    _write: OwnedFd,
    previous: [(i32, libc::sigaction); 2],
}

impl Signals {
    pub(crate) fn new() -> io::Result<Self> {
        let mut pipe = [-1; 2];
        // SAFETY: pipe points to two writable fd slots.
        if unsafe { libc::pipe(pipe.as_mut_ptr()) } < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: pipe just transferred ownership of these descriptors to us.
        let read = unsafe { OwnedFd::from_raw_fd(pipe[0]) };
        let write = unsafe { OwnedFd::from_raw_fd(pipe[1]) };
        for fd in [&read, &write] {
            // SAFETY: both descriptors are valid, private pipe ends.
            if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } < 0
                || unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } < 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        use std::os::fd::IntoRawFd;
        let read = Fd::stdio(read.into_raw_fd(), Interest::READABLE)?;
        // SAFETY: a zeroed sigaction is initialized below; sigemptyset sets its mask.
        let mut action: libc::sigaction = unsafe { std::mem::zeroed() };
        action.sa_sigaction = forward_signal as *const () as usize;
        action.sa_flags = libc::SA_RESTART;
        // SAFETY: action's mask is writable and valid.
        unsafe {
            libc::sigemptyset(&mut action.sa_mask);
        }
        let mut previous = [(libc::SIGINT, action), (libc::SIGTERM, action)];
        SIGNAL_WRITE_FD.store(write.as_raw_fd(), Ordering::Relaxed);
        for index in 0..previous.len() {
            // SAFETY: actions are initialized; sigaction saves the previous disposition.
            if unsafe { libc::sigaction(previous[index].0, &action, &mut previous[index].1) } < 0 {
                let error = io::Error::last_os_error();
                for (signal, old) in &previous[..index] {
                    unsafe {
                        libc::sigaction(*signal, old, std::ptr::null_mut());
                    }
                }
                SIGNAL_WRITE_FD.store(-1, Ordering::Relaxed);
                return Err(error);
            }
        }
        Ok(Self {
            read,
            _write: write,
            previous,
        })
    }

    pub(crate) async fn recv(&self) -> io::Result<i32> {
        let mut byte = [0];
        self.read.read(&mut byte).await?;
        Ok(i32::from(byte[0]))
    }
}

impl Drop for Signals {
    fn drop(&mut self) {
        for (signal, old) in &self.previous {
            // SAFETY: restore the dispositions before closing our pipe ends.
            unsafe {
                libc::sigaction(*signal, old, std::ptr::null_mut());
            }
        }
        SIGNAL_WRITE_FD.store(-1, Ordering::Relaxed);
    }
}
