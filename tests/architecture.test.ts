/**
 * 依存の向きの検査。順番は architecture.config.js に書く（ここには検査のしかただけを書く）。
 * eslint は層の間の import を止め、ここでは層の中の順番・循環・型だけの使用・一覧に入っていないファイルと、
 * Rust のモジュールを調べる。検査のしかた自体も、抜け道になりやすい書き方の例で確かめる
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { frontend, rust } from "../architecture.config.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function walk(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p, ext) : ext.test(name) ? [p] : [];
  });
}

/** 循環（2 つ以上のモジュールが使い合っているもの）を返す。自分自身を使うもの（再帰の部品）は除く */
function cycles(graph: Map<string, Set<string>>): string[][] {
  let index = 0;
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  const visit = (v: string) => {
    order.set(v, index);
    low.set(v, index++);
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!order.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, order.get(w)!));
      }
    }
    if (low.get(v) === order.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) found.push(scc.sort());
    }
  };
  for (const v of graph.keys()) if (!order.has(v)) visit(v);
  return found;
}

// ---- 画面（TypeScript・Svelte） ----

/** import・export の指定と、型としてだけ使うか */
export function tsImports(text: string): { spec: string; typeOnly: boolean }[] {
  const found: { spec: string; typeOnly: boolean }[] = [];
  for (const m of text.matchAll(/\b(import|export)(\s+type)?\s+([^"'`;]*?)\s*from\s*["']([^"']+)["']/g)) {
    const [, , typeKeyword, , spec] = m;
    // 型だけなのは、文全体が `import type`・`export type` のときだけ。`import { type A }` は、型を消した後も
    // `import "…"` として残り、実行時にそのモジュールを読み込む（verbatimModuleSyntax）
    found.push({ spec, typeOnly: Boolean(typeKeyword) });
  }
  for (const m of text.matchAll(/\bimport\s*["']([^"']+)["']/g)) found.push({ spec: m[1], typeOnly: false });
  for (const m of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) found.push({ spec: m[1], typeOnly: false });
  return found;
}

describe("画面の依存の向き", () => {
  const src = join(ROOT, "src");
  const files = walk(src, /(?<!\.d)\.ts$|\.svelte$/).map((p) => relative(src, p).replaceAll("\\", "/"));
  const known = new Set(files);

  /** import の指定をファイルにする（パッケージや CSS は null） */
  function resolveImport(spec: string, from: string): string | null {
    let base: string;
    if (spec.startsWith("$lib/")) base = `lib/${spec.slice(5)}`;
    else if (spec.startsWith(".")) base = join(dirname(from), spec).replaceAll("\\", "/");
    else return null;
    return [base, `${base}.ts`, `${base}.svelte`, `${base}/index.ts`].find((c) => known.has(c)) ?? null;
  }

  /** ファイル → 使うファイル（実行時に使うなら runtime） */
  const edges = new Map<string, Map<string, { runtime: boolean }>>();
  for (const file of files) {
    const to = new Map<string, { runtime: boolean }>();
    for (const { spec, typeOnly } of tsImports(readFileSync(join(src, file), "utf8"))) {
      const target = resolveImport(spec, file);
      if (!target) continue;
      to.set(target, { runtime: (to.get(target)?.runtime ?? false) || !typeOnly });
    }
    edges.set(file, to);
  }
  const graph = new Map([...edges].map(([f, to]) => [f, new Set(to.keys())]));

  const layerOf = (file: string) => {
    const matches = frontend.layers.filter((l) => file === l || file.startsWith(`${l}/`));
    return matches.sort((a, b) => b.length - a.length)[0];
  };
  const stateRank = (file: string) => frontend.state.indexOf(file.replace(/^lib\/state\//, "").replace(/\.ts$/, ""));
  /** lib/components の部品の順（グループの順に並べ、グループの中も一覧の順）。一覧にないものは -1 */
  const componentOrder = Object.entries(frontend.components).flatMap(([group, names]) =>
    names.map((name) => `lib/components/${group}/${name}`),
  );
  const componentRank = (file: string) => componentOrder.indexOf(file.replace(/\.(svelte|ts)$/, ""));
  const typeOnly: Record<string, string[]> = frontend.typeOnly;

  it("import の指定から、型だけの使用を見分ける", () => {
    const text = `
      import type { A } from "$lib/a";
      import { type B, type C } from "$lib/b";
      import { type D, E } from "$lib/c";
      import F, { type G } from "$lib/d";
      export type * from "./e";
      export { H } from "./f";
      import "$lib/g.css";
      const x = import("./h");`;
    expect(tsImports(text)).toEqual([
      { spec: "$lib/a", typeOnly: true },
      { spec: "$lib/b", typeOnly: false },
      { spec: "$lib/c", typeOnly: false },
      { spec: "$lib/d", typeOnly: false },
      { spec: "./e", typeOnly: true },
      { spec: "./f", typeOnly: false },
      { spec: "$lib/g.css", typeOnly: false },
      { spec: "./h", typeOnly: false },
    ]);
  });

  it("どのファイルも層の一覧に入っている", () => {
    const missing = files.filter((f) => !layerOf(f));
    const state = files.filter((f) => layerOf(f) === "lib/state" && stateRank(f) < 0);
    const components = files.filter((f) => layerOf(f) === "lib/components" && componentRank(f) < 0);
    expect({ missing, state, components }).toEqual({ missing: [], state: [], components: [] });
  });

  it("一覧に、もうないファイルを書いていない", () => {
    const known = new Set(files.map((f) => f.replace(/\.(svelte|ts)$/, "")));
    const stale = [...frontend.state.map((name) => `lib/state/${name}`), ...componentOrder].filter(
      (f) => !known.has(f),
    );
    expect(stale).toEqual([]);
  });

  it("下の層から上の層を使わない（層の中も一覧の順。型としてだけ使える層は実行時に使わない）", () => {
    const wrong: string[] = [];
    for (const [from, tos] of edges) {
      const a = layerOf(from);
      for (const [to, { runtime }] of tos) {
        if (to === from) continue;
        const b = layerOf(to);
        if (frontend.layers.indexOf(b) > frontend.layers.indexOf(a)) {
          wrong.push(`${from} → ${to}（${a} から上の層 ${b}）`);
        } else if (a === "lib/state" && b === a && stateRank(to) > stateRank(from)) {
          wrong.push(`${from} → ${to}（state の中で後ろのもの）`);
        } else if (a === "lib/components" && b === a && componentRank(to) > componentRank(from)) {
          wrong.push(`${from} → ${to}（components の中で後ろのもの）`);
        }
        if (runtime && (typeOnly[a] ?? []).includes(b)) {
          wrong.push(`${from} → ${to}（${a} からは ${b} を型としてだけ使える）`);
        }
        if (b === "lib/ipc/bindings" && a !== b && !frontend.bindingsUsers.includes(a)) {
          wrong.push(`${from} → ${to}（生成した型は ipc のモジュールから使う）`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("循環しない", () => {
    expect(cycles(graph)).toEqual([]);
  });
});

// ---- Rust ----

/** 文字列・文字・コメントを除く（中に `crate::` や `//` があっても読み違えないように） */
function stripRust(text: string): string {
  return text
    .replace(/r(#*)"[\s\S]*?"\1/g, '""')
    .replace(/'(?:\\.|[^'\\\n])'/g, "' '")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

/** `{ ... }` の中を、入れ子の外側の区切りで分ける */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  return [...parts, current].map((p) => p.trim()).filter(Boolean);
}

/** use で取り込んだもの。name は取り込んだ名前（`as` の別名を含む）。`*` なら null */
interface UseItem {
  path: string[];
  name: string | null;
}

/** use の木（`crate::{a, b::{c as d, self}, e::*}`）を、それぞれのパスに広げる */
function expandUse(tree: string, prefix: string[] = []): UseItem[] {
  const brace = tree.indexOf("{");
  if (brace >= 0 && tree.trimEnd().endsWith("}")) {
    const head = tree
      .slice(0, brace)
      .split("::")
      .map((s) => s.trim())
      .filter(Boolean);
    const inner = tree.slice(brace + 1, tree.lastIndexOf("}"));
    return splitTop(inner).flatMap((part) => expandUse(part, [...prefix, ...head]));
  }
  const alias = /\s+as\s+(\w+)\s*$/.exec(tree)?.[1] ?? null;
  const segs = tree
    .replace(/\s+as\s+\w+\s*$/, "")
    .split("::")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs[segs.length - 1] === "*") return [{ path: [...prefix, ...segs.slice(0, -1)], name: null }];
  const path = segs.length === 1 && segs[0] === "self" ? prefix : [...prefix, ...segs];
  return [{ path, name: alias ?? path[path.length - 1] ?? null }];
}

/**
 * Rust のファイルが使う、crate の中のモジュールのパス（crate からの完全なパス）。
 * modPath はそのファイルのモジュール（`git/ops.rs` なら ["git", "ops"]、`git/mod.rs` なら ["git"]）。
 * `crate::`・`super::`・`self::`・子モジュールからの相対パスと、use で取り込んだ名前（別名・`*` を含む）を
 * 経由したパスを直す（`use crate::system;` の後の `system::wslcmd::run` は system::wslcmd を使う）。
 * known は `*` で取り込んだモジュールの中の名前として読む候補（モジュールの名前）。外の crate のパスは除く
 */
export function rustDeps(text: string, modPath: string[], known: Set<string> = new Set()): string[][] {
  return depsIn(stripRust(text), modPath, known);
}

/** 中に書いたモジュール（`mod tests { ... }`）は、そのモジュールのパスで読む */
function depsIn(source: string, modPath: string[], known: Set<string>): string[][] {
  const nested: string[][] = [];
  let code = source;
  for (let m = /\bmod\s+(\w+)\s*\{/.exec(code); m; m = /\bmod\s+(\w+)\s*\{/.exec(code)) {
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < code.length; end++) {
      if (code[end] === "{") depth++;
      if (code[end] === "}" && --depth === 0) break;
    }
    nested.push(...depsIn(code.slice(m.index + m[0].length, end), [...modPath, m[1]], known));
    code = code.slice(0, m.index) + code.slice(end + 1);
  }
  const children = new Set([...code.matchAll(/\bmod\s+(\w+)\s*;/g)].map((m) => m[1]));

  /** `crate::`・`super::`・`self::`・子モジュールから始まるパスを、crate からのパスにする。外の crate なら null */
  const absolute = (path: string[]): string[] | null => {
    let base: string[];
    let i = 0;
    if (path[0] === "crate") {
      base = [];
      i = 1;
    } else if (path[0] === "self" || path[0] === "super") {
      base = [...modPath];
      while (path[i] === "self" || path[i] === "super") {
        if (path[i] === "super") base.pop();
        i++;
      }
    } else if (children.has(path[0])) {
      base = [...modPath];
    } else {
      return null;
    }
    return [...base, ...path.slice(i)];
  };

  const resolved: string[][] = [];
  const aliases = new Map<string, string[]>();
  const globs: string[][] = [];
  /** パスを crate からのパスにする。use で取り込んだ名前（別名・`*` で取り込んだもの）から始まるものも直す */
  const resolve = (path: string[]): string[][] => {
    const abs = absolute(path);
    if (abs) return [abs];
    const alias = aliases.get(path[0]);
    if (alias) return [[...alias, ...path.slice(1)]];
    if (known.has(path[0])) return globs.map((g) => [...g, ...path]);
    return [];
  };
  const uses = [...code.matchAll(/\buse\s+([^;]+);/g)];
  // use の順番に意味はなく、後の use で付けた名前を前の use で使うこともできるので、解決できるものがなくなるまで繰り返す
  let pending = uses.flatMap((m) => expandUse(m[1].replace(/\s+/g, " ")));
  for (let progress = true; progress && pending.length > 0;) {
    progress = false;
    const next: UseItem[] = [];
    for (const item of pending) {
      const found = resolve(item.path);
      if (found.length === 0) {
        next.push(item);
        continue;
      }
      progress = true;
      for (const abs of found) {
        resolved.push(abs);
        if (item.name === null) globs.push(abs);
        else aliases.set(item.name, abs);
      }
    }
    pending = next;
  }
  const rest = uses.reduce((acc, m) => acc.replace(m[0], ""), code);
  for (const m of rest.matchAll(/\b\w+(?:\s*::\s*\w+)+/g)) {
    resolved.push(...resolve(m[0].split("::").map((s) => s.trim())));
  }
  return [...resolved, ...nested];
}

/** crate のルートからのファイルの場所を、モジュールのパスにする（mod.rs はそのディレクトリのモジュール） */
function modulePath(rel: string): string[] {
  const parts = rel.replace(/\.rs$/, "").split("/");
  if (parts[parts.length - 1] === "mod") parts.pop();
  return parts;
}

/** meguri-core のモジュールが、一覧で後ろのものを使っていないか */
function coreViolations(sources: { rel: string; text: string }[]): string[] {
  const { modules } = rust.core;
  const wrong: string[] = [];
  for (const { rel, text } of sources) {
    if (rel === "lib.rs") continue;
    const mod = modulePath(rel);
    const own = mod[0];
    if (!modules.includes(own)) {
      wrong.push(`${rel}（一覧にないモジュール）`);
      continue;
    }
    for (const dep of rustDeps(text, mod, new Set(modules))) {
      const top = dep[0];
      if (top === own) continue;
      if (top === undefined || !modules.includes(top)) wrong.push(`${rel} → crate::${dep.join("::")}（lib.rs のもの）`);
      else if (modules.indexOf(top) > modules.indexOf(own)) wrong.push(`${rel} → crate::${dep.join("::")}`);
    }
  }
  return wrong;
}

/** src-tauri: system は commands を使わず（system の中も一覧の順）、commands どうしは使い合わない。どちらも lib.rs を使わない */
function appViolations(sources: { rel: string; text: string }[]): string[] {
  const { layers, system } = rust.app;
  const known = new Set([...layers, ...system, ...sources.map((s) => modulePath(s.rel)[1]).filter(Boolean)]);
  const wrong: string[] = [];
  for (const { rel, text } of sources) {
    if (rel === "lib.rs" || rel === "main.rs") continue;
    const mod = modulePath(rel);
    const [layer, file] = mod;
    if (!layers.includes(layer) || mod.length > 2) {
      wrong.push(`${rel}（一覧にない場所）`);
      continue;
    }
    if (layer === "system" && file !== undefined && !system.includes(file)) wrong.push(`${rel}（system の一覧にない）`);
    for (const dep of rustDeps(text, mod, known)) {
      const shown = `crate::${dep.join("::")}`;
      if (dep.length === 0 || !layers.includes(dep[0])) {
        wrong.push(`${rel} → ${shown}（lib.rs のもの）`);
      } else if (layer === "system" && dep[0] === "commands") {
        wrong.push(`${rel} → ${shown}（system から commands）`);
      } else if (layer === "system" && dep[1] !== undefined && file !== undefined) {
        if (system.indexOf(dep[1]) > system.indexOf(file)) wrong.push(`${rel} → ${shown}（system の中で後ろのもの）`);
      } else if (layer === "commands" && dep[0] === "commands" && file !== undefined && dep[1] !== file) {
        wrong.push(`${rel} → ${shown}（commands どうし）`);
      }
    }
  }
  return wrong;
}

function readSources(root: string): { rel: string; text: string }[] {
  return walk(root, /\.rs$/).map((p) => ({
    rel: relative(root, p).replaceAll("\\", "/"),
    text: readFileSync(p, "utf8"),
  }));
}

describe("Rust の依存の向き", () => {
  it("use の木・super・self・子モジュールからのパスも、crate からのパスに直して読む", () => {
    const text = `
      mod ops;
      use crate::{commands, system::{log, wslcmd::{self, run}}};
      use super::git as g;
      pub use ops::*;
      use meguri_core::files;
      fn f() { let _ = super::super::x::y(); let _ = "crate::not_code"; } // crate::comment
    `;
    expect(rustDeps(text, ["commands", "files"])).toEqual([
      ["commands"],
      ["system", "log"],
      ["system", "wslcmd"],
      ["system", "wslcmd", "run"],
      ["commands", "git"],
      ["commands", "files", "ops"],
      ["x", "y"],
    ]);
  });

  it("抜け道になりやすい書き方も止める", () => {
    expect(
      appViolations([
        { rel: "commands/files.rs", text: "use super::git;" },
        { rel: "system/log.rs", text: "use crate::{commands, system::wslcmd};" },
        { rel: "system/wslcmd.rs", text: "fn f() { crate::system::log::write(); }" },
        { rel: "commands/git.rs", text: "use crate::blocking;" },
        // 親のモジュールを取り込んでから、その下を使う（別名・* を含む）
        { rel: "system/focus.rs", text: "use crate::system; fn f() { system::wslcmd::run(); }" },
        { rel: "system/blocking.rs", text: "use crate::system as s; fn f() { s::log::write(); }" },
        { rel: "system/window_state.rs", text: "use crate::system::*; fn f() { wslcmd::run(); }" },
        { rel: "commands/pty.rs", text: "use crate::commands::{self as c}; fn f() { c::git::x(); }" },
        // 別名や * で取り込んだ名前を、次の use で使う（use の順番は逆でもよい）
        { rel: "system/log.rs", text: "use crate::system as s; use s::wslcmd;" },
        { rel: "system/blocking.rs", text: "use w::run; use crate::system::{wslcmd as w};" },
        { rel: "system/focus.rs", text: "use crate::system::*; use window_state::save;" },
      ]),
    ).toEqual([
      "commands/files.rs → crate::commands::git（commands どうし）",
      "system/log.rs → crate::commands（system から commands）",
      "system/log.rs → crate::system::wslcmd（system の中で後ろのもの）",
      "commands/git.rs → crate::blocking（lib.rs のもの）",
      "system/focus.rs → crate::system::wslcmd::run（system の中で後ろのもの）",
      "system/blocking.rs → crate::system::log::write（system の中で後ろのもの）",
      "system/window_state.rs → crate::system::wslcmd::run（system の中で後ろのもの）",
      "commands/pty.rs → crate::commands（commands どうし）",
      "commands/pty.rs → crate::commands::git::x（commands どうし）",
      "system/log.rs → crate::system::wslcmd（system の中で後ろのもの）",
      "system/blocking.rs → crate::system::wslcmd（system の中で後ろのもの）",
      "system/blocking.rs → crate::system::wslcmd::run（system の中で後ろのもの）",
      "system/focus.rs → crate::system::window_state::save（system の中で後ろのもの）",
    ]);
    expect(
      coreViolations([
        { rel: "wsl.rs", text: "use super::files::PathError;" },
        { rel: "git/ops.rs", text: "use crate::{error::AppError, settings};" },
        { rel: "git/mod.rs", text: "mod ops; pub use ops::*; use self::ops::x;" },
        { rel: "path.rs", text: "mod tests { use super::*; use crate::git::x; }" },
        { rel: "apps.rs", text: "use crate as c; fn f() { c::files::check_path(); }" },
      ]),
    ).toEqual([
      "wsl.rs → crate::files::PathError",
      "git/ops.rs → crate::settings",
      "path.rs → crate::git::x",
      "apps.rs → crate::（lib.rs のもの）",
      "apps.rs → crate::files::check_path",
    ]);
  });

  it("meguri-core のモジュールは、一覧で前のものだけを使う", () => {
    expect(coreViolations(readSources(join(ROOT, rust.core.root)))).toEqual([]);
  });

  it("src-tauri の system は commands を使わず、commands どうしも使い合わない", () => {
    expect(appViolations(readSources(join(ROOT, rust.app.root)))).toEqual([]);
  });
});
