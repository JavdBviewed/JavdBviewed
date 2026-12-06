/**
 * @file siteFieldComparisonReadDiscipline.test.ts
 * @description 源码级对账：各站取值只在点查询时读、只走两条现成消息、站点名只走唯一出口
 * @module tests/regression
 *
 * 立约原因：这块 12-07 从原站详情页搬进番号库页，搬的是宿主，不是规矩。
 * 「只在点查询时读」这条是用户明确要的行为——番号库页每改一次筛选、每翻一页都要重渲染列表，
 * 读取若挂在渲染上，用户每点一次筛选就往整库检索塞一串。既有测试里没有一条从源码上锁住它：
 * `siteFieldComparisonBoard.test.tsx` 锁的是这块的行为（用例里能改出别的写法），
 * `sourceProjectionSender.test.ts` 锁的是发送方，都不管读取挂在哪个函数上。
 *
 * 拦得住：有人把读取搬回渲染主路径（挂载即读、`useEffect` 里读）、
 *          有人给这条链加第三条消息或换消息名、有人又开始就地拼站点名而不走 `siteDisplayName`、
 *          有人把这块塞回原站详情页那个被发送方挡住的折叠区。
 * 拦不住：读取被搬到别的函数但仍由点查询触发（那是重构，行为没变，本就不该红）；
 *          后台放宽发送方校验（那是 `dashboardSender.ts` 与其用例的合同，不在这把锁的射程）；
 *          把这块挪到别的 Dashboard 页面（本锁只认 records 这一处接线）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const reader = readFileSync(join(here, '../../apps/extension/src/apps/dashboard/components/siteFieldComparison.ts'), 'utf8');
const board = readFileSync(join(here, '../../apps/extension/src/apps/dashboard/components/SiteFieldComparisonBoard.tsx'), 'utf8');
const mount = readFileSync(join(here, '../../apps/extension/src/apps/dashboard/components/mountSiteFieldComparison.tsx'), 'utf8');
/** 原站详情页那块折叠区：这条链在内容页被发送方挡死，不许再把它塞回去。 */
const contentPanel = readFileSync(join(here, '../../apps/extension/src/features/workMetadata/content/sharedMovieInfo.ts'), 'utf8');

function body(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`源码里找不到 ${signature}`);
  let depth = 0; let opened = false;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '{') { depth += 1; opened = true; continue; }
    if (source[index] === '}' && opened) { depth -= 1; if (!depth) return source.slice(start, index + 1); }
  }
  throw new Error(`${signature} 的函数体没闭合`);
}

describe('各站取值读取时机的源码锁', () => {
  it('读取入口只挂在点查询上，挂载与重渲染一行都不读', () => {
    // 挂载 effect 里只有回显作废：既不许直接读，也不许顺手调一次查询。
    const mountEffect = body(board, 'useEffect(() => {');
    expect(mountEffect).not.toContain('readSiteFields(');
    expect(mountEffect, '挂载时顺手查一次 = 每次进页面都往整库检索塞一串').not.toContain('query(');
    // 全文件只有一处调用点（形参声明写作 `readSiteFields?:`，不带括号，因此这里数到的就是调用）。
    const readCalls = [...board.matchAll(/readSiteFields\(/g)].length;
    expect(readCalls, '界面上只该有一处读取调用点').toBe(1);
    expect(body(board, 'async function query(refresh: boolean)')).toContain('await readSiteFields(target)');
    // 点查询与回车是同一个入口，没有第三个触发源。
    expect(board).toContain("onKeyDown={event => { if (event.key === 'Enter') void query(false); }}");
    expect(board).toContain('onClick={() => void query(false)}');
    // 挂载与收起都不读：整块只管 createRoot 与 render。
    expect(mount).not.toContain('readSiteFieldComparison(');
    expect(mount).not.toContain('sendRuntimeMessage(');
    // 被发送方挡住的那一侧不许再挂这条链。
    expect(contentPanel).not.toContain('siteFieldComparison');
    expect(contentPanel).not.toContain('SOURCE_MOVIE:');
  });

  it('这条链只发两条现成消息，第三条出现即红', () => {
    const types = [...reader.matchAll(/type: '([A-Z_]+:[A-Z_]+)'/g)].map(match => match[1]);
    expect([...new Set(types)].sort()).toEqual(['SOURCE_MOVIE:PROJECT', 'SOURCE_MOVIE:QUERY']);
    expect(reader).toContain('siteId: \'\'');
    expect(reader).toContain('limit: QUERY_LIMIT');
  });

  it('站点显示名只有一个出口，禁止就地拼站点名', () => {
    expect(reader).toContain("import { siteDisplayName } from '../../../shared/siteIdentity'");
    expect(reader).not.toMatch(/site\.toUpperCase\(\)|\.replace\(\/\\^/);
    // 对照里出现的每个站名都必须来自 siteDisplayName，不承认第二处取名。
    expect([...reader.matchAll(/siteDisplayName\(/g)].length).toBeGreaterThan(0);
    // 界面这一侧也不许自己拼站名：卡片标题只用读段给回来的 site 字段。
    expect(board).not.toContain('siteDisplayName');
    expect(board).toContain('{row.site}');
  });
});
