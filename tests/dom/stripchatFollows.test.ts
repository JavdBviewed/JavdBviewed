/**
 * @file stripchatFollows.test.ts
 * @description StripChat 关注页采集器的形态用例
 *
 * ⚠️ 本文件所有 DOM 均为**合成结构**：按 2026-12-01 结构探针取回的形态描述手工构造，
 * 用户名/编号/图片地址全部是明显的假值（zqfake- 前缀、700000xx 编号、.example 域）。
 * 这里证明的是解析器认得那个形态，**不是**"真实页面已验证"——真页验证另见任务线报告。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectStripchatFollows, probeStripchatFollowsPage, STRIPCHAT_FOLLOWS_SCHEMA_VERSION } from '../../apps/extension/src/features/siteSupport/adapters/stripchatFollows';

const FAKE_CDN = 'https://img.fake-cdn.example';

interface FakeModel {
  name: string;
  stable: string;
  alt: string;
  hashSuffix?: string;
}

const FAKE_MODELS: FakeModel[] = [
  { name: 'zqfake-alpha', stable: '70000001', alt: 'Zqfake Alpha 01' },
  { name: 'zqfake-beta', stable: '70000002', alt: 'Zqfake Beta 02' },
  { name: 'zqfake-gamma', stable: '70000003', alt: 'Zqfake Gamma 03' },
  { name: 'zqfake-delta', stable: '70000004', alt: 'Zqfake Delta 04' },
  { name: 'zqfake-epsilon', stable: '70000005', alt: 'Zqfake Epsilon 5' },
];

function itemHtml(model: FakeModel | null, overrides: Record<string, string> = {}): string {
  // overrides 支持把某个钩子换成退化形态（无编号 / 无链接 / 假形状）
  const hash = model?.hashSuffix ? `#${model.hashSuffix}` : '';
  const itemClass = `ModelListPrimitives__itemRoot${hash}`;
  const inner = model
    ? `<div class="ModelThumb${hash}"><div class="ModelThumb__content${hash}"><div class="ModelThumbCover${hash}">
        <a data-model-id="${model.stable}" href="/${model.name}" data-track-model-link-item="true"></a>
        <img class="image-background${hash}" src="${FAKE_CDN}/12/34/${model.stable}12.jpg" alt="${model.alt}">
      </div></div></div>`
    : `<div class="ModelThumb"><a href="${overrides.badHref ?? ''}"${overrides.dropId ? ' data-model-id="bad-not-numeric"' : ''}></a></div>`;
  return `<div class="${itemClass}">${inner}</div>`;
}

function favoritesFixture(models: FakeModel[], extraHtml = '', containerAttrs = ''): HTMLElement {
  const wrap = document.createElement('div');
  wrap.setAttribute('data-synthetic-fixture', 'true');
  const list = models.map(model => itemHtml(model)).join('');
  wrap.innerHTML = `
    <div class="FavoritesPage__content#p1">
      <div class="FavoritesEditableCollection__wrapper#p2">
        <div class="FavoritesList editable-list favorites"${containerAttrs}>
          <div class="list-items-container">${list}${extraHtml}</div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  return wrap;
}

/** 侧栏/推荐区的同形干扰：真页的坑就在这个重复结构上。 */
function sidebarDistractorHtml(): string {
  return `
    <nav class="SidebarGroup#lq">
      ${itemHtml({ name: 'zqfake-nav-a', stable: '79999901', alt: 'Zqfake Nav A' })}
      ${itemHtml({ name: 'zqfake-nav-b', stable: '79999902', alt: 'Zqfake Nav B' })}
    </nav>
    <section class="BlockContainer NavigationsListSection__item#AX">
      ${itemHtml({ name: 'zqfake-promo', stable: '79999903', alt: 'Zqfake Promo' })}
    </section>`;
}

const quickOpts = { scroll: 'none' as const };

afterEach(() => {
  document.body.innerHTML = '';
});

describe('StripChat 关注页采集（合成结构）', () => {
  it('同形条目取全四类值：编号 / 用户名 / 头像 / alt 显示名', async () => {
    const root = favoritesFixture(FAKE_MODELS);
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.schemaVersion).toBe(STRIPCHAT_FOLLOWS_SCHEMA_VERSION);
    expect(result.containerFound).toBe(true);
    expect(result.renderedCount).toBe(5);
    expect(result.items).toHaveLength(5);
    const first = result.items[0];
    expect(first.platformStableId).toBe('70000001');
    expect(first.userName).toBe('zqfake-alpha');
    expect(first.avatarUrl).toBe(`${FAKE_CDN}/12/34/7000000112.jpg`);
    expect(first.displayName).toBe('Zqfake Alpha 01');
    expect(first.profileUrl).toContain('/zqfake-alpha');
    expect(result.missingStableId).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('类名带 #哈希 后缀同样认得（CSS Modules 运行时后缀不入库）', async () => {
    const hashed = FAKE_MODELS.map((model, index) => ({ ...model, hashSuffix: ['EG', 'lq', 'AX', 'Dr', 'dZ'][index] }));
    const root = favoritesFixture(hashed);
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.items.map(item => item.platformStableId)).toEqual(hashed.map(model => model.stable));
  });

  it('侧栏与推荐区的同形条目不进关注列表（锚定收藏容器，不按重复最多取）', async () => {
    const root = favoritesFixture(FAKE_MODELS);
    root.insertAdjacentHTML('beforeend', sidebarDistractorHtml());
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.renderedCount).toBe(5);
    expect(result.items.every(item => !item.userName.startsWith('zqfake-nav') && item.userName !== 'zqfake-promo')).toBe(true);
    expect(result.items.map(item => item.userName)).toEqual(FAKE_MODELS.map(model => model.name));
  });

  it('找不到收藏容器时报告容器缺失，绝不退回全局扫描', async () => {
    const root = document.createElement('div');
    root.innerHTML = `<main>${sidebarDistractorHtml()}</main>`;
    document.body.appendChild(root);
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.containerFound).toBe(false);
    expect(result.items).toEqual([]);
    expect(result.renderedCount).toBe(0);
  });

  it('缺 data-model-id 的退化条目照收但计入 missingStableId，且形状不合规的编号不收进身份字段', async () => {
    const root = favoritesFixture(FAKE_MODELS.slice(0, 3));
    const noId = '<div class="ModelListPrimitives__itemRoot"><a href="/zqfake-no-id"></a><img class="image-background" src="/x/1/2/3.jpg" alt="Zqfake No Id"></div>';
    const badId = itemHtml(FAKE_MODELS[0], { dropId: '' } as never).replace('data-model-id="70000001"', 'data-model-id="bad-not-numeric"');
    root.querySelector('.list-items-container')!.insertAdjacentHTML('beforeend', noId + badId);
    const result = await collectStripchatFollows({ root, ...quickOpts });
    const names = result.items.map(item => item.userName);
    expect(names).toContain('zqfake-no-id');
    expect(result.items.find(item => item.userName === 'zqfake-no-id')?.platformStableId).toBeUndefined();
    expect(result.missingStableId).toBe(1);
    // 形状不对的编号按缺失处理：同一人两条（编号合法 + 编号非法）会被编号去重挡掉
    expect(result.items.every(item => !item.platformStableId || /^\d{4,16}$/.test(item.platformStableId))).toBe(true);
  });

  it('连用户名都拿不到的条目丢弃并计入 missingUserName', async () => {
    const root = favoritesFixture(FAKE_MODELS.slice(0, 2));
    root.querySelector('.list-items-container')!.insertAdjacentHTML('beforeend', itemHtml(null, { badHref: '' }));
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.renderedCount).toBe(3);
    expect(result.items).toHaveLength(2);
    expect(result.missingUserName).toBe(1);
  });

  it('页面宣告总数比渲染多：报 morePending；滚到轮次上限报 truncated，绝不静默当全量', async () => {
    const root = favoritesFixture(FAKE_MODELS, '', ' aria-setsize="97"');
    const result = await collectStripchatFollows({ root, maxRounds: 2, settleMs: 1, stableRounds: 1 });
    expect(result.announcedTotal).toBe(97);
    expect(result.morePending).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.rounds).toBe(2);
  });

  it('data-total-count 同样作为宣告数信号；滚动关闭时也只报差异不报截断', async () => {
    const root = favoritesFixture(FAKE_MODELS.slice(0, 2), '', ' data-total-count="40"');
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.announcedTotal).toBe(40);
    expect(result.morePending).toBe(true);
    expect(result.truncated).toBe(false);
  });

  it('"加载更多"哨兵未完成算 morePending；标了 data-done 就放行', async () => {
    const sentinel = '<div class="LoadMore#U4 infinite-scroll-sentinel"></div>';
    const rootPending = favoritesFixture(FAKE_MODELS, sentinel, ' aria-setsize="5"');
    const pending = await collectStripchatFollows({ root: rootPending, maxRounds: 2, settleMs: 1 });
    expect(pending.morePending).toBe(true);
    expect(pending.truncated).toBe(true);

    const rootDone = favoritesFixture(FAKE_MODELS, '<div class="infinite-scroll-sentinel#p9" data-done="true"></div>', ' aria-setsize="5"');
    const done = await collectStripchatFollows({ root: rootDone, maxRounds: 3, settleMs: 1, stableRounds: 2 });
    expect(done.morePending).toBe(false);
    expect(done.truncated).toBe(false);
  });

  it('同一编号或同一用户名的重复条目去重并计入 duplicateDropped', async () => {
    const root = favoritesFixture(FAKE_MODELS);
    const container = root.querySelector('.list-items-container')!;
    container.insertAdjacentHTML('beforeend', itemHtml(FAKE_MODELS[1]));
    container.insertAdjacentHTML('beforeend', itemHtml({ ...FAKE_MODELS[2], name: 'ZQFAKE-GAMMA', stable: '70000099', alt: 'case dup' }));
    const result = await collectStripchatFollows({ root, ...quickOpts });
    expect(result.duplicateDropped).toBe(2);
    expect(result.items).toHaveLength(5);
  });

  it('合成 97 条同形条目：全部采到，宣告数追平后正常收尾（不截断）', async () => {
    const models: FakeModel[] = Array.from({ length: 97 }, (_unused, index) => ({
      name: `zqfake-many-${index}`,
      stable: String(71000000 + index),
      alt: `Zqfake Many ${index}`,
      hashSuffix: index % 2 ? 'EG' : undefined,
    }));
    const root = favoritesFixture(models, '', ' aria-setsize="97"');
    const result = await collectStripchatFollows({ root, maxRounds: 6, settleMs: 1, stableRounds: 2 });
    expect(result.renderedCount).toBe(97);
    expect(result.items).toHaveLength(97);
    expect(result.announcedTotal).toBe(97);
    expect(result.morePending).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.missingStableId).toBe(0);
  });

  it('采集函数自包含，可以被整段注入页面执行', async () => {
    const source = collectStripchatFollows.toString();
    // 函数体不许引用模块顶层标识（序列化后在页面里会 ReferenceError）
    expect(source).not.toContain('STRIPCHAT_FOLLOWS_SCHEMA_VERSION');
    expect(source).not.toContain('isStripchatHost');
    expect(source).not.toContain('FAKE_MODELS');
    // 不带参数也能跑：读当前文档，找不到收藏容器就报容器缺失，绝不全局乱扫
    const standalone = await (new Function(`return (${source})()`)() as Promise<Awaited<ReturnType<typeof collectStripchatFollows>>>);
    expect(standalone.schemaVersion).toBe(STRIPCHAT_FOLLOWS_SCHEMA_VERSION);
    expect(standalone.containerFound).toBe(false);
    expect(standalone.items).toEqual([]);
  });
});

describe('StripChat 关注页就绪探针（合成结构）', () => {
  it('容器出现即算就绪：FavoritesList 命中，带 #哈希 后缀也认', () => {
    favoritesFixture(FAKE_MODELS);
    const probe = probeStripchatFollowsPage();
    expect(probe.containerFound).toBe(true);
    expect(probe.anchor).toBe('FavoritesList');
    expect(probe.itemRoots).toBe(FAKE_MODELS.length);
    expect(probe.readyState).toBe(document.readyState);
    expect(probe.visibilityState).toBe(document.visibilityState);
  });

  it('容器写法换了、只剩条目根也算就绪（否则真站会白等到上限）', () => {
    const wrap = document.createElement('div');
    wrap.setAttribute('data-synthetic-fixture', 'true');
    wrap.innerHTML = `<section class="SomeOtherList#x1">${FAKE_MODELS.map(model => itemHtml(model)).join('')}</section>`;
    document.body.appendChild(wrap);
    const probe = probeStripchatFollowsPage();
    expect(probe.containerFound).toBe(true);
    expect(probe.anchor).toBe('ModelListPrimitives__itemRoot');
    expect(probe.itemRoots).toBe(FAKE_MODELS.length);
  });

  it('这一页没有列表时判未就绪，并把状态带回去供分情况', () => {
    const wrap = document.createElement('div');
    wrap.setAttribute('data-synthetic-fixture', 'true');
    wrap.innerHTML = '<h1>请登录</h1>';
    document.body.appendChild(wrap);
    const probe = probeStripchatFollowsPage();
    expect(probe.containerFound).toBe(false);
    expect(probe.anchor).toBe('');
    expect(probe.itemRoots).toBe(0);
    expect(probe.hasBody).toBe(true);
  });

  it('探针只数存在性、不解析条目：类名同前缀的别的类不会误命中', () => {
    const wrap = document.createElement('div');
    wrap.setAttribute('data-synthetic-fixture', 'true');
    // FavoritesListSection / ModelListPrimitives__itemRootHint 这类同前缀写法不算命中
    wrap.innerHTML = '<div class="FavoritesListSection#z"><span class="ModelListPrimitives__itemRootHint#z">x</span></div>';
    document.body.appendChild(wrap);
    const probe = probeStripchatFollowsPage();
    expect(probe.containerFound).toBe(false);
    expect(probe.itemRoots).toBe(0);
  });

  it('探针函数自包含，可整段注入页面执行', () => {
    const source = probeStripchatFollowsPage.toString();
    expect(source).not.toContain('FAKE_MODELS');
    expect(source).not.toContain('itemHtml');
    expect(source).not.toContain('readyProbe');
    const standalone = new Function(`return (${source})()`)() as ReturnType<typeof probeStripchatFollowsPage>;
    expect(typeof standalone.containerFound).toBe('boolean');
    expect(standalone).toHaveProperty('anchor');
  });
});

describe('StripChat 关注页滚动完成判据（真站 12-01 事故形状：列表成批增长）', () => {
  /**
   * 造一个"成批增长"的假页面，两种投放方式：
   * - batchAtCall>0：按滚动次数投放下一批（真站的懒加载就是"再多滚几下才来"）；
   * - growAfterMs>0：按墙钟时间投放下一批（用来单验"稳定窗口按秒算"这一条）。
   * 页面高度与条目数一起跳档，滚动位置每次都真的滚到当前页面高度。
   */
  function batchFixture(batchAtCall: number, growAfterMs = 0, growEvery = 0) {
    const wrap = document.createElement('div');
    wrap.setAttribute('data-synthetic-fixture', 'true');
    wrap.innerHTML = '<div class="FavoritesList"><div class="list-items-container"></div></div>';
    document.body.appendChild(wrap);
    const list = wrap.querySelector('.list-items-container') as HTMLElement;
    const models = (count: number): FakeModel[] => Array.from({ length: count }, (_unused, index) => ({
      name: `zqfake-s${index}`,
      stable: String(70010000 + index),
      alt: `Zqfake S${index}`,
    }));
    const t0 = Date.now();
    let call = 0;
    const grown = () => (growAfterMs > 0 ? Date.now() - t0 >= growAfterMs : call >= batchAtCall);
    // growEvery>0：每滚一轮就多投放一批（永远在长，用来验上限分支）
    const countNow = () => (growEvery > 0 ? 67 + Math.max(0, call - 1) * growEvery : (grown() ? 97 : 67));
    // 批次没到齐的这段时间里页面高度不动（真站那次就是"已经到底、数量连着几轮不变"），
    // 所以拦住误判的只能是"稳定窗口按秒算 + 已滚到底"这两条
    const heightNow = () => (growEvery > 0 ? countNow() * 100 : (grown() ? 9800 : 7000));
    const render = () => {
      const items = models(countNow());
      list.innerHTML = items.map(model => itemHtml(model)).join('');
      call += 1;
    };
    render();
    let top = 0;
    const restores: Array<() => void> = [];
    const shadow = (owner: object, key: string, get: () => unknown) => {
      const previous = Object.getOwnPropertyDescriptor(owner, key);
      Object.defineProperty(owner, key, { configurable: true, get });
      restores.push(() => {
        if (previous) Object.defineProperty(owner, key, previous);
        else delete (owner as Record<string, unknown>)[key];
      });
    };
    shadow(document.body, 'scrollHeight', () => heightNow());
    shadow(document.documentElement, 'scrollHeight', () => heightNow());
    shadow(window, 'scrollY', () => top);
    shadow(window, 'innerHeight', () => 900);
    const originalScroll = window.scrollTo;
    (window as unknown as { scrollTo: (x: number, y: number) => void }).scrollTo = (_x: number, y: number) => {
      const next = typeof y === 'number' ? y : heightNow();
      const atBottom = next >= heightNow() - 8;
      top = next;
      // 只有真的滚到底才算一次"哨兵进入视口"：往上抬的那一下不投放新批次
      if (atBottom) render();
    };
    restores.push(() => { (window as unknown as { scrollTo: typeof originalScroll }).scrollTo = originalScroll; });
    return { list, calls: () => call, restore: () => restores.reverse().forEach(fn => fn()) };
  }

  it('批次要再多滚几下才投放：数量与高度连着几轮不变也不能收工，必须拿到 97 条', async () => {
    // 假时钟：每轮 sleep 100 毫秒，"稳定了几轮 / 稳定了多久"完全可控
    // 真站形态：12-01 实测批次在第 6 次滚动之后才来，只盯"条目数连续不变"的旧判据第 4 轮就收工停在 67
    vi.useFakeTimers();
    const page = batchFixture(7);
    try {
      const pending = collectStripchatFollows({
        root: page.list.parentElement ?? undefined,
        settleMs: 100, stableRounds: 4, minObserveMs: 1200, maxRounds: 30,
      });
      for (let i = 0; i < 80 && page.calls() <= 30; i += 1) await vi.advanceTimersByTimeAsync(200);
      const result = await pending;
      expect(result.containerFound).toBe(true);
      expect(result.renderedCount).toBe(97);
      expect(result.items).toHaveLength(97);
      expect(result.finished).toBe(true);
      expect(result.finishedBy).toBe('bottom-stable');
      expect(result.truncated).toBe(false);
      // 撑过了批次间隙：轮数明显大于"只看条数连续不变"那套判据会用的 4 轮
      expect(result.rounds).toBeGreaterThanOrEqual(13);
      expect(page.calls()).toBeGreaterThanOrEqual(7);
    } finally {
      vi.useRealTimers();
      page.restore();
    }
  });

  it('稳定窗口按秒算：条目数一轮不变也不许收工', async () => {
    // stableRounds 设成 1 ⇒ 只看轮数的判据第一轮就返回 67；秒级窗口（300 毫秒）把它拖到批次来
    vi.useFakeTimers();
    const page = batchFixture(3);
    try {
      const pending = collectStripchatFollows({
        root: page.list.parentElement ?? undefined,
        settleMs: 100, stableRounds: 1, minObserveMs: 300, maxRounds: 30,
      });
      for (let i = 0; i < 80 && page.calls() <= 30; i += 1) await vi.advanceTimersByTimeAsync(200);
      const result = await pending;
      expect(result.renderedCount).toBe(97);
      expect(result.finished).toBe(true);
      expect(result.finishedBy).toBe('bottom-stable');
      expect(result.rounds).toBeGreaterThanOrEqual(4);
    } finally {
      vi.useRealTimers();
      page.restore();
    }
  });

  it('每轮都在涨、稳定窗口永远凑不齐：撞轮数上限收工，finished=false、finishedBy=hit-limit', async () => {
    const page = batchFixture(0, 5);
    try {
      const result = await collectStripchatFollows({
        root: page.list.parentElement ?? undefined,
        settleMs: 5, stableRounds: 8, minObserveMs: 0, maxRounds: 6,
      });
      expect(result.finished).toBe(false);
      expect(result.finishedBy).toBe('hit-limit');
      expect(result.truncated).toBe(true);
      expect(result.morePending).toBe(true);
      expect(result.renderedCount).toBeGreaterThan(67);
      expect(result.rounds).toBe(6);
    } finally {
      page.restore();
    }
  });
});
