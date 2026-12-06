/**
 * @file contentVerbose.ts
 * @description e2e 共用：在内容脚本所在的 isolated world 里打开产品自带的「逐条排查」开关
 *              （window.__JDB_VERBOSE = true，由 platform/logging/verbosity.ts 认显式 === true）。
 *
 * 为什么需要它：内容侧信息性日志（features/contentState 的 log → contentLog）默认走 console.debug，
 * 而 console 代理在级别不够时直接 return（连原生 console 都不调用），所以这些日志既不会出现在
 * DevTools，也不会进日志中心。用例若等这样一条日志，判据就与产品行为无关，只会恒红。
 *
 * 为什么不能只用 page.addInitScript：addInitScript 只跑在页面的 main world；扩展内容脚本跑在
 * isolated world，两者的 window 不是同一个对象。实测（12-06 探针）：main world 读到 true，
 * 名为扩展名的 isolated world 读到 undefined，等待的日志依旧收不到。因此这里走 CDP：
 * 浏览器一创建扩展的 isolated world 就立刻把开关写进去。实测写入时机早于内容脚本自身的第一条日志
 * （写入时 window.__JDB_CONSOLE__ 尚未安装），所以整轮页面加载的信息性日志都会以 INFO 打出来，
 * 既能在控制台看到、也能进日志中心，断言由此恢复判别力。
 *
 * 这里只是「把产品本来就留给用户的开关打开」，不改任何默认阈值，不改产品代码。
 *
 * @module tests/extension-e2e/helpers
 */
import type { BrowserContext, CDPSession, Page } from '@playwright/test';

/** Playwright 自己注入的 utility world 前缀，必须跳过（那是测试框架的世界，不是内容脚本的） */
const PLAYWRIGHT_OWN_WORLD_PREFIX = '__playwright_';

/** 内容脚本逐条排查开关（verbosity.ts 判据：显式 === true） */
const VERBOSE_SWITCH_EXPRESSION = 'window.__JDB_VERBOSE = true;';

export interface ContentVerboseHandle {
  /** 已成功写入开关的 world 名称（按写入顺序） */
  readonly flippedWorlds: string[];
  /** 断开发言会话；页面关闭后调用会静默忽略 */
  detach(): Promise<void>;
}

/**
 * 在 page 的扩展内容脚本 world 内打开 __JDB_VERBOSE。
 * 必须在该 page 首次导航（goto / reload）之前调用，否则那一轮加载的日志会漏掉。
 */
export async function enableContentVerboseLogging(
  page: Page,
  context: BrowserContext,
): Promise<ContentVerboseHandle> {
  const session: CDPSession = await context.newCDPSession(page);
  const flippedWorlds: string[] = [];

  const onExecutionContextCreated = (event: {
    context?: { id?: number; name?: string; auxData?: { type?: string; isDefault?: boolean } };
  }): void => {
    const ctx = event.context;
    if (!ctx || typeof ctx.id !== 'number') return;
    const aux = ctx.auxData ?? {};
    const name = ctx.name ?? '';
    const isExtensionWorld =
      aux.type === 'isolated' && !name.startsWith(PLAYWRIGHT_OWN_WORLD_PREFIX);
    if (!isExtensionWorld) return;
    void session
      .send('Runtime.evaluate', { expression: VERBOSE_SWITCH_EXPRESSION, contextId: ctx.id })
      .then(() => {
        flippedWorlds.push(name || String(ctx.id));
        console.info(`[e2e][content-verbose] 已在内容脚本 world「${name}」打开 __JDB_VERBOSE`);
      })
      .catch((error: unknown) => {
        console.info(
          `[e2e][content-verbose] 写入 world「${name}」失败：${String(error).slice(0, 140)}`,
        );
      });
  };

  session.on('Runtime.executionContextCreated', onExecutionContextCreated);
  // enable 之后浏览器会把已存在的 world 逐个补发一遍，导航后的新 world 同样会补发
  await session.send('Runtime.enable');

  return {
    flippedWorlds,
    detach: async () => {
      session.off('Runtime.executionContextCreated', onExecutionContextCreated);
      await session.detach().catch(() => {});
    },
  };
}
