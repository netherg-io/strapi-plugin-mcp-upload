'use strict';

module.exports = ({ env }) => ({
  'mcp-upload': {
    enabled: true,
    config: {
      // Test-only escape hatch for the SSRF guard, read here in the harness
      // only. The plugin itself never reads this variable and defaults it off.
      testAllowLoopback: env('MCP_UPLOAD_TEST_ALLOW_LOOPBACK', '0') === '1',
    },
  },
  upload: {
    config: {
      // Deterministic control for the e2e denied-type case.
      security: {
        deniedTypes: ['application/x-msdownload'],
      },
    },
  },
});
