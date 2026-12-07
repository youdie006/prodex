//! Executable identity and bounded handshake handover at the JS quiet point.
use serde_json::json;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

#[derive(Clone, Debug, PartialEq)]
struct Stamp {
    dev: u64,
    ino: u64,
    size: u64,
    mtime: i64,
    nanos: i64,
}
fn stamp(file: &Path) -> Option<Stamp> {
    let m = fs::metadata(file).ok()?;
    m.is_file().then(|| Stamp {
        dev: m.dev(),
        ino: m.ino(),
        size: m.size(),
        mtime: m.mtime(),
        nanos: m.mtime_nsec(),
    })
}

pub(crate) struct Reload {
    path: PathBuf,
    loaded: Stamp,
    refused: Option<Stamp>,
    argv: Vec<OsString>,
}
impl Reload {
    pub(crate) fn new() -> Option<Self> {
        if env::var("PRODEX_RELAY_NO_RELOAD").as_deref() == Ok("1") {
            return None;
        }
        let path = env::current_exe().ok()?;
        let loaded = stamp(&path)?;
        Some(Self {
            path,
            loaded,
            refused: None,
            argv: env::args_os().collect(),
        })
    }

    fn changed(&self) -> Option<Stamp> {
        let current = stamp(&self.path)?;
        if current == self.loaded || Some(&current) == self.refused.as_ref() {
            return None;
        }
        let modified = fs::metadata(&self.path).ok()?.modified().ok()?;
        (SystemTime::now().duration_since(modified).ok()? >= Duration::from_secs(2))
            .then_some(current)
    }

    pub(crate) fn try_exec(&mut self, initialize: &str, initialized: &str, line: &str) {
        let Some(current) = self.changed() else {
            return;
        };
        let handover =
            json!({"initialize": initialize, "initialized": initialized, "line": line}).to_string();
        if handover.len() > 64 * 1024 {
            return;
        }
        eprintln!("prodex container-client: this client's script changed; reloading it in place.");
        let error = Command::new(&self.path)
            .arg0(&self.argv[0])
            .args(&self.argv[1..])
            .env("PRODEX_RELAY_HANDOVER", handover)
            .exec();
        self.refused = Some(current);
        eprintln!("prodex container-client: reload failed ({error}); the running version goes on.");
    }
}
