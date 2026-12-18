/**
 * @file e2eLayers.ts
 * @description 真浏览器用例分层判定与自校验：把 tests/extension-e2e 的 spec 分成
 *   合成夹具层（本机合成站点/夹具，必须真跑）与真站/真容器验收层（依赖外部前置）。
 *   分层名单在 tests/extension-e2e/layers.json；本文件负责用 spec 源码里的「前置门」
 *   反推每条 spec 应属哪层，并校验名单与源码一致；新加的 spec 落不进任何一层即报错。
 * @module scripts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type E2eLayer = 'synthetic' | 'live';

export interface GateRule {
  /** 规则短名，写进名单的 why 字段 */
  id: string;
  /** 在 spec 源码里匹配「外部前置门」的正则源码 */
  pattern: string;
  /** 这条门要求的真实外部依赖 */
  why: string;
}

export interface LayerOverride {
  file: string;
  /** spec 里 test 标题的一段可唯一定位的子串 */
  test: string;
  layer: E2eLayer;
  why: string;
}

export interface KnownDisabled {
  file: string;
  test: string;
  why: string;
}

export interface FileClassification {
  layer: E2eLayer;
  why: string;
}

export interface LayerManifest {
  version: number;
  note: string;
  gateRules: GateRule[];
  files: Record<string, FileClassification>;
  overrides: LayerOverride[];
  knownDisabled: KnownDisabled[];
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  /** 文件级分层（不含 override 拆出去的用例） */
  synthetic: string[];
  live: string[];
  overrides: LayerOverride[];
  knownDisabled: KnownDisabled[];
  /** 每个文件命中哪些前置门，供输出与人工复核 */
  gatesByFile: Record<string, string[]>;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SPEC_DIR = 'tests/extension-e2e';
export const MANIFEST_RELATIVE_PATH = `${SPEC_DIR}/layers.json`;

/**
 * 前置门规则表。判定口径：spec 源码出现任一条 ⇒ 该 spec 需要真实外部前置 ⇒ 真站层。
 * 反过来，一条都没有 ⇒ 全靠本机合成的假站点/假容器/假 Cloud ⇒ 合成层，必须真跑且不许 skip。
 * 名单里的 gateRules 是本表的持久化副本（由 --write 生成），校验时以名单为准，
 * 这样改口径必须同时改名单，评审能在 diff 里看见。
 */
export function defaultGateRules(): GateRule[] {
  return [
    { id: 'cloud-e2e', pattern: 'CLOUD_E2E_', why: 'Cloud 自部署实例（CLOUD_E2E_BASE_URL / CLOUD_E2E_PASSWORD）' },
    { id: 'emby-e2e', pattern: 'EMBY_E2E_(URL|USERNAME|PASSWORD)', why: '真 Emby 容器（EMBY_E2E_URL / EMBY_E2E_USERNAME / EMBY_E2E_PASSWORD）' },
    { id: 'release-baseline', pattern: 'JAVDB_EXTENSION_BASELINE_ZIP', why: '2.1.5 已发布产物 ZIP' },
    { id: 'real-media', pattern: 'JAVDB_EXTENSION_REAL_MEDIA_E2E', why: '真实 Chrome 数据与 Emby-134 网络验收' },
    { id: 'javdb-live-fetch', pattern: 'siteFetchText\\(', why: 'javdb 真站抓取（node 侧预检）' },
    { id: 'javdb-live-host', pattern: 'JAVDB_E2E_HOST', why: 'javdb 真站页面（浏览器侧）' },
    { id: 'javdb-live-proxy', pattern: 'JAVDB_E2E_PROXY', why: 'javdb 真站代理链路' },
    // 设计稿实采（capture*）默认跳过，需要 JAVDB_CAPTURE_* 环境变量显式开启，不属合成夹具层的必跑用例。
    { id: 'capture-shots', pattern: 'JAVDB_CAPTURE_', why: '设计稿实采（需 JAVDB_CAPTURE_* 环境变量显式开启，默认跳过）' },
  ];
}

/** 列出 spec 目录下的用例文件（只认 *.spec.ts，同目录的 .sync-conflict-* 副本不算） */
export function listSpecFiles(specDir: string): string[] {
  return fs
    .readdirSync(specDir)
    .filter((name) => name.endsWith('.spec.ts'))
    .sort();
}

/** 返回命中的前置门 id；空数组表示这条 spec 没有任何外部前置 */
export function detectGates(source: string, rules: GateRule[]): string[] {
  return rules.filter((rule) => new RegExp(rule.pattern).test(source)).map((rule) => rule.id);
}

/** 读源码，按规则表判定文件级层次 */
export function classifySource(source: string, rules: GateRule[]): FileClassification {
  const gates = detectGates(source, rules);
  if (gates.length === 0) {
    return { layer: 'synthetic', why: '无外部前置门：站点/容器/Cloud 全由本机合成' };
  }
  const matched = rules.filter((rule) => gates.includes(rule.id));
  return { layer: 'live', why: matched.map((rule) => `${rule.id}（${rule.why}）`).join('；') };
}

/** 抽出 spec 里所有 test.fixme('标题', ...) 的标题，用于「禁用用例必须登记」检查 */
export function extractFixmeTitles(source: string): string[] {
  const titles: string[] = [];
  const pattern = /test\.fixme\(\s*(['"`])((?:(?!\1).)*)\1/g;
  let match = pattern.exec(source);
  while (match) {
    titles.push(match[2]);
    match = pattern.exec(source);
  }
  return titles;
}

export function loadManifest(root: string = ROOT): LayerManifest {
  const manifestPath = path.join(root, MANIFEST_RELATIVE_PATH);
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LayerManifest;
  return parsed;
}

/**
 * 校验名单与源码是否自洽。返回的错误条目直接给人看：每条都说清哪个文件、错在哪。
 */
export function validateLayers(root: string = ROOT): ValidationResult {
  const manifest = loadManifest(root);
  const specDir = path.join(root, SPEC_DIR);
  const errors: string[] = [];
  const gatesByFile: Record<string, string[]> = {};
  const synthetic: string[] = [];
  const live: string[] = [];

  const actualFiles = listSpecFiles(specDir);
  const declaredFiles = Object.keys(manifest.files);

  for (const file of actualFiles) {
    const declared = manifest.files[file];
    if (!declared) {
      errors.push(`${file}：没有分层登记（新用例必须落进合成夹具层或真站/真容器层之一）`);
      continue;
    }
    const source = fs.readFileSync(path.join(specDir, file), 'utf8');
    const gates = detectGates(source, manifest.gateRules);
    gatesByFile[file] = gates;
    const fileOverrides = manifest.overrides.filter((entry) => entry.file === file);

    if (declared.layer === 'live') {
      if (gates.length === 0) {
        errors.push(`${file}：登记为真站层，但源码里没有任何外部前置门（真站层必须写清依赖哪条前置门）`);
      } else {
        live.push(file);
      }
      if (fileOverrides.length > 0) {
        errors.push(`${file}：登记为真站层却又有层级拆分条目（整文件已在本层，拆分条目不成立）`);
      }
      continue;
    }

    // 登记为合成层
    if (gates.length > 0 && fileOverrides.length === 0) {
      errors.push(
        `${file}：命中外部前置门 ${gates.join(',')}，却被登记为合成层；`
        + '要么整文件改判真站层，要么把依赖前置门的那条 test 写进 overrides',
      );
      continue;
    }
    synthetic.push(file);
  }

  for (const file of declaredFiles) {
    if (!actualFiles.includes(file)) {
      errors.push(`${file}：名单里有这层登记，spec 目录里却没有这个文件（名单过期）`);
    }
  }

  // override 必须指得到真实存在的 test 标题
  for (const entry of manifest.overrides) {
    const declared = manifest.files[entry.file];
    if (!declared) {
      errors.push(`override ${entry.file}：文件本身没有分层登记`);
      continue;
    }
    if (declared.layer === entry.layer) {
      errors.push(`override ${entry.file}：拆分层次与文件层次相同（${entry.layer}），没有意义`);
    }
    const filePath = path.join(specDir, entry.file);
    if (!fs.existsSync(filePath)) {
      errors.push(`override ${entry.file}：spec 文件不存在`);
      continue;
    }
    const source = fs.readFileSync(filePath, 'utf8');
    if (!source.includes(entry.test)) {
      errors.push(`override ${entry.file}：源码里找不到该 test 标题片段「${entry.test}」`);
    }
  }

  // fixme 用例必须登记，登记也必须能对上
  const registeredFixme = new Set(manifest.knownDisabled.map((entry) => `${entry.file}::${entry.test}`));
  for (const file of actualFiles) {
    const source = fs.readFileSync(path.join(specDir, file), 'utf8');
    for (const title of extractFixmeTitles(source)) {
      const key = `${file}::${title}`;
      if (!registeredFixme.has(key)) {
        errors.push(`${file}：test.fixme「${title}」没有登记（永久禁用的用例必须写进 knownDisabled 并说明原因）`);
      }
    }
  }
  for (const entry of manifest.knownDisabled) {
    const filePath = path.join(specDir, entry.file);
    if (!fs.existsSync(filePath)) {
      errors.push(`knownDisabled ${entry.file}：spec 文件不存在`);
      continue;
    }
    const source = fs.readFileSync(filePath, 'utf8');
    if (!extractFixmeTitles(source).includes(entry.test)) {
      errors.push(`knownDisabled ${entry.file}：源码里已经没有 fixme「${entry.test}」（登记过期）`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    synthetic,
    live,
    overrides: manifest.overrides,
    knownDisabled: manifest.knownDisabled,
    gatesByFile,
  };
}

/**
 * 从源码生成名单（--write 用）。
 * 混层文件的处理：已经有拆分条目的文件保持人工声明的文件层次（典型是整文件合成、
 * 其中一条 test 要真站），没被拆分的文件按前置门自动判定。
 */
export function buildManifest(root: string = ROOT): LayerManifest {
  const specDir = path.join(root, SPEC_DIR);
  const gateRules = defaultGateRules();
  const files: Record<string, FileClassification> = {};
  const previous = fs.existsSync(path.join(root, MANIFEST_RELATIVE_PATH))
    ? loadManifest(root)
    : { overrides: [] as LayerOverride[], knownDisabled: [] as KnownDisabled[] };
  for (const file of listSpecFiles(specDir)) {
    const source = fs.readFileSync(path.join(specDir, file), 'utf8');
    const gates = detectGates(source, gateRules);
    const declared = previous.overrides.find((entry) => entry.file === file);
    if (declared && gates.length > 0) {
      files[file] = {
        layer: 'synthetic',
        why: `混层：整文件由本机合成驱动，命中前置门 ${gates.join(',')} 的那条 test 已拆到真站层`,
      };
      continue;
    }
    const classification = classifySource(source, gateRules);
    const disabledCount = previous.knownDisabled.filter((entry) => entry.file === file).length;
    files[file] = disabledCount > 0
      ? { ...classification, why: `${classification.why}；含 ${disabledCount} 条已登记 fixme（永久禁用）` }
      : classification;
  }
  return {
    version: 1,
    note:
      '真浏览器用例分层名单：synthetic=合成夹具层（CI 门禁，skip 视为失败）；live=真站/真容器验收层（手动跑）。'
      + '本文件由 pnpm run test:e2e:layers -- --write 生成，改分层规则请改 scripts/e2eLayers.ts 的规则表并重新生成。',
    gateRules,
    files,
    overrides: previous.overrides,
    knownDisabled: previous.knownDisabled,
  };
}

function printSummary(root: string): number {
  const result = validateLayers(root);
  const manifest = loadManifest(root);
  const syntheticCount = Object.values(manifest.files).filter((entry) => entry.layer === 'synthetic').length;
  const liveCount = Object.values(manifest.files).filter((entry) => entry.layer === 'live').length;

  console.log(`[layers] 合成夹具层：${syntheticCount} 文件`);
  console.log(`[layers] 真站/真容器层：${liveCount} 文件 + 拆分 ${manifest.overrides.length} 条`);
  for (const [file, gates] of Object.entries(result.gatesByFile)) {
    const layer = manifest.files[file]?.layer ?? '未登记';
    const gateText = gates.length > 0 ? gates.join(',') : '-';
    console.log(`  ${layer === 'live' ? '真站' : layer === 'synthetic' ? '合成' : '？？'}  ${file}  前置门:${gateText}`);
  }
  if (manifest.knownDisabled.length > 0) {
    console.log(`[layers] 永久禁用（fixme）登记：${manifest.knownDisabled.length} 条`);
  }
  if (!result.ok) {
    console.error('[layers] 校验失败：');
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    return 1;
  }
  console.log('[layers] 校验通过：每个 spec 都落进了某一层');
  return 0;
}

function main(argv: string[]): number {
  const write = argv.includes('--write');
  const quiet = argv.includes('--quiet');
  if (write) {
    const manifest = buildManifest(ROOT);
    fs.writeFileSync(path.join(ROOT, MANIFEST_RELATIVE_PATH), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`[layers] 已写入 ${MANIFEST_RELATIVE_PATH}`);
  }
  if (quiet) {
    return validateLayers(ROOT).ok ? 0 : 1;
  }
  return printSummary(ROOT);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}