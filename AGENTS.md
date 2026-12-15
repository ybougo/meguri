# AGENTS.md

AI コーディングエージェント（Claude Code / Codex / Copilot CLI）向けの、このリポジトリの作業ガイド。

## 概要

Meguri（巡り）は、複数のワークグループ（リポジトリ・ブランチ・worktree）を巡りながら開発する Windows 向けデスクトップアプリ。コーディングエージェントを動かして開発する ADE（Agentic Development Environment、エージェント型開発環境）の一種。リポジトリをタブ、ブランチや worktree を左の一覧に並べ、選んだ場所のターミナル（中は WSL のシェル）で Claude Code / Codex CLI / Copilot CLI を呼んで作業する。ブランチごとに上流との差・直前のコミットを出し、pull・reset・切り替えができる。ターミナルの中で動かす CLI はアプリが関知しない。旧名は Mimamori

- **仕様は `docs/SPEC.md` が正。** 決定事項が変わったら同じ変更の中で SPEC も更新する。未決事項は SPEC の「未決事項」の節にある
- 技術スタック: Tauri 2 + Svelte 5 + TypeScript + Vite、Rust edition 2024 の Cargo workspace、`rustfmt.toml`、`npm run lint` の中身、WSL からのクロスビルド `scripts/build-windows.sh`

## 環境

- 開発は WSL2（Linux）で行う。アプリ本体は Windows 用 exe にクロスビルドする（`scripts/build-windows.sh`）。常駐デーモンは持たず、アプリが `wsl.exe` を直接起動する
- Node.js は nvm 配下の v24、Rust は 1.90 以上
- この環境では `bash -lc` だと `~/.local/bin` と nvm が PATH に入らない。CLI を起動するときは `bash -lic` を使う
- 動作を確認した CLI の版: Claude Code 2.1.345（`~/.local/bin/claude`）、codex-cli 0.177.1（`~/.local/bin/codex`）、Copilot CLI 1.0.116（nvm 配下の `copilot`）。CLI の引数やフックのイベントは版で変わるため、推測で書かず `--help` / `copilot help hooks` / `codex features list` で確かめる

## 守ること

- **グローバル設定を勝手に書き換えない。** `~/.claude/`、`~/.codex/hooks.json`、`~/.copilot/hooks/` などは、利用者がほかの作業で動かしているすべての CLI セッションに効く。変更するときは事前に利用者に確認し、元に戻す手順も示す
- アプリは TCP で待ち受けない。ログにターミナルの内容を書かない
- 動作確認で他のリポジトリやその worktree を使うときは、読み取りだけにする。worktree の作成・削除、コミット、チェックアウト、fetch はしない。自動 fetch の確認は使い捨てのリポジトリで行う

## 規約

- ドキュメント、コメント、UI の文言は日本語で書く。ただし git の用語（branch、worktree、remote、pull、stash、pop、conflict、untracked、index など）は、UI の文言でも説明でも訳さずに英語のままにする。訳すと読みにくいため
- コードのコメントには仕様（何をするか・なぜそうするか）だけを書く。誰の希望か・いつ決めたかといった経緯は書かない。`docs/SPEC.md` にも経緯や日付は書かず、仕様となぜそうするかの理由だけを書く（以前の問題が理由なら、その問題は書いてよい）。`docs/` はリポジトリに入らないので、コードとこのファイルには SPEC の節の番号を挙げた参照も書かない
- コミットメッセージは日本語の短い文（例: 「PTY の起動と入出力の中継を追加」）
- コミットとプッシュは利用者に頼まれたときだけ行う
