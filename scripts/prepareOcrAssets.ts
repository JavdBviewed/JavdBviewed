/**
 * @file prepareOcrAssets.ts
 * @description 把站内识别要用的本地 OCR 资源（tesseract worker 脚本、core wasm、英文语言包）
 * 准备到 `apps/extension/src/assets/ocr/`：worker 与 core 从依赖里复制，语言包优先用仓库内已备好的一份。
 * 运行期一律从扩展包内读文件，不联网；这里只有「语言包首次缺失」这一种情况才会去下载。
 * @module scripts
 */
import { createRequire } from 'module';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import { gzipSync } from 'zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const outDir = resolve(root, 'apps/extension/src/assets/ocr');
const langDir = join(outDir, 'lang');
const extensionPkgPath = resolve(root, 'apps/extension/package.json');

/** 语言包只放 eng：站内识别主要在图片上认拉丁字母番号 */
const LANG = 'eng';
const TESSDATA_URLS = [
  'https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@main/eng.traineddata',
  'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/eng.traineddata',
];

export interface OcrAssetFile {
  /** 相对 assets/ocr 的路径 */
  name: string;
  bytes: number;
  /** 是否本次新生成（false 表示已存在，直接用） */
  generated: boolean;
}

/**
 * 顺着依赖链找文件：core 是 tesseract.js 的传递依赖，直接从扩展包解析不到，
 * 得先在扩展包解析 tesseract.js，再从它那儿解析 tesseract.js-core。
 */
function resolveDepFile(pkg: string, relative: string, from?: string): string {
  const resolver = createRequire(from ?? extensionPkgPath);
  const pkgJson = resolver.resolve(`${pkg}/package.json`);
  return join(dirname(pkgJson), relative);
}

function resolveNestedDepFile(parentPkg: string, pkg: string, relative: string): string {
  const parentPkgJson = resolveDepFile(parentPkg, 'package.json');
  return resolveDepFile(pkg, relative, parentPkgJson);
}

async function copyIfExists(from: string, to: string): Promise<OcrAssetFile> {
  if (!(await fs.pathExists(from))) {
    throw new Error(`[ocr] 缺少 OCR 资源来源文件: ${from}（先跑 pnpm install）`);
  }
  await fs.ensureDir(dirname(to));
  await fs.copy(from, to, { overwrite: true });
  const stat = await fs.stat(to);
  return { name: to.slice(outDir.length + 1), bytes: stat.size, generated: true };
}

/** 语言包：已存在就复用，缺了才下载并压成 tesseract 要求的 .traineddata.gz */
async function ensureTraineddata(): Promise<OcrAssetFile> {
  const target = join(langDir, `${LANG}.traineddata.gz`);
  await fs.ensureDir(langDir);
  if (await fs.pathExists(target)) {
    const stat = await fs.stat(target);
    return { name: `lang/${LANG}.traineddata.gz`, bytes: stat.size, generated: false };
  }
  for (const url of TESSDATA_URLS) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        console.warn(`[ocr] 下载语言包失败（${resp.status}）：${url}`);
        continue;
      }
      const raw = Buffer.from(await resp.arrayBuffer());
      const gz = gzipSync(raw, { level: 9 });
      await fs.writeFile(target, gz);
      console.log(`[ocr] 语言包下载完成：${url} → ${(gz.length / 1024).toFixed(1)} KB`);
      return { name: `lang/${LANG}.traineddata.gz`, bytes: gz.length, generated: true };
    } catch (err) {
      console.warn(`[ocr] 下载语言包出错（${url}）：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(
    `[ocr] 缺少语言包 ${target}，且下载失败。请联网后重跑 pnpm ocr:assets，或手动放一份 eng.traineddata.gz。`,
  );
}

/**
 * 准备 OCR 资源并返回清单（体积用于汇报与体积回归）。
 * 任何一步失败都抛出——宁可构建红，也不要发一个识别不了图的包。
 */
export async function prepareOcrAssets(): Promise<OcrAssetFile[]> {
  await fs.ensureDir(outDir);
  const workerSource = resolveDepFile('tesseract.js', 'dist/worker.min.js');
  // 只用 LSTM 引擎，所以只带 LSTM 版 core（单文件内含 wasm，避免多带一个 .wasm）
  const coreSource = resolveNestedDepFile('tesseract.js', 'tesseract.js-core', 'tesseract-core-lstm.wasm.js');

  const files: OcrAssetFile[] = [];
  files.push(await copyIfExists(workerSource, join(outDir, 'worker.min.js')));
  files.push(await copyIfExists(coreSource, join(outDir, 'tesseract-core-lstm.wasm.js')));
  files.push(await ensureTraineddata());
  return files;
}

/** 把 assets/ocr 下的资源复制进产物目录（dist/assets/ocr），保持运行期路径稳定 */
export async function copyOcrAssetsToDist(distDir: string): Promise<OcrAssetFile[]> {
  const files = await prepareOcrAssets();
  const targetDir = join(distDir, 'assets/ocr');
  await fs.ensureDir(targetDir);
  for (const file of files) {
    await fs.copy(join(outDir, file.name), join(targetDir, file.name), { overwrite: true });
  }
  return files;
}

/** 体积汇总：日志与汇报都要能报出「OCR 资源一共多大」 */
export function summarizeOcrAssets(files: OcrAssetFile[]): string {
  const total = files.reduce((sum, f) => sum + f.bytes, 0);
  const detail = files.map(f => `${f.name} ${(f.bytes / 1024 / 1024).toFixed(2)} MB`).join('，');
  return `${detail}；合计 ${(total / 1024 / 1024).toFixed(2)} MB`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  prepareOcrAssets()
    .then(files => {
      console.log(`[ocr] 资源就绪：${summarizeOcrAssets(files)}`);
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}