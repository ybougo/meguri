//! 返事が遅いときに、同じ問い合わせをもう 1 つ始めて、先に返ったほうを使う。

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// `run` を別のスレッドで動かして結果を待つ。始めてから `after` のそれぞれの時間がたっても返らなければ、もう 1 つ始める。
///
/// 何度動かしても同じ、読み取りだけの処理に使う。`accept` を満たす結果が 1 つ返れば、残りには引数の印を立てて止めさせる。
/// 満たさない結果とエラーは、ほかに動いているものがあればそちらを待つ（途中で詰まったものの失敗を、結果にしないように）。
/// どれも満たさなければ、エラーより結果を優先して返す。
/// 結果と、始めた数を返す
pub fn hedge<T, E>(
    after: &[Duration],
    run: impl Fn(&AtomicBool) -> Result<T, E> + Send + Sync + 'static,
    accept: impl Fn(&T) -> bool,
) -> (Result<T, E>, usize)
where
    T: Send + 'static,
    E: Send + 'static,
{
    let run = Arc::new(run);
    let cancel = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel();
    let start = || {
        let (run, cancel, tx) = (run.clone(), cancel.clone(), tx.clone());
        std::thread::spawn(move || {
            let _ = tx.send(run(&cancel));
        });
    };
    let began = Instant::now();
    start();
    let mut started = 1;
    let mut returned = 0;
    let mut rejected = None;
    loop {
        let received = match after.get(started - 1) {
            Some(delay) => rx.recv_timeout(delay.saturating_sub(began.elapsed())),
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        let Ok(result) = received else {
            start();
            started += 1;
            continue;
        };
        returned += 1;
        if result.as_ref().is_ok_and(&accept) {
            cancel.store(true, Ordering::Relaxed);
            return (result, started);
        }
        let kept = match rejected.take() {
            Some(Ok(kept)) => Ok(kept),
            _ => result,
        };
        if returned == started {
            return (kept, started);
        }
        rejected = Some(kept);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const SOON: Duration = Duration::from_millis(30);

    /// `n` 回目に始めたものが `run(n)` を返す。止める印が立つまで返らないものは `stuck` を使う
    fn numbered<T: Send + 'static>(
        run: impl Fn(usize, &AtomicBool) -> Result<T, &'static str> + Send + Sync + 'static,
    ) -> impl Fn(&AtomicBool) -> Result<T, &'static str> + Send + Sync + 'static {
        let n = AtomicUsize::new(0);
        move |cancel| run(n.fetch_add(1, Ordering::SeqCst), cancel)
    }

    fn stuck(cancel: &AtomicBool) {
        while !cancel.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn すぐに返れば_1_つだけ動かし_失敗もそのまま返す() {
        let long = [Duration::from_secs(60)];
        assert_eq!(hedge(&long, numbered(|n, _| Ok(n)), |_| true), (Ok(0), 1));
        assert_eq!(hedge(&long, numbered(|n, _| Ok(n)), |_| false), (Ok(0), 1));
        assert_eq!(hedge(&long, numbered(|_, _| Err::<(), _>("x")), |_| true), (Err("x"), 1));
    }

    #[test]
    fn 詰まったら始め直し_先に返ったほうを使って_残りを止める() {
        let (stopped, wait) = mpsc::channel();
        let run = numbered(move |n, cancel| {
            if n < 2 {
                stuck(cancel);
                stopped.send(n).unwrap();
            }
            Ok(n)
        });
        assert_eq!(hedge(&[SOON, SOON * 2], run, |_| true), (Ok(2), 3));
        let mut ended = [0; 2].map(|_| wait.recv_timeout(Duration::from_secs(10)).unwrap());
        ended.sort();
        assert_eq!(ended, [0, 1]);
    }

    #[test]
    fn 始め直した後の失敗は_残りの結果を待ってから決める() {
        let slow_ok = |n: usize, _: &AtomicBool| {
            if n == 1 {
                return Err("x");
            }
            std::thread::sleep(SOON * 5);
            Ok(n)
        };
        assert_eq!(hedge(&[SOON], numbered(slow_ok), |_| true), (Ok(0), 2));
        let both_fail = |n: usize, _: &AtomicBool| {
            std::thread::sleep(SOON * 3);
            if n == 0 { Err::<(), _>("a") } else { Err("b") }
        };
        let (result, started) = hedge(&[SOON], numbered(both_fail), |_| true);
        assert!(result.is_err());
        assert_eq!(started, 2);
        // 満たさない結果の後に、詰まっていたほうがエラーで終わっても、結果を返す
        let late_error = |n: usize, _: &AtomicBool| {
            if n == 1 {
                return Ok(n);
            }
            std::thread::sleep(SOON * 5);
            Err("時間切れ")
        };
        assert_eq!(hedge(&[SOON], numbered(late_error), |_| false), (Ok(1), 2));
    }
}
