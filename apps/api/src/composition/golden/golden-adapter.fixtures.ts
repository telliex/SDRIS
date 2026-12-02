import type {
  GetCaseRequest,
  LinkAttemptRequest,
  GetTestAttemptRequest,
  GetUutRequest,
  OpenCaseRequest,
  RegisterTestAttemptRequest,
  RegisterUutRequest,
} from '@sdris/contracts';
import type { InvestigationService, RequestContext } from '@sdris/investigation';
import type { CorrelationId } from '@sdris/shared-kernel';
import type { SyntheticIssuer } from '../identity';

/**
 * S0-09 WP-A: the test-only request adapter. It translates an S0-08 scenario request (S0-07 contract shapes) into a
 * call of the service, which takes branded ids and entity references. This is a test-local translation: it is not a
 * product mapper, serializer or runtime validator, and it adds no validation. The only deliberate looseness is the
 * `unknown` pass-through of `expectedVersion`, which the two S0-08 `invalid_by_type` scenarios need.
 */

/**
 * Local mirrors of the S0-08 literal types. The architecture checker lets only recognised test files import
 * `@sdris/testing`, so a `*.fixtures.ts` helper cannot import them; the golden test files, which can, assert that
 * these mirrors equal the S0-08 types (drift check, later work package).
 */
export type Operation =
  | 'registerUut'
  | 'getUut'
  | 'registerTestAttempt'
  | 'getTestAttempt'
  | 'openCase'
  | 'getCase'
  | 'linkAttempt';
export type PrincipalKey = 'fixture-engineer' | 'fixture-reader' | 'fixture-automation';
export interface InvalidByTypeLinkRequest {
  readonly caseId: string;
  readonly attemptId: string;
  readonly role: string;
  readonly expectedVersion?: unknown;
}
interface RequestByOperation {
  readonly registerUut: RegisterUutRequest;
  readonly getUut: GetUutRequest;
  readonly registerTestAttempt: RegisterTestAttemptRequest;
  readonly getTestAttempt: GetTestAttemptRequest;
  readonly openCase: OpenCaseRequest;
  readonly getCase: GetCaseRequest;
  readonly linkAttempt: LinkAttemptRequest;
}
export type RequestOf<TOperation extends Operation> = RequestByOperation[TOperation];

/** A free-text correlation label that the request context must reject (S0-08 `correlation: invalid`). */
export const INVALID_CORRELATION_LABEL = 'golden free text label';

/** A fixed, canonical lowercase UUID correlation id; `ordinal` makes it unique per scenario. */
export function correlationIdFor(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal > 0xffff) {
    throw new RangeError('ordinal must be an integer from 0 to 65535');
  }
  return `0190a5b2-0000-4000-8000-${ordinal.toString(16).padStart(12, '0')}`;
}

export interface ContextSpec {
  /** `none` presents no actor handle. */
  readonly principal: PrincipalKey | 'none';
  /** `invalid` is a free-text label. */
  readonly correlation: 'valid' | 'invalid';
  readonly correlationId: string;
}

/** Builds the context the way a caller would: the handle comes from the issuer, never from the scenario. */
export function buildContext(issuer: SyntheticIssuer, spec: ContextSpec): RequestContext {
  const correlationId =
    spec.correlation === 'valid' ? spec.correlationId : INVALID_CORRELATION_LABEL;
  if (spec.principal === 'none') {
    // No handle at all: the property is absent, as in a request that carries no credential.
    return { correlationId: correlationId as CorrelationId } as unknown as RequestContext;
  }
  const issued = issuer.issue(spec.principal);
  if (issued.status !== 'issued') {
    throw new Error(`the synthetic issuer refused the principal ${spec.principal}`);
  }
  return { actor: issued.handle, correlationId: correlationId as CorrelationId };
}

type Id<T extends (...args: never[]) => unknown> = Parameters<T>[1];

/** What the adapter accepts: any S0-07 request of the operation, and the invalid-by-type link input. */
export type AdaptableRequest<TOperation extends Operation> =
  RequestOf<TOperation> | (TOperation extends 'linkAttempt' ? InvalidByTypeLinkRequest : never);

/** Calls the service operation with the adapted request. The service result is returned unchanged. */
export function invokeOperation<TOperation extends Operation>(
  service: InvestigationService,
  context: RequestContext,
  operation: TOperation,
  request: AdaptableRequest<TOperation>,
): Promise<unknown> {
  switch (operation) {
    case 'registerUut': {
      const r = request as RegisterUutRequest;
      return service.registerUut(context, {
        ...(r.serialNumber === undefined ? {} : { serialNumber: r.serialNumber }),
        ...(r.hostname === undefined ? {} : { hostname: r.hostname }),
      });
    }
    case 'getUut':
      return service.getUut(context, (request as GetUutRequest).id as Id<typeof service.getUut>);
    case 'registerTestAttempt': {
      const r = request as RegisterTestAttemptRequest;
      return service.registerTestAttempt(context, {
        uutId: r.uutId as Parameters<typeof service.registerTestAttempt>[1]['uutId'],
        stage: r.stage,
        ...(r.externalExecutionReference === undefined
          ? {}
          : { externalExecutionReference: r.externalExecutionReference }),
      });
    }
    case 'getTestAttempt':
      return service.getTestAttempt(
        context,
        (request as GetTestAttemptRequest).id as Id<typeof service.getTestAttempt>,
      );
    case 'openCase':
      return service.openCase(context, {
        uut: (request as OpenCaseRequest).uut as unknown as Parameters<
          typeof service.openCase
        >[1]['uut'],
      });
    case 'getCase':
      return service.getCase(context, (request as GetCaseRequest).id as Id<typeof service.getCase>);
    case 'linkAttempt': {
      const r = request as InvalidByTypeLinkRequest;
      // `expectedVersion` is passed exactly as given (omitted, a string, a fraction, ...): the service validates it.
      const command: Record<string, unknown> = {
        caseId: r.caseId,
        attemptId: r.attemptId,
        role: r.role,
      };
      if ('expectedVersion' in r) command['expectedVersion'] = r.expectedVersion;
      return service.linkAttempt(
        context,
        command as unknown as Parameters<typeof service.linkAttempt>[1],
      );
    }
    default:
      throw new RangeError(`unknown operation ${String(operation)}`);
  }
}
