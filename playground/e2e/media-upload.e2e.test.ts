import http from 'node:http';
import { createRequire } from 'node:module';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// The ESM build of @strapi/strapi ships broken lodash named imports; load the
// CJS build through require, the same way a Strapi server process does.
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createStrapi } = require('@strapi/strapi') as {
  createStrapi: (
    options?: Record<string, unknown>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => any;
};

const PORT = Number(process.env.PORT ?? 13497);
const MCP_URL = `http://127.0.0.1:${PORT}/mcp`;

// 1x1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Minimal MZ (DOS) executable header; detected as application/x-msdownload,
// which the fixture denies via the host upload security config.
const EXE_BUFFER = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(62, 0)]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Strapi = any;

let strapi: Strapi;
let fullAccessToken: string;
let readOnlyToken: string;

const mcpClient = async (token: string) => {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'mcp-upload-e2e', version: '0.0.1' });
  await client.connect(transport);
  return { client, transport };
};

const callTool = async (token: string, name: string, args: Record<string, unknown>) => {
  const { client, transport } = await mcpClient(token);
  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await transport.close();
  }
};

type SignalName = 'SIGTERM' | 'SIGINT';
let strapiSignalListeners: Array<{ signal: SignalName; fn: (...args: never[]) => void }> = [];
let baselineHandles: unknown[] = [];

const snapshotSignalListeners = (): Record<SignalName, Array<(...args: never[]) => void>> => ({
  SIGTERM: [...process.listeners('SIGTERM')] as Array<(...args: never[]) => void>,
  SIGINT: [...process.listeners('SIGINT')] as Array<(...args: never[]) => void>,
});

beforeAll(async () => {
  const appDir = path.join(__dirname, '..');
  // Fresh database and uploads on every run; the fixture DB is a throwaway.
  await fsp.rm(path.join(appDir, '.tmp'), { recursive: true, force: true });
  const uploadsDir = path.join(appDir, 'public', 'uploads');
  await fsp.rm(uploadsDir, { recursive: true, force: true });
  await fsp.mkdir(uploadsDir, { recursive: true });

  const beforeBoot = snapshotSignalListeners();
  baselineHandles = (process as unknown as { _getActiveHandles: () => unknown[] })._getActiveHandles();
  strapi = createStrapi({ appDir });
  await strapi.load();
  await strapi.start();
  // Strapi installs SIGTERM/SIGINT handlers at createStrapi() time that destroy
  // the instance and then call process.exit(). The test runner tears its
  // workers down with SIGTERM, so those handlers would kill the worker
  // mid-teardown ("Channel closed"). Remember exactly the handlers Strapi
  // added and drop only them in afterAll — the runner's own listeners stay
  // untouched. destroy() is not idempotent either, so guard it as well: a
  // second call (teardown racing afterAll) becomes a no-op.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    for (const fn of snapshotSignalListeners()[signal]) {
      if (!beforeBoot[signal].includes(fn)) strapiSignalListeners.push({ signal, fn });
    }
  }

  const originalDestroy = strapi.destroy.bind(strapi);
  let destroyed = false;
  strapi.destroy = async (...args: unknown[]) => {
    if (destroyed) return undefined;
    destroyed = true;
    return originalDestroy(...args);
  };

  const admin =
    (await strapi.db.query('admin::user').findOne({ where: { email: 'e2e@example.test' } })) ??
    (await strapi.service('admin::user').createFirstAdmin({
      firstname: 'E2E',
      lastname: 'Tester',
      email: 'e2e@example.test',
      password: 'Str4pi-test-password!',
    }));

  for (const name of ['e2e-full-access', 'e2e-read-only']) {
    await strapi.db.query('admin::api-token').deleteMany({ where: { name } });
  }
  const fullAccess = await strapi.service('admin::api-token-admin').create(
    {
      name: 'e2e-full-access',
      kind: 'admin',
      adminPermissions: [
        { action: 'plugin::upload.assets.create' },
        { action: 'plugin::upload.read' },
      ],
    },
    admin
  );
  fullAccessToken = fullAccess.accessKey as string;

  const readOnly = await strapi.service('admin::api-token-admin').create(
    {
      name: 'e2e-read-only',
      kind: 'admin',
      adminPermissions: [{ action: 'plugin::upload.read' }],
    },
    admin
  );
  readOnlyToken = readOnly.accessKey as string;
}, 240000);

afterAll(async () => {
  if (strapi) await strapi.destroy();
  for (const { signal, fn } of strapiSignalListeners) process.off(signal, fn);
  strapiSignalListeners = [];
  // The MCP client runs on global fetch (undici), whose pooled keep-alive
  // sockets would keep the worker alive until the runner kills it. Close the
  // pool once every request is done. Best effort: a missing global must not
  // fail the suite.
  try {
    const dispatcher = (globalThis as Record<symbol, unknown>)[
      Symbol.for('undici.globalDispatcher.1')
    ] as { close?: () => Promise<void> } | undefined;
    await dispatcher?.close?.();
  } catch {
    // ignore — the worker exits on its own when nothing is pooled
  }
  // Straggler sockets (server-side close handshakes) release on their own
  // within a beat; wait for them so the runner does not reap a live worker
  // ("Channel closed"). Only handles this file did not start with count.
  const baseline = baselineHandles;
  const deadline = Date.now() + 15000;
  for (;;) {
    const extra = (process as unknown as { _getActiveHandles: () => unknown[] })
      ._getActiveHandles()
      .filter(
        (h) =>
          !baseline.includes(h) &&
          (h as { constructor?: { name?: string } })?.constructor?.name !== 'Timeout'
      );
    if (extra.length === 0) break;
    if (Date.now() > deadline) {
      throw new Error(`e2e teardown timed out with ${extra.length} handles still open`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

describe('media_upload over the native MCP server', () => {
  it('is listed by tools/list alongside the native tools', async () => {
    const { client, transport } = await mcpClient(fullAccessToken);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names).toContain('media_upload');
      expect(names).toContain('media_get_asset');
    } finally {
      await transport.close();
    }
  });

  it('uploads a base64 PNG and the asset reads back via media_get_asset', async () => {
    const upload = await callTool(fullAccessToken, 'media_upload', {
      base64: PNG_BASE64,
      fileName: 'e2e-pixel.png',
      alternativeText: 'e2e pixel',
    });
    expect(upload.isError).not.toBe(true);
    const created = (
      upload.structuredContent as { data: { id: number; name: string; mime: string } }
    ).data;
    expect(created.id).toBeGreaterThan(0);
    expect(created.mime).toBe('image/png');

    const read = await callTool(fullAccessToken, 'media_get_asset', { id: created.id });
    expect(read.isError).not.toBe(true);
    expect((read.structuredContent as { data: { id: number } }).data.id).toBe(created.id);

    const row = await strapi.db.query('plugin::upload.file').findOne({
      where: { id: created.id },
      populate: ['createdBy'],
    });
    expect(row?.createdBy?.id ?? row?.createdBy).toBeTruthy();
  });

  it('refuses a denied executable type from the host security config', async () => {
    const denied = await callTool(fullAccessToken, 'media_upload', {
      base64: EXE_BUFFER.toString('base64'),
      fileName: 'evil.exe',
    });
    expect(denied.isError).toBe(true);
  });

  it('refuses a token without assets.create with the same shape as native tools', async () => {
    await expect(
      callTool(readOnlyToken, 'media_upload', { base64: PNG_BASE64, fileName: 'nope.png' })
    ).rejects.toThrow(/disabled/);
    // Parity: a permissionless token is refused identically by a native tool.
    const owner = await strapi.db.query('admin::user').findOne({ where: { email: 'e2e@example.test' } });
    const empty = await strapi.service('admin::api-token-admin').create(
      { name: 'e2e-empty', kind: 'admin', adminPermissions: [] },
      owner
    );
    await expect(callTool(empty.accessKey as string, 'media_get_asset', { id: 1 })).rejects.toThrow(
      /disabled/
    );
  });

  it('refuses a loopback URL via the SSRF guard', async () => {
    const refused = await callTool(fullAccessToken, 'media_upload', {
      url: `http://127.0.0.1:${PORT}/uploads/e2e-pixel.png`,
    });
    expect(refused.isError).toBe(true);
    // The guard's refusal, not a download failure: a 404 from the loopback
    // server must not satisfy this assertion.
    expect(JSON.stringify(refused)).toMatch(/blocked address/i);
  });

  it('downloads a loopback URL once the test-only harness flag allows it', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from(PNG_BASE64, 'base64'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const localPort = (server.address() as AddressInfo).port;
    strapi.config.set('plugin::mcp-upload', {
      maxBytes: 10 * 1024 * 1024,
      fetchTimeoutMs: 15000,
      testAllowLoopback: true,
    });
    try {
      const upload = await callTool(fullAccessToken, 'media_upload', {
        url: `http://127.0.0.1:${localPort}/e2e-url-pixel.png`,
        name: 'e2e-url-pixel',
      });
      expect(upload.isError).not.toBe(true);
      const created = (upload.structuredContent as { data: { id: number } }).data;
      expect(created.id).toBeGreaterThan(0);
    } finally {
      strapi.config.set('plugin::mcp-upload', {
        maxBytes: 10 * 1024 * 1024,
        fetchTimeoutMs: 15000,
        testAllowLoopback: false,
      });
      server.close();
    }
  });
});
