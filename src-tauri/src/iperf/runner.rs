//! iperf3 child-process lifecycle.
//!
//! Guarantees:
//! * no shell: `execve` of the resolved binary with a validated argv
//! * the child runs in its own process group, and signals go to the group
//! * `PR_SET_PDEATHSIG(SIGKILL)` makes the kernel kill the child if Zumi dies
//!   abruptly, so tests never outlive the app
//! * Stop sends SIGINT first, so iperf3 still prints its final summary, and
//!   escalates to SIGKILL after a grace period
//! * a watchdog stops tests that overrun their configured duration
//! * the active-test slot is cleared *before* the final event is emitted,
//!   so a listener that reacts to `Finished` can immediately start another test.

use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;

use super::caps::IperfCapabilities;
use super::config::IperfConfig;
use super::parse::{self, EndReport, IntervalReport, StartInfo, StreamEvent};
use crate::clock;
use crate::error::{AppError, AppResult};

/// Grace period between SIGINT and SIGKILL.
const STOP_GRACE: Duration = Duration::from_secs(3);
/// Extra time allowed beyond `duration + omit` before the watchdog fires.
const WATCHDOG_SLACK: Duration = Duration::from_secs(20);
const STDERR_TAIL: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorInfo {
    pub kind: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Completed,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
// Events are short-lived and emitted a few times per second; boxing the
// large variants would only complicate (de)serialisation.
#[allow(clippy::large_enum_variant)]
pub enum IperfEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        test_id: String,
        t: f64,
        command: Vec<String>,
        config: IperfConfig,
        version: String,
        streaming: bool,
    },
    #[serde(rename_all = "camelCase")]
    Connected {
        test_id: String,
        t: f64,
        info: StartInfo,
    },
    #[serde(rename_all = "camelCase")]
    Interval {
        test_id: String,
        t_start: f64,
        t_end: f64,
        report: IntervalReport,
    },
    #[serde(rename_all = "camelCase")]
    Log {
        test_id: String,
        t: f64,
        level: String,
        message: String,
    },
    #[serde(rename_all = "camelCase")]
    Finished {
        test_id: String,
        t: f64,
        t_started: f64,
        outcome: Outcome,
        end: Option<EndReport>,
        error: Option<ErrorInfo>,
        exit_code: Option<i32>,
    },
}

impl IperfEvent {
    pub fn test_id(&self) -> &str {
        match self {
            IperfEvent::Started { test_id, .. }
            | IperfEvent::Connected { test_id, .. }
            | IperfEvent::Interval { test_id, .. }
            | IperfEvent::Log { test_id, .. }
            | IperfEvent::Finished { test_id, .. } => test_id,
        }
    }
}

pub type EventSink = Arc<dyn Fn(IperfEvent) + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTestInfo {
    pub test_id: String,
    pub t_started: f64,
    pub config: IperfConfig,
    pub stopping: bool,
}

struct Active {
    info: ActiveTestInfo,
    pgid: Option<i32>,
    stop_tx: watch::Sender<bool>,
}

#[derive(Clone, Default)]
pub struct IperfRunner {
    active: Arc<Mutex<Option<Active>>>,
}

fn signal_group(pgid: i32, sig: i32) {
    if pgid > 1 {
        // SAFETY: plain syscall; a negative pid targets the process group.
        unsafe {
            libc::kill(-pgid, sig);
        }
    }
}

impl IperfRunner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn active(&self) -> Option<ActiveTestInfo> {
        self.active.lock().unwrap().as_ref().map(|a| a.info.clone())
    }

    /// Request a graceful stop. Returns `false` when no test is running.
    pub fn stop(&self) -> bool {
        let mut g = self.active.lock().unwrap();
        match g.as_mut() {
            Some(a) => {
                a.info.stopping = true;
                let _ = a.stop_tx.send(true);
                true
            }
            None => false,
        }
    }

    /// Synchronous hard kill used during application shutdown.
    pub fn kill_now(&self) {
        if let Some(a) = self.active.lock().unwrap().as_ref() {
            if let Some(pgid) = a.pgid {
                signal_group(pgid, libc::SIGINT);
                std::thread::sleep(Duration::from_millis(300));
                signal_group(pgid, libc::SIGKILL);
            }
        }
    }

    /// Validate, spawn and supervise an iperf3 client. Returns the test id once
    /// the process has started; progress arrives through `sink`.
    pub async fn start(
        &self,
        config: IperfConfig,
        caps: IperfCapabilities,
        sink: EventSink,
    ) -> AppResult<String> {
        config.validate()?;
        config.check_supported(&caps)?;
        let args = config.to_args(&caps);
        let test_id = uuid::Uuid::new_v4().to_string();
        let (stop_tx, stop_rx) = watch::channel(false);

        {
            let mut g = self.active.lock().unwrap();
            if g.is_some() {
                return Err(AppError::Busy("An iPerf3 test is already running.".into()));
            }
            *g = Some(Active {
                info: ActiveTestInfo {
                    test_id: test_id.clone(),
                    t_started: clock::now_ms(),
                    config: config.clone(),
                    stopping: false,
                },
                pgid: None,
                stop_tx,
            });
        }

        let mut cmd = Command::new(&caps.path);
        cmd.args(&args)
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .process_group(0);
        // SAFETY: only async-signal-safe libc calls run between fork and exec.
        unsafe {
            cmd.pre_exec(|| {
                libc::prctl(
                    libc::PR_SET_PDEATHSIG,
                    libc::SIGKILL as libc::c_ulong,
                    0,
                    0,
                    0,
                );
                // If the parent already died between fork and prctl, bail out.
                if libc::getppid() == 1 {
                    libc::_exit(1);
                }
                Ok(())
            });
        }

        let child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                self.active.lock().unwrap().take();
                return Err(AppError::Dependency(format!(
                    "Failed to start iperf3 ({}): {e}",
                    caps.path
                )));
            }
        };
        let pgid = child.id().map(|p| p as i32);
        let t_started = clock::now_ms();
        if let Some(a) = self.active.lock().unwrap().as_mut() {
            a.pgid = pgid;
            a.info.t_started = t_started;
        }

        let mut command = vec![caps.path.clone()];
        command.extend(args);
        sink(IperfEvent::Started {
            test_id: test_id.clone(),
            t: t_started,
            command,
            config: config.clone(),
            version: caps.version.clone(),
            streaming: caps.json_stream,
        });

        let watchdog =
            Duration::from_secs(config.duration_s as u64 + config.omit_s.unwrap_or(0) as u64)
                + WATCHDOG_SLACK;
        let runner = self.clone();
        let id = test_id.clone();
        tokio::spawn(async move {
            supervise(
                runner,
                id,
                child,
                pgid,
                caps.json_stream,
                t_started,
                watchdog,
                stop_rx,
                sink,
            )
            .await;
        });
        Ok(test_id)
    }
}

#[allow(clippy::too_many_arguments)]
async fn supervise(
    runner: IperfRunner,
    test_id: String,
    mut child: tokio::process::Child,
    pgid: Option<i32>,
    streaming: bool,
    t_started: f64,
    watchdog: Duration,
    mut stop_rx: watch::Receiver<bool>,
    sink: EventSink,
) {
    let stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");

    // stderr: forward as log lines, keep a tail for error reporting.
    let tail: Arc<Mutex<Vec<String>>> = Arc::default();
    let (tail2, sink2, id2) = (tail.clone(), sink.clone(), test_id.clone());
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            let l = l.trim().to_string();
            if l.is_empty() {
                continue;
            }
            {
                let mut t = tail2.lock().unwrap();
                t.push(l.clone());
                if t.len() > STDERR_TAIL {
                    t.remove(0);
                }
            }
            sink2(IperfEvent::Log {
                test_id: id2.clone(),
                t: clock::now_ms(),
                level: "warn".into(),
                message: l,
            });
        }
    });

    let mut end: Option<EndReport> = None;
    let mut error: Option<String> = None;
    let mut stop_requested = false;
    let mut timed_out = false;
    let mut kill_deadline: Option<tokio::time::Instant> = None;
    let watchdog_at = tokio::time::Instant::now() + watchdog;
    let mut legacy_buf = String::new();

    let mut handle = |ev: StreamEvent, arrival: f64, sink: &EventSink| match ev {
        StreamEvent::Start(info) => sink(IperfEvent::Connected {
            test_id: test_id.clone(),
            t: arrival,
            info: *info,
        }),
        StreamEvent::Interval(r) => {
            // An interval report is written the moment its interval closes, so
            // the arrival time on our monotonic clock is the interval end.
            let dur_ms = (r.sum.end - r.sum.start).max(0.0) * 1000.0;
            sink(IperfEvent::Interval {
                test_id: test_id.clone(),
                t_start: arrival - dur_ms,
                t_end: arrival,
                report: *r,
            })
        }
        StreamEvent::End(e) => {
            if !e.is_empty() {
                end = Some(*e)
            }
        }
        StreamEvent::Error(m) => error = Some(m),
        StreamEvent::ServerOutput(s) => sink(IperfEvent::Log {
            test_id: test_id.clone(),
            t: arrival,
            level: "info".into(),
            message: format!("server: {s}"),
        }),
        StreamEvent::Other(_) => {}
    };

    if streaming {
        let mut lines = BufReader::new(stdout).lines();
        loop {
            tokio::select! {
                line = lines.next_line() => match line {
                    Ok(Some(l)) => {
                        if l.trim().is_empty() { continue; }
                        match parse::parse_stream_line(&l) {
                            Ok(ev) => handle(ev, clock::now_ms(), &sink),
                            Err(e) => sink(IperfEvent::Log { test_id: test_id.clone(), t: clock::now_ms(), level: "warn".into(), message: e }),
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        sink(IperfEvent::Log { test_id: test_id.clone(), t: clock::now_ms(), level: "error".into(), message: format!("reading iperf3 output: {e}") });
                        break;
                    }
                },
                r = stop_rx.changed(), if !stop_requested => {
                    if r.is_ok() && *stop_rx.borrow() {
                        stop_requested = true;
                        if let Some(p) = pgid { signal_group(p, libc::SIGINT); }
                        kill_deadline = Some(tokio::time::Instant::now() + STOP_GRACE);
                    }
                }
                _ = tokio::time::sleep_until(watchdog_at), if !timed_out && !stop_requested => {
                    timed_out = true;
                    if let Some(p) = pgid { signal_group(p, libc::SIGINT); }
                    kill_deadline = Some(tokio::time::Instant::now() + STOP_GRACE);
                }
                _ = tokio::time::sleep_until(kill_deadline.unwrap_or_else(tokio::time::Instant::now)), if kill_deadline.is_some() => {
                    if let Some(p) = pgid { signal_group(p, libc::SIGKILL); }
                    kill_deadline = None;
                }
            }
        }
    } else {
        let mut out = stdout;
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            tokio::select! {
                n = out.read(&mut buf) => match n {
                    Ok(0) | Err(_) => break,
                    Ok(n) => legacy_buf.push_str(&String::from_utf8_lossy(&buf[..n])),
                },
                r = stop_rx.changed(), if !stop_requested => {
                    if r.is_ok() && *stop_rx.borrow() {
                        stop_requested = true;
                        if let Some(p) = pgid { signal_group(p, libc::SIGINT); }
                        kill_deadline = Some(tokio::time::Instant::now() + STOP_GRACE);
                    }
                }
                _ = tokio::time::sleep_until(watchdog_at), if !timed_out && !stop_requested => {
                    timed_out = true;
                    if let Some(p) = pgid { signal_group(p, libc::SIGINT); }
                    kill_deadline = Some(tokio::time::Instant::now() + STOP_GRACE);
                }
                _ = tokio::time::sleep_until(kill_deadline.unwrap_or_else(tokio::time::Instant::now)), if kill_deadline.is_some() => {
                    if let Some(p) = pgid { signal_group(p, libc::SIGKILL); }
                    kill_deadline = None;
                }
            }
        }
        let finished = clock::now_ms();
        match parse::parse_full_document(&legacy_buf) {
            Ok(events) => {
                // Legacy mode delivers all intervals at the end. Anchor them so
                // the last interval ends when the process finished.
                let last_end = events
                    .iter()
                    .filter_map(|e| match e {
                        StreamEvent::Interval(r) => Some(r.sum.end),
                        _ => None,
                    })
                    .fold(0.0_f64, f64::max);
                for ev in events {
                    let arrival = match &ev {
                        StreamEvent::Interval(r) => finished - (last_end - r.sum.end) * 1000.0,
                        _ => finished,
                    };
                    handle(ev, arrival, &sink);
                }
            }
            Err(e) if !legacy_buf.trim().is_empty() => error = Some(e),
            Err(_) => {}
        }
    }

    // Reap the child (bounded wait; escalate if it lingers).
    let status = match tokio::time::timeout(STOP_GRACE, child.wait()).await {
        Ok(s) => s.ok(),
        Err(_) => {
            if let Some(p) = pgid {
                signal_group(p, libc::SIGKILL);
            }
            child.wait().await.ok()
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(1), stderr_task).await;
    let exit_code = status.and_then(|s| s.code());

    let interrupted = error
        .as_deref()
        .map(|e| e.contains("interrupt"))
        .unwrap_or(false);
    let (outcome, err) = if timed_out {
        (
            Outcome::Failed,
            Some(ErrorInfo {
                kind: "timeout".into(),
                message: "The test exceeded its configured duration and was stopped.".into(),
            }),
        )
    } else if stop_requested && (interrupted || error.is_none()) {
        (Outcome::Stopped, None)
    } else if let Some(m) = error {
        (
            Outcome::Failed,
            Some(ErrorInfo {
                kind: parse::classify_error(&m).into(),
                message: m,
            }),
        )
    } else if end.is_some() && exit_code == Some(0) {
        (Outcome::Completed, None)
    } else {
        let tail = tail.lock().unwrap().join("\n");
        let message = if tail.is_empty() {
            match exit_code {
                Some(c) => format!("iperf3 exited with status {c} without reporting results."),
                None => "iperf3 was terminated by a signal.".to_string(),
            }
        } else {
            tail
        };
        (
            Outcome::Failed,
            Some(ErrorInfo {
                kind: parse::classify_error(&message).into(),
                message,
            }),
        )
    };

    // Clear the slot first, then announce completion.
    runner.active.lock().unwrap().take();
    sink(IperfEvent::Finished {
        test_id,
        t: clock::now_ms(),
        t_started,
        outcome,
        end,
        error: err,
        exit_code,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::iperf::caps;
    use crate::iperf::config::{Direction, Protocol};
    use std::net::TcpListener;

    fn cfg(port: u16, duration: u32) -> IperfConfig {
        IperfConfig {
            host: "127.0.0.1".into(),
            port,
            protocol: Protocol::Tcp,
            duration_s: duration,
            parallel: 2,
            direction: Direction::Upload,
            bitrate: Some("50M".into()),
            bind_address: None,
            bind_device: None,
            interval_s: 0.5,
            omit_s: None,
            connect_timeout_ms: Some(1000),
        }
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    struct Server(std::process::Child);
    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    fn server(path: &str, port: u16) -> Server {
        let c = std::process::Command::new(path)
            .args(["-s", "-1", "-p", &port.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        std::thread::sleep(Duration::from_millis(400));
        Server(c)
    }

    fn collector() -> (EventSink, Arc<Mutex<Vec<IperfEvent>>>) {
        let v: Arc<Mutex<Vec<IperfEvent>>> = Arc::default();
        let v2 = v.clone();
        (Arc::new(move |e| v2.lock().unwrap().push(e)), v)
    }

    async fn wait_finished(ev: &Arc<Mutex<Vec<IperfEvent>>>, secs: u64) -> IperfEvent {
        let deadline = std::time::Instant::now() + Duration::from_secs(secs);
        loop {
            if let Some(f) = ev
                .lock()
                .unwrap()
                .iter()
                .find(|e| matches!(e, IperfEvent::Finished { .. }))
                .cloned()
            {
                return f;
            }
            assert!(std::time::Instant::now() < deadline, "test did not finish");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn process_alive(pid: i32) -> bool {
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[tokio::test]
    async fn completes_against_loopback_server() {
        let Ok(k) = caps::detect() else {
            eprintln!("iperf3 missing; skipping");
            return;
        };
        let port = free_port();
        let _s = server(&k.path, port);
        let r = IperfRunner::new();
        let (sink, ev) = collector();
        r.start(cfg(port, 2), k, sink).await.unwrap();
        let fin = wait_finished(&ev, 15).await;
        let IperfEvent::Finished { outcome, end, .. } = fin else {
            unreachable!()
        };
        assert_eq!(outcome, Outcome::Completed);
        assert!(end.unwrap().sum_sent.unwrap().bps > 0.0);
        let evs = ev.lock().unwrap();
        let intervals: Vec<_> = evs
            .iter()
            .filter_map(|e| match e {
                IperfEvent::Interval { t_start, t_end, .. } => Some((*t_start, *t_end)),
                _ => None,
            })
            .collect();
        assert!(
            intervals.len() >= 3,
            "expected ~4 half-second intervals, got {}",
            intervals.len()
        );
        assert!(
            intervals.windows(2).all(|w| w[1].1 >= w[0].1),
            "interval timestamps must be monotonic"
        );
        assert!(r.active().is_none());
    }

    #[tokio::test]
    async fn refused_connection_is_reported() {
        let Ok(k) = caps::detect() else { return };
        let r = IperfRunner::new();
        let (sink, ev) = collector();
        r.start(cfg(free_port(), 2), k, sink).await.unwrap();
        let IperfEvent::Finished { outcome, error, .. } = wait_finished(&ev, 10).await else {
            unreachable!()
        };
        assert_eq!(outcome, Outcome::Failed);
        assert_eq!(error.unwrap().kind, "connection_refused");
    }

    #[tokio::test]
    async fn stop_terminates_child_without_orphans() {
        let Ok(k) = caps::detect() else { return };
        let port = free_port();
        let _s = server(&k.path, port);
        let r = IperfRunner::new();
        let (sink, ev) = collector();
        r.start(cfg(port, 30), k, sink).await.unwrap();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let pid = r.active.lock().unwrap().as_ref().unwrap().pgid.unwrap();
        assert!(process_alive(pid));
        assert!(r.stop());
        let IperfEvent::Finished { outcome, .. } = wait_finished(&ev, 8).await else {
            unreachable!()
        };
        assert_eq!(outcome, Outcome::Stopped);
        assert!(!process_alive(pid), "iperf3 must be gone after stop");
        assert!(r.active().is_none());
    }

    #[tokio::test]
    async fn second_concurrent_start_is_rejected() {
        let Ok(k) = caps::detect() else { return };
        let port = free_port();
        let _s = server(&k.path, port);
        let r = IperfRunner::new();
        let (sink, ev) = collector();
        r.start(cfg(port, 3), k.clone(), sink.clone())
            .await
            .unwrap();
        assert!(matches!(
            r.start(cfg(port, 3), k, sink).await,
            Err(AppError::Busy(_))
        ));
        r.stop();
        wait_finished(&ev, 8).await;
    }

    #[tokio::test]
    async fn invalid_config_never_spawns() {
        let k = IperfCapabilities {
            path: "/nonexistent".into(),
            version: "3.22".into(),
            json_stream: true,
            bidir: true,
            bind_dev: true,
            connect_timeout: true,
        };
        let mut c = cfg(5201, 1);
        c.host = "--help".into();
        let (sink, _) = collector();
        assert!(matches!(
            IperfRunner::new().start(c, k, sink).await,
            Err(AppError::Validation(_))
        ));
    }
}
