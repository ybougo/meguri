# AGENTS.md

AI コーディングエージェント（Claude Code / Codex / Copilot CLI）向けの、このリポジトリの作業ガイド。

## 概要

Meguri（巡り）は、複数のワークグループ（リポジトリ・ブランチ・worktree）を巡りながら開発する Windows 向けデスクトップアプリ。コーディングエージェントを動かして開発する ADE（Agentic Development Environment、エージェント型開発環境）の一種。リポジトリをタブ、ブランチや worktree を左の一覧に並べ、選んだ場所のターミナル（中は WSL のシェル）で Claude Code / Codex CLI / Copilot CLI を呼んで作業する。ブランチごとに上流との差・直前のコミットを出し、pull・reset・切り替えができる。ターミナルの中で動かす CLI はアプリが関知しない。旧名は Mimamori

- **仕様は `docs/SPEC.md` が正。** 決定事項が変わったら同じ変更の中で SPEC も更新する。未決事項は SPEC の「未決事項」の節にある
- 技術スタック: Tauri 2 + Svelte 5 + TypeScript + Vite、Rust edition 2024 の Cargo workspace、`rustfmt.toml`、`npm run lint` の中身、WSL からのクロスビルド `scripts/build-windows.sh`

## ディレクトリ構成と依存の向き

依存の順番は `architecture.config.js` に 1 か所で書いてある（下の層から順。後ろのものは前のものだけを使う。循環も作らない）。eslint が層の間の import を止め、`tests/architecture.test.ts` が層の中の順番・循環・一覧に入っていないファイルと Rust のモジュールを調べる。ファイルやディレクトリを足したら、この一覧のどこかに入れる

| 場所（下の層から）           | 中身                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `crates/meguri-core/`        | OS に依存しない処理。error → wsl → path → apps → git → files → settings の順             |
| `src-tauri/src/system/`      | `wsl.exe` の実行、ログ、ウィンドウなど OS を扱う部品。commands を使わない                |
| `src-tauri/src/commands/`    | 画面から呼ぶコマンド。処理はなるべく `meguri-core` に置く。commands どうしは使い合わない |
| `src/lib/ipc/bindings/`      | Rust の型から作った TypeScript の型。手で書き換えない（`npm run gen:bindings`）          |
| `src/lib/i18n/`              | 表示言語                                                                                 |
| `src/lib/domain/`            | 純粋な処理                                                                               |
| `src/lib/ipc/`               | バックエンドとの境界。Tauri の API はここからだけ使う                                    |
| `src/lib/editor/`            | CodeMirror の設定                                                                        |
| `src/lib/state/`             | 画面の状態。`repos.svelte.ts` の中身は `workspace/` の層（base → … → persistence）を継ぐ |
| `src/lib/app/`               | 組み立て。state が使うインターフェース（`WorkspaceBackend` など）に ipc をつなぐ         |
| `src/lib/components/<機能>/` | 画面の部品（common → document → terminal → sidebar → layout）                            |
| `src/App.svelte`             | 画面の全体（部品を並べ、キー操作・メニューを受ける）                                     |
| `tests/`                     | 画面の処理のテスト（vitest。`src/lib` と同じ分け方で置く）                               |

- `src` の中の import は `$lib/...` で書く（親ディレクトリへの相対パスは eslint が止める）
- 1 つのファイル・クラスには 1 つの役割を持たせる。大きくなったら役割ごとに分け、依存の一覧に順番どおり入れる
- state は ipc を直接呼ばない（型としてだけ使える。`architecture.config.js` の `typeOnly`）。使う操作をインターフェース（`WorkspaceBackend`・`SettingsBackend`・`PresetCommandFinder`）で受け取り、本物は `src/lib/app/backends.ts` でつなぐ（テストでは差し替える）
- 補助の関数は、`Repos` 全体ではなく使うところだけを型で受け取る（`Pick<Repos, ...>`）
- バックエンドのコマンドを足したら、`src/lib/ipc/commands.ts` の `Commands` と `COMMAND_NAMES` にも足す（`generate_handler!` と同じかをテストで確かめる）
- 画面に渡す Rust の型を変えたら `npm run gen:bindings` で型を作り直す（`npm run lint` が食い違いを見つける）
- エラーは `meguri_core::error::AppError`（種類と文）で返し、画面は `isAppError(e, "not_found")` のように種類で見分ける。文の中身で判定しない
- 壊す操作（reset・破棄など）は、確認したときの状態を一緒に渡し、バックエンドで今の状態と照らし合わせてから動かす（違えば `stale`）

## 検査とテスト

- `npm run lint`: prettier・eslint（型を使う規則と層の制限。警告も止める）・svelte-check・テストの型検査・依存の向き（`tests/architecture.test.ts`）・cargo fmt・clippy（`meguri-core`、src-tauri は `scripts/check-windows.sh` で Windows 向けに）・生成した型の食い違い
- `npm test`: `meguri-core` のテスト（実際の git を使うものを含む）と vitest
- src-tauri は Linux ではビルドできない（WebKitGTK がない）。Windows でしか動かないコードもあるので、`scripts/check-windows.sh` で Windows 向けに clippy する（初回は道具をダウンロードする）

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

- ドキュメント、コメント、UI の文言は日本語で書く。ただし git の用語（branch、worktree、remote、pull、stash、pop、conflict、untracked、index など）は、UI の文言でも説明でも訳さずに英語のままにする。訳すと読みにくいため。文の中と行に付ける印（main・merged・gone など）は小文字、単独の見出し・タブ（左の一覧のモードなど）は先頭を大文字にする（Branch・Worktree）
- コードのコメントには仕様（何をするか・なぜそうするか）だけを書く。誰の希望か・いつ決めたかといった経緯は書かない。`docs/SPEC.md` にも経緯や日付は書かず、仕様となぜそうするかの理由だけを書く（以前の問題が理由なら、その問題は書いてよい）。`docs/` はリポジトリに入らないので、コードとこのファイルには SPEC の節の番号を挙げた参照も書かない
- 画面の文字は既定では選べない（`src/app.css` の `#app` で `user-select: none`。ボタンや一覧を押したり Ctrl+A を押したりしたときに、あちこちが選ばれて青くならないように）。選べるようにするのは、入力欄・エディタと差分、写して調べることがある確認の本文と一覧（破棄するファイルなど）とエラーの文だけで、`src/app.css` の `user-select: text` の一覧に要素を名指しで足す。ダイアログの説明・キーの案内・見出しは選べないままにする（`dialog p` のような広い指定で選べるようにしない）。モーダルのダイアログ（`showModal`）は `#app` の指定を引き継がないので、`#app dialog` にも `user-select: none` を付けてある
- コミットメッセージは日本語の短い文（例: 「PTY の起動と入出力の中継を追加」）
- コミットとプッシュは利用者に頼まれたときだけ行う
