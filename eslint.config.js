import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import svelte from "eslint-plugin-svelte";
import globals from "globals";
import ts from "typescript-eslint";
import svelteConfig from "./svelte.config.js";
import { frontend } from "./architecture.config.js";

/**
 * 層の間の import を止める（順番は architecture.config.js。層の中の順番と循環は tests/architecture.test.ts が調べる）。
 * 各層からは、一覧で後ろの層を使えない。生成した型（ipc/bindings）は bindingsUsers の層だけが使える
 */
const libLayers = frontend.layers.filter((l) => l.startsWith("lib/")).map((l) => l.slice(4));
const layerRules = libLayers.map((layer, i) => {
  const lower = libLayers.slice(0, i);
  const higher = libLayers.slice(i + 1);
  const patterns = higher.map((h) => ({
    // 後ろの層の名前で始まる前の層（ipc に対する ipc/bindings）は止めない
    group: [`$lib/${h}/*`, ...lower.filter((l) => l.startsWith(`${h}/`)).map((l) => `!$lib/${l}`)],
    message: `${layer} から、後ろの層の ${h} は使えません（architecture.config.js）`,
  }));
  for (const used of frontend.typeOnly[`lib/${layer}`] ?? []) {
    const name = used.slice(4);
    patterns.push({
      group: [`$lib/${name}/*`, ...lower.filter((l) => l.startsWith(`${name}/`)).map((l) => `!$lib/${l}`)],
      allowTypeImports: true,
      message: `${layer} からは ${name} を型としてだけ使えます（実行時の呼び出しはインターフェースで受け取る）`,
    });
  }
  if (layer !== "ipc/bindings" && !frontend.bindingsUsers.includes(`lib/${layer}`)) {
    patterns.push({ group: ["$lib/ipc/bindings/*"], message: "生成した型は $lib/ipc/ のモジュールから使ってください" });
  }
  return {
    files: [`src/lib/${layer}/**`],
    ignores: lower.filter((l) => l.startsWith(`${layer}/`)).map((l) => `src/lib/${l}/**`),
    rules: { "@typescript-eslint/no-restricted-imports": ["error", { patterns }] },
  };
});

export default ts.config(
  { ignores: ["dist/", "node_modules/", "src-tauri/", "target/", "src/lib/ipc/bindings/"] },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...svelte.configs.recommended,
  prettier,
  ...svelte.configs.prettier,
  {
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: {
        projectService: { allowDefaultProject: ["*.js"] },
        extraFileExtensions: [".svelte"],
        parser: ts.parser,
        svelteConfig,
      },
    },
    rules: {
      // 待たない Promise は `void` を付けて、待たないことを書く（失敗を黙って捨てないように）
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      // `import { type A }` は、型を消した後も `import "…"` として残り、実行時にそのモジュールを読み込む。
      // 型だけを使うときは文全体を `import type` にする（型としてだけ使える層の境界を守るため）
      "@typescript-eslint/no-import-type-side-effects": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      // src の中は $lib から指す（ディレクトリを動かしても壊れにくいように）
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["../*"], message: "親ディレクトリは $lib/... で指してください" },
            { group: ["@tauri-apps/api/*"], message: "Tauri の API は $lib/ipc/ から使ってください" },
          ],
        },
      ],
    },
  },
  {
    // バックエンドとの境界だけが Tauri の API を使う
    files: ["src/lib/ipc/**"],
    rules: { "no-restricted-imports": "off" },
  },
  ...layerRules,
  {
    files: ["tests/**", "*.config.js", "*.config.ts"],
    languageOptions: { globals: { ...globals.node } },
    rules: { "no-restricted-imports": "off" },
  },
);
