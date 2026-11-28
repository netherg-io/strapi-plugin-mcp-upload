import { DEFAULT_FETCH_TIMEOUT_MS, DEFAULT_MAX_BYTES } from '../mcp/constants';

/**
 * Plugin configuration, namespaced as `plugin::mcp-upload`.
 *
 * - `maxBytes`: largest accepted upload in bytes, enforced while
 *   streaming/decoding before anything reaches the upload service (default 10 MiB).
 * - `fetchTimeoutMs`: per-hop timeout for URL downloads in milliseconds.
 * - `testAllowLoopback`: test-only escape hatch for the SSRF guard. The plugin
 *   never enables it on its own and never reads it from the environment — only
 *   the host app's config may set it (the e2e harness does, from an explicit
 *   test env var).
 */
export default {
  default: {
    maxBytes: DEFAULT_MAX_BYTES,
    fetchTimeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
    testAllowLoopback: false,
  },
  validator(config: unknown) {
    const { maxBytes, fetchTimeoutMs } = (config ?? {}) as Record<string, unknown>;
    if (maxBytes !== undefined && (!Number.isInteger(maxBytes) || (maxBytes as number) <= 0)) {
      throw new Error('plugin::mcp-upload config "maxBytes" must be a positive integer.');
    }
    if (
      fetchTimeoutMs !== undefined &&
      (!Number.isInteger(fetchTimeoutMs) || (fetchTimeoutMs as number) <= 0)
    ) {
      throw new Error('plugin::mcp-upload config "fetchTimeoutMs" must be a positive integer.');
    }
  },
};
