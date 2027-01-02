//! 起動にかかった時間をログに残す（遅くなったときに、どの段階が遅いか分かるように）。

use crate::system::{log, startup};
use serde::Deserialize;

/// 段階が終わった時刻（画面のページを読み込み始めてからのミリ秒）。終わっていなければ None。
/// ログにリポジトリの名前やパスが入らないよう、数だけを受け取る
#[derive(Deserialize)]
pub struct StartupTimes {
    /// 画面の部品を作った
    mounted: Option<u32>,
    /// 設定を読み込んで反映した
    settings: Option<u32>,
    /// 既定のディストリビューションとホームが分かった
    defaults: Option<u32>,
    /// 区画を出した
    shown: Option<u32>,
    /// 開いているすべてのリポジトリの状態を取り終えた
    statuses: Option<u32>,
}

/// now は、呼んだときの同じ時計の値（プロセスが動き始めてからページを読み込み始めるまでの時間を求める）
#[tauri::command]
pub fn log_startup(app: tauri::AppHandle, times: StartupTimes, now: u32) {
    let page = startup::elapsed().as_millis().saturating_sub(u128::from(now));
    log::write(&app, &line(page, &times));
}

/// ログの 1 行。どの時刻も、プロセスが動き始めてからのミリ秒にそろえる
fn line(page: u128, times: &StartupTimes) -> String {
    let steps = [
        ("画面の部品", times.mounted),
        ("設定", times.settings),
        ("既定のディストリビューション", times.defaults),
        ("最初の画面", times.shown),
        ("すべての状態", times.statuses),
    ];
    let steps = steps.map(|(name, at)| match at {
        Some(at) => format!("{name} {} ms", page + u128::from(at)),
        None => format!("{name} なし"),
    });
    format!("起動: ページ {page} ms、{}", steps.join("、"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 時刻をプロセスが動き始めてからにそろえる() {
        let times = StartupTimes {
            mounted: Some(50),
            settings: Some(60),
            defaults: None,
            shown: Some(200),
            statuses: Some(300),
        };
        assert_eq!(
            line(100, &times),
            "起動: ページ 100 ms、画面の部品 150 ms、設定 160 ms、既定のディストリビューション なし、\
             最初の画面 300 ms、すべての状態 400 ms"
        );
    }
}
