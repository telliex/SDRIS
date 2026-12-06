// Network boundary of the unauthenticated MVP web app (it proxies /backend/* to an API that has no authentication).
// Local-only by construction: the dev/start scripts bind 127.0.0.1, the middleware refuses non-loopback Host values, and
// the proxy target must itself be loopback. None of this is production authentication.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** `localhost:3000`, `127.0.0.1`, `[::1]:3000` -> the host part, lower-cased. */
export function hostnameOf(hostHeader) {
  const h = String(hostHeader ?? '')
    .trim()
    .toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  const colon = h.lastIndexOf(':');
  return colon === -1 || h.indexOf(':') !== colon ? h : h.slice(0, colon);
}

export function isLoopbackHost(hostHeader) {
  const name = hostnameOf(hostHeader);
  return LOOPBACK.has(name) || /^127\.\d+\.\d+\.\d+$/.test(name);
}

/** The API URL the proxy may target: http(s) to a loopback host. Throws otherwise (the web app then refuses to start). */
export function assertLoopbackApiUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('API_URL is not a valid URL.');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !isLoopbackHost(url.host)) {
    throw new Error(
      'API_URL must point to a loopback address (localhost, 127.0.0.1 or [::1]): the MVP API has no authentication ' +
        'and must not be reachable through a proxy to another machine.',
    );
  }
  return url.origin;
}
