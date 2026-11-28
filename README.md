# strapi-plugin-mcp-upload

Adds a single `media_upload` tool to [Strapi](https://strapi.io)'s native MCP server. The native Media Library tools can list, read, update, move and delete assets, but they cannot create one — this plugin fills that gap.

Requires Strapi `^5.47.0` with the native MCP server enabled (`server.mcp.enabled: true`, served at `/mcp`, admin-token auth).

## Install

```sh
npm install strapi-plugin-mcp-upload
```

Enable the plugin (enabled by default) and the MCP server:

```js
// config/server.js
module.exports = {
  mcp: { enabled: true },
};
```

## Config

`config/plugins.js` (all optional):

```js
module.exports = {
  'mcp-upload': {
    config: {
      maxBytes: 10 * 1024 * 1024, // largest accepted upload, enforced while streaming/decoding
      fetchTimeoutMs: 15000, // per-hop timeout for URL downloads
      // testAllowLoopback: false, // test-only SSRF escape hatch, never enable in production
    },
  },
};
```

## Permission

Callers need `plugin::upload.assets.create` on the file model (same grant as `POST /upload`). Without it the tool is refused, exactly like the native upload tools.

## Upload rules

- Input is either `base64` (+ required `fileName`, optional `mimeType`) or `url`, never both. Optional `folderId`, `name`, `alternativeText`, `caption`.
- Bytes pass through the host upload pipeline: host `security.allowedTypes`/`deniedTypes` and content sniffing, `fileInfo` validation, then the upload service (size limits, storage provider, image processing). `createdBy`/`updatedBy` are set to the calling admin.
- URL downloads are SSRF-guarded: http(s) only, every resolved address must be public (loopback, private, link-local, CGNAT, multicast, unspecified and IPv4-mapped equivalents refused), the connection is pinned to the checked IP, at most 3 redirects (each re-validated), response body capped at `maxBytes`.
- The response is the created asset in the same sanitized shape `media_get_asset` returns.

## Example

```json
{
  "name": "media_upload",
  "arguments": {
    "base64": "<base64 png>",
    "fileName": "photo.png",
    "alternativeText": "A photo"
  }
}
```

## Development

```sh
npm run build # compile dist/
npm run verify # strapi-plugin verify
npm ci --prefix playground # fixture dependencies, required before the e2e run
npm test # unit + e2e (boots the playground fixture on SQLite)
```

## License

MIT
