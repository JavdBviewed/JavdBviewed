/**
 * @file actorStructureProbe.test.ts
 * @description 结构探针：只报结构不报内容——秘密字符串放进 DOM 后必须搜不到
 * @module tests/dom
 */
import { describe, expect, it } from 'vitest';
import {
  STRUCTURE_PROBE_SCHEMA_VERSION,
  probeStructure,
  stringifyStructureProbe,
} from '../../apps/extension/src/features/siteSupport/domain/structureProbe';

const SECRET_TITLE = '某主播的标题文字';
const SECRET_USER = 'someoneadmin';
const SECRET_IMAGE = 'https://cdn.invalid/secret-picture.jpg';

function favoritesMarkup(): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = `
    <main class="favorites-page">
      <ul class="stream-list" data-list="followed">
        <li class="stream-item is-live" data-actor-id="1">
          <a class="stream-link" href="/${SECRET_USER}">
            <img class="avatar" src="${SECRET_IMAGE}" alt="${SECRET_TITLE}">
            <span class="name">${SECRET_USER}</span>
          </a>
          <p class="title">${SECRET_TITLE}</p>
        </li>
        <li class="stream-item is-live" data-actor-id="2">
          <a class="stream-link" href="/another">
            <img class="avatar" src="https://cdn.invalid/other.jpg" alt="x">
            <span class="name">another</span>
          </a>
          <p class="title">标题二</p>
        </li>
        <li class="stream-item" data-actor-id="3">
          <a class="stream-link" href="/third"><span class="name">third</span></a>
        </li>
      </ul>
    </main>`;
  return host;
}

describe('结构探针', () => {
  it('认出重复组：条目数、标签、类名与属性名', () => {
    const result = probeStructure({ root: favoritesMarkup(), url: 'https://zh.stripchat.com/favorites' });

    expect(result.schemaVersion).toBe(STRUCTURE_PROBE_SCHEMA_VERSION);
    const candidate = result.candidates.find(item => item.itemTag === 'li');
    expect(candidate?.itemCount).toBe(3);
    expect(candidate?.itemClassNames).toEqual(expect.arrayContaining(['stream-item', 'is-live']));
    expect(candidate?.itemAttributeNames).toContain('data-actor-id');
    expect(candidate?.path.length).toBeGreaterThan(0);
    expect(candidate?.path.some(step => step.includes('stream-list') || step.includes('favorites-page'))).toBe(true);
  });

  it('每个条目识别出的字段个数按类别数（链接/图片/文本），不是文本条数', () => {
    const result = probeStructure({ root: favoritesMarkup() });
    const candidate = result.candidates.find(item => item.itemTag === 'li');

    // 前两条有链接+图片+文本三类，第三条只有链接+文本
    expect(candidate?.itemFieldCounts).toEqual([3, 3, 2]);
  });

  it('条目内部构成只给标签名与次数、属性名，不给值', () => {
    const result = probeStructure({ root: favoritesMarkup() });
    const candidate = result.candidates.find(item => item.itemTag === 'li');

    // 条目内整棵子树：3 个 a、2 个 img、2 个 span、3 个 p? （第三条没有 p）
    expect(candidate?.itemChildTagCounts.a).toBe(3);
    expect(candidate?.itemChildTagCounts.img).toBe(2);
    expect(candidate?.itemChildTagCounts.span).toBe(3);
    expect(candidate?.itemChildTagCounts.p).toBe(2);
    expect(candidate?.itemChildAttributeNames).toEqual(expect.arrayContaining(['href', 'src', 'class']));
  });

  // 这条是探针存在的理由：值泄漏就等于把用户页面内容交出去了
  it('输出里没有任何文本内容、用户名、图片地址或链接', () => {
    const text = stringifyStructureProbe(probeStructure({ root: favoritesMarkup(), url: 'https://zh.stripchat.com/favorites' }));

    expect(text).not.toContain(SECRET_TITLE);
    expect(text).not.toContain(SECRET_USER);
    expect(text).not.toContain(SECRET_IMAGE);
    expect(text).not.toContain('cdn.invalid');
    expect(text).not.toContain('favorites-page" data');
    // 属性名出现，属性值不出现
    expect(text).toContain('data-actor-id');
    expect(text).not.toMatch(/"data-actor-id":\s*"/);
    expect(text).not.toContain('https://');
  });

  it('页面形态只报主机名与路径段形状，不拼回路径文字', () => {
    const result = probeStructure({ root: favoritesMarkup(), url: 'https://zh.stripchat.com/someoneadmin?tab=online#player' });

    expect(result.page.host).toBe('zh.stripchat.com');
    expect(result.page.pathSegmentCount).toBe(1);
    expect(result.page.pathSegmentShapes).toEqual(['word']);
    expect(result.page.hasQuery).toBe(true);
    expect(result.page.hasHash).toBe(true);
    expect(stringifyStructureProbe(result)).not.toContain('someoneadmin');
  });

  it('路径段是数字或带符号的记号时只报形状类别', () => {
    const numeric = probeStructure({ root: favoritesMarkup(), url: 'https://zh.stripchat.com/12345678/abc-def' });
    expect(numeric.page.pathSegmentShapes).toEqual(['numeric', 'token']);
  });

  it('没有重复组时候选为空，仍然给出扫描到的元素数', () => {
    const host = document.createElement('div');
    host.innerHTML = '<section><p>只有一句</p></section>';

    const result = probeStructure({ root: host, minItems: 3 });

    expect(result.candidates).toEqual([]);
    expect(result.scannedElementCount).toBeGreaterThan(0);
  });

  // 注入执行靠函数自包含：函数体不许引用模块顶层标识，否则序列化后在页面里报错
  it('探针函数自包含，可以被整段注入页面执行', () => {
    const source = probeStructure.toString();
    expect(source).not.toContain('STRUCTURE_PROBE_SCHEMA_VERSION');
    expect(source).not.toContain('stringifyStructureProbe');
    // 不带参数也能跑（读当前文档），说明注入路径不依赖外部入参
    const standalone = new Function(`return (${source})()`)();
    expect(standalone.schemaVersion).toBe(STRUCTURE_PROBE_SCHEMA_VERSION);
    expect(Array.isArray(standalone.candidates)).toBe(true);
  });

  it('门槛可调：条目数不足门槛就不算候选', () => {
    const result = probeStructure({ root: favoritesMarkup(), minItems: 4 });
    expect(result.candidates.filter(item => item.itemTag === 'li')).toEqual([]);
  });
});
