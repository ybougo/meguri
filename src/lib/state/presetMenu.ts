import { tr } from "$lib/i18n/i18n.svelte";
import { AGENT_CLIS, AGENT_NAMES } from "$lib/domain/agent";
import type { MenuItem } from "$lib/domain/menu";
import { isTerminalCommand } from "$lib/domain/settings";
import type { TerminalPreset } from "$lib/ipc/settings";

/** 標準の起動プリセット（WSL 側で見つかったものだけ選べる） */
export const BUILTIN_PRESETS: TerminalPreset[] = AGENT_CLIS.map((cli) => ({ name: AGENT_NAMES[cli], command: cli }));

export interface PresetMenuOptions {
  /** WSL 側で見つかった標準のコマンド。確認中は undefined、確認できなければ null */
  available: string[] | null | undefined;
  /** 確認の結果（確認中に選ばれたときは、終わってから開く） */
  checked: Promise<string[] | null>;
  /** リポジトリの起動プリセット */
  custom: TerminalPreset[];
  /** ターミナルを開く（preset がなければシェル） */
  launch: (preset?: TerminalPreset) => void;
  /** 標準のプリセットを開けなかった */
  onunavailable: (message: string) => void;
  /** リポジトリのプリセットを編集する */
  onedit: () => void;
}

/** 区画のターミナルの + で開く起動メニュー */
export function presetMenuItems(o: PresetMenuOptions): MenuItem[] {
  return [
    { label: tr("シェル"), action: () => o.launch() },
    ...BUILTIN_PRESETS.map((preset) => {
      const disabled = !o.available?.includes(preset.command);
      return {
        label: preset.name,
        action: () => {
          // 更新中の結果を表示している間に選ばれた場合は、確認が終わってから開く
          void o.checked.then((commands) => {
            if (commands?.includes(preset.command)) o.launch(preset);
            else o.onunavailable(`${preset.name}: ${tr(commands === null ? "確認できません" : "未インストール")}`);
          });
        },
        disabled,
        hint: disabled
          ? o.available === undefined
            ? tr("確認中…")
            : o.available === null
              ? tr("確認できません")
              : tr("未インストール")
          : undefined,
      };
    }),
    ...o.custom
      .filter((preset) => isTerminalCommand(preset.command))
      .map((preset) => ({ label: preset.name, action: () => o.launch(preset) })),
    "separator",
    { label: tr("リポジトリのプリセットを編集…"), action: o.onedit },
  ];
}
