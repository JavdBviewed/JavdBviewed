const path = require('node:path');
const { defineConfig } = require('vitest/config');

module.exports = defineConfig({
  cacheDir: path.resolve(__dirname, 'tmp/vitest-unit-cache'),
  test: {
    globals: true,
    restoreMocks: true,
    clearMocks: true,
    environment: 'node',
    include: [
      'apps/extension/src/**/*.test.ts',
      'apps/extension/src/**/*.test.tsx',
      'packages/*/src/**/*.test.ts',
      'scripts/**/*.test.ts',
      'tests/*.test.ts',
    ],
    exclude: [
      'apps/extension/src/utils/__tests__/**/*.test.ts',
      'apps/extension/src/content/__tests__/**/*.test.ts',
      'apps/extension/src/services/dataAggregator/__tests__/**/*.test.ts',
      'tests/regression/**/*.test.ts',
      'tests/dom/**/*.test.ts',
      'tests/extension/**/*.test.ts',
      'apps/extension/src/ui/patterns/**/*.test.tsx',
      'apps/extension/src/ui/primitives/{Button,Card,Checkbox,Input,MediaCover,Tabs,Toast,Toggle}/**/*.test.tsx',
      'apps/extension/src/apps/dashboard/pages/settings/**/*.test.tsx',
    ],
  },
});
