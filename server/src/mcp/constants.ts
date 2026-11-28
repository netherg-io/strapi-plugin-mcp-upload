/**
 * Shared identifiers and messages for the media_upload MCP tool.
 *
 * The action and model UID strings intentionally mirror the upload plugin's own
 * constants (`plugin::upload` `ACTIONS.create` / `FILE_MODEL_UID`): the MCP auth
 * policies and the permission check must name the same grant the admin API uses,
 * and these identifiers are part of Strapi's RBAC contract, not an internal path.
 */

// Gated on `plugin::upload.assets.create`, matching `POST /upload` in the admin API.
export const ASSETS_CREATE_ACTION = 'plugin::upload.assets.create';
export const FILE_MODEL_UID = 'plugin::upload.file';

export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 3;

export const MCP_UPLOAD_NO_SOURCE =
  'Provide exactly one of "base64" or "url" to upload a file.';
export const MCP_UPLOAD_FILENAME_REQUIRED =
  '"fileName" is required when uploading with "base64".';
export const MCP_UPLOAD_TOO_LARGE = (limit: string) =>
  `File too large: maximum allowed size is ${limit}.`;
export const MCP_UPLOAD_FETCH_FAILED = (reason: string) =>
  `Failed to fetch URL: ${reason}.`;
export const MCP_UPLOAD_PRIVATE_HOST = 'URL resolves to a blocked address.';
export const MCP_UPLOAD_BAD_PROTOCOL =
  'Invalid URL protocol. Only http and https are allowed.';
