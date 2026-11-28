import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { errors, z } from '@strapi/utils';
import type { Core, Modules } from '@strapi/strapi';

import {
  ASSETS_CREATE_ACTION,
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  MCP_UPLOAD_FILENAME_REQUIRED,
  MCP_UPLOAD_NO_SOURCE,
  MCP_UPLOAD_TOO_LARGE,
} from './constants';
import { assertUploadCreatePermission } from './permissions';
import { sanitizeMediaAsset } from './sanitize';
import { fetchUrlSafe } from './ssrf';
import { loadHostUploadSecurity } from './upload-security';
import { mediaUploadInputSchema, mediaUploadOutputSchema } from './schemas';

export interface McpUploadConfig {
  maxBytes: number;
  fetchTimeoutMs: number;
  /** Test-only: skip the SSRF private-address refusal. Never enabled by default. */
  testAllowLoopback: boolean;
}

export const readMcpUploadConfig = (strapi: Core.Strapi): McpUploadConfig => {
  const raw = (strapi.config.get('plugin::mcp-upload', {}) ?? {}) as Partial<McpUploadConfig>;
  return {
    maxBytes: raw.maxBytes ?? DEFAULT_MAX_BYTES,
    fetchTimeoutMs: raw.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    testAllowLoopback: raw.testAllowLoopback ?? false,
  };
};

type UploadArgs = {
  base64?: string;
  fileName?: string;
  mimeType?: string;
  url?: string;
  folderId?: number | null;
  name?: string;
  alternativeText?: string;
  caption?: string;
};

export type UploadSource =
  | { kind: 'base64'; fileName: string }
  | { kind: 'url'; url: string };

/**
 * Exactly-one-of check for the two upload sources. Lives outside the zod
 * schema on purpose: a `.refine()` would turn the schema into a `ZodEffects`
 * the MCP tool registry cannot publish — the same reason the native tools
 * enforce "at least one field" rules in their handlers instead.
 */
export const resolveUploadSource = (args: UploadArgs): UploadSource => {
  const hasBase64 = args.base64 !== undefined;
  const hasUrl = args.url !== undefined;
  if (hasBase64 === hasUrl) {
    throw new errors.ValidationError(MCP_UPLOAD_NO_SOURCE);
  }
  if (hasBase64) {
    if (args.fileName === undefined) {
      throw new errors.ValidationError(MCP_UPLOAD_FILENAME_REQUIRED);
    }
    return { kind: 'base64', fileName: args.fileName };
  }
  return { kind: 'url', url: args.url as string };
};

const toLimitLabel = (maxBytes: number) => `${(maxBytes / 1024 / 1024).toFixed(0)} MiB`;

export const decodeBase64 = (base64: string, maxBytes: number): Buffer => {
  // Base64 inflates 4/3: reject an over-long payload before decoding it.
  if (base64.length > Math.ceil(maxBytes / 3) * 4 + 8) {
    throw new errors.ApplicationError(MCP_UPLOAD_TOO_LARGE(toLimitLabel(maxBytes)));
  }
  const data = Buffer.from(base64, 'base64');
  if (data.length === 0) {
    throw new errors.ValidationError('The decoded "base64" payload is empty.');
  }
  if (data.length > maxBytes) {
    throw new errors.ApplicationError(MCP_UPLOAD_TOO_LARGE(toLimitLabel(maxBytes)));
  }
  return data;
};

const ok = (structuredContent: z.infer<typeof mediaUploadOutputSchema>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
  structuredContent,
});

/**
 * `media_upload` — creates one Media Library asset from base64 bytes or a URL.
 *
 * Permission and output mirror the native upload tools: the model-level
 * `assets.create` gate runs before any I/O, then the bytes take the same
 * pipeline as an admin HTTP upload — host MIME security (`allowedTypes` /
 * `deniedTypes`, content sniffing), fileInfo validation, then the upload
 * service's own `upload()` (size limits, providers, image processing) —
 * `createdBy`/`updatedBy` are attributed to the calling admin, and the
 * response carries the created asset through the same allowlist sanitizer
 * the read tools use.
 */
export const createMediaUploadHandler = (
  strapi: Core.Strapi,
  context: Modules.MCP.McpHandlerContext
): Modules.MCP.McpToolHandler<typeof mediaUploadInputSchema, typeof mediaUploadOutputSchema> => {
  if (strapi !== (global as { strapi?: unknown }).strapi) {
    throw new Error(
      'The upload `file` service is bound to the ambient `global.strapi`. ' +
        'Refusing to construct the media_upload handler against another instance.'
    );
  }
  return async ({ args }) => {
    assertUploadCreatePermission(strapi, context);
    const source = resolveUploadSource(args);
    const config = readMcpUploadConfig(strapi);

    let data: Buffer;
    let fileName: string;
    let mimeType: string | undefined;
    if (source.kind === 'base64') {
      data = decodeBase64(args.base64 as string, config.maxBytes);
      fileName = source.fileName;
      mimeType = args.mimeType;
    } else {
      const fetched = await fetchUrlSafe(source.url, {
        maxBytes: config.maxBytes,
        timeoutMs: config.fetchTimeoutMs,
        allowPrivate: config.testAllowLoopback,
      });
      data = fetched.data;
      fileName = args.fileName ?? fetched.fileName;
      mimeType = args.mimeType ?? fetched.mimeType;
    }

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'strapi-mcp-upload-'));
    try {
      const filepath = path.join(tmpDir, path.basename(fileName));
      await fsp.writeFile(filepath, data);
      const uploadService = strapi.plugin('upload').service('upload');
      // Same pipeline as an admin HTTP upload: MIME security first (allow/deny
      // lists, content sniffing), then fileInfo validation (incl. folder
      // existence), then the upload service itself.
      const { prepareUploadRequest, validateUploadBody } = loadHostUploadSecurity();
      const { validFiles, filteredBody, errors: validationErrors } = await prepareUploadRequest(
        {
          filepath,
          originalFilename: fileName,
          mimetype: mimeType ?? 'application/octet-stream',
          size: data.length,
        },
        {
          fileInfo: {
            name: args.name,
            alternativeText: args.alternativeText,
            caption: args.caption,
            folder: args.folderId ?? null,
          },
        },
        strapi
      );
      if (validFiles.length === 0) {
        throw new errors.ValidationError(
          validationErrors[0]?.message ?? 'File type is not allowed.'
        );
      }
      const uploadData = await validateUploadBody(filteredBody, false);
      const uploaded = await uploadService.upload(
        { data: uploadData, files: validFiles },
        { user: context.user }
      );
      const created = uploaded?.[0];
      if (!created) {
        throw new errors.ApplicationError('Upload failed: the upload service returned no asset.');
      }
      const asset = await uploadService.findOne(created.id, ['folder']);
      return ok({ data: sanitizeMediaAsset(asset ?? created) });
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  };
};

export const buildMediaUploadToolDefinition = () => ({
  name: 'media_upload',
  title: 'Media: upload asset',
  description:
    'Upload a new file to the Media Library from base64 bytes or a public URL. ' +
    'Provide exactly one of "base64" (with "fileName") or "url". ' +
    'The file goes through the same validation as an admin upload (allowed/denied types, size limits). ' +
    'Returns the created asset; use media_update_asset to edit its metadata afterwards.',
  telemetry: { source: 'mcp-upload', name: 'upload' },
  auth: { policies: [{ action: ASSETS_CREATE_ACTION }] },
  resolveInputSchema: () => mediaUploadInputSchema,
  resolveOutputSchema: () => mediaUploadOutputSchema,
  createHandler: createMediaUploadHandler,
});
