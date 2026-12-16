<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import type { Commit } from "$lib/ipc/git";
  import { relativeTime } from "$lib/domain/time";

  interface Props {
    commit: Commit;
    /** 相対時刻の基準 */
    now: number;
    oncopy: (text: string, what: string) => void;
  }
  let { commit, now, oncopy }: Props = $props();
</script>

<!-- 一覧の項目の 2 行目: 短いハッシュ（押すとコピー）・件名・日時 -->
<span class="commit">
  <button
    class="hash"
    title={tr("ハッシュをコピー")}
    onclick={(e) => {
      e.stopPropagation();
      oncopy(commit.hash, tr("ハッシュ"));
    }}
  >
    {commit.hash}
  </button>
  <span class="subject" title={commit.subject}>{commit.subject}</span>
  <span class="time">{relativeTime(commit.time, now)}</span>
</span>

<style>
  .commit {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--muted);
    font-size: 12px;
  }
  .hash {
    flex: none;
    padding: 0 3px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 12px;
  }
  .hash:hover {
    background: var(--sidebar-hover);
    color: var(--accent);
  }
  .subject {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .time {
    flex: none;
  }
</style>
