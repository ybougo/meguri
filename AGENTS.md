# AGENTS.md

AI コーディングエージェント（Claude Code / Codex / Copilot CLI）向けの、このリポジトリの作業ガイド。

## 概要

Meguri（巡り）は、複数のワークグループ（リポジトリ・ブランチ・worktree）を巡りながら開発する Windows 向けデスクトップアプリ。コーディングエージェントを動かして開発する ADE（Agentic Development Environment、エージェント型開発環境）の一種。リポジトリをタブ、ブランチや worktree を左の一覧に並べ、選んだ場所のターミナル（中は WSL のシェル）で Claude Code / Codex CLI / Copilot CLI を呼んで作業する。ブランチごとに上流との差・直前のコミットを出し、pull・reset・切り替えができる。ターミナルの中で動かす CLI はアプリが関知しない。旧名は Mimamori

- **仕様は `docs/SPEC.md` が正。** 決定事項が変わったら同じ変更の中で SPEC も更新する。未決事項は SPEC の「未決事項」の節にある
- 技術スタック: Tauri 2 + Svelte 5 + TypeScript + Vite、Rust edition 2024 の Cargo workspace

## ディレクトリ構成と依存の向き

依存の順番は `architecture.config.js` に 1 か所で書いてある（下の層から順。後ろのものは前のものだけを使う。循環も作らない）。eslint が層の間の import を止め、`tests/architecture.test.ts` が層の中の順番・循環・一覧に入っていないファイルと Rust のモジュールを調べる。ファイルやディレクトリを足したら、この一覧のどこかに入れる

| 場所（下の層から）            | 中身                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `crates/meguri-core/`         | OS に依存しない処理。error → hedge → record → wsl → path → apps → chief → git → files → settings の順    |
| `crates/meguri-core/scripts/` | WSL の bash で動かすスクリプト（Rust が `include_str!` で取り込む）。出力の形は `record.rs` の表で決める |
| `src-tauri/src/system/`       | `wsl.exe` の実行、ログ、ウィンドウなど OS を扱う部品。commands を使わない                                |
| `src-tauri/src/commands/`     | 画面から呼ぶコマンド。処理はなるべく `meguri-core` に置く。commands どうしは使い合わない                 |
| `src/lib/ipc/bindings/`       | Rust の型から作った TypeScript の型。手で書き換えない（`npm run gen:bindings`）                          |
| `src/lib/i18n/`               | 表示言語                                                                                                 |
| `src/lib/domain/`             | 純粋な処理                                                                                               |
| `src/lib/ipc/`                | バックエンドとの境界。Tauri の API はここからだけ使う                                                    |
| `src/lib/editor/`             | CodeMirror の設定                                                                                        |
| `src/lib/state/`              | 画面の状態。`repos.svelte.ts` の中身は `workspace/` の層（base → … → persistence）を継ぐ                 |
| `src/lib/app/`                | 組み立て。state が使うインターフェース（`WorkspaceBackend` など）に ipc をつなぐ                         |
| `src/lib/components/<機能>/`  | 画面の部品（common → document → terminal → sidebar → layout）                                            |
| `src/App.svelte`              | 画面の全体（部品を並べ、キー操作・メニューを受ける）                                                     |
| `tests/`                      | 画面の処理のテスト（vitest。`src/lib` と同じ分け方で置く）                                               |

- `src` の中の import は `$lib/...` で書く（親ディレクトリへの相対パスは eslint が止める）
- 1 つのファイル・クラスには 1 つの役割を持たせる。大きくなったら役割ごとに分け、依存の一覧に順番どおり入れる
- state は ipc を直接呼ばない（型としてだけ使える。`architecture.config.js` の `typeOnly`）。使う操作をインターフェース（`WorkspaceBackend`・`SettingsBackend`・`PresetCommandFinder`）で受け取り、本物は `src/lib/app/backends.ts` でつなぐ（テストでは差し替える）
- 補助の関数は、`Repos` 全体ではなく使うところだけを型で受け取る（`Pick<Repos, ...>`）
- バックエンドのコマンドを足したら、`src/lib/ipc/commands.ts` の `Commands` と `COMMAND_NAMES` にも足す（`generate_handler!` と同じかをテストで確かめる）
- 画面に渡す Rust の型を変えたら `npm run gen:bindings` で型を作り直す（`npm run lint` が食い違いを見つける）
- スクリプトは「集めて出す」と「確かめてすぐ動かす」だけにし、判断や整形は Rust の読む側で行う。確かめてから動かすまでは 1 つのスクリプトの中で続ける（間にエージェントが書き換える隙を作らないため）
- エラーは `meguri_core::error::AppError`（種類と文）で返し、画面は `isAppError(e, "not_found")` のように種類で見分ける。文の中身で判定しない
- 壊す操作（reset・破棄など）は、確認したときの状態を一緒に渡し、バックエンドで今の状態と照らし合わせてから動かす（違えば `stale`）

## 進め方

- 頼まれたことだけをする。ほかに直したほうがよい所を見つけたら、手を付けずに最後に挙げる
- ほかの AI の指摘や報告は、そのまま信じて従わず、コードと仕様で確かめてから自分で判断する

## 検査とテスト

- `npm run lint`: 整形・eslint・型検査・依存の向き・shellcheck・clippy・生成した型の食い違いをまとめて調べる（警告も止める）
- `npm test`: `meguri-core` のテスト（実際の git を使うものを含む）と vitest
- src-tauri は Linux ではビルドできない（WebKitGTK がない）。`scripts/check-windows.sh` で Windows 向けに clippy する（`npm run lint` に含まれる。初回は道具をダウンロードする）。exe は `scripts/build-windows.sh` で作る
- GitHub Actions（`.github/workflows/ci.yml`）は、main への push と pull request で、上の 2 つを動かす（exe は作らない）

検証の量:

- 作業中は、変えた所のテストだけを 1 回動かす（例: `npx vitest run tests/domain/agentStatus.test.ts`、`cargo test -p meguri-core <名前>`）。`npm run lint` と `npm test` の全体は、最後に 1 回だけ動かす
- 通ったテストの動かし直し、ベンチマーク、変更前との比較は、頼まれたときだけ行う。失敗を直した後や、コードがさらに変わった後の動かし直しはしてよい
- 再現しにくいバグと、壊す操作（reset・破棄など）や設定の保存形式のような危ない変更は、必要なだけ確かめる

## 環境

- 開発は WSL2（Linux）で行い、アプリ本体は Windows 用の exe にクロスビルドする。常駐デーモンは持たず、アプリが `wsl.exe` を直接起動する
- Node.js は nvm 配下の v24、Rust は 1.90 以上
- この環境では `bash -lc` だと `~/.local/bin` と nvm が PATH に入らない。CLI を起動するときは `bash -lic` を使う
- Claude Code・Codex CLI・Copilot CLI の引数やフックのイベントは版で変わるため、推測で書かず `--help` / `copilot help hooks` / `codex features list` で確かめる

## 守ること

- **グローバル設定を勝手に書き換えない。** `~/.claude/`、`~/.codex/hooks.json`、`~/.copilot/hooks/` などは、利用者がほかの作業で動かしているすべての CLI セッションに効く。変更するときは事前に利用者に確認し、元に戻す手順も示す
- アプリは TCP で待ち受けない。ログにターミナルの内容を書かない
- 動作確認で他のリポジトリやその worktree を使うときは、読み取りだけにする。worktree の作成・削除、コミット、チェックアウト、fetch はしない。自動 fetch の確認は使い捨てのリポジトリで行う

## 規約

- ドキュメント、コメント、UI の文言は日本語で書く。ただし git の用語（branch、worktree、remote、pull、stash、pop、conflict、untracked、index など）は、UI の文言でも説明でも訳さずに英語のままにする。訳すと読みにくいため。文の中と行に付ける印（main・merged・gone など）は小文字、単独の見出し・タブ（左の一覧のモードなど）は先頭を大文字にする（Branch・Worktree）
- コードのコメントには仕様（何をするか・なぜそうするか）だけを書く。誰の希望か・いつ決めたかといった経緯は書かない。`docs/SPEC.md` にも経緯や日付は書かず、仕様となぜそうするかの理由だけを書く（以前の問題が理由なら、その問題は書いてよい）。コメントは、それだけで読める文にする。「先頭に〜が付いている」「上の〜」「〜に変えた」のような、前後のコードの並びや変更の前後を知らないと分からない書き方をせず、その行が何を守るか・なぜ要るかを書く。`docs/` はリポジトリに入らないので、コードとこのファイルには SPEC の節の番号を挙げた参照も書かない
- 画面の文字は既定では選べない。選べるようにするのは、入力欄・エディタと差分、写して調べることがある確認の本文と一覧とエラーの文だけで、`src/app.css` の `user-select: text` の一覧に要素を名指しで足す（`dialog p` のような広い指定にしない）
- コミットメッセージは日本語の短い文（例: 「PTY の起動と入出力の中継を追加」）
- コミットとプッシュは利用者に頼まれたときだけ行う

## 依存を変えるとき

依存（Cargo・npm）を足す・版を上げる・feature を変える・外すときは、同じ変更の中で `THIRD_PARTY_NOTICES.txt` も直す（exe と一緒に配るため）。

1. 対象は exe に入るものだけ。Rust は `cargo tree -p meguri --target x86_64-pc-windows-msvc -e normal`、画面は `npm ls --omit=dev --all` に出るもの
2. 「Windows x86_64 向けの依存ライブラリ」の一覧に `Cargo <名前> <版> — <ライセンス>`（画面のものは `npm …`）を名前の順で足し、使わなくなったものは消す
3. ライセンス本文は、crate・パッケージに入っているファイル（LICENSE・COPYING・UNLICENSE・NOTICE など）をそのまま載せる。同じ本文のまとまりがあればその見出しに名前を足し、なければまとまりを末尾に足す
4. 1 の一覧に出る名前と版がすべて載っているかを照らし合わせる
