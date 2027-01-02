/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// Tauri 開発用の固定ポート。外部公開しない（localhost のみ）。
export default defineConfig({
  plugins: [svelte()],
  resolve: {
    // $lib は src/lib（プロジェクトのルートからのパス）
    alias: { $lib: "/src/lib" },
  },
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/target/**"] },
  },
  // 画面の処理のテスト（tests/ の下）。Tauri の呼び出しは各テストで差し替える
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
  },
});
