'use strict';

module.exports = ({ env }) => ({
  host: env('HOST', '127.0.0.1'),
  port: env.int('PORT', 13497),
  app: {
    keys: env.array('APP_KEYS', ['e2e-test-key-1', 'e2e-test-key-2']),
  },
  webhooks: {
    populateRelations: false,
  },
  mcp: {
    enabled: true,
  },
});
