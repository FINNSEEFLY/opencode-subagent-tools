/** Truncate a string to a maximum number of Unicode code points. */
export const clip = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string" || value.length === 0) return undefined;
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
};

/** Clip a model-provided string, trimming surrounding whitespace and rejecting blank input. */
export const clipText = (value: unknown, max: number): string | undefined => {
  const text = clip(value, max)?.trim();
  return text && text.length > 0 ? text : undefined;
};

/** Count characters by Unicode code point, matching JSON Schema maxLength. */
export const textLength = (value: string): number => Array.from(value).length;

export const MILLISECONDS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;
export const MINUTES_PER_HOUR = 60;
export const HOURS_PER_DAY = 24;

/** Human duration for activity: `45s`, `4m 12s`, `2h 5m`, `3d 4h`. */
export const duration = (ms: number): string => {
  const total = Math.max(
    0,
    Math.floor((Number.isFinite(ms) ? ms : 0) / MILLISECONDS_PER_SECOND),
  );
  if (total < SECONDS_PER_MINUTE) return `${total}s`;
  const minutes = Math.floor(total / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) {
    const seconds = total % SECONDS_PER_MINUTE;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  if (hours < HOURS_PER_DAY) {
    const remainder = minutes % MINUTES_PER_HOUR;
    return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
  }
  const days = Math.floor(hours / HOURS_PER_DAY);
  const remainder = hours % HOURS_PER_DAY;
  return remainder > 0 ? `${days}d ${remainder}h` : `${days}d`;
};

const XML_ENTITY = /^&(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9._:-]{0,31});/;

/**
 * Split text into code points while keeping an XML entity in one token, so a
 * truncation boundary can never leave a partial entity behind.
 */
const textTokens = (value: string): string[] => {
  const tokens: string[] = [];
  let index = 0;
  while (index < value.length) {
    if (value[index] === "&") {
      const entity = XML_ENTITY.exec(value.slice(index))?.[0];
      if (entity) {
        tokens.push(entity);
        index += entity.length;
        continue;
      }
    }
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    tokens.push(char);
    index += char.length;
  }
  return tokens;
};

const tokenLength = (token: string): number => textLength(token);

export interface Truncation {
  text: string;
  truncated: boolean;
}

const truncate = (value: string, max: number, side: "head" | "tail"): Truncation => {
  const limit = Number.isFinite(max) ? Math.floor(max) : 0;
  if (limit <= 0) return { text: "", truncated: value.length > 0 };
  const tokens = textTokens(value);
  const total = tokens.reduce((sum, token) => sum + tokenLength(token), 0);
  if (total <= limit) return { text: value, truncated: false };

  // The ellipsis occupies one code point of the budget.
  const budget = limit - 1;
  if (budget <= 0) return { text: "…", truncated: true };

  const kept: string[] = [];
  let used = 0;
  if (side === "head") {
    for (const token of tokens) {
      const size = tokenLength(token);
      if (used + size > budget) break;
      kept.push(token);
      used += size;
    }
    return { text: `${kept.join("")}…`, truncated: true };
  }
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index];
    const size = tokenLength(token);
    if (used + size > budget) break;
    kept.unshift(token);
    used += size;
  }
  return { text: `…${kept.join("")}`, truncated: true };
};

/** Keep the start of a string and append an ellipsis when it was cut. */
export const truncateHead = (value: string, max: number): Truncation =>
  truncate(value, max, "head");

/** Keep the end of a string and prepend an ellipsis when it was cut. */
export const truncateTail = (value: string, max: number): Truncation =>
  truncate(value, max, "tail");

const SEPARATOR_CODES: ReadonlySet<number> = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029,
]);

const FORMAT_CHARACTER = /\p{Cf}/u;

/**
 * Make a model-supplied label safe for one-line display: collapse separators,
 * drop controls and format characters, and cap the cleaned text at `max` code
 * points.
 */
export const sanitizeDisplayText = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.length === 0) return "";
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (SEPARATOR_CODES.has(code)) {
      cleaned += " ";
      continue;
    }
    if (isUnsafeControlCode(code) || FORMAT_CHARACTER.test(char)) continue;
    cleaned += char;
  }
  cleaned = cleaned.replace(/\s+/gu, " ").trim();
  if (cleaned.length === 0) return "";

  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  const chars = Array.from(cleaned);
  return chars.length > limit ? chars.slice(0, limit).join("") : cleaned;
};

/** C0/C1 controls, DEL, and Unicode line/paragraph separators. */
export const isUnsafeControlCode = (code: number): boolean =>
  code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;

/** Escape a value for one-line key="value" display output. */
export const escapeText = (value: string): string =>
  Array.from(
    value
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/[\r\n\t]/g, " "),
  )
    .map((char) => (isUnsafeControlCode(char.codePointAt(0) ?? 0) ? "?" : char))
    .join("");

/** Reject spaces and control characters in identifiers. */
export const hasUnsafeIdCharacters = (value: string): boolean =>
  Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x20 || isUnsafeControlCode(code);
  });

/**
 * Reject over-long input with a short message instead of letting the tool
 * runtime echo the whole argument back in a schema-validation error.
 */
export const maxLengthError = (
  value: unknown,
  max: number,
  field: string,
): string | undefined => {
  if (typeof value !== "string") return undefined;
  const length = textLength(value);
  return length > max
    ? `${field} is ${length} characters; maximum is ${max}. Shorten it and retry.`
    : undefined;
};
