import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The MVP web app and API have no authentication, so their local-only boundary is tested as runtime behaviour.
const { assertLoopbackApiUrl, isLoopbackHost, hostnameOf } =
  await import('../../apps/web/lib/loopback.mjs');

test('loopback Host values are accepted, anything else is refused', () => {
  for (const ok of [
    'localhost',
    'localhost:3000',
    '127.0.0.1:3000',
    '127.1.2.3',
    '[::1]:3000',
    'LOCALHOST:3000',
  ]) {
    assert.equal(isLoopbackHost(ok), true, ok);
  }
  for (const bad of [
    '',
    undefined,
    'evil.example',
    'evil.example:3000',
    '192.168.1.20:3000',
    '0.0.0.0:3000',
    'localhost.evil.example',
    '127.0.0.1.evil.example',
    'localhost@evil.example',
    '10.0.0.1',
    '[::]:3000',
    '[2001:db8::1]:3000',
  ]) {
    assert.equal(isLoopbackHost(bad), false, String(bad));
  }
  assert.equal(hostnameOf('[::1]:4000'), '::1');
});

test('the proxy target must be a loopback http(s) URL', () => {
  assert.equal(assertLoopbackApiUrl('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  assert.equal(assertLoopbackApiUrl('http://localhost:4000/'), 'http://localhost:4000');
  assert.equal(assertLoopbackApiUrl('http://[::1]:4000'), 'http://[::1]:4000');
  for (const bad of [
    'http://api.example.com:4000',
    'http://10.0.0.5:4000',
    'http://0.0.0.0:4000',
    'https://localhost.evil.example',
    'ftp://localhost',
    'not a url',
    '',
  ]) {
    assert.throws(() => assertLoopbackApiUrl(bad), /API_URL/, bad);
  }
});

test('next.config refuses to load with a non-loopback API_URL and loads with the default', async () => {
  const previous = process.env.API_URL;
  try {
    process.env.API_URL = 'http://api.example.com:4000';
    await assert.rejects(
      import('../../apps/web/next.config.mjs?refuse'),
      /API_URL must point to a loopback/,
    );
    process.env.API_URL = 'http://127.0.0.1:4000';
    const loaded = (await import('../../apps/web/next.config.mjs?accept')).default;
    const rewrites = await loaded.rewrites();
    assert.deepEqual(rewrites, [
      { source: '/backend/:path*', destination: 'http://127.0.0.1:4000/:path*' },
    ]);
  } finally {
    if (previous === undefined) delete process.env.API_URL;
    else process.env.API_URL = previous;
  }
});

test('the web dev and start scripts bind loopback only', () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL('../../apps/web/package.json', import.meta.url), 'utf8'),
  );
  for (const name of ['dev', 'start']) {
    assert.match(scripts[name], /-H 127\.0\.0\.1\b/, name);
    assert.doesNotMatch(scripts[name], /0\.0\.0\.0/, name);
  }
});

test('the web middleware refuses non-loopback hosts for every route except static assets', () => {
  const source = readFileSync(new URL('../../apps/web/middleware.ts', import.meta.url), 'utf8');
  assert.match(source, /isLoopbackHost\(request\.headers\.get\('host'\)\)/);
  assert.match(source, /status: 403/);
  assert.match(source, /matcher: \['\/\(\(\?!_next\/static\|_next\/image\|favicon\.ico\)\.\*\)'\]/);
});
