/**
 * Immutability helpers. A trusted constant (schema, action catalog) is deeply frozen so no caller can alter what is sent or
 * what a record means; a stored result is kept as a frozen master and every caller receives its own deep copy.
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

/** A deep, mutable copy (records hold only plain JSON-like data). */
export const deepCopy = <T>(value: T): T => structuredClone(value);
