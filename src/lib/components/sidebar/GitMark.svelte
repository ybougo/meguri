<script module lang="ts">
  /** 既定のブランチにマージ済み・追跡していた remote の branch が消えた・remote の branch を追跡していない */
  export type GitMarkKind = "merged" | "gone" | "local";
</script>

<script lang="ts">
  interface Props {
    kind: GitMarkKind;
    /** 意味（マウスを乗せると出す） */
    title: string;
  }
  let { kind, title }: Props = $props();
</script>

<!-- 一覧の行に出す、branch の git の状態のアイコン。色だけでなく形でも見分けられるようにする -->
<span class="git-mark {kind}" role="img" aria-label={title} {title}>
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    {#if kind === "merged"}
      <!-- 横の枝が幹に合流する -->
      <circle cx="4.5" cy="3.5" r="1.8" />
      <circle cx="4.5" cy="12.5" r="1.8" />
      <circle cx="11.8" cy="9" r="1.8" />
      <path d="M4.5 5.3v5.4M4.6 5.4C5 7.8 7 9 10 9" />
    {:else if kind === "gone"}
      <!-- 雲（remote）に × -->
      <path d="M4.6 12.5a3.1 3.1 0 0 1-.3-6.2 4 4 0 0 1 7.7.9 2.7 2.7 0 0 1-.4 5.3Z" />
      <path d="m6.5 7.9 3 3m0-3-3 3" />
    {:else}
      <!-- 手元の PC -->
      <rect x="3" y="3.2" width="10" height="7" rx="1.2" />
      <path d="M1.5 12.8h13" />
    {/if}
  </svg>
</span>

<style>
  .git-mark {
    display: inline-flex;
    flex: none;
    align-items: center;
    color: var(--muted);
  }
  .git-mark.merged {
    color: var(--merged);
  }
  .git-mark.gone {
    color: var(--warn);
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.4;
  }
</style>
