/**
 * @file structureProbe.ts
 * @description 页面结构探针：只报结构、不报内容，用于按真实 DOM 定解析层而不是猜选择器
 * @module features/siteSupport/domain
 *
 * 输出里允许出现的东西：标签名、类名、属性名、数量、层级路径的形态、主机名。
 * 绝不允许出现：任何文本内容、标题、用户名、图片地址、链接地址、表单值。
 * 保证方式是实现上一次都不读 textContent / value / href / src / outerHTML —— 不是靠出口过滤。
 *
 * `probeStructure` 被写成自包含函数：后台可以用 chrome.scripting.executeScript({ func: probeStructure })
 * 直接注入到标签页里跑（同 siteListLayoutHandler 的先例），因此函数体内不得引用本模块的其它顶层标识。
 */

/** 探针输出结构版本（与函数体内写死的值一致，用例钉住）。 */
export const STRUCTURE_PROBE_SCHEMA_VERSION = 1;

/** 一个候选重复组（疑似列表容器）的结构描述。 */
export interface StructureCandidate {
  /** 从根到该容器的层级形态：每层写 `标签.类名A.类名B`，类名超过 4 个以 +N 记数 */
  path: string[];
  /** 条目标签名 */
  itemTag: string;
  /** 条目数量 */
  itemCount: number;
  /** 条目上出现过的类名（去重排序） */
  itemClassNames: string[];
  /** 条目上出现过的属性名（去重排序，只有名字） */
  itemAttributeNames: string[];
  /** 每个条目识别出的字段个数（链接/图片/文本三类各算一个） */
  itemFieldCounts: number[];
  /** 条目内部构成：标签名 → 出现次数（全部条目求和） */
  itemChildTagCounts: Record<string, number>;
  /** 条目内部出现过的属性名（去重排序，只有名字） */
  itemChildAttributeNames: string[];
}

/** 探针结果。 */
export interface StructureProbeResult {
  schemaVersion: number;
  page: {
    host: string;
    pathSegmentCount: number;
    pathSegmentShapes: Array<'word' | 'numeric' | 'token'>;
    hasQuery: boolean;
    hasHash: boolean;
  };
  /** 候选重复组，按条目数从多到少 */
  candidates: StructureCandidate[];
  /** 扫描到的元素总数 */
  scannedElementCount: number;
}

export interface StructureProbeInput {
  /** 扫描根；缺省用当前文档的 documentElement（注入执行时就是这个分支） */
  root?: Element;
  /** 最少条目数才算候选 */
  minItems?: number;
  /** 最多报几个候选 */
  maxCandidates?: number;
  /** 层级形态最多回溯几层 */
  maxDepth?: number;
  /** 页面形态用的 URL；缺省读当前 location */
  url?: string;
}

/**
 * 扫描结构。自包含：函数体内不引用任何模块顶层标识，可被序列化后注入页面执行。
 */
export function probeStructure(input?: StructureProbeInput): StructureProbeResult {
  const SCHEMA_VERSION = 1;

  const classListOf = (element: Element): string[] => {
    const raw = typeof element.className === 'string' ? element.className : '';
    return raw.split(/\s+/).map(name => name.trim()).filter(Boolean);
  };
  const attributeNamesOf = (element: Element): string[] => {
    const names: string[] = [];
    for (let index = 0; index < element.attributes.length; index += 1) {
      const name = element.attributes[index]?.name;
      if (name) names.push(name.toLowerCase());
    }
    return names;
  };
  const segmentShape = (segment: string): 'word' | 'numeric' | 'token' => {
    if (/^\d+$/.test(segment)) return 'numeric';
    if (/^[a-z]+$/i.test(segment)) return 'word';
    return 'token';
  };
  const pathShapeOf = (element: Element, maxDepth: number): string[] => {
    const chain: string[] = [];
    let current: Element | null = element;
    while (current && chain.length < maxDepth) {
      const classes = classListOf(current);
      const suffix = classes.length > 4 ? `+${classes.length - 4}` : '';
      chain.unshift(`${current.tagName.toLowerCase()}.${classes.slice(0, 4).join('.')}${suffix}`);
      current = current.parentElement;
    }
    return chain;
  };
  const fieldCountOf = (item: Element): number => {
    const kinds: string[] = [];
    if (item.querySelector('a')) kinds.push('link');
    if (item.querySelector('img')) kinds.push('image');
    for (const tag of ['span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'time', 'button']) {
      if (item.querySelector(tag)) {
        kinds.push('text');
        break;
      }
    }
    return kinds.length;
  };
  const tallySubtree = (element: Element, tags: Record<string, number>, attributes: string[]): void => {
    const tag = element.tagName.toLowerCase();
    tags[tag] = (tags[tag] ?? 0) + 1;
    for (const name of attributeNamesOf(element)) attributes.push(name);
    for (let index = 0; index < element.children.length; index += 1) {
      const child = element.children[index];
      if (child) tallySubtree(child, tags, attributes);
    }
  };

  const repeatedSiblings = (parent: Element): { tag: string; elements: Element[] } | null => {
    const byTag: Record<string, Element[]> = {};
    for (let index = 0; index < parent.children.length; index += 1) {
      const child = parent.children[index];
      if (!child) continue;
      const tag = child.tagName.toLowerCase();
      if (byTag[tag]) byTag[tag].push(child);
      else byTag[tag] = [child];
    }
    let bestTag = '';
    let best: Element[] | null = null;
    for (const tag of Object.keys(byTag)) {
      if (!best || byTag[tag].length > best.length) {
        bestTag = tag;
        best = byTag[tag];
      }
    }
    return best && best.length > 0 ? { tag: bestTag, elements: best } : null;
  };

  const minItems = typeof input?.minItems === 'number' && input.minItems > 0 ? input.minItems : 3;
  const maxCandidates = typeof input?.maxCandidates === 'number' && input.maxCandidates > 0 ? input.maxCandidates : 12;
  const maxDepth = typeof input?.maxDepth === 'number' && input.maxDepth > 0 ? input.maxDepth : 6;
  const root = input?.root ?? (typeof document !== 'undefined' ? document.documentElement : null);

  const page = ((): StructureProbeResult['page'] => {
    const raw = input?.url ?? (typeof location === 'undefined' ? 'https://invalid.local/' : location.href);
    let parsed: URL | null = null;
    try {
      parsed = new URL(String(raw));
    } catch {
      parsed = null;
    }
    if (!parsed) return { host: '', pathSegmentCount: 0, pathSegmentShapes: [], hasQuery: false, hasHash: false };
    const segments = parsed.pathname.split('/').filter(Boolean);
    return {
      host: parsed.hostname.toLowerCase(),
      pathSegmentCount: segments.length,
      pathSegmentShapes: segments.map(segmentShape),
      hasQuery: parsed.search.length > 0,
      hasHash: parsed.hash.length > 0,
    };
  })();

  if (!root) {
    return { schemaVersion: SCHEMA_VERSION, page, candidates: [], scannedElementCount: 0 };
  }

  const all: Element[] = [];
  const walk = (element: Element): void => {
    all.push(element);
    for (let index = 0; index < element.children.length; index += 1) {
      const child = element.children[index];
      if (child) walk(child);
    }
  };
  walk(root);

  const candidates: StructureCandidate[] = [];
  for (const element of all) {
    const repeat = repeatedSiblings(element);
    if (!repeat || repeat.elements.length < minItems) continue;
    const childTags: Record<string, number> = {};
    const childAttributes: string[] = [];
    const itemClasses: string[] = [];
    const itemAttributes: string[] = [];
    for (const item of repeat.elements) {
      for (const name of classListOf(item)) itemClasses.push(name);
      for (const name of attributeNamesOf(item)) itemAttributes.push(name);
      // 统计条目内整棵子树：链接里套图片是常见形态，只看直接子元素会漏掉
      for (let index = 0; index < item.children.length; index += 1) {
        const child = item.children[index];
        if (child) tallySubtree(child, childTags, childAttributes);
      }
    }
    candidates.push({
      path: pathShapeOf(element, maxDepth),
      itemTag: repeat.tag,
      itemCount: repeat.elements.length,
      itemClassNames: Array.from(new Set(itemClasses)).sort(),
      itemAttributeNames: Array.from(new Set(itemAttributes)).sort(),
      itemFieldCounts: repeat.elements.map(item => fieldCountOf(item)),
      itemChildTagCounts: childTags,
      itemChildAttributeNames: Array.from(new Set(childAttributes)).sort(),
    });
  }

  candidates.sort((a, b) => b.itemCount - a.itemCount || a.path.length - b.path.length);
  return { schemaVersion: SCHEMA_VERSION, page, candidates: candidates.slice(0, maxCandidates), scannedElementCount: all.length };
}

/** 结果转文本（交给人复制用）。 */
export function stringifyStructureProbe(result: StructureProbeResult): string {
  return JSON.stringify(result, null, 2);
}
