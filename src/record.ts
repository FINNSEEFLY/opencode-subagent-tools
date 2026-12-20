/** Shared helpers for reading untrusted record-shaped values. */

export const asRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
};

export const hasOwn = (value: unknown, key: string): boolean =>
  value !== null &&
  typeof value === "object" &&
  Object.prototype.hasOwnProperty.call(value, key);

export const compactJson = (value: unknown): string | undefined => {
  const record = asRecord(value);
  if (!record) return undefined;
  try {
    const json = JSON.stringify(record);
    return json.length > 0 ? json : undefined;
  } catch {
    return undefined;
  }
};
