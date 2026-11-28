import { errors } from '@strapi/utils';
import type { Core } from '@strapi/strapi';
import type { Ability } from '@casl/ability';

import { ASSETS_CREATE_ACTION, FILE_MODEL_UID } from './constants';

export interface UploadToolContext {
  userAbility: Ability;
  user: { id: string | number };
}

/**
 * Throws `ForbiddenError` unless the MCP session's ability permits
 * `plugin::upload.assets.create` on the file model — the same model-level gate
 * the native upload tools apply (`assertMediaPermission`), before any I/O.
 */
export const assertUploadCreatePermission = (
  strapi: Core.Strapi,
  context: UploadToolContext
) => {
  const pm = strapi.service('admin::permission').createPermissionsManager({
    ability: context.userAbility,
    action: ASSETS_CREATE_ACTION,
    model: FILE_MODEL_UID,
  });
  if (!pm.isAllowed) {
    throw new errors.ForbiddenError();
  }
  return pm;
};
