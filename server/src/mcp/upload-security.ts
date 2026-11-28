import { createRequire } from 'node:module';
import { errors } from '@strapi/utils';
import type { Core } from '@strapi/strapi';

/**
 * Host upload-pipeline validation, reused rather than reimplemented.
 *
 * The `upload()` service on its own skips the MIME security checks — those run
 * in the admin controller path via `prepareUploadRequest` (MIME allow/deny
 * lists, content sniffing, `detectedMimeType` enrichment) and
 * `validateUploadBody` (fileInfo shape, folder existence). This module loads
 * those two host functions so `media_upload` enforces exactly what an admin
 * HTTP upload enforces.
 *
 * Both live below the upload plugin's package exports map (only
 * `./strapi-server` is public), so they are resolved with a scoped require
 * rooted at the installed `@strapi/upload/package.json` — relative paths from
 * inside the package bypass the exports map, the same way the plugin's own
 * controllers import them relatively. The upload package itself is located
 * through `@strapi/strapi` (a dependency of it), because resolving
 * `@strapi/upload` from this plugin's own directory fails under pnpm, where
 * transitive dependencies are not hoisted.
 *
 * Loaded lazily and fail-closed: if the host layout ever moves, uploads are
 * refused with a clear error instead of silently skipping validation.
 */

export interface HostUploadFile {
  filepath: string;
  originalFilename: string;
  mimetype: string;
  size: number;
  detectedMimeType?: string;
}

interface PreparedUploadRequest {
  validFiles: HostUploadFile[];
  filteredBody: { fileInfo?: Record<string, unknown> };
  errors: Array<{ name: string; message: string }>;
}

interface HostUploadSecurity {
  prepareUploadRequest(
    files: HostUploadFile | HostUploadFile[],
    body: { fileInfo?: Record<string, unknown> },
    strapi: Core.Strapi
  ): Promise<PreparedUploadRequest>;
  validateUploadBody(
    data: { fileInfo?: Record<string, unknown> },
    isMulti: boolean
  ): Promise<{ fileInfo?: Record<string, unknown> }>;
}

let cached: HostUploadSecurity | null = null;

export const loadHostUploadSecurity = (): HostUploadSecurity => {
  if (cached) return cached;
  try {
    // `__filename` exists in the CJS build; the `typeof` guard keeps the ESM
    // build parseable. Either anchor resolves `@strapi/strapi`, a peer
    // dependency visible under npm and pnpm alike.
    const anchorFile: string = typeof __filename !== 'undefined' ? __filename : process.argv[1];
    const selfRequire = createRequire(anchorFile);
    const strapiPkgPath = selfRequire.resolve('@strapi/strapi/package.json');
    const uploadPkgPath = createRequire(strapiPkgPath).resolve('@strapi/upload/package.json');
    const uploadRequire = createRequire(uploadPkgPath);
    const mimeValidation = uploadRequire('./dist/server/utils/mime-validation.js') as Pick<
      HostUploadSecurity,
      'prepareUploadRequest'
    >;
    const uploadValidation = uploadRequire(
      './dist/server/controllers/validation/admin/upload.js'
    ) as Pick<HostUploadSecurity, 'validateUploadBody'>;
    if (
      typeof mimeValidation?.prepareUploadRequest === 'function' &&
      typeof uploadValidation?.validateUploadBody === 'function'
    ) {
      cached = {
        prepareUploadRequest: mimeValidation.prepareUploadRequest,
        validateUploadBody: uploadValidation.validateUploadBody,
      };
    }
  } catch {
    cached = null;
  }
  if (!cached) {
    throw new errors.ApplicationError(
      'media_upload requires the @strapi/upload plugin security checks, which could not be loaded from this Strapi version.'
    );
  }
  return cached;
};
