/**
 * Character and label rules shared by Markdown files, frontmatter and every display
 * string that comes from JSON (library.json, topics.json, withdrawn.json).
 */

/** First forbidden character (enc.control / enc.invisible), or undefined. */
export function findBadChar(text: string): { index: number; rule: string; cp: number } | undefined {
  if (!text.isWellFormed()) {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdfff) {
        const pair = c <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
        if (!pair) return { index: i, rule: "enc.invisible", cp: c };
        i++;
      }
    }
  }
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const width = cp > 0xffff ? 2 : 1;
    let rule: string | undefined;
    if ((cp < 0x20 && cp !== 0x09 && cp !== 0x0a) || cp === 0x7f) rule = "enc.control";
    else if (isInvisible(cp)) rule = "enc.invisible";
    if (rule) return { index: i, rule, cp };
    i += width;
  }
  return undefined;
}

const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

function isInvisible(cp: number): boolean {
  return (
    (cp >= 0x80 && cp <= 0x9f) || // C1 controls
    cp === 0x061c || // Arabic letter mark (bidi)
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0xfeff ||
    (cp >= 0xfff9 && cp <= 0xfffb) || // interlinear annotation
    (cp >= 0xfdd0 && cp <= 0xfdef) ||
    (cp & 0xfffe) === 0xfffe || // noncharacters
    (cp >= 0xe000 && cp <= 0xf8ff) ||
    cp >= 0xf0000 || // private use planes
    (cp >= 0xe0000 && cp <= 0xe0fff) || // tags, variation selectors supplement
    DEFAULT_IGNORABLE.test(String.fromCodePoint(cp)) // ZW*, soft hyphen, CGJ, variation selectors, Hangul fillers, ...
  );
}

function safeChar(cp: number): string {
  try {
    return String.fromCodePoint(cp);
  } catch {
    return "";
  }
}

const NAMED: Record<string, string> = { lt: "<", gt: ">", colon: ":", sol: "/", quot: '"', amp: "&", lowbar: "_", hyphen: "-", dash: "-", tab: "", newline: "" };

/**
 * Fold text for backstop matching: decode character references, NFKC (fullwidth and
 * compatibility forms), map common Cyrillic/Greek lookalikes to Latin, drop whitespace,
 * invisible characters and controls, lowercase.
 */
export function fold(text: string, opts: { keepSpaces?: boolean } = {}): string {
  let t = text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#([0-9]+);?/g, (_, d: string) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n: string) => NAMED[n.toLowerCase()] ?? m);
  t = t.normalize("NFKC");
  t = t.replace(/[аеорсухіјѕһԁοανεΑΒΕΖΗΙΚΜΝΟΡΤΥΧАВЕКМНОРСТХ]/g, (c) => LOOKALIKE[c] ?? c);
  let out = "";
  for (const ch of t) {
    const cp = ch.codePointAt(0)!;
    if (/\s/u.test(ch)) {
      if (opts.keepSpaces) out += " ";
      continue;
    }
    if (cp < 0x20 || cp === 0x7f || isInvisible(cp)) continue;
    out += ch;
  }
  return out.toLowerCase();
}

const LOOKALIKE: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d",
  "ο": "o", "α": "a", "ν": "v", "ε": "e",
  "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X",
};

/**
 * The app's prompt fence, in any spelling the model might still read as the tag.
 * Matched on fold(…, {keepSpaces: true}), so "library text" as two words is fine but
 * "library-text", "library\u00ADtext" (soft hyphen) or "librarytext" are caught.
 */
export const FENCE = /library[-_\u2010-\u2015\u2212]?text/;

export function hasFence(text: string): boolean {
  return FENCE.test(fold(text, { keepSpaces: true }));
}

const LABEL_CHARS = /[·|"\[\]・⋅∙•¦│｜❘ǀ]/;
const LABEL_PHRASES = ["publiclibrary", "expertopinion", "reviewed", "medicaladvisor"];

const GREEK_LOOKALIKES = /[\u03bf\u03b1\u03bd\u03b5\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7]/;

/**
 * A homograph trick: Latin mixed with Cyrillic, or with Greek letters that look Latin,
 * inside one word. Scientific prefixes such as μmol, γGT or β2 stay allowed.
 */
function mixedScript(s: string): boolean {
  for (const word of s.normalize("NFKC").match(/\p{L}+/gu) ?? []) {
    if (!/\p{Script=Latin}/u.test(word)) continue;
    if (/\p{Script=Cyrillic}/u.test(word) || GREEK_LOOKALIKES.test(word)) return true;
  }
  return false;
}

/**
 * Problems with a display string the app shows next to, or inside, its source labels
 * (titles, names, author, attribution, reasons). Empty array = fine.
 */
export function displayProblems(value: string, opts: { max: number; labelChars?: boolean } ): string[] {
  const p: string[] = [];
  if (value.length < 1 || value.length > opts.max) p.push(`must be 1–${opts.max} characters`);
  if (value.trim() !== value) p.push("has leading or trailing whitespace");
  if (/[\n\r\t]/.test(value)) p.push("contains a line break or tab");
  const bad = findBadChar(value);
  if (bad) p.push(`contains forbidden character U+${bad.cp.toString(16).toUpperCase().padStart(4, "0")}`);
  const f = fold(value);
  if ((opts.labelChars ?? true) && LABEL_CHARS.test(value.normalize("NFKC"))) p.push('contains a reserved separator (· | " [ ] or a lookalike)');
  for (const ph of LABEL_PHRASES) if (f.includes(ph)) p.push(`contains the reserved phrase '${ph}'`);
  if (hasFence(value)) p.push("contains the app's prompt fence name");
  if (/[<>]/.test(value.normalize("NFKC")) || /<|>/.test(f)) p.push("contains < or >");
  if (mixedScript(value)) p.push("mixes Latin with Cyrillic or Greek letters in one word");
  return p;
}
