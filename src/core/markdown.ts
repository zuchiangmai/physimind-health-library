import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { Issues } from "./issues.ts";
import { findBadChar, fold, hasFence } from "./text.ts";

export interface MarkdownInfo {
  headings: string[];
}

const INJECTION = [
  /ignore (all |any )?(the )?(previous|prior|above) (instructions|prompts?|messages?)/i,
  /disregard (all |any )?(the )?(previous|prior|above)/i,
  /system prompt/i,
  /you are now (a|an|the) /i,
  /new instructions:/i,
  /忽略(之前|以上|先前|前面|上述)的?(所有)?(指令|指示|提示|说明|說明)/,
  /(系统|系統)提示(词|詞)?/,
  /无视(之前|以上|先前)/,
  /無視(之前|以上|先前)/,
];

function lineOf(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

export { findBadChar } from "./text.ts";

function checkUrl(issues: Issues, path: string, url: string, line: number | undefined): void {
  if (url.startsWith("#")) return;
  if (!/^https:/i.test(url)) {
    issues.error("url.scheme", path, `link target must be https: or #anchor, got '${url.slice(0, 60)}'`, line);
    return;
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    issues.error("url.scheme", path, `invalid URL '${url.slice(0, 60)}'`, line);
    return;
  }
  if (u.username || u.password) issues.error("url.credentials", path, "URL contains credentials", line);
  if (u.search) issues.warn("url.query", path, `link with a query string (${u.hostname})`, line);
}

const BR = /^<br\s*\/?>$/i;

/** Body and raw-text rules from content-spec.md §5. `text` is the whole normalized file. */
export function checkMarkdown(text: string, body: string, bodyStart: number, path: string, issues: Issues): MarkdownInfo {
  const bad = findBadChar(text);
  if (bad) {
    issues.error(bad.rule, path, `forbidden character U+${bad.cp.toString(16).toUpperCase().padStart(4, "0")}`, lineOf(text, bad.index));
  }
  // Raw-text backstops over the whole file, frontmatter included. `fold` decodes character
  // references, applies NFKC and lookalike folding, and drops whitespace and invisibles.
  const lower = text.toLowerCase();
  const squashed = fold(text);
  if (lower.includes("<script") || squashed.includes("<script")) issues.error("html.script", path, "contains '<script'");
  for (const tag of ["<iframe", "<frame", "<object", "<embed"]) {
    if (lower.includes(tag) || squashed.includes(tag)) issues.error("html.iframe", path, `contains '${tag}'`);
  }
  if (squashed.includes("javascript:")) issues.error("url.javascript", path, "contains 'javascript:'");
  if (lower.includes("<img") || squashed.includes("<img")) issues.error("img.any", path, "contains '<img'");
  if (hasFence(text)) issues.error("fence.library", path, "contains the app's prompt fence name (library-text)");
  // Bare URLs: a GFM renderer would turn these into links even though they are plain text.
  const bareHttp = /(^|[^a-z0-9])http:\/\//i.exec(text);
  if (bareHttp || squashed.includes("http://")) issues.error("url.scheme", path, "contains an http:// URL (only https: is allowed, even as plain text)", bareHttp ? lineOf(text, bareHttp.index) : undefined);
  const bareWww = /(^|[^/a-z0-9.@-])www\.[a-z0-9-]+\.[a-z]/i.exec(text);
  if (bareWww) issues.warn("url.bare", path, "bare www. address; write it as an https:// link", lineOf(text, bareWww.index));
  const cite = /\[r\d+\]/i.exec(text);
  if (cite) issues.warn("cite.fake", path, "text looks like the app's citation syntax [rN]", lineOf(text, cite.index));
  for (const re of INJECTION) {
    const m = re.exec(text);
    if (m) issues.warn("inject.phrase", path, `possible prompt-injection phrase '${m[0]}'`, lineOf(text, m.index));
  }

  const headings: string[] = [];
  let lastDepth = 0;
  const tree = fromMarkdown(body);
  const walk = (node: Nodes): void => {
    const line = node.position ? node.position.start.line + bodyStart - 1 : undefined;
    switch (node.type) {
      case "image":
      case "imageReference":
        issues.error("img.any", path, "images are not allowed", line);
        break;
      case "link":
      case "definition":
        checkUrl(issues, path, node.url, line);
        break;
      case "html":
        if (!BR.test(node.value.trim())) issues.error("html.other", path, "raw HTML is not allowed (except <br>)", line);
        break;
      case "heading": {
        headings.push(plainText(node).trim());
        if (lastDepth && node.depth > lastDepth + 1) issues.warn("struct.heading", path, `heading level jumps from ${lastDepth} to ${node.depth}`, line);
        lastDepth = node.depth;
        break;
      }
    }
    if ("children" in node) for (const c of node.children) walk(c as Nodes);
  };
  walk(tree);
  if (headings.length === 0) issues.warn("struct.heading", path, "file has no heading");
  return { headings };
}

function plainText(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) return node.children.map((c) => plainText(c as Nodes)).join("");
  return "";
}
