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
      // 组件用例需要 DOM：留在 node 环境里跑要么直接报错，要么靠 5000 毫秒默认预算撞超时，
      // 整份文件连坐变红，红了也分不清是实现问题还是夹具不对。统一交给 dom 套。
      'apps/extension/src/ui/patterns/**/*.test.tsx',
      'apps/extension/src/ui/primitives/{Button,Card,Checkbox,Input,MediaCover,Tabs,Toast,Toggle}/**/*.test.tsx',
      'apps/extension/src/apps/dashboard/pages/settings/**/*.test.tsx',
    ],
  },
});
