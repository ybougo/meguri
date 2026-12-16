//! OS に依存しない処理。Windows 側のアプリから使い、Linux でテストする。

pub mod apps;
pub mod error;
pub mod files;
pub mod git;
pub mod path;
pub mod settings;
pub mod wsl;
