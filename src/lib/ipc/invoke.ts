import { invoke } from "@tauri-apps/api/core";
import type { Commands } from "./commands";
import type { ErrorCode } from "./bindings/ErrorCode";

/**
 * バックエンドのエラー。画面は種類（code）で見分け、文（message）は表示にだけ使う
 * （文は表示言語や git の版で変わるので、文の中身で判定しない）
 */
export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }

  /** エラーの表示はどこも String(e) で作るので、文だけを返す */
  override toString(): string {
    return this.message;
  }
}

/** バックエンドのエラーか。code を渡したときは、その種類か */
export function isAppError(e: unknown, code?: ErrorCode): e is AppError {
  return e instanceof AppError && (code === undefined || e.code === code);
}

/** invoke が投げた値を AppError にする（バックエンドは { code, message } を返す。それ以外は other） */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (typeof e === "object" && e !== null && "code" in e && "message" in e) {
    const { code, message } = e as { code: unknown; message: unknown };
    if (typeof code === "string" && typeof message === "string") return new AppError(code as ErrorCode, message);
  }
  return new AppError("other", e instanceof Error ? e.message : String(e));
}

/**
 * 起動したときに分かった既定のディストリビューションの名前。既定のものを指す（distro が null の）呼び出しは、この名前で
 * 呼ぶ（アプリを開いたまま WSL の既定を切り替えても、git・ターミナル・ファイルが別々のディストリビューションを指さない
 * ように）。分からなければ null（そのときは wsl.exe の既定に任せる）
 */
let defaultDistro: string | null = null;

export function pinDefaultDistro(distro: string | null) {
  defaultDistro = distro;
}

/**
 * null が「分からない」を表すコマンド（既定を調べる wsl_home、落としたファイルを貼る先のディストリビューションが
 * 分からないことを表す dropped_paths）。これらは既定の名前にしない
 */
const NULL_IS_UNKNOWN = new Set(["wsl_home", "dropped_paths"]);

/** distro（とターミナルを開く req.distro）が null なら、起動したときの既定の名前にする（NULL_IS_UNKNOWN は除く） */
function withDistro(command: string, args: unknown): unknown {
  if (defaultDistro === null || NULL_IS_UNKNOWN.has(command) || typeof args !== "object" || args === null) return args;
  const a = args as Record<string, unknown>;
  if (a.distro === null) return { ...a, distro: defaultDistro };
  const req = a.req as Record<string, unknown> | undefined;
  if (typeof req === "object" && req !== null && req.distro === null)
    return { ...a, req: { ...req, distro: defaultDistro } };
  return args;
}

/**
 * バックエンドのコマンドを呼ぶ。コマンド名と引数は Commands で型を決めているので、打ち間違えると型の検査で分かる
 * （Rust の Option の引数は、名前を間違えると黙って None になるため）。失敗は AppError で投げる
 */
export async function call<K extends keyof Commands>(
  command: K,
  ...args: Commands[K]["args"] extends Record<string, never> ? [] : [Commands[K]["args"]]
): Promise<Commands[K]["result"]> {
  try {
    return await invoke<Commands[K]["result"]>(command, withDistro(command, args[0]) as Commands[K]["args"]);
  } catch (e) {
    throw toAppError(e);
  }
}
