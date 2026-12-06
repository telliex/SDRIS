import { assertLoopbackApiUrl } from './lib/loopback.mjs';

/** The browser talks to `/backend/*`; Next forwards it to the loopback-only API, so no CORS configuration is needed. */
const apiBase = assertLoopbackApiUrl(process.env.API_URL ?? 'http://127.0.0.1:4000');

/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [{ source: '/backend/:path*', destination: `${apiBase}/:path*` }];
  },
};

export default nextConfig;
