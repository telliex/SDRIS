import {
  Injectable,
  ForbiddenException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';

/**
 * Network boundary of the unauthenticated MVP API. It is local-only by construction, not by documentation:
 *  - the server binds a loopback address only (`resolveApiHost` refuses anything else at startup), and
 *  - every request must come from a loopback peer, carry a loopback Host and Origin, and show no non-loopback proxy chain.
 * Header checks alone could be spoofed by a remote client, which is why the bind comes first; the peer address cannot be spoofed.
 * Production authentication is NOT implemented by any of this.
 */

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1']);

/** The only values `API_HOST` may take. Anything else (0.0.0.0, ::, a LAN address, a name) refuses to start. */
export function resolveApiHost(env: Readonly<Record<string, string | undefined>>): string {
  const requested = env.API_HOST?.trim();
  if (requested === undefined || requested === '') return '127.0.0.1';
  if (!LOOPBACK_NAMES.has(requested.toLowerCase())) {
    throw new Error(
      'API_HOST must be a loopback address (127.0.0.1, ::1 or localhost): the MVP API has no authentication and ' +
        'must not be reachable from other machines.',
    );
  }
  return requested.toLowerCase();
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) return false;
  const a = address.toLowerCase();
  return (
    a === '::1' ||
    a === '127.0.0.1' ||
    /^::ffff:127\.\d+\.\d+\.\d+$/.test(a) ||
    /^127\.\d+\.\d+\.\d+$/.test(a)
  );
}

/** `localhost:3000`, `127.0.0.1`, `[::1]:4000` -> the host part. */
function hostnameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  const colon = h.lastIndexOf(':');
  return colon === -1 || h.indexOf(':') !== colon ? h : h.slice(0, colon);
}

export const isLoopbackHostHeader = (value: string | undefined): boolean =>
  value !== undefined &&
  value.trim() !== '' &&
  (LOOPBACK_NAMES.has(hostnameOf(value)) || isLoopbackAddress(hostnameOf(value)));

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHostHeader(url.host)
    );
  } catch {
    return false; // includes the literal "null" origin
  }
}

/** Every address in an `X-Forwarded-For` chain must be loopback. */
const isLoopbackChain = (value: string): boolean =>
  value.split(',').every((part) => isLoopbackAddress(part.trim()) || part.trim() === 'localhost');

interface RequestLike {
  readonly headers: Record<string, string | string[] | undefined>;
  readonly socket?: { readonly remoteAddress?: string | undefined };
}

const first = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v.join(',') : v;

/** Returns why a request is not loopback-only, or null when it is. Exposed for tests. */
export function loopbackViolation(request: RequestLike): string | null {
  if (!isLoopbackAddress(request.socket?.remoteAddress)) return 'peer address';
  if (!isLoopbackHostHeader(first(request.headers.host))) return 'Host header';
  const origin = first(request.headers.origin);
  if (origin !== undefined && !isLoopbackOrigin(origin)) return 'Origin header';
  const forwardedFor = first(request.headers['x-forwarded-for']);
  if (forwardedFor !== undefined && !isLoopbackChain(forwardedFor)) return 'X-Forwarded-For';
  const forwardedHost = first(request.headers['x-forwarded-host']);
  if (
    forwardedHost !== undefined &&
    !forwardedHost.split(',').every((h) => isLoopbackHostHeader(h))
  ) {
    return 'X-Forwarded-Host';
  }
  if (request.headers.forwarded !== undefined) return 'Forwarded header';
  return null;
}

@Injectable()
export class LoopbackGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestLike>();
    if (loopbackViolation(request) !== null) {
      throw new ForbiddenException();
    }
    return true;
  }
}
