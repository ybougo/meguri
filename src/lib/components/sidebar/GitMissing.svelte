<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";

  interface Props {
    /** git がないことの知らせ（ディストリビューション名を含む） */
    text: string;
    /** git を入れるコマンド。ディストリビューションの種類が分からなければ null */
    install: string | null;
    /** 入れるコマンドを新しいターミナルで動かす */
    oninstall: () => void;
    oncopy: (text: string) => void;
  }
  let { text, install, oninstall, oncopy }: Props = $props();
</script>

<!-- WSL に git がないときの案内。git の管理外のフォルダとは分け、入れ方を出す -->
<section role="status">
  <p class="title">⚠ {text}</p>
  <p>{tr("branch・worktree・変更の一覧・fetch などの git の機能は使えません。ターミナルとファイルは使えます。")}</p>
  {#if install}
    <p>{tr("このディストリビューションでは、次のコマンドで入れられます:")}</p>
    <code>{install}</code>
    <div class="actions">
      <button onclick={oninstall}>{tr("ターミナルで入れる")}</button>
      <button onclick={() => oncopy(install)}>{tr("コピー")}</button>
    </div>
  {:else}
    <p>{tr("ディストリビューションのパッケージ管理で git を入れてください。")}</p>
  {/if}
  <p class="muted">{tr("入れると、git の機能を自動で使えるようになります。")}</p>
</section>

<style>
  section {
    margin: 0 8px 8px;
    padding: 8px 10px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--warn) 12%, transparent);
    font-size: 12px;
    line-height: 1.5;
  }
  p {
    margin: 0 0 6px;
  }
  .title {
    color: var(--warn);
    font-weight: 700;
  }
  code {
    display: block;
    margin: 0 0 6px;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--panel);
    font-family: var(--mono);
    overflow-wrap: anywhere;
    user-select: text;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }
  .muted {
    margin: 0;
    color: var(--muted);
  }
</style>
