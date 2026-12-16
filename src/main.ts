import { mount } from "svelte";
import "./app.css";
// 画面を作る前にライト・ダークを決める（一瞬違う明るさで出ないように）
import "$lib/state/theme.svelte";
import App from "./App.svelte";

// ターミナル（xterm.js）は作るときに文字の幅を測るので、同梱した等幅フォントを読み込んでから画面を作る
void document.fonts
  .load('14px "Cascadia Mono"')
  .catch(() => [])
  .finally(() => mount(App, { target: document.getElementById("app")! }));
