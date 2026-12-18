# Meguri

[English](README.md)

複数のリポジトリ・ブランチ・worktree を巡りながら開発するための Windows 向けデスクトップアプリです。それぞれの場所でコーディングエージェントを動かして開発する、ADE（Agentic Development Environment、エージェント型開発環境）と呼ばれる種類のアプリです。

リポジトリをタブに、ブランチや worktree を左の一覧に並べ、選んだ場所のターミナル（中は WSL のシェル）で作業します。Claude Code・Codex CLI・Copilot CLI などのコーディングエージェントを worktree ごとに動かしておき、行き来しながら様子を見る使い方を想定しています。ターミナルの中で何を動かすかには関知しません。

名前は「巡り」から。

<img width="1920" height="1080" alt="image" src="https://github.com/user-attachments/assets/7cba1bff-96a3-420b-b83c-bf907623550d" />

## できること

- **リポジトリのタブ**: WSL 上のフォルダ（`\\wsl.localhost\...`）を開く。worktree のフォルダを開いても、同じリポジトリのタブにまとまる
- **ワークスペース**: 開いているリポジトリと区画の並びの組を、仕事ごとに分けて切り替える（上段の右、明るさの切り替えの左）。切り替えても裏のワークスペースのターミナルは動き続け、中身は自動で保存される。名前を付けなければリポジトリの名前を出す
- **左の一覧**: branch モードと worktree モードを切り替える
  - ブランチごとに、上流との差（↑ ahead / ↓ behind）、直前のコミット、未コミットの変更の数を表示
  - 手元にないリモートのブランチも一覧に出し、ダブルクリックで追跡ブランチを作って切り替える
  - ブランチ名で絞り込み、Enter で切り替え（GitHub からコピーしたブランチ名を貼り付ける使い方を想定）
  - 右端の境目をドラッグして幅を変えられる。幅は次の起動に引き継ぐ
- **ターミナル**: worktree ごとに複数持てる。別の worktree に切り替えても裏で動き続ける。見ていない間に出力があったタブには印が付く
- **起動プリセット**: ターミナルの `+` を押して、シェル・Claude Code・Codex CLI・GitHub Copilot CLI を開く。標準の CLI は選んだ worktree の WSL のシェルで見つかったものを選べる。リポジトリごとに `npm run dev` などのコマンドも登録できる
- **画面の分割**: VS Code のエディタのように、右側を何個でも縦横に分けて、複数のリポジトリ・worktree を同時に出せる。ターミナルのタブ、リポジトリのタブ、左の一覧の項目を区画の端にドラッグして分割、真ん中に落とすとその区画に出す。境目はドラッグで大きさを変えられ、並びは次の起動に引き継ぐ
- **ファイルと差分**: Claude が触ったファイルを区画のタブで開いて確かめ、そのまま直して Ctrl+S で保存できる（エージェントが書き換えたら自動で読み直し、ぶつかったら上書きせずに知らせる）。開き方は、ファイル名で絞り込んで開く（Ctrl+P。区画の見出しの 🔍 でも）、左の一覧のファイルの木（Ctrl+Shift+E）、変更の一覧（Ctrl+Shift+G）から HEAD との差分を開く（左右に並べる・1 列。ファイルごとに変更を破棄できる）。一覧のクリックは仮のタブ、ダブルクリックで確定（VS Code と同じ）。Ruby・erb・YAML・AsciiDoc・Markdown などを色分けする
- **全文検索**: 左の一覧の「検索」（Ctrl+Shift+F）で、worktree の中を `git grep` で探す（untracked も含める。git でないフォルダも探せる）。大文字と小文字の区別・単語単位・正規表現を切り替えられ、開いているリポジトリすべてを横断して探すこともできる。結果を押すとその行を開く
- **ターミナルの出力の検索**: ターミナルで Ctrl+F を押すと、スクロールバックを含めた出力を探せる（Enter で次、Shift+Enter で前、Esc で閉じる）
- **エージェントの状態の印**: ターミナルの中の CLI が [OSC 7501](https://www.superlogical.com/rex/docs/build/program-status) で知らせる状態を、タブと左の一覧に出す（承認待ち・エラー・完了・作業中）。Claude Code と Codex CLI が対応している。対応していない CLI では「新しい出力」の印だけになる
- **対応待ちへの移動**: ステータスバーの「対応待ち」から、開いている全リポジトリ（裏のワークスペースも含む）の承認待ち・入力待ちターミナルを選べる
- **worktree の作成を AI に頼む**: 左の一覧の見出しの `+` か branch の右クリックで、branch 名と作る場所（既定はリポジトリの隣）を決めると、Claude Code・Codex CLI・Copilot CLI が worktree を作り、依存のインストールや DB・ポートの分け方まで整える。リポジトリの作成スクリプトや AGENTS.md などの手順があれば、それに従うよう頼む
- **git の操作**（右クリックメニュー・ダブルクリック）
  - 定期的な `git fetch`（既定 5 分）と手動の fetch
  - `pull`（早送りのみ）、上流への `reset`（実行前に消えるものを確認）、ブランチの切り替え
  - ブランチ名・コミットのハッシュ・件名・パスのコピー
  - GitKraken（WSL 側に入っている場合）で開く
- コミット・push・マージなどはターミナルで行います。アプリからは上の操作しかしません

## 表示言語

既定の表示言語は英語です。上段右端のメニューで「日本語」と「English」を切り替えられます。選んだ言語は次回起動時にも使われます。

## キー操作

| キー                      | 動作                                                               |
| ------------------------- | ------------------------------------------------------------------ |
| Ctrl+Shift+O              | フォルダを開く                                                     |
| Ctrl+Shift+B              | 左の一覧を隠す・出す                                               |
| Ctrl+Shift+E / G          | 左の一覧をファイル / 変更にする                                    |
| Ctrl+Shift+F              | 全文検索                                                           |
| Ctrl+Shift+↑ / ↓          | worktree を切り替え                                                |
| Ctrl+Shift+D              | 右に分割                                                           |
| Ctrl+Shift+Z              | 区画を最大化する・元に戻す                                         |
| Ctrl+Shift+=              | 区画の大きさをそろえる                                             |
| Ctrl+Shift+← / →          | 区画のフォーカスを移す                                             |
| Ctrl+Shift+T              | ターミナルを追加                                                   |
| Ctrl+Shift+W              | 表に出しているタブを閉じる                                         |
| Ctrl+Tab / Ctrl+Shift+Tab | ターミナルを切り替え                                               |
| Ctrl+Shift+M              | 次の対応待ちターミナルに移る                                       |
| Ctrl+Shift+L              | ターミナルを指定して移る（名前で絞り込み、状態・最後の出力を表示） |
| F7 / Shift+F7             | 変更の一覧の次・前のファイルの差分を開く                           |
| Ctrl+F                    | ターミナルの出力を検索                                             |
| Ctrl+P                    | ファイルを指定して開く                                             |
| Ctrl+S                    | ファイルを保存                                                     |
| Ctrl+C                    | 選択があればコピー、なければ ^C                                    |
| Ctrl+V / Ctrl+Shift+V     | 貼り付け                                                           |

## 動作環境

- Windows 10 / 11（WebView2）
- WSL2 と、その中の git・bash

git とシェルはすべて WSL 側で動きます。アプリは `wsl.exe` を子プロセスとして起動するだけで、常駐するプロセスは持ちません。

## ビルド

配布しているバイナリはまだありません。WSL2（Linux）から Windows 用の exe をクロスビルドします。生成される exe はコード署名されていません。Windows 11 の Smart App Control は、評価できない未署名の exe の実行をブロックする場合があります。 [Microsoft の Smart App Control の説明](https://learn.microsoft.com/ja-jp/windows/apps/develop/smart-app-control/overview)

必要なもの: Node.js 24、Rust 1.90 以上（rustup）、`apt-get download` が使える Debian / Ubuntu 系の環境

```sh
npm ci
scripts/build-windows.sh                  # target/x86_64-pc-windows-msvc/release/meguri.exe
scripts/build-windows.sh --copy /mnt/c/Users/<you>/Apps/meguri   # ビルド後に Windows 側へコピー
```

sudo は不要です。初回は Microsoft CRT と Windows SDK を [xwin](https://github.com/Jake-Shadle/xwin) でダウンロードします（Microsoft のライセンスに同意したものとみなされます）。ツール類は `~/.cache/meguri-xbuild`（`MEGURI_XBUILD_DIR` で変更可）に置きます。

## 開発

```sh
npm run lint     # prettier・eslint・svelte-check・テストの型検査・cargo fmt・clippy（src-tauri は Windows 向け）・生成した型の確認
npm test         # meguri-core のテスト（Linux で動く）と画面の処理のテスト（vitest）
npm run format
```

| ディレクトリ              | 中身                                                              |
| ------------------------- | ----------------------------------------------------------------- |
| `crates/meguri-core/`     | OS に依存しない処理（git・ファイル・設定・エラー）                |
| `src-tauri/src/commands/` | 画面から呼ぶコマンド                                              |
| `src-tauri/src/system/`   | `wsl.exe` の実行、ログ、ウィンドウ                                |
| `src/lib/ipc/`            | バックエンドとの境界（Rust の型から作った TypeScript の型を含む） |
| `src/lib/domain/`         | 純粋な処理                                                        |
| `src/lib/state/`          | 画面の状態                                                        |
| `src/lib/app/`            | 組み立て（画面の状態に、バックエンドの呼び出しをつなぐ）          |
| `src/lib/components/`     | 画面の部品（機能ごと）                                            |
| `tests/`                  | 画面の処理のテスト（vitest）                                      |

## データの保存先と通信

- 設定: `%APPDATA%\dev.meguri.app\settings.json`（開いているリポジトリ、fetch の間隔など）
- ログ: `%LOCALAPPDATA%\dev.meguri.app\logs\meguri.log`（1 MB で切り替え）。ターミナルとクリップボードの内容は書きません
- アプリ自身が行う通信は、各リポジトリの remote への `git fetch` / `git pull` だけです。TCP で待ち受けることもありません。ターミナルの中で動かす CLI の通信は、それぞれの CLI の仕様に従います

## ライセンス

Meguri は [MIT ライセンス](LICENSE)です。Windows 向けのビルドには[第三者ライセンス表示](THIRD_PARTY_NOTICES.txt)が付きます。exe を配布するときは、両方のライセンス文書を添えてください。
