import type { AgentStatus } from "$lib/domain/agentStatus";
import type { AgentCli } from "$lib/domain/agent";
import type { DiffBase } from "$lib/domain/changes";
import type { FindQuery } from "$lib/domain/find";
import type { Change } from "$lib/ipc/files";
import type { RepoStatus, Worktree, PullRequest } from "$lib/ipc/git";

/**
 * エージェントに依頼を渡して起動したターミナルが、開いてディストリビューションが決まったら書く worktree のメモ。
 * pending は作成を頼んだ worktree のメモ（一覧に出るまで消さない）、ifEmpty はメモが空のときだけ書く依頼の要約
 */
export interface AgentNote {
  path: string;
  text: string;
  mode: "pending" | "ifEmpty";
  /** 頼んだ順の番号（同じ worktree に続けて頼んだとき、後の依頼のメモを、遅れて開いた前の依頼で上書きしない） */
  seq?: number;
}

/** 「前回の会話を続ける」の案内 */
export interface ResumeOffer {
  cli: AgentCli;
  /** 会話を選ぶ画面を開く（前回、同じ worktree で同じ CLI を複数動かしていた） */
  several: boolean;
  /** CLI が動いていたディストリビューション */
  distro: string | null;
  /** 押して、新しいターミナルが動き出すのを待っている（案内は出さないが、動き出したと分かるまで残して保存する） */
  pending?: boolean;
}

/** 指示の送り先にできるターミナル（{@link WorkspaceTerminals.agentTargets}） */
export interface AgentTerminals {
  /** その worktree で動いているターミナル */
  terms: TermTab[];
  /** 最初に選んでおくもの（なければ null。新しくエージェントを起動して渡す） */
  preferred: TermTab | null;
  /** 同じリポジトリのほかの worktree のターミナル。name は worktree の名前 */
  others: { term: TermTab; name: string }[];
}

/** worktree の中の 1 つのターミナル */
export interface TermTab {
  id: number;
  /** シェルが設定したタイトル（OSC 0/2）。未設定なら空 */
  title: string;
  /** プリセットから開いたタブに出す名前 */
  presetName: string | null;
  /** 既定の名前（ターミナル 1、2…） */
  sequence: number;
  exited: boolean;
  /** 見ていない間に出力があった */
  unread: boolean;
  /** 最後に出力があった時刻（ms。間引いて記録する）。まだなければ null */
  lastOutput: number | null;
  /** シェルを動かしているディストリビューション（開いたときに決まる）。分からなければ null */
  distro: string | null;
  /**
   * 開くときに使うディストリビューション（リポジトリが既定のものを指していても、これで開く。片付けの依頼のように、状態を
   * 取ったディストリビューションで動かしたいとき）。リポジトリのものに従うなら null
   */
  pinnedDistro: string | null;
  /**
   * 動かしているエージェントの CLI（起動プリセット・依頼・「前回の会話を続ける」で起動したもの、または状態の知らせで
   * 名乗ったもの）。分からなければ null
   */
  cli: AgentCli | null;
  /**
   * 前回この位置のターミナルで動かしていた CLI（開き直したときに「前回の会話を続ける」を出す）。several は、前回同じ
   * worktree で同じ CLI を複数動かしていた（開き直したときに決める）。出さなければ null
   */
  resume: ResumeOffer | null;
  /**
   * 「前回の会話を続ける」で開いたターミナルなら、案内を出していたターミナル（動き出したと分かるまで、元の案内を
   * 残しておき、開けなかったら戻すため）。元のターミナルと置き換えたときは、案内を引き継いだ自分の id
   */
  resumeFrom: number | null;
  /** 利用者が何か入力した・貼った（入力のないシェルなら、前回の会話を続けるターミナルと置き換えてよい） */
  touched: boolean;
  /** 表から外れた回数（ファイルのドロップで、パスを直している間に一度でも外れたら貼らないために数える） */
  hidden: number;
  /**
   * シェルを開いたら書くメモ（エージェントを起動したときの依頼）。CLI が実際に動くディストリビューションのメモにする
   * ため、開くまで待つ。書いたら null
   */
  note: AgentNote | null;
  /** 中のプログラムが知らせた状態（OSC 7501）。知らせがなければ null */
  status: AgentStatus | null;
  /** チーフ・担当の hook が知らせた状態（status がないときに、指示を待っているかを決めるのに使う）。なければ null */
  hookState: "idle" | "working" | null;
  /** 出している区画。どの区画にもなければ null（裏で動き続けている） */
  pane: number | null;
  /** 表に出ているターミナルにもキー入力を戻せるよう、対応待ちに移るたびに更新する */
  focusRequest: number;
  /** 起動時に実行するコマンド。なければ null */
  command: string | null;
  /**
   * エージェントが動いているとみなす（状態を知らせてきた、またはエージェントの CLI を起動するコマンドで開いた）。
   * シェルが終わったら外す。シェルに戻っただけでは分からないので、送り先を選ぶときの目安にだけ使う
   */
  agent: boolean;
  /** 入力欄に貼る文（差分からエージェントへの指示）。submit があれば Enter も押し、押せたかを渡して呼ぶ。貼ったら null に戻す */
  paste: { id: number; text: string; submit?: (sent: boolean) => void } | null;
  /** 入力欄に、まだ送っていない文があるかもしれない（打った・貼った後、CLI が作業を始めるまで。自動で送る文と混ぜない） */
  draft: boolean;
}

/** 区画のファイル・差分のタブ */
export type DocTab =
  | {
      id: number;
      kind: "file";
      repoId: number;
      /** WSL の絶対パス */
      path: string;
      /** 開いたときに移る行（1 から） */
      line: number | null;
      /** 行に移るよう頼んだ回数（同じ行を開き直したときも、その行に移り直すため） */
      reveal: number;
      /** 全文検索から開いたときの探した語（強調して、行の一致を選ぶ）。保存しない */
      find: FindQuery | null;
      /** 保存していない変更がある */
      dirty: boolean;
      /** シンボリックリンクをたどって開いたときの、リンク先の WSL のパス（保存はこちらにする）。保存しない */
      real?: string | null;
      /** 仮のタブ（一覧で 1 回クリックして開いた。次に開いたもので入れ替わる） */
      preview: boolean;
    }
  | {
      id: number;
      kind: "diff";
      repoId: number;
      /** 差分を取る worktree */
      worktree: string;
      /** リポジトリのルートからのパス */
      path: string;
      /** 名前を変えたときの元のパス */
      orig: string | null;
      /** 変更の種類（M・A・D・R・U・C） */
      status: Change["kind"];
      /** 比べる相手。null なら HEAD（ブランチの変更から開いたときは分岐点） */
      base: DiffBase | null;
      dirty: false;
      preview: boolean;
    }
  | {
      id: number;
      /** チーフに頼んだ依頼（作業案・まとめ・担当の報告の全文）。開き直したときは記録を後から読むので、保存しない */
      kind: "request";
      repoId: number;
      /** 依頼の名前 */
      path: string;
      title: string;
      dirty: false;
      preview: false;
    };

/** 区画。1 つの worktree のターミナルと、開いたファイル・差分を出す */
export interface Pane {
  id: number;
  repoId: number;
  /** 出している worktree のパス */
  path: string;
  /** 選んでいるターミナル（ファイルのタブを出している間も覚えておく） */
  activeTermId: number | null;
  /** ファイル・差分のタブ（worktree を切り替えても残す） */
  docs: DocTab[];
  /** 画面に出しているファイル・差分のタブ。null ならターミナルを出す */
  activeDocId: number | null;
  /** ファイル内検索の語と条件。null なら検索バーを閉じている。区画のファイル間で引き継ぐ */
  fileFind: FindQuery | null;
}

/** worktree（git でなければフォルダ）ごとのターミナル */
export interface TermGroup {
  path: string;
  terms: TermTab[];
  /** 最後に選んだターミナル（区画に出し直すときに選ぶ） */
  activeTermId: number | null;
  /** ターミナルの既定の名前に付ける番号 */
  seq: number;
}

/** 上段のタブ 1 つ */
export interface Repo {
  id: number;
  /** null なら既定のディストリビューション */
  distro: string | null;
  /** WSL 側のパス。git ならメインの作業ツリー */
  path: string;
  status: RepoStatus | null;
  /**
   * フォルダ 1 つとして開いた後に、git のリポジトリの中と分かった（開いたときは git がなかった）ときの、
   * リポジトリの作業ツリーのルート。git の機能はそのリポジトリを開くと使える
   */
  enclosingRepo: string | null;
  /** 状態を取れなかったときのエラー */
  error: string;
  fetchError: string;
  /** 自動 fetch を、リポジトリの設定に通信のための外部コマンドなどの指定があるので止めている（手動の fetch はできる） */
  autoFetchBlocked: boolean;
  /** 最後に fetch を試みた時刻（ms） */
  fetchedAt: number | null;
  fetching: boolean;
  /** 手元の branch に対応する GitHub の PR（fetch と一緒に取る。取れなければ前のまま） */
  pullRequests: PullRequest[];
  /** pullRequests を取った問い合わせの番号（後から始めたものほど大きい）。まだ取れていなければ 0 */
  pullRequestsSeq: number;
  /**
   * マウスを worktree の一覧に乗せている間の並び（worktree のパス）。null なら新しいコミットの順。
   * 一覧の表示とキーで worktree を移る順の両方が使う
   */
  worktreeOrder: string[] | null;
  /** 実行中の操作（pull など）。なければ空 */
  busy: string;
  /** 実行中の操作をしている worktree のパス（一覧のその行に印を出す）。なければ null */
  busyPath: string | null;
  /** 終わったばかりの操作（worktree ごとに最後の 1 件。一覧のその worktree の行に、しばらく結果の印を出す） */
  results: { id: number; path: string; label: string; ok: boolean }[];
  /** 選んでいる worktree のパス */
  selected: string;
  groups: TermGroup[];
}

/** ステータスバーに出す知らせ */
export interface Notice {
  text: string;
  error: boolean;
  /** マウスを乗せたときに出す全文 */
  detail: string;
}

/** 左の一覧（worktree モード）の 1 項目 */
export interface WorktreeItem {
  path: string;
  /** git の情報。git でないフォルダなら null */
  wt: Worktree | null;
  /** 一覧から消えたが、ターミナルが残っている */
  missing: boolean;
}
