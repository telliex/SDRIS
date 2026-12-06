import { NextResponse, type NextRequest } from 'next/server';
import { isLoopbackHost } from './lib/loopback.mjs';

/**
 * Local-only boundary: a request whose Host header is not loopback is refused before any page or proxy route runs, so a
 * misconfigured bind, a reverse proxy or DNS rebinding cannot expose the unauthenticated MVP. The scripts also bind 127.0.0.1.
 */
export function middleware(request: NextRequest): NextResponse {
  if (!isLoopbackHost(request.headers.get('host'))) {
    return new NextResponse('This application accepts only local (loopback) requests.', {
      status: 403,
    });
  }
  return NextResponse.next();
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
