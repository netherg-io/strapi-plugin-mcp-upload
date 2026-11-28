import { z } from '@strapi/utils';

/**
 * Input and output schemas for the media_upload MCP tool.
 *
 * The shape follows the native upload MCP tools (`@strapi/upload` `mcp/schemas`):
 * plain `z.object(...)` with `.strict()`, descriptions aimed at the calling agent,
 * and no `.refine()` — a refinement would turn the schema into a `ZodEffects`
 * the MCP tool registry cannot publish. The "exactly one of base64/url" rule is
 * therefore enforced in the handler (`resolveUploadSource`), not here.
 */
export const mediaUploadInputSchema = z
  .object({
    base64: z
      .string()
      .min(1)
      .describe('File contents as a base64 string. Provide either this or "url", never both.')
      .optional(),
    fileName: z
      .string()
      .min(1)
      .describe('File name with extension (e.g. "photo.png"). Required with "base64"; ignored with "url" unless the URL carries no usable name.')
      .optional(),
    mimeType: z
      .string()
      .min(1)
      .describe('Mime type override (e.g. "image/png"). Optional: the upload pipeline detects the type when omitted.')
      .optional(),
    url: z
      .string()
      .min(1)
      .describe('Public http(s) URL to download and upload. Provide either this or "base64", never both. Private, loopback and cloud-metadata addresses are refused.')
      .optional(),
    folderId: z
      .number()
      .int()
      .min(1)
      .describe('Numeric id of the destination folder. Omit for the media library root. Use media_list_folders to discover folder ids.')
      .nullable()
      .optional(),
    name: z
      .string()
      .min(1)
      .describe('Asset name as shown in the Media Library. Defaults to the file name.')
      .optional(),
    alternativeText: z
      .string()
      .describe('Alt text used by the frontend for accessibility.')
      .optional(),
    caption: z
      .string()
      .describe('Caption shown alongside the asset.')
      .optional(),
  })
  .strict();

/**
 * The asset shape the tool returns — the same allowlist the native read tools
 * publish (`mediaAssetOutputSchema` in `@strapi/upload` `mcp/schemas`), kept as a
 * copy because that schema is not part of the upload plugin's public exports.
 * Keep the two in step: a field added to the file content-type stays invisible
 * here until it is added both here and in `sanitize.ts`.
 */
export const mediaUploadOutputSchema = z.object({
  data: z.object({
    id: z.number().describe('Numeric asset id — the canonical identifier for this asset.'),
    name: z.string(),
    alternativeText: z.string().nullable().optional(),
    caption: z.string().nullable().optional(),
    url: z.string().describe('Public (or signed, for private providers) URL of the asset.'),
    mime: z.string().describe('Mime type, e.g. "image/png".'),
    size: z.number().describe('File size in kilobytes, as stored by Strapi.'),
    width: z.number().nullable().optional().describe('Pixel width, images only.'),
    height: z.number().nullable().optional().describe('Pixel height, images only.'),
    ext: z.string().nullable().optional().describe('File extension including the dot, e.g. ".png".'),
    folder: z
      .object({
        id: z.number(),
        name: z.string(),
      })
      .nullable()
      .optional()
      .describe('Containing folder, or null when the asset sits at the media library root.'),
    createdAt: z.string().nullable().optional(),
    updatedAt: z.string().nullable().optional(),
  }),
});
