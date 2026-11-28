import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { errors } from '@strapi/utils';

import {
  MAX_REDIRECTS,
  MCP_UPLOAD_BAD_PROTOCOL,
  MCP_UPLOAD_FETCH_FAILED,
  MCP_UPLOAD_PRIVATE_HOST,
} from './constants';

/**
 * SSRF-safe URL fetch over Node built-ins.
 *
 * Rules, enforced per hop (the initial URL and every redirect target):
 * - http and https only;
 * - the hostname is resolved with `dns.lookup(all: true)` and EVERY returned
 *   address must be public — one blocked address fails the whole hostname, so
 *   a hostile resolver cannot smuggle a private address past the check;
 * - the request connects to the pinned resolved IP via a custom `lookup`, so
 *   the address used is the address checked (no DNS-rebinding gap), while TLS
 *   SNI and certificate verification still use the original hostname;
 * - at most `MAX_REDIRECTS` redirects are followed, each re-validated;
 * - the body is counted while streaming and aborted past `maxBytes`, so the
 *   cap holds even when Content-Length is missing or lying.
 *
 * This is stricter than the host upload service's own `fetchUrlToInputFile`
 * (which checks only the first resolved address against a smaller block list
 * and never re-validates redirects), so uploads through this tool do not reuse
 * it.
 */

type IpFamily = 'ipv4' | 'ipv6';

const blockList = new net.BlockList();
for (const [subnet, prefix, family] of [
  // loopback
  ['127.0.0.0', 8, 'ipv4'],
  ['::1', 128, 'ipv6'],
  // RFC-1918 private
  ['10.0.0.0', 8, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  // link-local (incl. cloud metadata endpoints)
  ['169.254.0.0', 16, 'ipv4'],
  ['fe80::', 10, 'ipv6'],
  // unique-local (private IPv6)
  ['fc00::', 7, 'ipv6'],
  // carrier-grade NAT — not routable from a server's perspective
  ['100.64.0.0', 10, 'ipv4'],
  // multicast
  ['224.0.0.0', 4, 'ipv4'],
  ['ff00::', 8, 'ipv6'],
  // unspecified + limited broadcast
  ['0.0.0.0', 8, 'ipv4'],
  ['::', 128, 'ipv6'],
  ['255.255.255.255', 32, 'ipv4'],
  // benchmarking (not globally reachable)
  ['198.18.0.0', 15, 'ipv4'],
  // TEST-NET-1/2/3 (documentation, not globally reachable)
  ['192.0.2.0', 24, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  // reserved (class E)
  ['240.0.0.0', 4, 'ipv4'],
] as Array<[string, number, IpFamily]>) {
  blockList.addSubnet(subnet, prefix, family);
}

/** Maps an IPv4-mapped IPv6 address (`::ffff:1.2.3.4` or `::ffff:102:304`) to its IPv4 part. */
const unmapIpv4Mapped = (ip: string): string | null => {
  const lower = ip.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const rest = ip.slice('::ffff:'.length);
  if (net.isIP(rest) === 4) return rest;
  // hex form: last 32 bits as two hextets, e.g. ::ffff:7f00:1
  const parts = rest.split(':');
  if (parts.length !== 2 || parts.some((p) => !/^[0-9a-fA-F]{1,4}$/.test(p))) return null;
  const n = parseInt(parts.map((p) => p.padStart(4, '0')).join(''), 16);
  if (!Number.isFinite(n)) return null;
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].join('.');
};

/** True when the address must never be fetched from. Unparseable input fails closed. */
export const isBlockedIp = (ip: string): boolean => {
  const mapped = unmapIpv4Mapped(ip);
  if (mapped) return blockList.check(mapped, 'ipv4');
  const family = net.isIP(ip);
  if (family === 4) return blockList.check(ip, 'ipv4');
  if (family === 6) return blockList.check(ip, 'ipv6');
  return true;
};

export type ResolveHost = (hostname: string) => Promise<string[]>;

export const defaultResolveHost: ResolveHost = async (hostname) =>
  (await dns.lookup(hostname, { all: true })).map((entry) => entry.address);

export interface FetchUrlOptions {
  maxBytes: number;
  timeoutMs: number;
  /** Test-only escape hatch: skip the private-address refusal (default false). */
  allowPrivate?: boolean;
  resolveHost?: ResolveHost;
  requestPinned?: RequestPinnedFn;
}

export interface FetchedBytes {
  data: Buffer;
  mimeType: string;
  fileName: string;
}

const parseHttpUrl = (rawUrl: string): URL => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new errors.ValidationError(MCP_UPLOAD_FETCH_FAILED(`invalid URL: ${rawUrl}`));
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new errors.ValidationError(MCP_UPLOAD_BAD_PROTOCOL);
  }
  return parsed;
};

const fileNameFromResponse = (finalUrl: string, contentDisposition: string | null): string => {
  if (contentDisposition) {
    // RFC 5987/6266: only the `filename*` form is percent-encoded. A plain
    // `filename` may legally contain a literal `%`, so it must not be decoded.
    const encoded = contentDisposition.match(/filename\*\s*=\s*(?:UTF-8'')?([^;\r\n]*)/i);
    const rawEncoded = encoded?.[1]?.trim().replace(/^"|"$/g, '');
    if (rawEncoded) {
      try {
        return path.basename(decodeURIComponent(rawEncoded));
      } catch {
        // Malformed encoding: fall through to the plain filename or URL.
      }
    }
    // `filename` (without `*`) does not match `filename*=` — the `*`
    // prevents the `=` from following the name.
    const plain = contentDisposition.match(/filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]*)/i);
    const name = (plain?.[1] ?? plain?.[2])?.trim();
    if (name) return path.basename(name);
  }
  try {
    const leaf = new URL(finalUrl).pathname.split('/').pop();
    if (leaf) return path.basename(decodeURIComponent(leaf));
  } catch {
    // fall through to the default name
  }
  return `upload_${Date.now()}`;
};

interface PinnedResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  /** Clears the per-hop deadline. The caller owns it once the hop resolves. */
  done: () => void;
}

/** Injectable hop for tests; the default pins the connection to the checked IP. */
export type RequestPinnedFn = (
  parsed: URL,
  ip: string,
  timeoutMs: number
) => Promise<PinnedResponse>;

/** `URL.hostname` keeps IPv6 brackets (`[::1]`); resolution and SNI need them off. */
const unbracketedHostname = (hostname: string): string =>
  hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

/** One HTTP hop against the pinned IP; redirects are returned, not followed, here. */
const defaultRequestPinned: RequestPinnedFn = (
  parsed: URL,
  ip: string,
  timeoutMs: number
): Promise<PinnedResponse> =>
  new Promise((resolve, reject) => {
    const mod = parsed.protocol === 'https:' ? https : http;
    const host = unbracketedHostname(parsed.hostname);
    let res: http.IncomingMessage | null = null;
    const timer = setTimeout(() => {
      // The deadline covers the whole hop, not just the headers: a stalled
      // body must fail instead of holding the upload open. Reject directly:
      // some responses (e.g. `101 Switching Protocols`) bypass the response
      // callback and tear the request down without an 'error', so destroying
      // alone would leave this hop pending past its deadline.
      const timedOut = new errors.ApplicationError(MCP_UPLOAD_FETCH_FAILED('request timed out'));
      res?.destroy(timedOut);
      req.destroy(timedOut);
      reject(timedOut);
    }, timeoutMs);
    const done = () => clearTimeout(timer);
    const req = mod.request(
      {
        protocol: parsed.protocol,
        host,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: { accept: '*/*', 'user-agent': 'strapi-mcp-upload' },
        // Pin the connection to the address already checked above; TLS still
        // verifies against the hostname.
        lookup: (_hostname, options, callback) => {
          const family = net.isIP(ip) === 6 ? 6 : 4;
          if (typeof options === 'object' && options.all) {
            callback(null, [{ address: ip, family }] as never);
          } else {
            (callback as (err: null, address: string, family: number) => void)(null, ip, family);
          }
        },
      },
      (response) => {
        res = response;
        resolve({ statusCode: response.statusCode ?? 0, headers: response.headers, stream: response, done });
      }
    );
    req.on('error', (error) => {
      done();
      if (error instanceof errors.ApplicationError) reject(error);
      else reject(new errors.ApplicationError(MCP_UPLOAD_FETCH_FAILED(error.message)));
    });
    req.end();
  });

export const fetchUrlSafe = async (
  rawUrl: string,
  {
    maxBytes,
    timeoutMs,
    allowPrivate = false,
    resolveHost = defaultResolveHost,
    requestPinned = defaultRequestPinned,
  }: FetchUrlOptions
): Promise<FetchedBytes> => {
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = parseHttpUrl(current);
    const addresses = await resolveHost(unbracketedHostname(parsed.hostname)).catch(
      (error: unknown) => {
        throw new errors.ApplicationError(
          MCP_UPLOAD_FETCH_FAILED(
            `could not resolve ${parsed.hostname}: ${error instanceof Error ? error.message : String(error)}`
          )
        );
      }
    );
    if (addresses.length === 0) {
      throw new errors.ApplicationError(MCP_UPLOAD_FETCH_FAILED(`could not resolve ${parsed.hostname}`));
    }
    if (!allowPrivate && addresses.some(isBlockedIp)) {
      throw new errors.ApplicationError(`${MCP_UPLOAD_PRIVATE_HOST} (${current})`);
    }
    const response = await requestPinned(parsed, addresses[0]!, timeoutMs);
    const { statusCode, headers, stream, done } = response;
    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      // Release the redirect response before following it or refusing it.
      stream.destroy();
      done();
      if (hop === MAX_REDIRECTS) {
        throw new errors.ApplicationError(MCP_UPLOAD_FETCH_FAILED('too many redirects'));
      }
      current = new URL(headers.location, current).toString();
      continue;
    }
    if (statusCode < 200 || statusCode >= 300) {
      stream.destroy();
      done();
      throw new errors.ApplicationError(MCP_UPLOAD_FETCH_FAILED(`${current} (${statusCode})`));
    }
    const declared = parseInt(headers['content-length'] ?? '', 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      stream.destroy();
      done();
      throw new errors.ApplicationError(
        `File too large: maximum allowed size is ${(maxBytes / 1024 / 1024).toFixed(0)} MiB.`
      );
    }
    const tooLarge = () =>
      new errors.ApplicationError(
        `File too large: maximum allowed size is ${(maxBytes / 1024 / 1024).toFixed(0)} MiB.`
      );
    const data = await new Promise<Buffer>((resolvePromise, rejectPromise) => {
      const chunks: Buffer[] = [];
      let received = 0;
      stream.on('data', (chunk: Buffer) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        received += buffer.length;
        if (received > maxBytes) {
          stream.destroy();
          done();
          rejectPromise(tooLarge());
          return;
        }
        chunks.push(buffer);
      });
      stream.on('end', () => {
        done();
        resolvePromise(Buffer.concat(chunks));
      });
      stream.on('error', (error: Error) => {
        done();
        rejectPromise(error);
      });
    });
    return {
      data,
      mimeType: (headers['content-type'] ?? '').split(';')[0]!.trim() || 'application/octet-stream',
      fileName: fileNameFromResponse(current, headers['content-disposition'] ?? null),
    };
  }
  throw new errors.ApplicationError(MCP_UPLOAD_FETCH_FAILED('too many redirects'));
};
