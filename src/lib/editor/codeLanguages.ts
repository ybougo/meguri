/**
 * ファイルの色分け。Ruby とそのビュー・AsciiDoc・YAML・Markdown などに絞り、それ以外は色を付けない
 */

import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import type { Extension } from "@codemirror/state";

interface AdocState {
  /** コードブロック（---- や ....）の中。閉じる行の文字 */
  block: string | null;
}

/**
 * AsciiDoc の簡単な色分け（CodeMirror に既成の定義がないため）。
 * 見出し・属性・リスト・区切りのブロック・コメント・強調・等幅・リンク・マクロを見分ける
 */
const asciidocParser: StreamParser<AdocState> = {
  name: "asciidoc",
  startState: () => ({ block: null }),
  token(stream, state) {
    if (stream.sol()) {
      const line = stream.string;
      // 区切りのブロック（コード・リテラル・コメント・表など）の開始と終了
      const fence = /^(-{4,}|\.{4,}|\/{4,}|\+{4,}|_{4,}|={4,}|\*{4,}|\|={3,})\s*$/.exec(line);
      if (fence) {
        stream.skipToEnd();
        if (state.block === fence[1]) state.block = null;
        else if (!state.block) state.block = fence[1];
        return "meta";
      }
      if (state.block) {
        stream.skipToEnd();
        return state.block.startsWith("/")
          ? "comment"
          : state.block.startsWith("-") || state.block.startsWith(".")
            ? "string"
            : null;
      }
      if (/^\/\/(?!\/)/.test(line)) {
        stream.skipToEnd();
        return "comment";
      }
      if (/^={1,6}\s/.test(line) || /^#{1,6}\s/.test(line)) {
        stream.skipToEnd();
        return "heading";
      }
      if (/^:[\w-]+!?:/.test(line)) {
        stream.match(/^:[\w-]+!?:/);
        return "propertyName";
      }
      if (/^\[[^\]]*\]\s*$/.test(line)) {
        stream.skipToEnd();
        return "meta";
      }
      if (/^\.[^\s.]/.test(line)) {
        stream.skipToEnd();
        return "heading";
      }
      if (stream.match(/^\s*(\*+|-|\.+|\d+\.)\s/)) return "list";
      if (stream.match(/^(NOTE|TIP|IMPORTANT|WARNING|CAUTION):/)) return "keyword";
    }
    if (state.block) {
      stream.skipToEnd();
      return null;
    }
    if (stream.match(/^`[^`]{1,500}`/)) return "monospace";
    if (stream.match(/^\*[^*\s][^*]{0,500}\*/)) return "strong";
    if (stream.match(/^_[^_\s][^_]{0,500}_/)) return "emphasis";
    if (stream.match(/^(https?:\/\/|link:|xref:|include::|image::?)[^\s[]{0,2000}(\[[^\]]{0,500}\])?/)) return "link";
    if (stream.match(/^<<[^>]{1,500}>>/)) return "link";
    if (stream.match(/^\{[\w-]+\}/)) return "variableName";
    stream.next();
    stream.eatWhile(/[^`*_hlxi<{]/);
    return null;
  },
};

const legacy = <T>(parser: StreamParser<T>) => new LanguageSupport(StreamLanguage.define(parser));

/** 名前（Markdown のコードブロックの言語名など）から色分けを選ぶ */
function byName(name: string): LanguageSupport | null {
  switch (name.toLowerCase()) {
    case "ruby":
    case "rb":
      return legacy(ruby);
    case "yaml":
    case "yml":
      return yaml();
    case "json":
      return json();
    case "js":
    case "javascript":
    case "mjs":
    case "cjs":
      return javascript();
    case "ts":
    case "typescript":
      return javascript({ typescript: true });
    case "jsx":
      return javascript({ jsx: true });
    case "tsx":
      return javascript({ jsx: true, typescript: true });
    case "html":
    case "erb":
      return html();
    case "css":
    case "scss":
      return css();
    case "sh":
    case "bash":
    case "shell":
    case "zsh":
      return legacy(shell);
    case "sql":
      return legacy(standardSQL);
    case "toml":
      return legacy(toml);
    case "dockerfile":
      return legacy(dockerFile);
    case "adoc":
    case "asciidoc":
      return legacy(asciidocParser);
    default:
      return null;
  }
}

/**
 * ファイル名から色分けを選ぶ。対応しない言語なら空。
 * erb は HTML として色分けする（`<% %>` の中は色なし）。haml・slim は既成の定義がないので色なし
 */
export function languageFor(path: string): Extension {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (
    /\.(rb|rake|gemspec|ru|jbuilder|thor)$/.test(name) ||
    /^(gemfile|rakefile|guardfile|capfile|brewfile)$/.test(name)
  ) {
    return legacy(ruby);
  }
  if (/\.(md|markdown)$/.test(name)) {
    return markdown({
      codeLanguages: (info) => {
        return byName(info.trim().split(/\s/)[0] ?? "")?.language ?? null;
      },
    });
  }
  if (/^dockerfile/.test(name)) return legacy(dockerFile);
  if (/\.(sh|bash|zsh)$/.test(name) || /^\.(bashrc|zshrc|profile|bash_profile)$/.test(name)) return legacy(shell);
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  const aliases: Record<string, string> = {
    yml: "yaml",
    asc: "adoc",
    asciidoc: "adoc",
    htm: "html",
    hbs: "html",
    svg: "html",
    mts: "ts",
    cts: "ts",
  };
  return byName(aliases[ext] ?? ext) ?? [];
}
