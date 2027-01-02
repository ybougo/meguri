<script lang="ts">
  import { getLanguage, setLanguage, tr } from "$lib/i18n/i18n.svelte";
  import { onMount } from "svelte";
  import { AGENT_CLIS, AGENT_NAMES, type AgentCli } from "$lib/domain/agent";
  import { getTheme, setTheme, themeLabel, THEMES } from "$lib/state/theme.svelte";
  import { FETCH_INTERVALS, TERMINAL_FONT_SIZE, type Preferences } from "$lib/state/preferences.svelte";

  interface Props {
    prefs: Preferences;
    onclose: () => void;
  }
  let { prefs, onclose }: Props = $props();

  let dialog: HTMLDialogElement;

  onMount(() => dialog.showModal());

  function fetchLabel(min: number): string {
    return min === 0 ? tr("自動では fetch しない") : tr("{0} 分ごと", min);
  }

  /** 保存した間隔が選択肢にないとき（設定ファイルを手で書いたなど）も、今の値を選べるよう並べる */
  const intervals = $derived(
    FETCH_INTERVALS.includes(prefs.fetchIntervalMin)
      ? FETCH_INTERVALS
      : [...FETCH_INTERVALS, prefs.fetchIntervalMin].sort((a, b) => a - b),
  );
</script>

<!-- 変えたものはその場で反映して保存する（保存のボタンはない）。Esc か「閉じる」で閉じる -->
<dialog bind:this={dialog} aria-labelledby="settings-heading" {onclose}>
  <h2 id="settings-heading">{tr("設定")}</h2>
  <div class="grid">
    <!-- 表示言語の見出しは、どの言語を選んでいても Language にする（読めない言語にしてしまっても戻せるように） -->
    <label for="settings-language">Language</label>
    <select
      id="settings-language"
      value={getLanguage()}
      onchange={(e) => {
        setLanguage(e.currentTarget.value === "en" ? "en" : "ja");
        prefs.scheduleSave(true);
      }}
    >
      <option value="ja" lang="ja">日本語</option>
      <option value="en" lang="en">English</option>
    </select>

    <span id="settings-theme">{tr("画面の明るさ")}</span>
    <div class="radios" role="radiogroup" aria-labelledby="settings-theme">
      {#each THEMES as t (t)}
        <button
          role="radio"
          aria-checked={getTheme() === t}
          class:on={getTheme() === t}
          onclick={() => {
            setTheme(t);
            prefs.scheduleSave(true);
          }}
        >
          {themeLabel(t)}
        </button>
      {/each}
    </div>

    <label for="settings-fetch">{tr("自動 fetch")}</label>
    <select
      id="settings-fetch"
      value={prefs.fetchIntervalMin}
      onchange={(e) => prefs.setFetchInterval(Number(e.currentTarget.value))}
    >
      {#each intervals as min (min)}<option value={min}>{fetchLabel(min)}</option>{/each}
    </select>

    <label for="settings-agent">{tr("AI に頼むときの CLI")}</label>
    <select
      id="settings-agent"
      value={prefs.agentCli}
      onchange={(e) => {
        const cli = AGENT_CLIS.find((c) => c === e.currentTarget.value);
        if (cli) prefs.setAgentCli(cli as AgentCli);
      }}
    >
      {#each AGENT_CLIS as c (c)}<option value={c}>{AGENT_NAMES[c]}</option>{/each}
    </select>

    <label for="settings-font">{tr("ターミナルの文字の大きさ")}</label>
    <div class="font">
      <input
        id="settings-font"
        type="number"
        min={TERMINAL_FONT_SIZE.min}
        max={TERMINAL_FONT_SIZE.max}
        value={prefs.terminalFontSize}
        oninput={(e) => {
          // 打っている途中も、範囲に入る値ならその場で反映する（閉じずにアプリを終えても保存されるように）
          const size = e.currentTarget.valueAsNumber;
          if (size >= TERMINAL_FONT_SIZE.min && size <= TERMINAL_FONT_SIZE.max) prefs.setTerminalFontSize(size);
        }}
        onchange={(e) => {
          prefs.setTerminalFontSize(e.currentTarget.valueAsNumber);
          e.currentTarget.value = String(prefs.terminalFontSize);
        }}
      />
      <span>px</span>
    </div>
  </div>
  <p class="note">
    {tr("変えたものはすぐに反映して保存します。AI に頼むときの CLI は、頼むときに選び直したものにも変わります。")}
  </p>
  <footer>
    <button onclick={() => dialog.close()}>{tr("閉じる")}</button>
  </footer>
</dialog>

<style>
  dialog {
    width: min(460px, calc(100% - 32px));
    padding: 16px 20px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 16px 40px var(--shadow);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 20%);
  }
  h2 {
    margin: 0 0 14px;
    font-size: 16px;
  }
  .grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 10px 14px;
    align-items: center;
  }
  .radios {
    display: flex;
    gap: 4px;
  }
  .radios button.on {
    background: var(--accent);
    color: var(--accent-text);
  }
  .font {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .font input {
    width: 5em;
  }
  .note {
    margin: 14px 0 0;
    color: var(--muted);
    font-size: 12px;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    margin-top: 14px;
  }
</style>
