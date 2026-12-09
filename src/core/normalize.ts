const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type Normalized = { ok: true; text: string; bytes: Buffer } | { ok: false };

/**
 * package-format.md §2: decode UTF-8 (reject invalid), strip a leading BOM,
 * convert CRLF and lone CR to LF. Nothing else changes.
 */
export function normalizeMarkdown(raw: Uint8Array): Normalized {
  let text: string;
  try {
    text = decoder.decode(raw);
  } catch {
    return { ok: false };
  }
  if (text.startsWith("﻿")) text = text.slice(1);
  text = text.replace(/\r\n?/g, "\n");
  return { ok: true, text, bytes: Buffer.from(text, "utf8") };
}
