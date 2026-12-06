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
