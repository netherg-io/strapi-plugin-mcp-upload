import { describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { fetchUrlSafe, isBlockedIp } from './ssrf';

describe('isBlockedIp', () => {
  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '203.0.113.7', // TEST-NET-3, public-shaped
    '2001:db8::1', // documentation range, not in the refused list
    '2606:4700:4700::1111',
  ])('allows public address %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });

  it.each([
    '127.0.0.1',
    '127.53.0.1',
    '10.0.0.5',
    '172.16.4.9',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1', // CGNAT
    '100.127.255.254',
    '224.0.0.251', // multicast
    '0.0.0.0', // unspecified
    '255.255.255.255', // broadcast
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd00::1',
    'ff02::1', // multicast
    '::ffff:127.0.0.1', // IPv4-mapped loopback, dotted form
    '::ffff:10.1.2.3',
    '::ffff:7f00:1', // IPv4-mapped loopback, hex form
    '::ffff:0a00:1',
    'not-an-ip',
    '',
  ])('refuses non-public address %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });
});

const startServer = (handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) =>
  new Promise<{ server: http.Server; port: number }>((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }));
  });

describe('fetchUrlSafe', () => {
  it('refuses a loopback URL via the SSRF guard', async () => {
    const { server, port } = await startServer((_req, res) => res.end('x'));
    try {
      await expect(
        fetchUrlSafe(`http://127.0.0.1:${port}/file.png`, { maxBytes: 1024, timeoutMs: 2000 })
      ).rejects.toThrow(/blocked address/);
    } finally {
      server.close();
    }
  });

  it('refuses a redirect to a private address', async () => {
    const outer = await startServer((_req, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    try {
      // The first hop is pinned to loopback via the stub; the redirect target
      // is a literal link-local IP resolved without network and must be refused.
      const { defaultResolveHost } = await import('./ssrf');
      await expect(
        fetchUrlSafe(`http://outer.test:${outer.port}/redirect`, {
          maxBytes: 1024,
          timeoutMs: 2000,
          resolveHost: async (host) =>
            host === 'outer.test' ? ['127.0.0.1'] : defaultResolveHost(host),
        })
      ).rejects.toThrow(/blocked address/);
    } finally {
      outer.server.close();
    }
  });

  it('rejects non-http(s) protocols', async () => {
    await expect(
      fetchUrlSafe('ftp://example.test/file.png', { maxBytes: 1024, timeoutMs: 2000 })
    ).rejects.toThrow(/Only http and https/);
  });

  it('caps the streamed body even when Content-Length is absent', async () => {
    const payload = 'a'.repeat(4096);
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(payload);
    });
    try {
      await expect(
        fetchUrlSafe(`http://localhost:${port}/big.png`, {
          maxBytes: 64,
          timeoutMs: 2000,
          allowPrivate: true,
          resolveHost: async () => ['127.0.0.1'],
        })
      ).rejects.toThrow(/too large/i);
    } finally {
      server.close();
    }
  });

  it('downloads a small body against a stubbed public DNS name', async () => {
    const { server, port } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });
    try {
      const fetched = await fetchUrlSafe(`http://files.test:${port}/a.png`, {
        maxBytes: 1024,
        timeoutMs: 2000,
        // Stub DNS only (not the guard): proves the happy path without touching the real resolver.
        resolveHost: async () => ['127.0.0.1'],
        allowPrivate: true,
      });
      expect(fetched.mimeType).toBe('image/png');
      expect(fetched.fileName).toBe('a.png');
      expect(fetched.data.length).toBe(4);
    } finally {
      server.close();
    }
  });
});
