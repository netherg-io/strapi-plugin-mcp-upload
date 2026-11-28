import type { Core } from '@strapi/strapi';

import { buildMediaUploadToolDefinition } from './mcp/upload-tool';

/**
 * Registers `media_upload` on the native MCP server (`strapi.ai.mcp`).
 *
 * Must run in `register` — the MCP server refuses registrations after it
 * starts. When the native MCP server is disabled (`server.mcp.enabled`) or the
 * registry is absent (older Strapi), this logs one debug line and registers
 * nothing.
 */
const register = ({ strapi }: { strapi: Core.Strapi }) => {
  const mcpEnabled = Boolean(strapi.config.get('server.mcp.enabled', false));
  const registry = (
    strapi as unknown as {
      ai?: { mcp?: { registerTool?: (tool: unknown) => void } };
    }
  ).ai?.mcp;
  if (!mcpEnabled || typeof registry?.registerTool !== 'function') {
    strapi.log.debug(
      '[mcp-upload] Native MCP server is disabled or unavailable; media_upload not registered.'
    );
    return;
  }
  registry.registerTool(buildMediaUploadToolDefinition());
};

export default register;
