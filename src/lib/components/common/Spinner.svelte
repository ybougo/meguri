<!--
  動いている間（調べている・読み込んでいる・git の操作をしている）に添える回る印。文字の大きさに合わせる。
  OS で「アニメーションを減らす」にしていれば回さずに出す
-->
<script lang="ts">
  // 引数はない（文字の色と大きさに合わせる）
</script>

<span class="spinner" aria-hidden="true"></span>

<style>
  .spinner {
    display: inline-block;
    flex: none;
    box-sizing: border-box;
    width: 0.9em;
    height: 0.9em;
    border: 2px solid color-mix(in srgb, currentColor 25%, transparent);
    border-top-color: currentColor;
    border-radius: 50%;
    vertical-align: -0.1em;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: none;
    }
  }
</style>
