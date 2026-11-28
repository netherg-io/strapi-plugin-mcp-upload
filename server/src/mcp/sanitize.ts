/**
 * Projects a raw file row onto the MCP asset shape.
 *
 * A copy of the native `sanitizeMediaAsset` (`@strapi/upload` `mcp/sanitizers`):
 * an allowlist, so `provider`, `provider_metadata` (which can carry provider
 * credentials), `hash`, `formats`, `related` and the private `folderPath` never
 * reach an MCP client — including after new fields are added to the file
 * content-type. Keep the two in step.
 */

const toNullableString = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

const toNullableNumber = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

interface RawAsset {
  id: unknown;
  name?: unknown;
  alternativeText?: unknown;
  caption?: unknown;
  url?: unknown;
  mime?: unknown;
  size?: unknown;
  width?: unknown;
  height?: unknown;
  ext?: unknown;
  folder?: { id?: unknown; name?: unknown } | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export const sanitizeMediaAsset = (asset: RawAsset) => {
  const folder = asset.folder;
  return {
    id: Number(asset.id),
    name: String(asset.name ?? ''),
    alternativeText: toNullableString(asset.alternativeText),
    caption: toNullableString(asset.caption),
    url: String(asset.url ?? ''),
    mime: String(asset.mime ?? ''),
    size: Number(asset.size ?? 0),
    width: toNullableNumber(asset.width),
    height: toNullableNumber(asset.height),
    ext: toNullableString(asset.ext),
    folder:
      folder !== null && folder !== undefined && folder.id !== undefined
        ? { id: Number(folder.id), name: String(folder.name ?? '') }
        : null,
    createdAt: toNullableString(asset.createdAt),
    updatedAt: toNullableString(asset.updatedAt),
  };
};
