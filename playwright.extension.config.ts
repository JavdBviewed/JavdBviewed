/**
 * @file playwright.extension.config.ts
 * @description 拓展真浏览器冒烟测试配置：独立 profile、串行执行、保留 trace 便于人工复核
 * @module tests/extension-e2e
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  // 开跑前体检：产物必须是当前提交打的。改完代码不重打产物 = 测的是旧包，
  // 12-06 一天三次踩到（两次拿到假红），所以把它变成硬拒绝。
  globalSetup: './tests/extension-e2e/helpers/distFreshnessGuard.ts',
  testDir: 'tests/extension-e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: [['list']],
  timeout: 90_000,
  // 真浏览器冒烟用独立 profile，冷启动要跑完 MV3 service worker 注册 + IndexedDB v8 迁移 +
  // 跨标签状态广播，本机（xvfb + 6 个串行 context）实测偶发 >5s。默认 expect 超时 5s 会误判
  // 「广播还没落库」为失败（:52/:110 在改动前后两棵树都以 ~30–50% 概率红）。这里只放宽等待预算，
  // 断言目标（aria-pressed 终值、来源共享语义）一字未改——不是把期望改松，是给异步链路合理时限。
  expect: { timeout: 25_000 },
  outputDir: 'test-results/extension-e2e',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
});
