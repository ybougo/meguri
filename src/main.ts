import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";

// ターミナル（xterm.js）は作るときに文字の幅を測るので、同梱した等幅フォントを読み込んでから画面を作る
void document.fonts
  .load('14px "Cascadia Mono"')
  .catch(() => [])
  .finally(() => mount(App, { target: document.getElementById("app")! }));
