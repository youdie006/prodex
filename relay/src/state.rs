use crate::protocol::{envelope, replay_initialize};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use tokio::time::{Duration, Instant};

pub(crate) const LOST_IN_FLIGHT: &str = "The prodex browser container restarted while this request was in flight, so its answer was lost. If it was a consult, its prompt may already be posted: run pro_recover with its request id before sending it again.";
pub(crate) const STILL_AWAY: &str = "The prodex browser container is not reachable yet; the MCP relay keeps reconnecting. Retry shortly.";

pub(crate) fn message(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line)
        .ok()
        .filter(Value::is_object)
}

pub(crate) fn request_id(message: &Value) -> Option<Value> {
    message.get("method").filter(|m| m.is_string())?;
    message.get("id").cloned()
}

// JSON.parse treats every number as an IEEE-754 double; JSON.stringify then
// normalizes 1.0/1e0 and -0, and uses exponent notation outside [1e-6, 1e21).
// Keep that identity even when a server uses a different numeric spelling.
fn id_key(id: &Value) -> String {
    let Value::Number(number) = id else {
        return id.to_string();
    };
    let value = number.as_f64().expect("a parsed JSON number fits f64");
    if value == 0.0 {
        return "0".into();
    }
    let text = value.to_string();
    let unsigned = text.trim_start_matches('-');
    let integer_len = unsigned.find('.').unwrap_or(unsigned.len());
    let digits: String = unsigned.chars().filter(|c| *c != '.').collect();
    let first = digits.find(|c| c != '0').unwrap();
    let exponent = integer_len as i32 - first as i32 - 1;
    if (-6..21).contains(&exponent) {
        return text;
    }
    let significant = digits[first..].trim_end_matches('0');
    let mut mantissa = significant[..1].to_owned();
    if significant.len() > 1 {
        mantissa.push('.');
        mantissa.push_str(&significant[1..]);
    }
    format!(
        "{}{mantissa}e{}{exponent}",
        if value < 0.0 { "-" } else { "" },
        if exponent >= 0 { "+" } else { "" }
    )
}

fn same_id(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(Value::Number(a)), Some(Value::Number(b))) => a.as_f64() == b.as_f64(),
        (Some(a), Some(b)) if !a.is_object() && !a.is_array() => a == b,
        _ => false,
    }
}

#[derive(Clone)]
pub(crate) struct Config {
    pub(crate) idle: Duration,
    pub(crate) park_grace: Duration,
    pub(crate) queue_timeout: Duration,
    pub(crate) retry: Vec<Duration>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            idle: Duration::ZERO,
            park_grace: Duration::from_millis(5000),
            queue_timeout: Duration::from_millis(60000),
            retry: [250, 500, 1000, 2000, 5000]
                .map(Duration::from_millis)
                .to_vec(),
        }
    }
}

struct Held {
    line: String,
    id: Option<Value>,
    deadline: Option<Instant>,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Stop {
    Input,
    Signal(i32),
}

pub(crate) struct Relay {
    pub(crate) config: Config,
    pub(crate) generation: u64,
    pub(crate) has_child: bool,
    pub(crate) ready: bool,
    pub(crate) parked: bool,
    pub(crate) stopping: Option<Stop>,
    pub(crate) retry_at: Option<Instant>,
    pub(crate) park_at: Option<Instant>,
    pub(crate) initialize: Option<String>,
    initialize_id: Option<Value>,
    initialize_answered: bool,
    pub(crate) initialized: Option<String>,
    replay_id: Option<Value>,
    pending: Vec<(String, Value)>,
    held: VecDeque<Held>,
    pings: HashSet<String>,
    attempts: usize,
    pub(crate) server: Vec<String>,
    pub(crate) client: Vec<String>,
    pub(crate) logs: Vec<String>,
    pub(crate) start_requested: bool,
    pub(crate) close_requested: bool,
    pub(crate) parked_now: bool,
    pub(crate) signal_requested: Option<i32>,
    pub(crate) exit_code: Option<i32>,
    logged_reason: Option<String>,
}

impl Relay {
    pub(crate) fn new(config: Config) -> Self {
        Self {
            config,
            generation: 0,
            has_child: false,
            ready: false,
            parked: false,
            stopping: None,
            retry_at: None,
            park_at: None,
            initialize: None,
            initialize_id: None,
            initialize_answered: false,
            initialized: None,
            replay_id: None,
            pending: Vec::new(),
            held: VecDeque::new(),
            pings: HashSet::new(),
            attempts: 0,
            server: Vec::new(),
            client: Vec::new(),
            logs: Vec::new(),
            start_requested: false,
            close_requested: false,
            parked_now: false,
            signal_requested: None,
            exit_code: None,
            logged_reason: None,
        }
    }
    pub(crate) fn start(&mut self) {
        self.start_requested = false;
        self.retry_at = None;
        self.generation += 1;
        self.has_child = true;
        if self.initialize_answered {
            let id = json!(format!("prodex-relay-replay-{}", self.generation));
            self.server.push(replay_initialize(
                self.initialize.as_deref().unwrap_or(""),
                &id,
            ));
            self.replay_id = Some(id);
        } else {
            self.become_ready();
        }
    }

    pub(crate) fn capture(&mut self, line: &str) -> Option<Value> {
        let parsed = envelope(line);
        if let Some(m) = &parsed {
            if request_id(m).is_some() && m["method"] == "initialize" {
                self.initialize = Some(line.to_owned());
                self.initialize_id = m.get("id").cloned();
                self.initialize_answered = false;
            }
            if m["method"] == "notifications/initialized" {
                self.initialized = Some(line.to_owned());
            }
        }
        parsed
    }

    pub(crate) fn client_line(&mut self, line: String, parsed: Option<Value>) {
        let id = parsed.as_ref().and_then(request_id);
        let ping = id.is_some() && parsed.as_ref().is_some_and(|m| m["method"] == "ping");
        if self.parked && ping {
            self.client.push(format!(
                r#"{{"jsonrpc":"2.0","id":{},"result":{{}}}}"#,
                id_key(id.as_ref().unwrap())
            ));
            return;
        }
        if ping {
            self.pings.insert(id_key(id.as_ref().unwrap()));
        } else {
            self.touch();
        }
        if self.ready {
            self.send(line, id);
            return;
        }
        if parsed.as_ref().is_some_and(|m| m.get("method").is_none()) {
            return;
        }
        self.hold(line, id, false);
        if self.parked {
            self.parked = false;
            self.start_requested = true;
        }
    }

    pub(crate) fn server_line(&mut self, line: String) {
        let parsed = envelope(&line);
        let response = parsed
            .as_ref()
            .filter(|m| m.get("id").is_some() && m.get("method").is_none());
        let id = response.and_then(|m| m.get("id"));
        if !id.is_some_and(|id| self.pings.remove(&id_key(id))) {
            self.touch();
        }
        if same_id(id, self.replay_id.as_ref()) {
            self.replay_id = None;
            if let Some(line) = &self.initialized {
                self.server.push(line.clone());
            }
            if response.is_some_and(|m| {
                m.pointer("/result/capabilities/tools/listChanged") == Some(&Value::Bool(true))
            }) {
                self.client.push(
                    r#"{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}"#.into(),
                );
            }
            self.logs
                .push("prodex container-client: reconnected to the browser container.".into());
            self.become_ready();
            return;
        }
        if let Some(id) = id {
            let key = id_key(id);
            self.pending.retain(|(pending, _)| pending != &key);
            if same_id(Some(id), self.initialize_id.as_ref()) {
                self.initialize_answered = true;
            }
        }
        self.client.push(line);
    }

    pub(crate) fn child_closed(&mut self, code: Option<i32>) {
        let was_ready = self.ready;
        self.has_child = false;
        self.ready = false;
        self.replay_id = None;
        self.pings.clear();
        if let Some(stop) = self.stopping {
            self.exit_code = Some(match stop {
                Stop::Input => {
                    if was_ready {
                        code.unwrap_or(1)
                    } else {
                        0
                    }
                }
                Stop::Signal(signal) => 128 + signal,
            });
            return;
        }
        if self.parked {
            return;
        }
        for (_, id) in std::mem::take(&mut self.pending) {
            if same_id(Some(&id), self.initialize_id.as_ref()) && !self.initialize_answered {
                if let Some(line) = self.initialize.clone() {
                    self.hold(line, Some(id), true);
                }
            } else {
                self.answer_error(id, LOST_IN_FLIGHT);
            }
        }
        if was_ready {
            self.logs.push(
                "prodex container-client: the browser container connection ended; reconnecting."
                    .into(),
            );
        }
        let delay = self.config.retry[self.attempts.min(self.config.retry.len() - 1)];
        self.retry_at = Some(Instant::now() + delay);
        self.attempts = self.attempts.saturating_add(1);
    }

    pub(crate) fn quiet(&self, input_empty: bool, output_empty: bool) -> bool {
        (self.ready || (self.parked && !self.has_child))
            && input_empty
            && output_empty
            && self.replay_id.is_none()
            && self.pending.is_empty()
            && self.held.is_empty()
            && self.initialize_answered
            && self.initialized.is_some()
            && self.stopping.is_none()
    }

    fn touch(&mut self) {
        if !self.config.idle.is_zero() && self.stopping.is_none() && !self.parked {
            self.park_at = Some(Instant::now() + self.config.idle);
        }
    }

    fn hold(&mut self, line: String, id: Option<Value>, first: bool) {
        let deadline = id
            .as_ref()
            .map(|_| Instant::now() + self.config.queue_timeout);
        let entry = Held { line, id, deadline };
        if first {
            self.held.push_front(entry);
        } else {
            self.held.push_back(entry);
        }
    }

    fn send(&mut self, line: String, id: Option<Value>) {
        if let Some(id) = id {
            let key = id_key(&id);
            if let Some((_, old)) = self.pending.iter_mut().find(|(k, _)| k == &key) {
                *old = id;
            } else {
                self.pending.push((key, id));
            }
        }
        self.server.push(line);
    }

    fn become_ready(&mut self) {
        self.ready = true;
        self.attempts = 0;
        self.logged_reason = None;
        while let Some(entry) = self.held.pop_front() {
            self.send(entry.line, entry.id);
        }
        self.touch();
    }

    fn answer_error(&mut self, id: Value, text: &str) {
        self.client.push(format!(
            r#"{{"jsonrpc":"2.0","id":{},"error":{{"code":-32000,"message":{}}}}}"#,
            id_key(&id),
            json!(text)
        ));
    }

    pub(crate) fn expire(&mut self, now: Instant) -> Vec<Value> {
        let mut expired = Vec::new();
        self.held.retain(|entry| {
            if entry.deadline.is_some_and(|deadline| deadline <= now) {
                expired.extend(entry.id.clone());
                false
            } else {
                true
            }
        });
        expired
    }

    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        self.held
            .iter()
            .filter_map(|e| e.deadline)
            .chain(self.retry_at)
            .chain(self.park_at)
            .min()
    }

    pub(crate) fn explain_done(&mut self, ids: Vec<Value>, reason: Option<String>) {
        let reason = reason.filter(|r| !r.is_empty());
        if let Some(reason) = &reason {
            if self.logged_reason.as_ref() != Some(reason) {
                self.logs.push(format!("prodex container-client: {reason}"));
            }
            self.logged_reason = Some(reason.clone());
        }
        let text = reason.map(|r| format!("The prodex browser container is not reachable: {r} The MCP relay keeps reconnecting and goes on once it is back.")).unwrap_or_else(|| STILL_AWAY.to_owned());
        for id in ids {
            self.answer_error(id, &text);
        }
    }

    pub(crate) fn timer(&mut self, now: Instant, output_empty: bool) {
        if self.retry_at.is_some_and(|t| t <= now) {
            self.retry_at = None;
            if self.stopping.is_none() {
                self.start_requested = true;
            }
        }
        if self.park_at.is_some_and(|t| t <= now) {
            self.park_at = None;
            // Like JS idle(""), the idle timer does not inspect partial client input.
            if self.ready && self.quiet(true, output_empty) {
                self.parked = true;
                self.ready = false;
                self.close_requested = true;
                self.parked_now = true;
                self.logs.push("prodex container-client: idle; stopped this client's server in the browser container until the next request.".into());
            } else {
                self.touch();
            }
        }
    }

    pub(crate) fn stop(&mut self, stop: Stop) {
        if matches!(self.stopping, Some(Stop::Signal(_))) {
            return;
        }
        self.stopping = Some(stop);
        self.retry_at = None;
        if !self.has_child {
            self.exit_code = Some(match stop {
                Stop::Input => 0,
                Stop::Signal(s) => 128 + s,
            });
        } else {
            match stop {
                Stop::Input => {
                    self.close_requested = true;
                    if !self.ready {
                        self.signal_requested = Some(libc::SIGTERM);
                    }
                }
                Stop::Signal(signal) => self.signal_requested = Some(signal),
            }
        }
    }

    pub(crate) fn handover(&mut self, raw: &str) {
        let Some(value) = message(raw) else {
            return;
        };
        let (Some(init), Some(initialized), Some(line)) = (
            value["initialize"].as_str(),
            value["initialized"].as_str(),
            value["line"].as_str(),
        ) else {
            return;
        };
        self.initialize = Some(init.to_owned());
        self.initialize_id = envelope(init).and_then(|m| m.get("id").cloned());
        self.initialize_answered = true;
        self.initialized = Some(initialized.to_owned());
        self.hold(
            line.to_owned(),
            envelope(line).as_ref().and_then(request_id),
            false,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn client(relay: &mut Relay, line: &str) {
        let parsed = relay.capture(line);
        relay.client_line(line.to_owned(), parsed);
    }
    fn connected() -> Relay {
        let mut relay = Relay::new(Config::default());
        relay.start();
        client(&mut relay, r#"{"id":1,"method":"initialize"}"#);
        relay.server_line(r#"{"id":1,"result":{}}"#.into());
        client(&mut relay, r#"{"method":"notifications/initialized"}"#);
        relay.server.clear();
        relay.client.clear();
        relay
    }
    #[test]
    fn parking_ignores_ping_activity_and_wakes_only_for_deliverable_messages() {
        let mut r = connected();
        r.config.idle = Duration::from_millis(10);
        r.touch();
        let deadline = r.park_at.unwrap();
        client(&mut r, r#"{"id":2,"method":"ping"}"#);
        r.server_line(r#"{"id":2,"result":{}}"#.into());
        assert_eq!(r.park_at, Some(deadline));
        r.timer(deadline, true);
        assert!(r.parked && r.close_requested && r.parked_now);
        r.child_closed(Some(0));
        assert!(r.retry_at.is_none());
        client(&mut r, r#"{"id":99,"result":{}}"#);
        assert!(!r.start_requested);
        client(&mut r, r#"{"id":3,"method":"ping"}"#);
        assert_eq!(
            r.client.last().unwrap(),
            r#"{"jsonrpc":"2.0","id":3,"result":{}}"#
        );
        assert!(!r.start_requested);
        client(&mut r, r#"{"id":4,"method":"tools/list"}"#);
        assert!(r.start_requested && !r.parked);
        assert_eq!(r.held.len(), 1);
    }

    #[test]
    fn eof_and_signals_preserve_js_exit_codes() {
        let mut r = connected();
        r.stop(Stop::Input);
        assert!(r.close_requested);
        assert!(r.signal_requested.is_none());
        r.child_closed(Some(7));
        assert_eq!(r.exit_code, Some(7));
        let mut r = connected();
        r.ready = false;
        r.stop(Stop::Input);
        assert_eq!(r.signal_requested, Some(libc::SIGTERM));
        r.child_closed(Some(7));
        assert_eq!(r.exit_code, Some(0));
        for signal in [libc::SIGINT, libc::SIGTERM] {
            let mut r = connected();
            r.stop(Stop::Signal(signal));
            r.stop(Stop::Signal(libc::SIGINT));
            r.child_closed(Some(0));
            assert_eq!(r.exit_code, Some(128 + signal));
        }
    }

    #[test]
    fn explanations_log_only_a_changed_reason_and_reset_after_ready() {
        let mut r = connected();
        r.explain_done(vec![json!(2), json!(3)], Some("reason".into()));
        assert_eq!(r.logs, vec!["prodex container-client: reason"]);
        assert!(r.client[0].contains("not reachable: reason The MCP relay"));
        r.explain_done(vec![json!(4)], Some("reason".into()));
        assert_eq!(r.logs.len(), 1);
        r.become_ready();
        r.explain_done(vec![json!(5)], Some("reason".into()));
        assert_eq!(r.logs.len(), 2);
        r.explain_done(vec![json!(6)], None);
        assert!(r.client.last().unwrap().contains(STILL_AWAY));
    }

    #[test]
    fn numeric_key_format_matches_javascript_decimal_exponent_boundaries() {
        for (raw, expected) in [
            ("1.0", "1"),
            ("-0.0", "0"),
            ("1e-6", "0.000001"),
            ("1e-7", "1e-7"),
            ("1e20", "100000000000000000000"),
            ("1e21", "1e+21"),
            ("9007199254740993", "9007199254740992"),
        ] {
            assert_eq!(id_key(&serde_json::from_str(raw).unwrap()), expected);
        }
    }

    #[test]
    fn deeply_nested_payloads_still_track_the_envelope() {
        let mut r = connected();
        let nested = format!("{}0{}", "[".repeat(140), "]".repeat(140));
        let line = format!(r#"{{"id":2,"method":"tools/call","params":{nested}}}"#);
        client(&mut r, &line);
        assert_eq!(r.pending.len(), 1);
        assert_eq!(r.server.last(), Some(&line));
        assert!(!r.quiet(true, true));
        r.child_closed(Some(137));
        assert_eq!(message(r.client.last().unwrap()).unwrap()["id"], 2);
    }

    #[test]
    fn numeric_id_spelling_matches_javascript_parse_and_stringify() {
        let mut r = Relay::new(Config::default());
        r.start();
        client(&mut r, r#"{"id":1.0,"method":"initialize"}"#);
        r.server_line(r#"{"id":1,"result":{}}"#.into());
        client(&mut r, r#"{"method":"notifications/initialized"}"#);
        assert!(r.quiet(true, true));
        client(&mut r, r#"{"id":2e0,"method":"tools/list"}"#);
        r.server_line(r#"{"id":2,"result":{}}"#.into());
        assert!(r.pending.is_empty());
        client(&mut r, r#"{"id":-0.0,"method":"tools/list"}"#);
        r.server_line(r#"{"id":0,"result":{}}"#.into());
        assert!(r.pending.is_empty());
    }

    #[test]
    fn replay_is_swallowed_before_fifo_release_and_attempts_reset() {
        let mut r = connected();
        r.child_closed(Some(137));
        client(&mut r, r#"{"id":2,"method":"tools/list"}"#);
        client(&mut r, r#"{"method":"notification"}"#);
        client(&mut r, r#"{"id":99,"result":{}}"#);
        r.start();
        assert_eq!(r.server.len(), 1);
        assert_eq!(
            message(&r.server[0]).unwrap()["id"],
            "prodex-relay-replay-2"
        );
        r.server.clear();
        r.server_line(r#"{"id":"prodex-relay-replay-2","result":{"capabilities":{"tools":{"listChanged":true}}}}"#.into());
        assert_eq!(r.server.len(), 3);
        assert_eq!(
            message(&r.server[0]).unwrap()["method"],
            "notifications/initialized"
        );
        assert_eq!(message(&r.server[1]).unwrap()["id"], 2);
        assert_eq!(r.client.len(), 1);
        assert_eq!(r.attempts, 0);
        assert!(r.ready);
    }
    #[test]
    fn unanswered_initialize_is_first_and_keeps_its_id() {
        let mut r = Relay::new(Config::default());
        r.start();
        client(&mut r, r#"{"id":0,"method":"initialize"}"#);
        r.child_closed(Some(137));
        client(&mut r, r#"{"id":"later","method":"tools/list"}"#);
        r.server.clear();
        r.start();
        assert_eq!(r.server.len(), 2);
        assert_eq!(message(&r.server[0]).unwrap()["id"], 0);
        assert!(r.client.is_empty());
    }
    #[test]
    fn numeric_string_and_zero_ids_are_distinct_and_fail_in_insertion_order() {
        let mut r = connected();
        for id in ["1", "\"1\"", "0"] {
            client(
                &mut r,
                &format!("{{\"id\":{id},\"method\":\"tools/list\"}}"),
            );
        }
        assert_eq!(r.pending.len(), 3);
        r.child_closed(Some(137));
        let ids: Vec<Value> = r
            .client
            .iter()
            .map(|s| message(s).unwrap()["id"].clone())
            .collect();
        assert_eq!(ids, vec![json!(1), json!("1"), json!(0)]);
        assert_eq!(
            message(&r.client[0]).unwrap()["error"]["message"],
            LOST_IN_FLIGHT
        );
    }
    #[test]
    fn quiet_requires_both_buffers_and_a_complete_handshake() {
        let mut r = connected();
        assert!(r.quiet(true, true));
        assert!(!r.quiet(false, true));
        assert!(!r.quiet(true, false));
        r.parked = true;
        r.ready = false;
        assert!(!r.quiet(true, true));
        r.has_child = false;
        assert!(r.quiet(true, true));
        client(&mut r, r#"{"id":3,"method":"initialize"}"#);
        assert!(!r.quiet(true, true));
    }
    #[test]
    fn held_deadlines_are_per_request_and_notifications_never_expire() {
        let mut r = connected();
        r.child_closed(None);
        client(&mut r, r#"{"id":2,"method":"tools/list"}"#);
        client(&mut r, r#"{"method":"notification"}"#);
        let deadline = Instant::now() + r.config.queue_timeout;
        assert_eq!(r.expire(deadline + Duration::from_secs(1)), vec![json!(2)]);
        assert_eq!(r.held.len(), 1);
    }
}
