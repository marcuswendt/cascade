/**
 * Expression preprocessing: Houdini-style `$` time variables.
 *
 * Expressions compile to raw JS (`return (<expr>)`) evaluated against a context
 * object, so `$F` is not valid input. This pass rewrites the `$` spellings to
 * the plain identifiers the context carries, before compilation. The bare
 * identifiers remain valid aliases — `time`, `frame`, `fframe`, `fps` — so
 * nothing already authored breaks.
 *
 *   $F    -> frame    integer frame
 *   $FF   -> fframe   fractional frame
 *   $T    -> time     seconds
 *   $FPS  -> fps      rate
 *
 * `$` is rewritten only in code position: occurrences inside string or template
 * literals are left alone, so `chs("$F")` stays a string.
 */

/** The `$` time tokens, longest first so `$FPS` wins over `$F`. */
export const TIME_TOKENS: ReadonlyArray<readonly [token: string, identifier: string]> = [
  ["$FPS", "fps"],
  ["$FF", "fframe"],
  ["$F", "frame"],
  ["$T", "time"]
];

/** Bare identifiers that carry time, kept as aliases for the `$` spellings. */
export const TIME_IDENTIFIERS: readonly string[] = ["time", "frame", "fframe", "fps"];

const DOLLAR_TIME_PATTERN = /\$(FPS|FF|F|T)\b/g;
const BARE_TIME_PATTERN = /(?<!\.)\b(?:time|frame|fframe|fps)\b/;

const DOLLAR_TO_IDENTIFIER: Record<string, string> = {
  FPS: "fps",
  FF: "fframe",
  F: "frame",
  T: "time"
};

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "new",
  "of",
  "await",
  "yield",
  "throw",
  "case",
  "else",
  "do"
]);

/**
 * Split an expression into code and non-code spans, skipping string literals,
 * regex literals, comments, and the text parts of template literals while still
 * visiting code inside `${...}` template interpolations.
 */
function codeSpans(source: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  // Each entry tracks the brace depth inside an active `${...}` template interpolation.
  const templateBraceDepths: number[] = [];
  let spanStart = 0;
  let index = 0;
  let canStartRegex = true;
  let afterDot = false;

  const scanTemplateText = () => {
    while (index < source.length) {
      if (source[index] === "\\") {
        index += 2;
        continue;
      }
      if (source[index] === "`") {
        index += 1;
        spanStart = index;
        canStartRegex = false;
        afterDot = false;
        return;
      }
      if (source[index] === "$" && source[index + 1] === "{") {
        index += 2;
        templateBraceDepths.push(0);
        spanStart = index;
        canStartRegex = true;
        afterDot = false;
        return;
      }
      index += 1;
    }
    spanStart = index;
    canStartRegex = false;
    afterDot = false;
  };

  while (index < source.length) {
    const char = source[index];

    if (char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v") {
      index += 1;
      continue;
    }

    if (char === '"' || char === "'") {
      spans.push({ start: spanStart, end: index });
      const quote = char;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      spanStart = index;
      canStartRegex = false;
      afterDot = false;
      continue;
    }

    if (char === "`") {
      spans.push({ start: spanStart, end: index });
      index += 1;
      scanTemplateText();
      continue;
    }

    if (char === "/") {
      const next = source[index + 1];
      if (next === "/") {
        spans.push({ start: spanStart, end: index });
        index += 2;
        while (index < source.length && source[index] !== "\n" && source[index] !== "\r") {
          index += 1;
        }
        spanStart = index;
        continue;
      }
      if (next === "*") {
        spans.push({ start: spanStart, end: index });
        index += 2;
        while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
          index += 1;
        }
        if (index < source.length) index += 2;
        spanStart = index;
        continue;
      }
      if (canStartRegex) {
        let scan = index + 1;
        let inClass = false;
        let closed = false;
        while (scan < source.length) {
          const ch = source[scan];
          if (ch === "\n" || ch === "\r") break;
          if (ch === "\\") {
            if (scan + 1 >= source.length || source[scan + 1] === "\n" || source[scan + 1] === "\r") {
              break;
            }
            scan += 2;
            continue;
          }
          if (inClass) {
            if (ch === "]") inClass = false;
            scan += 1;
            continue;
          }
          if (ch === "[") {
            inClass = true;
            scan += 1;
            continue;
          }
          if (ch === "/") {
            scan += 1;
            while (scan < source.length && /[A-Za-z]/.test(source[scan])) scan += 1;
            closed = true;
            break;
          }
          scan += 1;
        }
        if (closed) {
          spans.push({ start: spanStart, end: index });
          index = scan;
          spanStart = index;
          canStartRegex = false;
          afterDot = false;
          continue;
        }
      }
      index += 1;
      canStartRegex = true;
      afterDot = false;
      continue;
    }

    if (templateBraceDepths.length > 0) {
      if (char === "{") {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
        index += 1;
        canStartRegex = true;
        afterDot = false;
        continue;
      }
      if (char === "}") {
        const depth = templateBraceDepths[templateBraceDepths.length - 1];
        if (depth === 0) {
          spans.push({ start: spanStart, end: index });
          templateBraceDepths.pop();
          index += 1;
          scanTemplateText();
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] = depth - 1;
        index += 1;
        canStartRegex = false;
        afterDot = false;
        continue;
      }
    }

    if (/[A-Za-z_$@]/.test(char)) {
      const identStart = index;
      index += 1;
      while (index < source.length && /[\w$]/.test(source[index])) index += 1;
      const word = source.slice(identStart, index);
      canStartRegex = !afterDot && REGEX_PREFIX_KEYWORDS.has(word);
      afterDot = false;
      continue;
    }

    if (/[0-9]/.test(char) || (char === "." && index + 1 < source.length && /[0-9]/.test(source[index + 1]))) {
      index += 1;
      while (index < source.length && /[0-9A-Za-z_]/.test(source[index])) index += 1;
      canStartRegex = false;
      afterDot = false;
      continue;
    }

    if (char === ".") {
      index += 1;
      canStartRegex = true;
      afterDot = true;
      continue;
    }

    if (char === "+" || char === "-") {
      if (source[index + 1] === char) {
        index += 2;
      } else {
        index += 1;
        canStartRegex = true;
      }
      afterDot = false;
      continue;
    }

    if (char === ")" || char === "]" || char === "}") {
      index += 1;
      canStartRegex = false;
      afterDot = false;
      continue;
    }

    index += 1;
    canStartRegex = true;
    afterDot = false;
  }

  spans.push({ start: spanStart, end: source.length });
  return spans;
}

/**
 * Rewrite `$` time variables to their plain identifiers.
 * Returns the source unchanged when it contains no `$`.
 */
export function preprocessExpression(source: string): string {
  if (!source.includes("$")) return source;
  return mapCode(source, (code) =>
    code.replace(DOLLAR_TIME_PATTERN, (_match, key: string) => DOLLAR_TO_IDENTIFIER[key]));
}

/** Rewrite an expression outside its string and template literals, and the literals too when asked. */
export function mapCode(
  source: string,
  rewrite: (code: string) => string,
  literal: (text: string) => string = (text) => text
): string {
  let out = "";
  let cursor = 0;

  for (const span of codeSpans(source)) {
    if (span.start > cursor) out += literal(source.slice(cursor, span.start));
    out += rewrite(source.slice(span.start, span.end));
    cursor = span.end;
  }

  if (cursor < source.length) out += literal(source.slice(cursor));
  return out;
}

/**
 * True if an expression references any time variable in code position (including
 * inside `${...}` template interpolations, but ignoring string/template literal text).
 * This is what sets `isTimeDependent`, which is what lets a per-frame cook
 * recompute only the time-dependent subgraph.
 */
export function hasTimeReference(source: string): boolean {
  for (const span of codeSpans(source)) {
    if (span.end <= span.start) continue;
    const code = source.slice(span.start, span.end);
    if (BARE_TIME_PATTERN.test(code)) return true;
    DOLLAR_TIME_PATTERN.lastIndex = 0;
    if (DOLLAR_TIME_PATTERN.test(code)) return true;
  }
  return false;
}
