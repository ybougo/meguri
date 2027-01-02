//! アプリのプロセスが動き始めた時刻（起動にかかった時間を測る）。

use std::sync::OnceLock;
use std::time::{Duration, Instant};

static STARTED: OnceLock<Instant> = OnceLock::new();

/// 動き始めたことを覚える。いちばん初めに 1 回呼ぶ
pub fn begin() {
    let _ = STARTED.set(Instant::now());
}

/// 動き始めてからの時間
pub fn elapsed() -> Duration {
    STARTED.get().map(Instant::elapsed).unwrap_or_default()
}
