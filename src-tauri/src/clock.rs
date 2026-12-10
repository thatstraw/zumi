//! Shared timeline clock.
//!
//! Every timestamp Zumi produces (interface samples, iPerf3 intervals, test
//! markers) comes from this clock so that all data streams share one axis.
//! It is monotonic (derived from `Instant`) but expressed as Unix
//! milliseconds anchored once at startup, so charts can show wall-clock time
//! without being affected by NTP steps or manual clock changes mid-session.

use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

struct Anchor {
    instant: Instant,
    unix_ms: f64,
}

static ANCHOR: OnceLock<Anchor> = OnceLock::new();

fn anchor() -> &'static Anchor {
    ANCHOR.get_or_init(|| Anchor {
        instant: Instant::now(),
        unix_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0),
    })
}

/// Timeline milliseconds for a given instant.
pub fn at(instant: Instant) -> f64 {
    let a = anchor();
    let delta = if instant >= a.instant {
        instant.duration_since(a.instant).as_secs_f64()
    } else {
        -(a.instant.duration_since(instant).as_secs_f64())
    };
    a.unix_ms + delta * 1000.0
}

/// Current timeline milliseconds.
pub fn now_ms() -> f64 {
    at(Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monotonic() {
        let a = now_ms();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let b = now_ms();
        assert!(b > a);
        assert!(b - a >= 4.0);
    }
}
