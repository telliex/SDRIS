/** The browser talks to `/backend/*`; Next forwards it to the API so no CORS configuration is needed. */
const apiBase = process.env.API_URL ?? 'http://localhost:4000';

/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [{ source: '/backend/:path*', destination: `${apiBase}/:path*` }];
  },
};

export default nextConfig;
