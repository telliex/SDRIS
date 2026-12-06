import 'reflect-metadata';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EvidenceModule } from './evidence.module';
import type { ComposedEvidence } from './evidence.composition';
import { loopbackViolation, resolveApiHost } from './loopback';

const fake = {
  imports: { listBatches: async () => [] },
  close: async () => undefined,
} as unknown as ComposedEvidence;

async function start() {
  class Root {}
  Module({ imports: [EvidenceModule.register(fake)] })(Root);
  const app = await NestFactory.create(Root, { logger: false });
  await app.listen(0, resolveApiHost({}));
  return { app, port: (app.getHttpServer().address() as AddressInfo).port };
}

const request = (port: number, headers: http.OutgoingHttpHeaders = {}) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/imports', method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });

describe('API bind address', () => {
  it('defaults to 127.0.0.1 and accepts only loopback values', () => {
    assert.equal(resolveApiHost({}), '127.0.0.1');
    assert.equal(resolveApiHost({ API_HOST: ' LOCALHOST ' }), 'localhost');
    assert.equal(resolveApiHost({ API_HOST: '::1' }), '::1');
    for (const bad of ['0.0.0.0', '::', '192.168.1.5', 'example.com', '*']) {
      assert.throws(() => resolveApiHost({ API_HOST: bad }), /loopback/, bad);
    }
  });
});

describe('request boundary (real HTTP on loopback)', () => {
  it('serves a normal loopback request and the web proxy shape (forwarded loopback client, local origin)', async () => {
    const { app, port } = await start();
    try {
      assert.equal((await request(port)).status, 200);
      assert.equal(
        (
          await request(port, {
            host: `localhost:${port}`,
            origin: 'http://localhost:3000',
            'x-forwarded-for': '127.0.0.1',
            'x-forwarded-host': 'localhost:3000',
          })
        ).status,
        200,
      );
    } finally {
      await app.close();
    }
  });

  it('refuses spoofed Host, foreign Origin, forwarded remote clients and Forwarded headers with a bodyless 403 code', async () => {
    const { app, port } = await start();
    try {
      const cases: Record<string, http.OutgoingHttpHeaders> = {
        'foreign Host (DNS rebinding)': { host: 'evil.example' },
        'LAN Host': { host: '192.168.1.20:4000' },
        'lookalike Host': { host: 'localhost.evil.example' },
        'foreign Origin (browser CSRF)': { origin: 'https://evil.example' },
        'null Origin': { origin: 'null' },
        'remote forwarded client': { 'x-forwarded-for': '203.0.113.9' },
        'remote client behind a loopback hop': { 'x-forwarded-for': '203.0.113.9, 127.0.0.1' },
        'forwarded host': { 'x-forwarded-host': 'evil.example' },
        'Forwarded header': { forwarded: 'for=203.0.113.9' },
      };
      for (const [label, headers] of Object.entries(cases)) {
        const response = await request(port, headers);
        assert.equal(response.status, 403, label);
        assert.equal(JSON.parse(response.body).code, 'FORBIDDEN', label);
      }
    } finally {
      await app.close();
    }
  });

  it('flags a non-loopback peer address however the headers look', () => {
    const headers = { host: 'localhost:4000' };
    assert.equal(loopbackViolation({ headers, socket: { remoteAddress: '127.0.0.1' } }), null);
    assert.equal(loopbackViolation({ headers, socket: { remoteAddress: '::1' } }), null);
    assert.equal(
      loopbackViolation({ headers, socket: { remoteAddress: '::ffff:127.0.0.1' } }),
      null,
    );
    for (const remote of ['192.168.1.5', '10.0.0.4', '::ffff:10.0.0.4', '203.0.113.9', undefined]) {
      assert.equal(
        loopbackViolation({ headers, socket: { remoteAddress: remote } }),
        'peer address',
        String(remote),
      );
    }
  });

  it('is not reachable on a non-loopback interface address of this machine', async (t) => {
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i !== undefined && i.family === 'IPv4' && !i.internal);
    if (lan === undefined) return t.skip('this machine has no non-loopback IPv4 interface');
    const { app, port } = await start();
    try {
      const outcome = await new Promise<string>((resolve) => {
        const socket = net.connect({ host: lan.address, port, timeout: 1500 });
        socket.on('connect', () => (socket.destroy(), resolve('connected')));
        socket.on('error', (e) => resolve((e as NodeJS.ErrnoException).code ?? 'error'));
        socket.on('timeout', () => (socket.destroy(), resolve('timeout')));
      });
      assert.notEqual(outcome, 'connected');
    } finally {
      await app.close();
    }
  });
});

describe('aggregate upload budget (enforced while the body is received)', () => {
  const sent: string[] = [];
  const spy = {
    imports: {
      listBatches: async () => [],
      importFiles: async () => (sent.push('files'), {}),
      importZip: async () => (sent.push('zip'), {}),
      importText: async () => (sent.push('text'), {}),
    },
    close: async () => undefined,
  } as unknown as ComposedEvidence;

  async function startSpy() {
    class Root {}
    Module({ imports: [EvidenceModule.register(spy)] })(Root);
    const app = await NestFactory.create(Root, { logger: false });
    await app.listen(0, '127.0.0.1');
    return { app, port: (app.getHttpServer().address() as AddressInfo).port };
  }

  /** A raw multipart POST streamed in 1 MiB chunks, optionally without Content-Length (chunked transfer). */
  const upload = (port: number, route: string, totalBytes: number, chunked: boolean) =>
    new Promise<{ status: number; code?: string }>((resolve) => {
      const boundary = '----sdris';
      const headers: http.OutgoingHttpHeaders = {
        'content-type': `multipart/form-data; boundary=${boundary}`,
      };
      if (!chunked) headers['content-length'] = String(totalBytes);
      let answered = false;
      const done = (v: { status: number; code?: string }) => {
        if (!answered) {
          answered = true;
          resolve(v);
        }
      };
      const req = http.request(
        { host: '127.0.0.1', port, path: route, method: 'POST', headers },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () =>
            done({
              status: res.statusCode ?? 0,
              code: (JSON.parse(body || '{}') as { code?: string }).code,
            }),
          );
        },
      );
      req.on('error', () => done({ status: -1 })); // the server closed the connection after answering 413
      const chunk = Buffer.alloc(1024 * 1024, 0x61);
      let sentBytes = 0;
      const write = () => {
        while (sentBytes < totalBytes) {
          const piece = Math.min(chunk.length, totalBytes - sentBytes);
          sentBytes += piece;
          if (!req.write(piece === chunk.length ? chunk : chunk.subarray(0, piece))) {
            req.once('drain', write);
            return;
          }
        }
        req.end();
      };
      write();
    });

  it('refuses a chunked multipart body (no Content-Length) over the budget with 413 and never calls the service', async () => {
    const { app, port } = await startSpy();
    try {
      for (const route of ['/imports/files', '/imports/zip', '/imports/text']) {
        const result = await upload(port, route, 60 * 1024 * 1024, true);
        assert.equal(result.status, 413, route);
        assert.equal(result.code, 'BATCH_TOO_LARGE', route);
      }
      assert.deepEqual(sent, []);
    } finally {
      await app.close();
    }
  });

  it('refuses an over-budget declared Content-Length before reading the body', async () => {
    const { app, port } = await startSpy();
    try {
      const result = await upload(port, '/imports/files', 60 * 1024 * 1024, false);
      assert.equal(result.status, 413);
      assert.deepEqual(sent, []);
    } finally {
      await app.close();
    }
  });

  it('keeps serving after an aborted oversized upload (cleanup)', async () => {
    const { app, port } = await startSpy();
    try {
      await upload(port, '/imports/files', 60 * 1024 * 1024, true);
      assert.equal((await request(port)).status, 200);
    } finally {
      await app.close();
    }
  });
});
