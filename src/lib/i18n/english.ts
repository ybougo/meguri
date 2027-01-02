/** 英語の文言。キーは日本語の表示文と引数の位置。 */
export const english = {
  表示言語: "Display language",
  画面の明るさ: "Appearance",
  "OS に合わせる": "Match the OS",
  ライト: "Light",
  ダーク: "Dark",
  "設定を保存できません: {0}": "Unable to save settings: {0}",
  "前回の画面を開き直せないので、このあいだの変更は保存しません: {0}":
    "Unable to reopen the previous layout, so changes will not be saved for now: {0}",
  "設定を読み込めないので、このあいだの変更は保存しません: {0}":
    "Unable to read the settings, so changes will not be saved for now: {0}",
  "続きを表示（残り {0} 件）": "Show more ({0} left)",
  "CR だけの改行が増えています（{0} か所）。次の行とつながって読まれることがあります":
    "Bare CR line breaks were added ({0}). Programs may read them as one line with the next",
  "改行コード（LF・CRLF）が変わっています": "Line endings (LF/CRLF) changed",
  "UTF-8 として読めないバイトがあり、そこが変わっていても差分に出ないことがあります":
    "Some bytes are not valid UTF-8; changes to them may not show in the diff",
  "http・https 以外のリンクは開かないので、リンク": "Link (only HTTP and HTTPS can open in the browser)",
  ブラウザで開けません: "Unable to open in the browser",
  "「{0}」に保存していない変更があります。閉じますか？": '"{0}" has unsaved changes. Close it?',
  "保存していない変更のあるファイルが {0} 個あります。区画を閉じますか？": "Unsaved files: {0}. Close this pane?",
  シェル: "Shell",
  "リポジトリのプリセットを編集…": "Edit repository presets…",
  "「{0}」のターミナル {1} 個を閉じますか？": 'Close the terminals in "{0}" ({1})?',
  "{0}:{1}（ドラッグでタブを並べ替える・区画に出す）": "{0}:{1} (drag to reorder or show in a pane)",
  閉じる: "Close",
  "ターミナル {0} 個を閉じますか？中で動いているプログラムも止まります。":
    "Close {0} terminals? Programs running in them will stop.",
  "保存していない変更のあるファイルが {0} 個あります。閉じますか？": "Unsaved files: {0}. Close them?",
  その他のターミナルを閉じる: "Close other terminals",
  右側のターミナルを閉じる: "Close terminals to the right",
  ターミナルをすべて閉じる: "Close all terminals",
  その他のファイルを閉じる: "Close other files",
  右側のファイルを閉じる: "Close files to the right",
  ファイルをすべて閉じる: "Close all files",
  "フォルダを開く（Ctrl+Shift+O）": "Open folder (Ctrl+Shift+O)",
  "左の一覧を出す（Ctrl+Shift+B）": "Show sidebar (Ctrl+Shift+B)",
  フォルダを開く: "Open folder",
  リンク: "Link",
  "{0}（ドラッグで区画を分割・移動）": "{0} (drag to split or move)",
  "閉じる（Ctrl+Shift+W）": "Close (Ctrl+Shift+W)",
  "{0} の差分（HEAD ↔ 作業中）": "{0} diff (HEAD ↔ working tree)",
  "（ドラッグで区画を分割・移動）": " (drag to split or move panes)",
  "（仮のタブ。ダブルクリックで確定）": " (preview tab; double-click to pin)",
  差分: "Diff",
  保存していない変更があります: "Unsaved changes",
  起動プリセット: "Launch presets",
  "確認中…": "Checking…",
  確認できません: "Check failed",
  未インストール: "Not installed",
  左の一覧の幅: "Sidebar width",
  "ファイルを開く（Ctrl+P）": "Open file (Ctrl+P)",
  "右に分割（Ctrl+Shift+D）。Alt を押しながらで下に分割": "Split right (Ctrl+Shift+D). Hold Alt to split below.",
  "区画を閉じる（中のターミナルは裏で動き続けます）": "Close pane (terminals keep running in the background)",
  ターミナルを開く: "Open terminal",
  変更: "Changes",
  追加: "Added",
  削除: "Delete",
  名前の変更: "Renamed",
  差分を開く: "Open diff",
  ファイルを開く: "Open file",
  パスをコピー: "Copy path",
  パス: "Path",
  相対パスをコピー: "Copy relative path",
  エクスプローラーで開く: "Open in File Explorer",
  エクスプローラーで表示: "Reveal in File Explorer",
  エクスプローラーで開けません: "Unable to open in File Explorer",
  相対パス: "Relative path",
  "削除…": "Delete…",
  "変更を破棄…": "Discard changes…",
  "pop する stash が変わったので、pop しませんでした": "Not popped because the stash to pop has changed",
  "このブランチの stash はありません": "No stash for this branch",
  読み直す: "Reload",
  "conflict {0} 件": "Conflicts: {0}",
  "頼む AI": "Agent to ask",
  "{0} に頼む（選んだものを覚えておきます）": "Ask {0} (selection is saved)",
  "新しいターミナルで {0} を起動し、conflict しているファイルの解決を頼みます":
    "Start {0} in a new terminal and ask it to resolve the conflicts",
  "AI に解決を頼む": "Ask AI to resolve",
  "読み込み中…": "Loading…",
  変更はありません: "No changes",
  "{0}{1}（{2}{3}）。クリックで差分": "{0}{1} ({2}{3}). Click to view diff.",
  "、git add 済み": ", staged",
  "、": ", ",
  "新規ファイル（HEAD にない）": "New file (absent from HEAD)",
  "削除したファイル（HEAD の内容）": "Deleted file (content from HEAD)",
  "HEAD ↔ 作業中のファイル": "HEAD ↔ working file",
  前の変更: "Previous change",
  送り先のターミナルが閉じています: "The destination terminal has closed",
  "{0} に貼る": "Paste into {0}",
  "{0} に貼る（シェル）": "Paste into {0} (shell)",
  "{0} に貼る（{1}）": "Paste into {0} ({1})",
  "{0} に貼る（{1}・シェル）": "Paste into {0} ({1}, shell)",
  "対象は別の worktree（{0}）です。ファイルのパスは、この worktree からの相対パスです。":
    "This is about another worktree ({0}). File paths are relative to that worktree.",
  "新しく {0} を起動して渡す": "Start {0} with it",
  送り先: "Destination",
  "新しいターミナルでエージェントを起動し、この指示を渡します":
    "Start the agent in a new terminal with this instruction",
  "入力欄に貼ります（Enter は押しません）": "Paste into its input (without pressing Enter)",
  起動して渡す: "Start",
  "{0}（HEAD）": "{0} (HEAD)",
  "{0} の HEAD での {1} 行目（作業中のファイルでは消した・書き換えた行）":
    "{0} at HEAD, line {1} (removed or rewritten in the working tree)",
  "{0} の {1} 行目": "{0}, line {1}",
  "{0} の {1} 行目（まだ保存していない編集を含む。中身は下のとおり）":
    "{0}, line {1} (includes unsaved edits; the content is below)",
  "{0}〜{1}": "{0}-{1}",
  "対象は {0}です。{1}": "About {0}: {1}",
  貼る: "Paste",
  やめる: "Cancel",
  選んだ行についてエージェントに指示する: "Give the agent an instruction about the selected lines",
  "行を選ぶと、その行についてエージェントに指示できます": "Select lines to give the agent an instruction about them",
  エージェントへ: "To agent",
  "HEAD から: -{0} +{1}": "From HEAD: -{0} +{1}",
  元に戻す: "Revert",
  "この変更を HEAD の内容に戻す（保存するまでファイルは変わりません）":
    "Revert this change to HEAD (the file changes when you save)",
  "閉じる（Esc）": "Close (Esc)",
  次の変更: "Next change",
  左右: "Side by side",
  "1 列": "Unified",
  "ファイルを開く（編集できます）": "Open file for editing",
  開く: "Open",
  "変更を破棄して HEAD の内容に戻す（元に戻せません）": "Discard changes and restore HEAD. This cannot be undone.",
  ファイルと差分の表示を読み込めません: "Could not load the file and diff views",
  "conflict しているファイルは破棄できません": "Files with conflicts cannot be discarded.",
  破棄: "Discard",
  "（空）": "(Empty)",
  "読み直しました {0}": "Reloaded {0}",
  "保存しました {0}": "Saved {0}",
  "ファイルが見つかりません（消えたか、名前が変わりました）": "File unavailable. It may have been deleted or renamed.",
  "保存していない変更があります（Ctrl+S で保存）": "Unsaved changes (Ctrl+S to save)",
  "UTF-8 として読めない部分があるので編集できません": "This file contains invalid UTF-8 and is read-only.",
  "保存（Ctrl+S）": "Save (Ctrl+S)",
  保存: "Save",
  コピー: "Copy",
  "読み直す（保存していない変更は捨てます）": "Reload and discard unsaved changes",
  "開いた後にほかで書き換えられたので、保存していません。":
    "The file changed on disk since you opened it. Your edits have not been saved.",
  上書きする: "Overwrite",
  "読み直す（この変更は捨てる）": "Reload and discard edits",
  "ほかで書き換えられました（このタブには保存していない変更があります）。":
    "The file changed on disk while this tab had unsaved changes.",
  このまま編集する: "Keep editing",
  "ファイル名で絞り込み（例: user_ctrl、app/models/user.rb:120、/ から始めると絶対パス）":
    "Filter by filename (e.g. user_ctrl or app/models/user.rb:120). Start with / for an absolute path.",
  "Enter で絶対パスのファイルを開きます": "Press Enter to open the absolute path",
  一致するファイルはありません: "No matching files",
  "{0} 件": "Results: {0}",
  ":行番号": ":line",
  でその行へ: "to jump to a line",
  "fetch 中…": "Fetching…",
  "最後の fetch: {0}": "Last fetch: {0}",
  "まだ fetch していません": "No fetch yet",
  "filter を止めて調べています": "Checked with repository filters off",
  "{0}（submodule・{1}）。中身の確認や破棄はターミナルで行ってください":
    "{0} (submodule, {1}). Use the terminal to inspect or discard it.",
  "このリポジトリの git 設定（.git/config）にある filter は、アプリが裏で動かす git では止めています（git-lfs・git-crypt の決まった形のものは動かします）。filter を通すファイルは、中身が変わっていなくても変更ありと出ることがあり、変更の数も実際と違うことがあります。正確な状態はターミナルの git status で確かめてください":
    "Filters configured in this repository's git config (.git/config) are turned off for the git commands Meguri runs in the background (standard git-lfs and git-crypt filters still run). Files that go through a filter may appear modified even if their content is unchanged, and the change count may differ. Run git status in the terminal for the exact state.",
  "{0}（{1}）。この名前はアプリでは開けません。ターミナルで操作してください":
    "{0} ({1}). Meguri cannot open this name. Use the terminal instead.",
  "自動 fetch なし": "Auto fetch off",
  "このリポジトリの git 設定（.git/config）に、通信のときに外部コマンドを動かす・cookie を書き出す・接続先や証明書の検証を変える指定（core.sshCommand や credential.helper、http.proxy、http.sslVerify など）か、害がないと確かめていない指定があるため、自動 fetch をしていません。↻ で手動の fetch はできます":
    "Auto fetch is skipped because this repository's git config (.git/config) runs external commands, writes cookies, or changes the destination or certificate checks when talking to remotes (core.sshCommand, credential.helper, http.proxy, http.sslVerify, etc.), or has settings not known to be harmless. You can still fetch manually with ↻.",
  ブランチ名: "Branch name",
  "{0}をコピー": "Copy {0}",
  ハッシュをコピー: "Copy hash",
  ハッシュ: "Hash",
  コミット名をコピー: "Copy commit subject",
  コミット名: "Commit subject",
  "pull（{0} 個取り込む）": "pull ({0} incoming)",
  "reset（{0} に合わせる）": "reset (match {0})",
  "stash（変更 {0} 件）": "stash ({0} changed)",
  "stash pop（{0}の stash）": "stash pop (stash from {0})",
  "GitKraken で開く": "Open in GitKraken",
  "remote 名つきでコピー": "Copy remote-qualified name",
  "未コミットの変更（{0} 件。untracked のファイルは残ります）": "Uncommitted changes ({0}; untracked files are kept)",
  "push していないコミット {0} 個": "Unpushed commits: {0}",
  "\n\n次のものが消えます:": "\n\nThe following will be lost:",
  "「{0}」を {1} に合わせます（git reset --hard）。よろしいですか？": 'Reset "{0}" to {1} (git reset --hard)?',
  ほかの区画に出しています: "Shown in another pane",
  "{0} より {1} 先行": "{1} ahead of {0}",
  "{0} に新しいコミットが {1} 個": "{1} behind {0}",
  "ファイル（Ctrl+Shift+E）": "Files (Ctrl+Shift+E)",
  ファイル: "Files",
  "変更（Ctrl+Shift+G）": "Changes (Ctrl+Shift+G)",
  フォルダ: "Folder",
  "左の一覧を隠す（Ctrl+Shift+B）": "Hide sidebar (Ctrl+Shift+B)",
  "fetch に失敗:": "Fetch failed:",
  "{0} を fetch しました": "Fetched {0}",
  クリップボードの画像を貼れません: "Cannot paste the clipboard image",
  "画像を置いている間にキーを押した・ターミナルを切り替えたので、パスを貼りませんでした: {0}":
    "A key was pressed or the terminal changed while the image was being saved, so its path was not pasted: {0}",
  "{0} の fetch に失敗": "Fetch failed for {0}",
  "ブランチ名で絞り込み・Enter で切り替え": "Filter branches. Press Enter to switch.",
  "消す（Esc）": "Clear (Esc)",
  入力を消す: "Clear filter",
  "{0}（右クリックで pull・reset・コピー）": "{0} (right-click for pull, reset and copy)",
  "{0}（{1} で使用中。クリックでその worktree に移る）": "{0} (checked out in {1}; click to open its worktree)",
  "{0}（クリックで切り替え）": "{0} (click to switch)",
  "{0} を追跡しています": "Tracks {0}",
  "gone: 追跡していた remote のブランチが消えています": "gone: The tracked remote branch is gone",
  "local only: remote のブランチを追跡していません（push していない）": "local only: No remote branch is tracked",
  "未コミットの変更（untracked を含む）": "Uncommitted changes (including untracked files)",
  ブランチがありません: "No branches",
  "{0}（クリックで追跡ブランチを作って切り替え）": "{0} (click to create and switch to a tracking branch)",
  "「{0}」に切り替えますか？（git switch）": "Switch to “{0}”? (git switch)",
  "{0} を追跡する branch を作って切り替えますか？（git switch --track）":
    "Create a branch that tracks {0} and switch to it? (git switch --track)",
  "\n\n未コミットの変更が {0} 件あります（切り替え先に持ち越されるか、切り替えに失敗することがあります）":
    "\n\nThere are {0} uncommitted changes (they may be carried over, or the switch may fail).",
  切り替える: "Switch",
  "新しいターミナルで AI を起動し、出している変更のレビューを頼む":
    "Start an AI in a new terminal and ask it to review the shown changes",
  レビュー: "Review",
  設定: "Settings",
  選ぶ: "Select",
  移る: "Go",
  動かす: "Run",
  "✗ {0}に失敗": "✗ {0} failed",
  "自動では fetch しない": "Don't fetch automatically",
  "{0} 分ごと": "Every {0} min",
  "自動 fetch": "Auto fetch",
  "AI に頼むときの CLI": "CLI for AI requests",
  ターミナルの文字の大きさ: "Terminal font size",
  "変えたものはすぐに反映して保存します。AI に頼むときの CLI は、頼むときに選び直したものにも変わります。":
    "Changes apply and save immediately. The CLI for AI requests also follows the one you pick when asking.",
  新しいターミナル: "New terminal",
  "ターミナル・タブを閉じる": "Close terminal or tab",
  次のターミナル: "Next terminal",
  前のターミナル: "Previous terminal",
  "ターミナルを指定して移る…": "Go to terminal…",
  承認待ちのターミナルに移る: "Go to a terminal waiting for approval",
  "ファイルを指定して開く…": "Open file…",
  "フォルダを開く…": "Open folder…",
  "次の worktree": "Next worktree",
  "前の worktree": "Previous worktree",
  "左の一覧を出す・隠す": "Show or hide the sidebar",
  "左の一覧: ファイル": "Sidebar: Files",
  "左の一覧: 変更": "Sidebar: Changes",
  "左の一覧: 検索": "Sidebar: Search",
  区画を右に分ける: "Split pane right",
  次の区画: "Next pane",
  前の区画: "Previous pane",
  操作: "General",
  "設定…": "Settings…",
  区画: "Pane",
  ワークスペース: "Workspace",
  表示: "View",
  "明るさ: {0}": "Theme: {0}",
  今の設定: "Current",
  コマンドの一覧: "Command palette",
  "操作の名前で探す（例: pull、メモ、最大化）": "Search commands (e.g. pull, note, maximize)",
  一致する操作はありません: "No matching commands",
  "追加の指示（任意。チケットの説明をそのまま貼る、設計の URL やファイルのパスを書くなど）":
    "Additional instructions (optional: paste a ticket description, or add design URLs or file paths)",
  "例: docs/design.md に沿っているかも見てください": "e.g. Also check that the changes follow docs/design.md",
  "{0} との分岐点からの変更（{1} ファイル）": "the changes since the fork point with {0} ({1} files)",
  "コミットしていない変更（{0} ファイル）": "the uncommitted changes ({0} files)",
  "{0}のレビューを AI に頼みますか？\n新しいターミナルで CLI を起動して頼みます。何をどう見るかは、リポジトリの約束（AGENTS.md など）と CLI に任せます。":
    "Ask an AI to review {0}?\nA CLI starts in a new terminal. What to check and how is left to the repository's conventions (AGENTS.md and so on) and the CLI.",
  "{0} に変更のレビューを頼みました": "Asked {0} to review the changes",
  "この worktree の、コミット {0} からの変更（コミットしていない変更と untracked のファイルを含む）をレビューしてください。":
    "Please review the changes in this worktree since commit {0} (including uncommitted changes and untracked files).",
  "この worktree のコミットしていない変更（untracked のファイルを含む）をレビューしてください。":
    "Please review the uncommitted changes in this worktree (including untracked files).",
  "確かめている間に選んでいる worktree が変わったので、切り替えませんでした":
    "The selected worktree changed while confirming, so the branch was not switched",
  "{0} を起動できませんでした。渡すはずだった指示:": "Could not start {0}. The request that was to be passed:",
  "さらに表示（残り {0}）": "Show more ({0} remaining)",
  "「{0}」に一致するブランチはありません。Enter で切り替えを試します（未取得なら fetch します）":
    'No branches match "{0}". Press Enter to try switching (fetches if needed).',
  "{0}（ドラッグで区画に出す）": "{0} (drag to show in a pane)",
  "ターミナル {0} 個": "Terminals: {0}",
  "一覧から消えました（ターミナルは開いたまま）": "Worktree removed (terminals are still open)",
  ターミナルを閉じて一覧から外す: "Close terminals and remove from list",
  ターミナルを閉じる: "Close terminals",
  "選んでいる worktree は消えました（{0}）。": "The selected worktree has been removed ({0}).",
  "メインの worktree に移る": "Go to the main worktree",
  作業ツリーが見つかりません: "Worktree unavailable",
  コミットがありません: "No commits",
  ブランチ名をコピー: "Copy branch name",
  "コミットのハッシュをコピー（detached）": "Copy commit hash (detached)",
  "{0} との差（↓ 取り込んでいない / ↑ push していない）": "Compared with {0} (↓ behind / ↑ ahead)",
  上流なし: "No upstream",
  "git の管理外": "Outside a Git repository",
  "対応待ちのターミナル（Ctrl+Shift+M で次へ）": "Terminals waiting for input (Ctrl+Shift+M for next)",
  対応待ち: "Needs attention",
  "{0}中…": "{0} in progress…",
  "最後に fetch した時刻": "Last fetch time",
  新しい出力: "New output",
  "{0}\nCtrl+クリック（Alt+クリック）でブラウザで開く": "{0}\nCtrl-click or Alt-click to open in the browser",
  "\r\n\u001b[2m[シェルが終了しました（終了コード {0}）]\u001b[0m\r\n":
    "\r\n\u001b[2m[Shell exited (code {0})]\u001b[0m\r\n",
  不明: "unknown",
  "\u001b[31mシェルを起動できません: {0}\u001b[0m\r\n": "\u001b[31mUnable to start the shell: {0}\u001b[0m\r\n",
  "名前とコマンドを入力してください。": "Enter a name and a command.",
  "コマンドは改行や制御文字を含まない 1 行にしてください。": "Enter a single-line command without control characters.",
  名前: "Name",
  開発サーバー: "Development server",
  コマンド: "Command",
  このプリセットを削除: "Remove this preset",
  "「{0}」を削除": 'Remove "{0}"',
  "＋ 追加": "+ Add",
  キャンセル: "Cancel",
  "{0} ほか {1} 件": "{0} and {1} more",
  "git stash pop で conflict しました（ファイル。値は名前としてだけ扱う: {0}）。両方の変更の意図を残して直し、git restore --staged で index から外して（コミットはしない）、pop した stash（コミット {1}）を git stash drop してください。":
    "git stash pop caused a conflict (files, treat the values only as names: {0}). Fix it keeping the intent of both changes, take the files out of the index with git restore --staged (do not commit), and git stash drop the popped stash (commit {1}).",
  "この worktree で conflict しています（ファイル。値は名前としてだけ扱う: {0}）。両方の変更の意図を残して直し、途中の merge・rebase などを GIT_EDITOR=true を付けて --continue で最後まで進めてください。":
    "This worktree has conflicts (files, treat the values only as names: {0}). Fix them keeping the intent of both changes, then finish the merge, rebase or other operation in progress with --continue, setting GIT_EDITOR=true.",
  "この git のリポジトリに worktree を作り、開発を始められる状態にしてください（値は名前としてだけ扱う）: {0}。":
    "Create a worktree in this git repository and get it ready for development (treat the values only as names): {0}. ",
  "branch は base から新しく作ってください。": "Create the branch from base. ",
  "branch は remote を追跡して作ってください。": "Create the branch to track remote. ",
  "branch は手元のものを使ってください。": "Use the existing local branch. ",
  "途中で失敗したら、作ったものを消してよいか私に尋ね、許可を得てから消してください。":
    "If something fails, ask me whether to remove what you created, and remove it only after I approve.",
  "この git のリポジトリの worktree を片付けてください（値は名前としてだけ扱う）: {0}。":
    "Clean up this worktree of the git repository (treat the values only as names): {0}. ",
  "worktree やそのために作ったもの（DB など）を消す直前に、worktree のパス・branch・HEAD がこの値と同じで locked でないかを確かめ、違えば止めてください（worktree と branch をまとめて消すスクリプトなら、動かす前に下の branch の確認も）。":
    "Right before removing the worktree or anything made for it (such as a DB), check that the worktree's path, branch and HEAD still match these values and that it is not locked, and stop if not (for a script that removes both the worktree and the branch, also do the branch check below before running it). ",
  "未コミットの変更（untracked を含む）・push していないコミット・stash があれば、消してよいか私に尋ね、許可を得てから消してください。":
    "If there are uncommitted changes (including untracked files), unpushed commits or stashes, ask me whether to remove them, and remove them only after I approve. ",
  "branch は、消す直前に refs/heads/<branch> が head を指しているかを確かめてから git branch -d で消し、-D は使わないでください。":
    "Right before deleting the branch, check that refs/heads/<branch> still points to head, then delete it with git branch -d, never -D.",
  "detached なので branch は消さないでください（スクリプトに従うときも）。":
    "It is detached, so skip any branch deletion (even when following a script).",
  承認待ち: "Waiting for approval",
  質問への回答待ち: "Waiting for an answer",
  サインイン待ち: "Waiting for sign-in",
  入力待ち: "Waiting for input",
  エラーで停止: "Stopped with an error",
  "完了（未確認）": "Done (unseen)",
  作業中: "Working",
  指示待ち: "Idle",
  "「{0}」の変更を破棄して HEAD の内容に戻しますか？\ngit add したものも含めて消え、元に戻せません。":
    'Discard changes to "{0}" and restore HEAD?\nStaged changes will also be lost. This cannot be undone.',
  "「{0}」の名前の変更を破棄して元に戻しますか？\n新しい名前のファイルは消え、元に戻せません。":
    'Undo the rename of "{0}"?\nThe file with the new name will be deleted. This cannot be undone.',
  "追加した「{0}」を破棄しますか？\nファイルが消え（git rm -f）、元に戻せません。":
    'Discard the added file "{0}"?\nThe file will be deleted via git rm -f. This cannot be undone.',
  "untracked の「{0}」を削除しますか？\n元に戻せません。": 'Delete the untracked file "{0}"?\nThis cannot be undone.',
  "選んだ {0} 件のファイルの変更を破棄しますか？": "Discard the changes to the {0} selected files?",
  "一覧のすべて（{0} 件）のファイルの変更を破棄しますか？": "Discard the changes to all {0} files in the list?",
  "（untracked は削除し、追加したものは git rm -f で消します）\ngit add したものも含めて消え、元に戻せません。":
    " (Untracked files are deleted, and added files are removed with git rm -f)\nStaged changes are lost too. This cannot be undone.",
  "選んだ {0} 件の変更を破棄…": "Discard changes to {0} selected files…",
  "すべて破棄…": "Discard all…",
  "stash・pop・すべて破棄": "Stash, pop, discard all",
  対象の状態を調べています: "Checking the current state of the targets",
  "調べています…": "Checking…",
  "{0}（{1}/{2}）": "{0} ({1}/{2})",
  "{0} 件を破棄できません。": "Could not discard {0} files. ",
  "ターミナル {0}": "Terminal {0}",
  削除しました: "Deleted",
  変更を破棄しました: "Changes discarded",
  破棄できません: "Unable to discard changes",
  "破棄できません: {0}": "Unable to discard changes: {0}",
  "フォルダが見つかりません: {0}": "Folder not found: {0}",
  "フォルダがもうないので、ターミナルを開けません: {0}": "The folder no longer exists, so a terminal cannot open: {0}",
  "{0} に conflict の解決を頼みました（{1} 件）": "Asked {0} to resolve conflicts in {1} files",
  "{0}しました": "Completed: {0}",
  "{0}に失敗": "Failed: {0}",
  "「{0}」は別の worktree で使っているので、そちらに移りました":
    '"{0}" is checked out in another worktree. Switched to it.',
  "「{0}」に切り替え": 'Switched to "{0}"',
  "GitKraken で開きます: {0}": "Opening in GitKraken: {0}",
  "GitKraken を開けません": "Unable to open in GitKraken",
  "{0}をコピーしました: {1}": "Copied {0}: {1}",
  コピーできません: "Unable to copy",
  たった今: "Just now",
  "{0}分前": "{0} min ago",
  "{0}時間前": "{0} hr ago",
  昨日: "Yesterday",
  "{0}日前": "{0} days ago",
  "（detached）": " (detached)",
  手元のブランチ: "Local branches",
  "手元に対応するブランチがない remote のブランチ": "Remote branches with no matching local branch",
  "{0}（{1} との分岐点）": "{0} (merge base with {1})",
  "{0} の {1} との分岐点での {2} 行目（作業中のファイルでは消した・書き換えた行）":
    "Line {2} of {0} at the merge base with {1} (removed or changed in the working file)",
  "新規ファイル（{0} との分岐点にない）": "New file (not in the merge base with {0})",
  "削除したファイル（{0} との分岐点の内容）": "Deleted file (contents at the merge base with {0})",
  "{0} との分岐点 ↔ 作業中のファイル": "Merge base with {0} ↔ working file",
  比べるもの: "Compare with",
  "HEAD との差（コミットしていない変更。untracked を含む）": "Changes from HEAD (uncommitted, including untracked)",
  "既定のブランチとの分岐点からの差（このブランチでコミットしたものと、コミットしていない変更）":
    "Changes since the merge base with the default branch (commits on this branch and uncommitted changes)",
  "{0} との分岐点 {1} から": "Since merge base {1} with {0}",
  "origin/HEAD・origin/main・main などを探しました": "Looked for origin/HEAD, origin/main, main and others",
  比べるブランチが見つかりません: "No branch to compare with",
  "{0} に git が見つかりません": "git not found in {0}",
  "branch・worktree・変更の一覧・fetch などの git の機能は使えません。ターミナルとファイルは使えます。":
    "git features such as branch, worktree, changes and fetch are unavailable. Terminals and files still work.",
  "このディストリビューションでは、次のコマンドで入れられます:": "You can install it in this distribution with:",
  ターミナルで入れる: "Install in a terminal",
  "ディストリビューションのパッケージ管理で git を入れてください。":
    "Install git with the distribution's package manager.",
  "入れると、git の機能を自動で使えるようになります。": "Once installed, git features become available automatically.",
  "git のインストール": "Install git",
  "このフォルダは git のリポジトリ {0} の中にあります。git の機能は、リポジトリを開くと使えます。":
    "This folder is inside the git repository {0}. Open the repository to use git features.",
  リポジトリを開く: "Open repository",
  リポジトリを開けません: "Unable to open the repository",
  "git のリポジトリ {0} の中": "Inside git repository {0}",
  検索: "Search",
  "検索（Ctrl+Shift+F）": "Search (Ctrl+Shift+F)",
  "検索中…": "Searching…",
  一致するものはありません: "No results",
  "{0} 件（{1} ファイル）": "{0} results in {1} files",
  "検索（Enter で探し直す）": "Search (Enter to search again)",
  大文字と小文字を区別する: "Match case",
  単語単位で探す: "Match whole word",
  "正規表現（POSIX の拡張正規表現）": "Use regular expression (POSIX extended)",
  "開いているリポジトリすべて（それぞれ選んでいる worktree）を探す":
    "Search all open repositories (the selected worktree of each)",
  すべてのリポジトリ: "All repositories",
  探し直す: "Search again",
  "多すぎるので、場所ごとに先頭の 2000 行だけを出しています":
    "Too many results; showing only the first 2000 lines per location",
  "{0} 行目。クリックで開く": "Line {0}. Click to open",
  結果なし: "No results",
  "{0} 件以上": "{0}+ results",
  ターミナルの出力を検索: "Find in terminal output",
  ファイルの中を検索: "Find in file",
  置換: "Replace",
  すべて置換: "Replace all",
  置換後の文字列: "Replacement text",
  正規表現: "Use regular expression",
  "前へ（Shift+Enter）": "Previous (Shift+Enter)",
  "次へ（Enter）": "Next (Enter)",

  // ワークスペース
  空のワークスペース: "Empty workspace",
  ワークスペースを開き直せません: "Unable to reopen the workspace",
  "ワークスペース「{0}」を閉じて、一覧から消しますか？": 'Close workspace "{0}" and remove it from the list?',
  "動いているターミナル {0} 個も止まります": "{0} running terminals will stop",
  "保存していない変更のあるファイルが {0} 個あります": "{0} files have unsaved changes",
  "ワークスペースの名前（空にすると、開いているリポジトリの名前を出します）":
    "Workspace name (leave empty to show the names of its repositories)",
  表示中: "Current",
  新しいワークスペース: "New workspace",
  "名前を変える…": "Rename…",
  "このワークスペースを閉じる…": "Close this workspace…",
  "ワークスペース（開いているリポジトリと区画の並びの組）を切り替える":
    "Switch workspaces (sets of open repositories and pane layouts)",
  // worktree の作成
  "branch 名を入力してください。": "Enter a branch name.",
  "branch 名に使えない文字や形が含まれています。":
    "The branch name contains characters or patterns Git does not allow.",
  "作る場所は WSL の絶対パス（/ で始まるもの）で入力してください。":
    "Enter the location as an absolute WSL path (starting with /).",
  "作る場所に \\ や制御文字は使えません。": "The location cannot contain \\ or control characters.",
  "作る場所に .. は使えません。": 'The location cannot contain "..".',
  "branch「{0}」は worktree {1} で使っています。": 'Branch "{0}" is already checked out in worktree {1}.',
  "作成元に制御文字や改行は使えません。": "The base cannot contain control characters or line breaks.",
  "リポジトリのパス・作る場所・branch の名前に、制御文字や改行を含むものがあるので頼めません。":
    "Cannot ask: the repository path, location, or a branch name contains control characters or line breaks.",
  "{0} に worktree の作成を頼みました: {1}": "Asked {0} to create a worktree: {1}",
  "この branch で worktree を作る…": "Create a worktree for this branch…",
  "AI に頼む": "Ask AI",
  "作成元（branch またはコミット）を入力してください。": "Enter the branch or commit to start from.",
  "そこにはもう worktree があります。": "A worktree already exists there.",
  "worktree を作る": "Create a worktree",
  "作成と環境構築（依存のインストールなど）を AI に頼みます。メインの worktree の新しいターミナルで CLI を起動し、依頼文を渡します。リポジトリに作成スクリプトや手順書があれば、それに従うよう頼みます。":
    "An AI agent creates the worktree and sets it up (installing dependencies and so on). Meguri starts the CLI in a new terminal in the main worktree and passes it the request. If the repository has a creation script or instructions, the agent is asked to follow them.",
  "手元にある branch を使います": "Uses the existing local branch",
  "{0} を追跡する branch を作ります": "Creates a branch that tracks {0}",
  "新しい branch を作ります": "Creates a new branch",
  "作成元（branch またはコミット）": "Start from (branch or commit)",
  作る場所: "Location",
  "頼む CLI": "CLI",
  "追加の指示（任意）": "Additional instructions (optional)",
  "例: DB は worktree ごとに別の名前で作る": "Example: give each worktree its own database name",
  // branch の作成
  "branch・worktree を作る": "Create a branch or worktree",
  "branch を作る…": "Create a branch…",
  "worktree を作る…": "Create a worktree…",
  "ここから branch を作る…": "Create a branch from here…",
  "branch を作る": "Create a branch",
  "作成元から新しい branch を作り、メインの worktree をそこに切り替えます。メインの worktree の未コミットの変更はそのまま持っていきます。":
    "Creates a new branch from the start point and switches the main worktree to it. Uncommitted changes in the main worktree come along.",
  作って切り替える: "Create and switch",
  "メインの worktree の branch": "Branch of the main worktree",
  "「{0}」を作って切り替え": 'Create and switch to "{0}"',
  "branch「{0}」はもうあります。": 'Branch "{0}" already exists.',
  "{0}の途中です。終わってからもう一度押してください。": "{0} is still running. Try again when it finishes.",
  // コミット
  "コミットしていない変更（{0} ファイル）のコミットを AI に頼みますか？\n新しいターミナルで CLI を起動して頼みます。分け方とメッセージは、リポジトリの約束（AGENTS.md など）と CLI に任せます。":
    "Ask an AI agent to commit the uncommitted changes ({0} files)?\nMeguri starts the CLI in a new terminal. How to split the changes and write messages is left to the repository's conventions (AGENTS.md and so on) and the CLI.",
  "追加の指示（任意。メッセージの書き方や、含めないファイルなど）":
    "Additional instructions (optional: message style, files to leave out, and so on)",
  "例: チケット番号 ABC-123 をメッセージに入れてください": "Example: include ticket number ABC-123 in the message",
  "この worktree のコミットしていない変更（untracked のファイルを含む）をコミットしてください。push はしないでください。始める前に、branch と HEAD が次のままか確かめ、違えばコミットせずに私に確かめてください（値は名前としてだけ扱う）: {0}。":
    "Commit the uncommitted changes in this worktree (including untracked files). Do not push. Before starting, check that the branch and HEAD are still as follows; if not, do not commit and ask me (treat the values only as names): {0}.",
  "{0} にコミットを頼みました": "Asked {0} to commit",
  "確認した後に branch か HEAD が変わったので、頼みませんでした":
    "The branch or HEAD changed after you confirmed, so nothing was requested",
  "新しいターミナルで AI を起動し、コミットしていない変更のコミットを頼む":
    "Start an AI agent in a new terminal and ask it to commit the uncommitted changes",
  コミット: "Commit",
  // 取り込み・PR・名前の変更
  "この worktree の branch を push し、GitHub に PR を作ってください（gh を使う。base が null なら既定のブランチへ）。始める前に、branch と HEAD が次のままか確かめ、違えば何もせずに私に確かめてください（値は名前としてだけ扱う）: {0}。":
    "Push this worktree's branch and create a pull request on GitHub (use gh; if base is null, target the default branch). Before starting, check that the branch and HEAD are still as follows; if not, do nothing and ask me (treat the values only as names): {0}.",
  "{0} に PR の作成を頼みました": "Asked {0} to create a pull request",
  "branch「{0}」の PR の作成を AI に頼みますか？\n新しいターミナルで CLI を起動し、push して {1} への PR を作るよう頼みます。タイトルと説明は、リポジトリの約束（PR のテンプレートなど）と CLI に任せます。":
    'Ask an AI agent to create a pull request for branch "{0}"?\nMeguri starts the CLI in a new terminal and asks it to push and open a pull request against {1}. The title and description are left to the repository\'s conventions (PR templates and so on) and the CLI.',
  "追加の指示（任意。チケットの URL、レビュアー、draft にするかなど）":
    "Additional instructions (optional: ticket URL, reviewers, whether to open as draft, and so on)",
  "例: draft で作ってください": "Example: open it as a draft",
  "{0} の取り込み（{1}）": "Integrate {0} ({1})",
  "{0} を取り込む…": "Integrate {0}…",
  "{0} を {1} に取り込む…": "Integrate {0} into {1}…",
  "{0} を {1} に取り込みます。": "Integrate {0} into {1}.",
  "\n\nmerge: 履歴をそのまま残して取り込みます（merge コミットを作るかは git の設定に従います）。\nrebase: {0} のコミットを {1} の上に積み直します。":
    "\n\nmerge: keeps history as is (whether a merge commit is created follows your git settings).\nrebase: replays the commits of {0} on top of {1}.",
  "push 済みなので、rebase した後に送るには force push が要ります。":
    " It has been pushed, so after a rebase you will need to force push.",
  取り込み方: "How",
  取り込む: "Integrate",
  未コミットの変更があります: "There are uncommitted changes",
  "PR を作る…": "Create pull request…",
  "branch「{0}」の新しい名前": 'New name for branch "{0}"',
  "\n\nこの branch で作った stash が {0} 件あります。名前を変えると、一覧からは pop できなくなります（git stash list には残ります）":
    "\n\n{0} stashes were made on this branch. After renaming, you can no longer pop them from the list (they stay in git stash list)",
  名前を変える: "Rename",
  "branch「{0}」の名前の変更": 'Rename branch "{0}"',
  // push
  "push（remote に作る）": "push (create on remote)",
  "push（{0} 個送る）": "push ({0} commits)",
  "「{0}」を {1} に上書きで送ります（git push --force-with-lease）。よろしいですか？":
    'Overwrite {1} with "{0}" (git push --force-with-lease)?',
  "{0} にしかないコミット {1} 個が remote から消えます": "{1} commits only on {0} will be removed from the remote",
  // branch の削除
  "branch を削除…": "Delete branch…",
  "branch と {0} を削除…": "Delete branch and {0}…",
  "remote の branch を削除…": "Delete remote branch…",
  "branch「{0}」を削除しますか？": 'Delete branch "{0}"?',
  "branch「{0}」を削除": 'Delete branch "{0}"',
  "branch「{0}」と {1} を削除しますか？": 'Delete branch "{0}" and {1}?',
  "remote の branch「{0}」を削除しますか？": 'Delete remote branch "{0}"?',
  "既定のブランチに merge していないかもしれません。ほかの branch に入っていないコミットは、たどれなくなります":
    "It may not be merged into the default branch. Commits not on any other branch will become unreachable",
  "push していないコミットが {0} 個あります": "{0} commits have not been pushed",
  "remote の {0} も消します（ほかの人の作業にも影響します）": "{0} on the remote is deleted too (this affects others)",
  "remote から消すので、ほかの人の作業にも影響します": "It is deleted from the remote, which affects others",
  "作成元に使えない文字や形が含まれています。": "The start point contains characters or patterns Git does not allow.",
  "{0}秒前": "{0} s ago",
  出力なし: "No output",
  ターミナルを指定して移る: "Go to terminal",
  "リポジトリ・ブランチ・タブの名前で絞り込み": "Filter by repository, branch, or tab name",
  開いているターミナルはありません: "No open terminals",
  一致するターミナルはありません: "No matching terminals",
  終了: "Exited",
  最後に出力があってからの時間: "Time since the last output",
  "{0} 個": "{0} terminals",
  "conflict の解決（{0} 件）": "Resolve conflicts ({0} files)",
  "メモ: {0}（右クリックで書き直す）": "Note: {0} (right-click to edit)",
  "メモ: {0}": "Note: {0}",
  "「{0}」で頼んでいることのメモ（1 行。空にすると消す）":
    'Note on what "{0}" is working on (one line; leave empty to remove)',
  "メモを書き直す…": "Edit note…",
  "メモを書く…": "Add note…",
  "PR #{0}（{1}）: {2}\n{3}\nクリックでブラウザで開く": "PR #{0} ({1}): {2}\n{3}\nClick to open in browser",
  ピン留め: "Pinned",
  "変更を見る worktree": "Worktree to show changes for",
  "{0}（選んでいる worktree）": "{0} (selected worktree)",
  "{0}（クリックで、この worktree の変更を下に出す。ターミナルは切り替えない）":
    "{0} (click to show this worktree's changes below; terminals stay as they are)",
  選択中: "selected",
  "worktree「{0}」": 'Worktree "{0}"',
  ピン留めする: "Pin",
  ピン留めを外す: "Unpin",
  "worktree が一覧にないので、メモを保存できません: {0}":
    "Unable to save the note because the worktree is no longer listed: {0}",
  落としたファイルのパスを直せません: "Unable to convert the dropped file paths",
  "貼れないパスがあるので、貼りませんでした（{0} 個）: {1}": "Some paths were not pasted ({0}): {1}",
  "{0} は WSL にマウントされていないので、貼りませんでした（{1} 個）。WSL で sudo mkdir -p /mnt/{2} && sudo mount -t drvfs {3} /mnt/{2} を動かすと貼れることがあります":
    "{0} is not mounted in WSL, so the paths were not pasted ({1}). Running sudo mkdir -p /mnt/{2} && sudo mount -t drvfs {3} /mnt/{2} in WSL may make them pasteable",
  "このターミナルから読める場所に直せないパスは貼りません（ほかのディストリビューション・ネットワーク共有・マウントしていないドライブのファイル、改行を含むパス、ターミナルがまだ開いていないとき）:\n{0}":
    "Paths that cannot be converted to a location this terminal can read are not pasted (files in other distributions, on network shares or unmounted drives, paths with line breaks, or a terminal that has not started yet):\n{0}",
  "落とした先のターミナルが表に出ていないので、貼りませんでした":
    "Not pasted because the target terminal is no longer shown",
  "書いている間にリポジトリの状態が変わったので、メモを保存しませんでした":
    "Not saved because the repository changed while you were editing the note",
  "次の {0} 件の指摘をまとめて直してください。": "Please address the following {0} review comments together.",
  "レビュー指摘 {0} 件: {1} ほか": "{0} review comments: {1} and more",
  "エージェントへの指示（Enter で送る・Ctrl+Enter でためる・Shift+Enter で改行・Esc でやめる）":
    "Instructions for the agent (Enter to send, Ctrl+Enter to queue, Shift+Enter for a new line, Esc to cancel)",
  "送らずにためておき、後で変更の一覧からまとめて送ります（Ctrl+Enter）":
    "Queue without sending and send them together later from the Changes list (Ctrl+Enter)",
  ためる: "Queue",
  "指示をためました（{0} 件）。変更の一覧からまとめて送れます":
    "Queued ({0}). Send them together from the Changes list",
  "{0} への指示（空にすると取り消す。Ctrl+Enter で保存）":
    "Instruction for {0} (leave empty to remove; Ctrl+Enter to save)",
  ためた指示: "Queued instructions",
  "ためた指示 {0} 件": "Queued instructions: {0}",
  ためた指示をすべて取り消す: "Remove all queued instructions",
  すべて取り消す: "Remove all",
  "{0} を開く": "Open {0}",
  "直す: {0}": "Edit: {0}",
  取り消す: "Remove",
  "新しいターミナルでエージェントを起動し、ためた指示をまとめて渡します":
    "Start the agent in a new terminal and pass the queued instructions together",
  "ためた指示をまとめて入力欄に貼ります（Enter は押しません）":
    "Paste the queued instructions together into the input (Enter is not pressed)",
  まとめて送る: "Send all",
  見終わった印を外す: "Mark as not viewed",
  "見終わった印を付ける（ファイルが変わったら外れます）": "Mark as viewed (cleared when the file changes)",
  最大化をやめる: "Restore layout",
  最大化: "Maximize",
  区画の大きさをそろえる: "Equalize pane sizes",
  区画を閉じる: "Close pane",
  ほかの区画を閉じる: "Close other panes",
  終了したターミナルだけの区画を閉じる: "Close panes with only exited terminals",
  "何もない所: ドラッグで区画を動かす・ダブルクリックで元の並びに戻す（Ctrl+Shift+Z）":
    "Empty area: drag to move the pane, double-click to restore the layout (Ctrl+Shift+Z)",
  "何もない所: ドラッグで区画を動かす（端なら隣へ、真ん中なら入れ替え）・ダブルクリックで最大化（Ctrl+Shift+Z）":
    "Empty area: drag to move the pane (edge: next to it, center: swap), double-click to maximize (Ctrl+Shift+Z)",
  "区画: {0}": "Pane: {0}",
  "ドラッグで大きさを変える・ダブルクリックでこの分割の区画を同じ大きさにそろえる":
    "Drag to resize, double-click to equalize the panes in this split",
  "送った指示が届かなかったときは、ためた状態に戻して送り直せます":
    "If the instructions did not arrive, restore them to the queue and send again",
  "送った {0} 件の指示を戻す": "Restore the {0} sent instructions",
  "エージェントへの指示（Enter で送る・Shift+Enter で改行・Esc でやめる）":
    "Instructions for the agent (Enter to send, Shift+Enter for a new line, Esc to cancel)",
  "選んだターミナルが閉じました。選び直してください": "The chosen terminal was closed. Choose again",
  "前回この位置で動かしていた {0} の会話を、この worktree で続きから開きます":
    "Continue the {0} conversation that was running here last time, in this worktree",
  "前回の会話を続ける（{0}）": "Continue last conversation ({0})",
  "{0} に worktree の片付けを頼みました: {1}": "Asked {0} to clean up the worktree: {1}",
  "「{0}」で動いているターミナルが {1} 個あります。閉じずに、片付け（worktree と branch の削除など）を AI に頼みますか？\n（片付けが終わると、そのターミナルの作業場所はなくなります）":
    'There are {1} running terminals in "{0}". Ask AI to clean it up (remove the worktree, delete the branch, etc.) without closing them?\n(Once cleaned up, those terminals no longer have a working directory)',
  "「{0}」の片付け（worktree と branch の削除など）を AI に頼みますか？":
    'Ask AI to clean up "{0}" (remove the worktree, delete the branch, etc.)?',
  頼む: "Ask",
  マージ済み: "Merged",
  上流が消えた: "Upstream gone",
  "片付けを AI に頼む…": "Ask AI to clean up…",
  "merged: 既定のブランチにマージ済み（右クリックで片付けを AI に頼めます）":
    "merged: Merged into the default branch (right-click to ask AI to clean up)",
  "gone: 追跡していた remote のブランチが消えています（右クリックで片付けを AI に頼めます）":
    "gone: The tracked remote branch is gone (right-click to ask AI to clean up)",
  "merged: 既定のブランチにマージ済み": "merged: Merged into the default branch",
  既定のブランチ: "Default branch",
  "選んでいる worktree の branch": "Branch of the selected worktree",
  "{0}（既定）": "{0} (default)",
  "{0}（今の branch）": "{0} (current branch)",
  保存していない変更がある: "has unsaved changes",
  "UTF-8 として読めない": "is not valid UTF-8",
  検索した後に書き換えられた: "was modified after the search",
  "長い行があり、検索したときと比べられない": "has long lines that cannot be compared with the search",
  置き換えるものがない: "has nothing to replace",
  置き換える文字: "Replace with",
  "すべての結果を置き換える（Ctrl+Enter。確かめてから置き換えます）":
    "Replace all results (Ctrl+Enter; asks before replacing)",
  このファイルの結果を置き換える: "Replace the results in this file",
  この行を置き換える: "Replace this line",
  "{0} ファイルの {1} 行の一致を「{2}」に置き換えます。\n元に戻す機能はありません（git の変更の破棄で戻せます）。保存していない変更のあるファイルと、検索した後に書き換えられたファイルは飛ばします。":
    'Replace the matches on {1} lines in {0} files with "{2}".\nThis cannot be undone here (discard the changes with git to revert). Files with unsaved changes and files modified after the search are skipped.',
  置き換える: "Replace",
  "{0} ファイルの {1} 件を置き換えました": "Replaced {1} matches in {0} files",
  シンボリックリンク: "is a symbolic link",
  "確かめている間に worktree が変わったので、片付けを頼みませんでした: {0}":
    "Did not ask to clean up because the worktree changed while confirming: {0}",
  "制御文字や改行を含む名前の worktree・branch は、片付けを頼めません: {0}":
    "Cannot ask to clean up a worktree or branch whose name contains control characters or line breaks: {0}",
  "ディストリビューションが分からないので、片付けを頼めません":
    "Cannot ask to clean up because the distribution is unknown",
  "依頼が長すぎて CLI を起動できません。分けて送るか、ターミナルに貼ってください":
    "The request is too long to start the CLI. Send it in parts or paste it into a terminal",
  "送り先のターミナルは、指示を書いたのと別のディストリビューションで動いています":
    "The target terminal runs in a different distribution from where the instructions were written",
  "指示をためた後にディストリビューションが変わったので、送りませんでした":
    "Not sent because the distribution changed after the instructions were queued",
  "書き込みの途中で失敗しました（中身が変わっているかもしれません）: {0}":
    "Failed while writing (the contents may have changed): {0}",
  "状態を取り直せないので、片付けを頼みませんでした: {0}":
    "Did not ask to clean up because the status could not be refreshed: {0}",
  "{0} ファイルは書き込みの途中で失敗し、中身が変わっているかもしれません":
    "{0} files failed while writing and may have changed",
  "{0} ファイルは飛ばしました": "{0} files skipped",
  "置き換えられるのは、正規表現でも単語単位でもなく、大文字と小文字を区別する（Aa をオンにした）検索だけです（検索と置換で一致する範囲が違うことがあるため）":
    "Only searches that are neither regular-expression nor whole-word, and that match case (Aa on), can be replaced (search and replace may match different ranges)",
  "この検索は置き換えられません（{0}）": "This search cannot be replaced ({0})",
  "Aa をオンに": "turn on Aa",
  "ab をオフに": "turn off ab",
  ".* をオフに": "turn off .*",
  "branch の名前を読めない worktree は、片付けを頼めません: {0}":
    "Cannot ask to clean up a worktree whose branch name cannot be read: {0}",
  "「{0}」の作業案を差し戻します。直してほしいこと（任意）":
    'Send back the plan for "{0}". What should change? (optional)',
  差し戻す: "Send back",
  "「{0}」を一覧から外しますか？\n担当のターミナルは動いたまま残りますが、報告は受け取れなくなります。":
    'Remove "{0}" from the list?\nIts worker terminals keep running, but their reports will no longer arrive.',
  外す: "Remove",
  準備中: "Preparing",
  完了: "Done",
  失敗: "Failed",
  質問あり: "Has a question",
  エラー: "Error",
  "チーフに目的を伝えると、作業を分けた案を出します。承認すると、担当がそれぞれの worktree で進めます。":
    "Tell the chief your goal and it proposes how to split the work. Once you approve, workers carry it out in their own worktrees.",
  "チーフの CLI": "CLI for the chief",
  チーフを起動し直す: "Restart the chief",
  チーフを起動する: "Start the chief",
  "チーフと話す（{0}）": "Talk to the chief ({0})",
  "チーフがまだ読んでいない知らせ {0} 件を読み、まとめるよう頼みます":
    "Ask the chief to read and summarize {0} unread messages",
  結果をまとめる: "Summarize results",
  "チーフの知らせを受け取れません: {0}": "Unable to receive messages from the chief: {0}",
  一覧から外す: "Remove from the list",
  判断待ち: "Needs your decision",
  チーフに答える: "Answer the chief",
  作業案の確認: "Review the plan",
  "新しい worktree: {0}": "New worktree: {0}",
  承認して始める: "Approve and start",
  まだ見ていません: "Not seen yet",
  "報告 {0} 件": "Reports: {0}",
  前の実行回から遅れて届いた報告: "Late report from an earlier run",
  "渡していない追加の指示 {0} 件": "Follow-ups not delivered: {0}",
  "担当の入力欄に貼ります（Enter は押しません）": "Paste into the worker's input (does not press Enter)",
  まとめ: "Summary",
  "依頼はまだありません。チーフに目的や期待する結果を伝えてください。":
    "No requests yet. Tell the chief your goal and the result you expect.",
  チーフの設定: "Chief settings",
  "起動したときにチーフに渡した指示文です。": "The instructions given to the chief when it started.",
  実装: "Implementation",
  調査: "Investigation",
  QA: "QA",
  "request は英数字と - _ の 40 文字までにしてください": "request must be up to 40 letters, digits, - or _",
  "title がありません": "title is missing",
  "担当は 1 つの作業案に {0} 人までにしてください": "A plan can have at most {0} workers",
  "担当の name は英数字と - _ の 40 文字までにしてください": "A worker's name must be up to 40 letters, digits, - or _",
  "担当の name が重なっています: {0}": "Duplicate worker name: {0}",
  "担当 {0} の role は {1} のどれかにしてください": "The role of worker {0} must be one of {1}",
  "担当 {0} の worktree は絶対パスにしてください": "The worktree of worker {0} must be an absolute path",
  "担当 {0} の task がありません": "Worker {0} has no task",
  "担当 {0} の cli は {1} のどれかにしてください": "The cli of worker {0} must be one of {1}",
  "あなたは Meguri のチーフエージェントです。まず `{0} guide` を動かし、出てきた指示に従ってください。":
    "You are the chief agent in Meguri. First run `{0} guide` and follow the instructions it prints.",
  "最初の依頼: {0}": "First request: {0}",
  "読み終えたら、私の依頼を待ってください。": "When you have read them, wait for my request.",
  検索の不具合を直す: "Fix the search bug",
  "目的と、期待する結果": "Purpose and expected result",
  "あなたは利用者の窓口となるチーフエージェントです。目的、制約、完了条件を整理し、具体的な進め方は担当に任せてください。まず 1 人で進められるかを考え、独立した作業を並行できるときや、実装と独立した確認が必要なときに担当を分けてください。":
    "You are the chief agent and the user's point of contact. Clarify the purpose, constraints and completion criteria, and leave the details of how to proceed to the workers. First consider whether one worker is enough. Split the work when independent parts can run in parallel, or when the implementation needs an independent check.",
  "原因や影響範囲を先に確かめる必要があれば、調査係の結果を実装係に引き継いでください。別の担当による動作確認が必要な変更は QA 係に、設計や保守性の確認が必要な変更はレビュー係に渡してください。起動案には役割、対象の worktree、目的、関係する背景、担当範囲、完了条件を含めてください。引き継ぎは、関連するファイルや差分、確認済みのこと、未確認のことを短くまとめてください。修正が必要なら、指摘を実装係に渡し、修正の影響範囲を再確認してください。":
    "If the cause or the impact must be established first, hand the investigator's findings to the implementer. Give changes that need someone else to verify behavior to a QA worker, and changes that need a check of design or maintainability to a reviewer. In the plan, include each worker's role, target worktree, purpose, relevant background, scope and completion criteria. Keep handoffs short: the related files or diffs, what has been verified, and what has not. If a fix is needed, pass the findings to the implementer and recheck the area affected by the fix.",
  "実装係には、完了条件と変更内容に合った方法を選んで、自分で結果を確かめるよう頼んでください。確認済みの範囲で進められる作業は続けてください。範囲を広げる判断や進行を止めている判断が必要なら、冒頭で何を決めてほしいかと選択肢を短く伝えてください。完了時は主な結果、確認したこと、残っていることをまとめ、必要に応じて担当の報告や差分の参照先を添えてください。":
    "Ask implementers to choose a method that suits the completion criteria and the change, and to verify the result themselves. Continue work that can proceed within the approved scope. If you need a decision that widens the scope or that is blocking progress, start by briefly stating what must be decided and the options. On completion, summarize the main results, what was verified and what remains, with references to worker reports or diffs where useful.",
  "利用者の質問にはまず答え、修正を頼まれたときに作業案を出してください。変更のレビューを頼まれたら、対象の worktree と比較元を確かめてレビュー係に渡し、指摘は重要なものから、差分の箇所と理由を添えて返してください。ファイルを書き換える作業は自分でせず、担当に任せてください。":
    "Answer the user's questions first, and propose a plan only when asked for a fix. When asked to review a change, confirm the target worktree and the base, hand it to a reviewer, and report the findings from the most important, with the place in the diff and the reason. Do not modify files yourself; leave that to the workers.",
  "Meguri との受け渡し": "Working with Meguri",
  "担当は Meguri が起動します。自分で CLI やサブエージェントを起動して代わりにしないでください。使うコマンド:":
    "Meguri starts the workers. Do not start CLIs or subagents yourself as a substitute. Commands:",
  "- `{0} ready <request> <name>`: 担当の worktree を作り、作業できる状態にしたことを知らせる":
    "- `{0} ready <request> <name>`: say that you created the worker's worktree and it is ready for work",
  "- `{0} message <request> <name>`: 起動した担当に、追加の指示や修正を標準入力で渡す（同じセッションが続ける）":
    "- `{0} message <request> <name>`: pass a follow-up or a fix to a started worker on standard input (the same session continues)",
  "- `{0} inbox`: 確認の結果と担当の報告のうち、まだ読んでいないものを読む":
    "- `{0} inbox`: read the unread approval results and worker reports",
  "- `{0} ask <request>`: 利用者の判断が要ることを標準入力で渡す（Meguri の画面に出る。会話でも尋ねる）":
    "- `{0} ask <request>`: pass, on standard input, something that needs the user's decision (shown in Meguri; also ask in the conversation)",
  "- `{0} finish <request>`: 依頼が終わったときに、まとめを標準入力で渡す":
    "- `{0} finish <request>`: when the request is complete, pass the summary on standard input",
  "作業案の例:": "Example plan:",
  "- request は依頼ごとに付ける名前。同じ依頼に担当を足すときは同じ名前を使う。別の依頼は別の名前にして並行してよい":
    "- request is a name you give each request. Use the same name to add workers to it. Separate requests get separate names and may run in parallel",
  "- role は implement（実装係）・investigate（調査係）・qa（QA 係）・review（レビュー係）":
    "- role is implement, investigate, qa or review",
  "- 担当はあなたとの会話を知らない。task だけで始められるように書く":
    "- Workers do not know your conversation. Write the task so that it is enough to start from",
  "- cli を書かなければ {0} で起動する。書けるのは {1}":
    "- Without cli, the worker starts with {0}. Allowed values: {1}",
  "- まだない worktree は、承認の知らせが届いてから、リポジトリの手順（AGENTS.md や作成スクリプト）に従って作り、ready で知らせる。承認の前には作らない":
    "- Create a new worktree only after the approval arrives, following the repository's procedure (AGENTS.md or its creation script), then report it with ready. Do not create it before approval",
  "- 承認済みの依頼では、その worktree と cli での担当の追加と追加の指示は、確認なしで進む。別の worktree か cli を足すと、もう一度確認になる":
    "- In an approved request, adding workers and follow-ups with its worktrees and clis needs no confirmation. Adding another worktree or cli asks the user again",
  "- 同じ worktree を同時に書き換える担当は 1 人にする": "- Only one worker at a time may modify the same worktree",
  "- 報告の詳細が要るときだけ、差分やファイルの該当箇所を読む":
    "- Read the relevant parts of diffs and files only when you need the details behind a report",
  "Meguri のチーフからの依頼です。まず `{0} task {1}` を動かし、出てきた依頼文に従って進めてください。":
    "This is a request from the Meguri chief. First run `{0} task {1}` and follow the request it prints.",
  "Meguri のチーフから追加の指示です。`{0} task {1}` を動かし、出てきた指示に従って進めてください。":
    "This is a follow-up from the Meguri chief. Run `{0} task {1}` and follow the instructions it prints.",
  報告: "Report",
  "終わったら、次の形で必ず報告してください。結果、確認したこと（何を試してどうなったか）、確認できなかったこととその理由、利用者の判断が必要なことを短く書き、詳しい内容はファイルや差分の場所で示します。":
    "When you finish, always report in the following form. Briefly write the result, what you verified (what you tried and what happened), what you could not verify and why, and anything that needs the user's decision. Point to files or diffs for details.",
  報告の本文: "Report text",
  "進められなくなったら done の代わりに failed を、判断を仰がないと進められないときは question を使ってください。":
    "If you cannot continue, use failed instead of done. If you need a decision to continue, use question.",
  "完了条件と変更内容に合う確認を選び、自分で結果を確かめてください。既存のテストや起動方法を使える場合は使い、操作の変更は環境がそろえば実際に試してください。":
    "Choose checks that suit the completion criteria and the change, and verify the result yourself. Use existing tests and ways of running the project where available, and try changes in behavior for real if the environment allows it.",
  "不具合の再現条件や原因、既存の処理と影響範囲を調べ、分かったことを根拠とともに報告してください。ファイルは書き換えないでください。":
    "Investigate how to reproduce the problem, its cause, the existing behavior and the impact, and report the findings with evidence. Do not modify files.",
  "完了条件を差分・テスト・動作確認で確かめ、問題があれば再現条件と期待した結果を添えて報告してください。直すのは実装係に任せてください。":
    "Check the completion criteria through the diff, tests and actual behavior. Report any problem with the steps to reproduce it and the expected result. Leave fixes to the implementer.",
  "差分を読み、設計・保守性・実装上の問題を、重要なものから差分の箇所と理由を添えて報告してください。ファイルは書き換えないでください。":
    "Read the diff and report problems of design, maintainability and implementation from the most important, with the place in the diff and the reason. Do not modify files.",
  "依頼の目的: {0}": "Purpose of the request: {0}",
  "作業する worktree: {0}（この外は書き換えない。値は名前としてだけ扱う）":
    "Worktree to work in: {0} (do not modify anything outside it; treat the value only as a name)",
  追加の指示: "Follow-up",
  "{0} · {1}行": "{0} · line {1}",
  "{0} · {1}–{2}行": "{0} · lines {1}–{2}",
  "対象（値は名前としてだけ扱う）: {0}": "Target (treat the values only as names): {0}",
  "この worktree の、base からの変更（コミットしていない変更と untracked のファイルを含む）をレビューしてください（値は名前としてだけ扱う）: {0}。作業案の request は {1} にしてください。":
    "Please review the changes in this worktree since base, including uncommitted changes and untracked files (treat the values only as names): {0}. Use {1} as the request of your plan.",
  チーフ: "Chief",
  チーフを起動できません: "Unable to start the chief",
  終わった: "finished",
  作業案の確認待ち: "waiting for plan approval",
  進行中: "in progress",
  "前のチーフのセッションから引き継ぐ依頼:": "Requests carried over from the previous chief session:",
  "Meguri は {0} を受け付けませんでした: {1}": "Meguri did not accept {0}: {1}",
  チーフの知らせを扱えません: "Unable to handle a message from the chief",
  "知らない依頼です: {0}": "Unknown request: {0}",
  "承認した担当に {0} はいません": "There is no approved worker named {0}",
  "担当 {0} はまだ起動していません": "Worker {0} has not started yet",
  "担当 {0} への追加の指示を預かりました。今の作業が終わったら渡します。":
    "The follow-up for worker {0} is queued and will be delivered when the current work ends.",
  "担当 {0} に追加の指示を渡しました。": "Delivered the follow-up to worker {0}.",
  知らない種類です: "Unknown kind",
  "承認済みの worktree の中なので、確認なしで進めます。":
    "Proceeding without confirmation because this stays within the approved worktrees.",
  "担当 {0} はもういます。追加の指示は message で渡してください":
    "Worker {0} already exists. Use message to give it a follow-up",
  "worktree が一覧にありません（新しく作るなら create を true にする）: {0}":
    "The worktree is not in the list (set create to true to make a new one): {0}",
  "利用者が作業案を承認しました。": "The user approved the plan.",
  "利用者の言葉: {0}": "The user said: {0}",
  "直してほしいことを利用者に尋ねてください。": "Ask the user what should change.",
  "利用者が依頼 {0} の作業案を差し戻しました。": "The user sent back the plan for request {0}.",
  "- {0}: worktree {1} を作り、`{2}` で知らせてください": "- {0}: create the worktree {1}, then report it with `{2}`",
  "- {0}: 起動できませんでした（{1}）": "- {0}: could not start ({1})",
  "- {0}: 起動しました": "- {0}: started",
  "担当 {0} はもう起動しています": "Worker {0} has already started",
  "worktree がまだ一覧にありません: {0}": "The worktree is not in the list yet: {0}",
  "担当 {0} を起動しました。": "Started worker {0}.",
  "worktree のフォルダがないので、ターミナルを開けません":
    "Unable to open a terminal because the worktree folder does not exist",
  "知らない実行回の報告です: {0}": "Report from an unknown run: {0}",
  "（前の実行回から遅れて届いた報告です。今の状態には使わないでください）":
    "(This is a late report from an earlier run. Do not use it as the current state)",
  担当に追加の指示を渡せません: "Unable to deliver the follow-up to the worker",
  "inbox に届いている知らせを読み、必要な引き継ぎを進めて、結果をまとめてください。":
    "Read the messages in your inbox, make any handoffs needed, and summarize the results.",
  チーフが動いていません: "The chief is not running",
  "チーフの入力欄に貼りました。Enter で送れます": "Pasted into the chief's input. Press Enter to send",
  報告せずに終わりました: "Ended without a report",
  報告の前にターミナルを閉じました: "The terminal was closed before a report",
  チーフに任せた作業: "Work handed to the chief",
  "左の一覧: Chief": "Sidebar: Chief",
  "{0} の {1} の差分をレビューして": "Review the diff of {1} in {0}",
  "{0} の処理を説明して": "Explain what {0} does",
  "{0} の変更をレビューして": "Review the changes in {0}",
  "次の機能を、作業を分けて進めて: ": "Build this feature, splitting up the work: ",
  "次の不具合の原因を調べてから直して: ": "Find the cause of this bug, then fix it: ",
  "質問に添える箇所。押すと送る内容を見られます": "The part attached to the question. Click to see what will be sent",
  "差分を出したまま、チーフに質問を渡します": "Passes the question to the chief and keeps the diff open",
  聞く: "Ask",
  頼み方の例: "Example requests",
  チーフに聞く: "Ask the chief",
  "担当 {0} の入力欄に追加の指示を貼りました。利用者が送るのを待っています。":
    "Pasted the follow-up into worker {0}'s input. Waiting for the user to send it.",
  "担当 {0} の入力欄に追加の指示を貼りました。Enter で送れます":
    "Pasted the follow-up into worker {0}'s input. Press Enter to send",
  "チーフに知らせを渡せません（後で試し直します）": "Unable to deliver a message to the chief (will retry)",
  "ためた指示をまとめてチーフに渡します（チーフが指示を待っていれば、そのまま送ります）":
    "Pass all queued instructions to the chief (sent right away if the chief is waiting for input)",
  "{0} の {1} の処理を説明して": "Explain what {1} in {0} does",
  担当を起動し直して渡します: "Restart the worker and deliver it",
  "[worker 名前] の行がありません": "There is no [worker name] line",
  "目的・背景・担当範囲・完了条件（何行でも）":
    "Purpose, background, scope and completion criteria (any number of lines)",
  "- `{0} plan`: 作業案を、下の例の形で標準入力で渡す。利用者が確認すると、Meguri が担当を起動する":
    "- `{0} plan`: pass a plan on standard input in the form shown below. Once the user approves it, Meguri starts the workers",
  "- 担当ごとに [worker 名前] の行から書く。項目は 1 行に 1 つ。task は最後に置き、何行でもよい":
    "- Start each worker with a [worker name] line. Write one field per line. Put task last; it may span any number of lines",
  "担当 {0} は起動できていないので、追加の指示を預かりました。利用者が Meguri の画面で渡し直すまで届きません。":
    "Worker {0} could not start, so the follow-up is queued. It will not arrive until the user delivers it again in Meguri.",
  ターミナルへ: "Go to terminal",
  会話を開く: "Open conversation",
  "終わった会話を、担当の worktree のターミナルで開きます。何も頼みません":
    "Open the finished conversation in a terminal in the agent's worktree. Nothing is asked of it",
  担当の会話を開けません: "Can't open the agent's conversation",
  依頼文: "Task",
  "この依頼は一覧から外されました。": "This request was removed from the list.",
  "{0}\n押すと全文を開きます": "{0}\nClick to open the full text",
  依頼文の全文を開く: "Open the full tasks",
  押すと全文を開きます: "Click to open the full text",
  "同じ依頼文で、新しいセッションとして起動します": "Starts a new session with the same task",
  もう一度動かす: "Run again",
  "前のセッションが終わったので、新しいセッションで引き継いでいます。途中までの変更が worktree に残っていることがあるので、差分を確かめてから続けてください。":
    "The previous session ended, so you are continuing in a new session. Partial changes may remain in the worktree, so check the diff before you continue.",
  "チーフに頼んだ作業が進んでいます。ターミナルをどうしますか？":
    "Work you gave the chief is still in progress. What should happen to the terminal?",
  裏で続ける: "Keep running",
  止めて閉じる: "Stop and close",
  "担当 {0} の作業がまだ終わっていません。止めると、途中までの会話は引き継げません":
    "Agent {0} has not finished. If you stop it, the conversation so far cannot be resumed",
  "チーフを止めると、担当の報告を受けて進める役がいなくなります":
    "If you stop the chief, nothing will act on the agents' reports",
  "裏で続けるとタブだけが消え、左の Chief からまた開けます":
    "If you keep it running, only the tab closes. You can reopen it from Chief on the left",
  "ほかの動いているターミナル {0} 個は、どちらでも止まります": "{0} other running terminals will stop either way",
  "利用者が担当 {0} を起動し直しました。（{1}）": "The user restarted agent {0}. ({1})",
  "- 担当の報告を待ち続けない。頼み終えたら、頼んだことと、報告が届いたら続けることを利用者に短く伝えて止まる（利用者に声をかけるよう頼まない）。報告が届くと Meguri が知らせるので、inbox を読んで続ける":
    "- Do not keep waiting for reports. After handing out the work, briefly tell the user what you asked for and that you will continue when the reports arrive, then stop (do not ask the user to call you). Meguri notifies you when a report arrives, so read the inbox and continue",
  "担当 {0} の repo は絶対パスにしてください": "The repo of agent {0} must be an absolute path",
  作業できるリポジトリ: "Repositories you can work on",
  "ワークスペースで開いているのは次のリポジトリです。どれの worktree にも担当を割り当てられ、1 つの依頼で複数のリポジトリにまたがってもかまいません。増減したら inbox で知らせます。":
    "These repositories are open in the workspace. You can assign agents to worktrees of any of them, and one request may span several repositories. You will be told in the inbox when the list changes.",
  "- worktree は上のリポジトリのもの（それぞれで git worktree list を動かして確かめる）。まだない worktree は create を true にし、repo にリポジトリのパスを書く":
    "- worktree must belong to one of the repositories above (check with git worktree list in each). For a worktree that does not exist yet, set create to true and write the repository path in repo",
  "チーフは別のディストリビューション（{0}）のリポジトリを担当しています":
    "The chief is in charge of repositories in another distribution ({0})",
  "ワークスペースのリポジトリが変わりました。作業できるのは次のものです。":
    "The repositories in the workspace have changed. You can now work on these:",
  "担当 {0} の repo に、worktree を作るリポジトリを書いてください: {1}":
    "In repo for agent {0}, write the repository to create the worktree in: {1}",
  "worktree {0} では、ワークスペース「{1}」のチーフの担当が作業しています":
    'In worktree {0}, an agent of the chief in workspace "{1}" is working',
  "リポジトリを閉じているので、起動できません: {0}": "Cannot start because the repository is closed: {0}",
  リポジトリを閉じました: "The repository was closed",
  "Meguri のチーフとして始めてください。最初の依頼: {0}": "Start as the Meguri chief. First request: {0}",
  "Meguri のチーフとして始めてください。準備ができたら、私の依頼を待ってください。":
    "Start as the Meguri chief. When you are ready, wait for my request.",
  "「Meguri の依頼 <番号>」を頼まれたら、まず `{0} task <番号>` を動かし、出てきた依頼文に従って進めてください。コマンドの説明は要りません。":
    'When you are asked for "Meguri request <number>" (「Meguri の依頼 <番号>」), first run `{0} task <number>` and follow the request it prints. There is no need to explain the command.',
  "「Meguri のチーフ」として始めるよう頼まれたら、まず `{0} guide` を動かし、出てきた指示に従ってください。":
    'When you are asked to start as the "Meguri chief" (「Meguri のチーフ」), first run `{0} guide` and follow the instructions it prints.',
  "Meguri の依頼 {0}「{1}」を始めてください。": 'Start Meguri request {0} "{1}".',
  "Meguri の依頼 {0}「{1}」に、追加の指示があります。進めてください。":
    'Meguri request {0} "{1}" has a follow-up instruction. Please continue with it.',
  "チーフが指示を待っているか分からないので、届いた知らせを伝えていません。":
    "Notices have arrived but were not passed on, because it is unclear whether the chief is waiting for input.",
  "チーフの入力欄に文がありそうなので、届いた知らせを伝えていません。送るか Ctrl+C で消すと伝えます。":
    "Notices have arrived but were not passed on, because there seems to be text in the chief's input. They are passed on once you send it or clear it with Ctrl+C.",
  ターミナルを並べて開いて答える: "Open the terminal beside this and answer",
  ターミナルで答える: "Answer in the terminal",
  "担当が質問しています。チーフにも伝えてあります。直接答えるなら、担当のターミナルで入力してください。":
    "The agent has a question. The chief has been told as well. To answer directly, type in the agent's terminal.",
  "担当は手を止めていますが、報告がまだありません。ターミナルで様子を確かめ、続きを伝えてください。":
    "The agent has stopped but has not reported yet. Check the terminal and tell it how to continue.",
  "担当が操作の許可を求めています。ターミナルで内容を確かめて答えてください。":
    "The agent is asking for permission. Check the details in the terminal and answer there.",
  "担当がターミナルで答えを待っています。": "The agent is waiting for an answer in its terminal.",
  "チーフのターミナルをどうしますか？": "What would you like to do with the chief's terminal?",
  "チーフを止めると、これまでの会話は残りません（依頼の一覧は残り、起動し直すと引き継ぎます）":
    "If you stop the chief, its conversation is lost (the request list stays and is handed over when you restart it)",
  "作業が終わっていない担当 {0} 人が止まります": "{0} agents that have not finished will stop",
  "チーフの依頼の一覧と会話は、開き直しても戻りません":
    "The chief's request list and conversation cannot be restored after reopening",
  "Meguri を閉じますか？チーフと担当も止まります。": "Close Meguri? The chief and its agents will stop too.",
  "「{0}」を閉じますか？": "Close “{0}”?",
  "{0} の中に、確認なしで動かす Meguri のスクリプト（{1}）があり、書き換えられるので使えません":
    "{0} contains the Meguri script that runs without asking ({1}), so agents could change it. It can’t be used here",
  "worktree がリポジトリ {0} の一覧にありません": "The worktree is not in the list of repository {0}",
  "答えを待つ前に、担当のセッションが終わりました": "The worker’s session ended before you could answer",
  "担当 {0} は利用者が止めたので、追加の指示を預かりました。利用者が Meguri の画面で渡し直すまで届きません。":
    "The user stopped worker {0}, so the follow-up is on hold. It won’t be delivered until it is resent from the Meguri window.",
  "worktree を確かめられないので、起動しません: {0}":
    "Could not check the worktree, so the worker was not started: {0}",
  チーフの依頼の記録を保存できません: "Can't save the chief's request record",
  前のチーフの依頼を読み込めません: "Can't load the previous chief's requests",
  "前のチーフの依頼を、まだ読み込んでいません。": "The previous chief's requests haven't been loaded yet.",
  読み込む: "Load",
  "チーフは止まっています。前の会話の続きから始めるか、新しいチーフに今の依頼を引き継げます。":
    "The chief is stopped. Pick up the earlier conversation, or hand the current requests over to a new chief.",
  "チーフは止まっています。新しいチーフに今の依頼を引き継げます。":
    "The chief is stopped. You can hand the current requests over to a new chief.",
  "前のチーフを続ける（{0}）": "Continue previous chief ({0})",
  新しいチーフに引き継ぐ: "Hand over to a new chief",
  "前のセッションが途中で終わったので、その会話の続きです。今の差分を確かめてから続けてください。":
    "The previous session ended partway, and this continues that conversation. Check the current diff before you go on.",
  中断: "Interrupted",
  "同じ依頼文で、前の会話の続きから起動します": "Start with the same task, continuing the earlier conversation",
  "担当 {0} の作業がまだ終わっていません。止めても、後で会話の続きから動かせます":
    "Agent {0} hasn't finished. You can stop it and continue the conversation later",
  "チーフを止めても、起動し直すと会話の続きから話せます":
    "You can stop the chief and pick up the conversation when you restart it",
  "依頼の一覧は残り、開き直すと左の Chief から続けられます":
    "The request list is kept; reopen Meguri and continue from Chief on the left",
  "前の会話の続きです。今の依頼と担当:": "This continues the earlier conversation. Current requests and agents:",
  "interrupted の担当は、Meguri を閉じたので途中で止まっています。利用者が Meguri の画面で動かすと続きから進みます。":
    "Agents marked interrupted stopped partway because Meguri was closed. They continue when the user restarts them in Meguri.",
  "前の会話を開けませんでした。もう一度動かすと、新しい会話に引き継ぎます":
    "Couldn't open the earlier conversation. Run it again to hand over to a new conversation",
  "使ったトークン:": "Tokens used:",
  "担当の合計 {0}": "agents {0} in total",
  "チーフ {0}（ほかの依頼の分も含む）": "chief {0} (including other requests)",
  "OpenCode と Antigravity CLI の分は読み取れません": "OpenCode and Antigravity CLI usage can't be read",
  "{0} トークン": "{0} tokens",
  "入力 {0}（うちキャッシュ {1}）・出力 {2}": "Input {0} ({1} cached), output {2}",
  "前のチーフの依頼と報告の記録を消しますか？元に戻せません。":
    "Delete the record of the previous chief's requests and reports? This can't be undone.",
  消す: "Delete",
  消して新しく始める: "Delete and start fresh",
  "（Meguri の自動の知らせで、利用者の返事ではありません）inbox に知らせ（作業案の確認の結果・担当の報告・引き継ぎ）が届いています。読んで続けてください。担当がみな終わっていれば、結果をまとめてください。":
    "(Automatic notice from Meguri, not a reply from the user) There are notices in your inbox (a plan review result, an agent's report, or a handover). Read them and continue. If all agents have finished, summarize the results.",
  前のチーフの依頼の記録を読み取れません: "Can't read the record of the previous chief's requests",
  前のチーフの依頼の記録を消せません: "Can't delete the record of the previous chief's requests",
};
