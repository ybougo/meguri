import { call } from "./invoke";
import type { ChiefBox } from "./bindings/ChiefBox";
import type { ChiefFile } from "./bindings/ChiefFile";
import type { ChiefPoll } from "./bindings/ChiefPoll";
import type { TokenUsage } from "./bindings/TokenUsage";
import type { UsageSession } from "./bindings/UsageSession";

export type { ChiefBox } from "./bindings/ChiefBox";
export type { ChiefFile } from "./bindings/ChiefFile";
export type { ChiefMessage } from "./bindings/ChiefMessage";
export type { ChiefPoll } from "./bindings/ChiefPoll";
export type { ChiefState } from "./bindings/ChiefState";
export type { TokenUsage } from "./bindings/TokenUsage";

/** チーフとの受け渡しのフォルダを用意し（places はエージェントが作業する場所。スクリプトがその中になるなら失敗する）、CLI が動かすスクリプトと合わせてパスを返す */
export function chiefOpen(distro: string | null, id: string, places: string[]): Promise<ChiefBox> {
  return call("chief_open", { distro, id, places });
}

/** チーフと担当からの知らせを待つ（届かなければ、しばらくして空で返る）。done は受け取り終えた知らせの名前 */
export function chiefPoll(distro: string | null, id: string, done: string[], unread: number): Promise<ChiefPoll> {
  return call("chief_poll", { distro, id, done, unread });
}

export function chiefWrite(distro: string | null, id: string, files: ChiefFile[]): Promise<void> {
  return call("chief_write", { distro, id, files });
}

/** 依頼の記録（なければ空） */
export function chiefLoad(distro: string | null, id: string): Promise<string> {
  return call("chief_load", { distro, id });
}

/** 会話ごとに使ったトークン数（記録の見つからない会話は含まない） */
export function chiefUsage(distro: string | null, sessions: UsageSession[]): Promise<TokenUsage[]> {
  return call("chief_usage", { distro, sessions });
}

export function chiefClose(distro: string | null, id: string): Promise<void> {
  return call("chief_close", { distro, id });
}
