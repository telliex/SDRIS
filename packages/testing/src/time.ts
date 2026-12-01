import { timestampFromDate, type Timestamp } from '@sdris/shared-kernel';

/** `2026-01-01T00:00:00.000Z` plus `seconds`; a pure function, so nothing depends on the system clock. */
const EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0, 0);

export function syntheticTimestamp(seconds: number): string {
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    throw new RangeError('seconds must be a non-negative integer');
  }
  return new Date(EPOCH_MS + seconds * 1000).toISOString();
}

/**
 * A clock for future injection: each call returns the next second after `startSeconds`, as a kernel `Timestamp`.
 * Every call of the factory returns an independent clock.
 */
export function createSyntheticClock(startSeconds = 100): () => Timestamp {
  let next = startSeconds;
  return (): Timestamp => {
    const result = timestampFromDate(new Date(EPOCH_MS + next * 1000));
    next += 1;
    if (!result.ok) throw new Error('synthetic clock produced an invalid timestamp');
    return result.value;
  };
}
