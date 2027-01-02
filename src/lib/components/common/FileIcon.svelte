<script module lang="ts">
  /** 種類ごとの印。背景色の一部は VS Code の Seti テーマを参照（MIT、THIRD_PARTY_NOTICES.txt） */
  interface Mark {
    text: string;
    bg: string;
    fg?: string;
  }
  const RUBY: Mark = { text: "rb", bg: "#cc342d" };
  const BY_EXT: Record<string, Mark> = {
    rb: RUBY,
    rake: RUBY,
    gemspec: RUBY,
    ru: RUBY,
    jbuilder: RUBY,
    erb: { text: "<%", bg: "#cc342d" },
    haml: { text: "hl", bg: "#cc342d" },
    slim: { text: "sl", bg: "#cc342d" },
    yml: { text: "y", bg: "#a074c4" },
    yaml: { text: "y", bg: "#a074c4" },
    adoc: { text: "ad", bg: "#d1495b" },
    asciidoc: { text: "ad", bg: "#d1495b" },
    asc: { text: "ad", bg: "#d1495b" },
    md: { text: "M", bg: "#519aba" },
    markdown: { text: "M", bg: "#519aba" },
    js: { text: "js", bg: "#cbcb41", fg: "#1f2128" },
    mjs: { text: "js", bg: "#cbcb41", fg: "#1f2128" },
    cjs: { text: "js", bg: "#cbcb41", fg: "#1f2128" },
    jsx: { text: "jx", bg: "#519aba" },
    ts: { text: "ts", bg: "#3178c6" },
    mts: { text: "ts", bg: "#3178c6" },
    tsx: { text: "tx", bg: "#3178c6" },
    json: { text: "{}", bg: "#cbcb41", fg: "#1f2128" },
    html: { text: "<>", bg: "#e37933" },
    htm: { text: "<>", bg: "#e37933" },
    hbs: { text: "{{", bg: "#e37933" },
    svelte: { text: "sv", bg: "#ff3e00" },
    css: { text: "#", bg: "#519aba" },
    scss: { text: "#", bg: "#f55385" },
    sh: { text: ">_", bg: "#4d5a5e" },
    bash: { text: ">_", bg: "#4d5a5e" },
    zsh: { text: ">_", bg: "#4d5a5e" },
    sql: { text: "db", bg: "#e38c00" },
    toml: { text: "tm", bg: "#6d8086" },
    lock: { text: "lk", bg: "#6d8086" },
    svg: { text: "sv", bg: "#a074c4" },
    png: { text: "im", bg: "#a074c4" },
    jpg: { text: "im", bg: "#a074c4" },
    jpeg: { text: "im", bg: "#a074c4" },
    gif: { text: "im", bg: "#a074c4" },
    ico: { text: "im", bg: "#a074c4" },
    py: { text: "py", bg: "#3572a5" },
    rs: { text: "rs", bg: "#b7410e" },
    txt: { text: "tx", bg: "#6d8086" },
    csv: { text: "cs", bg: "#89e051", fg: "#1f2128" },
    xml: { text: "<>", bg: "#e37933" },
  };
  const BY_NAME: Record<string, Mark> = {
    gemfile: RUBY,
    rakefile: RUBY,
    guardfile: RUBY,
    capfile: RUBY,
    dockerfile: { text: "dk", bg: "#519aba" },
    procfile: { text: "pf", bg: "#6d8086" },
    makefile: { text: "mk", bg: "#6d8086" },
    ".gitignore": { text: "gi", bg: "#41535b" },
    ".gitattributes": { text: "gi", bg: "#41535b" },
    ".env": { text: "en", bg: "#6d8086" },
  };

  /** 継いだ名前（constructor など）のファイルを印と取り違えないよう、自分の項目だけを見る */
  function own(marks: Record<string, Mark>, key: string): Mark | null {
    return Object.hasOwn(marks, key) ? marks[key] : null;
  }

  function markFor(name: string): Mark | null {
    const lower = name.toLowerCase();
    const named = own(BY_NAME, lower);
    if (named) return named;
    if (lower.startsWith("dockerfile")) return BY_NAME.dockerfile;
    const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
    return own(BY_EXT, ext);
  }
</script>

<script lang="ts">
  interface Props {
    /** ファイル名（パスでもよい。最後の要素を見る） */
    name: string;
    dir?: boolean;
    /** ディレクトリを開いている */
    open?: boolean;
  }
  let { name, dir = false, open = false }: Props = $props();
  const mark = $derived(dir ? null : markFor(name.split("/").pop() ?? name));
</script>

<svg class="icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
  {#if dir}
    {#if open}
      <path d="M1 3a1 1 0 0 1 1-1h3.2l1.3 1.3H11a1 1 0 0 1 1 1V6H3.6L1.8 11.5H1z" fill="#7d8ea6" />
      <path d="M3.4 6.5h10l-1.9 5.5H1.5z" fill="#9fb0c8" />
    {:else}
      <path d="M1 3a1 1 0 0 1 1-1h3.2l1.3 1.3H12a1 1 0 0 1 1 1V11a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1z" fill="#8fa1b8" />
    {/if}
  {:else if mark}
    <rect x="0.5" y="1" width="13" height="12" rx="2.5" fill={mark.bg} />
    <text
      x="7"
      y="7.3"
      fill={mark.fg ?? "#fff"}
      font-size={mark.text.length > 1 ? 6.6 : 8}
      font-weight="700"
      text-anchor="middle"
      dominant-baseline="middle"
    >
      {mark.text}
    </text>
  {:else}
    <path d="M3 1h5l3 3v8.5a.5.5 0 0 1-.5.5h-7.5a.5.5 0 0 1-.5-.5v-11A.5.5 0 0 1 3 1z" fill="none" stroke="#8d95a7" />
    <path d="M8 1v3h3" fill="none" stroke="#8d95a7" />
  {/if}
</svg>

<style>
  .icon {
    flex: none;
    font-family: "Segoe UI", system-ui, sans-serif;
  }
</style>
