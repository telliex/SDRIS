import type { EntityId } from '@sdris/shared-kernel';
import type { EntityKind } from './types';

/**
 * Deterministic identifiers. The fixture namespace `0190a5b1` is disjoint from the private identity fixture
 * namespace `0190a5b0` of `apps/api`. No `Date`, randomness, environment or module-global state is used here.
 */
const PREFIX = '0190a5b1-0000-7000-8000-';
const KIND_DIGIT: Readonly<Record<EntityKind, string>> = {
  UUT: '1',
  TestAttempt: '2',
  InvestigationCase: '3',
};
/** The digit of ids produced by a sequential source: not an entity kind, so it never collides with an entity id. */
const SEQUENCE_DIGIT = 'f';
const MAX_ORDINAL = 0xfffffffffff;

function ordinalDigits(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal > MAX_ORDINAL) {
    throw new RangeError(`ordinal must be an integer from 0 to ${MAX_ORDINAL}`);
  }
  return ordinal.toString(16).padStart(11, '0');
}

/** Ordinals from this value upward name entities that must not exist (`missing.*`). */
export const MISSING_ORDINAL = 0x900;

/** A pure function: the same arguments always give the same lowercase UUIDv7 string. */
export function syntheticId(kind: EntityKind, ordinal: number): string {
  return `${PREFIX}${KIND_DIGIT[kind]}${ordinalDigits(ordinal)}`;
}

/**
 * A new, independent id source on every call (a closure over its own counter), with the signature the service
 * expects for `newId`. Sequences are positional: the service passes no kind at runtime. With a script, the ids are
 * returned in order and an exhausted script throws; without one, a fixed counting sequence is produced.
 */
export function createSequentialIdSource(
  script?: readonly string[],
): <TType extends string>() => EntityId<TType> {
  let position = 0;
  return <TType extends string>(): EntityId<TType> => {
    const index = position;
    position += 1;
    if (script !== undefined) {
      const scripted = script[index];
      if (scripted === undefined) throw new RangeError('the scripted id sequence is exhausted');
      return scripted as EntityId<TType>;
    }
    return `${PREFIX}${SEQUENCE_DIGIT}${ordinalDigits(index + 1)}` as EntityId<TType>;
  };
}
