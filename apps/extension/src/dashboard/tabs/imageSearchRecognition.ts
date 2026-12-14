/**
 * @file imageSearchRecognition.ts
 * @description 站内识别的链路：读图上的文字（本地 OCR）→ 提番号 → 查本地番号库。
 * 识别器可注入，单测与 e2e 用桩替换；真实实现跑的是随包发行的 tesseract.js，不联网。
 * @module dashboard/tabs
 */

import { extractCodes, type ImageSearchMatch } from './imageSearchModel';

/** 本地番号库里的一条记录（只取识别结果要展示的字段） */
export interface LibraryRecordLike {
  title?: string;
  actors?: string[];
}

/** 图上文字识别器：能给文本就给文本，给不出来返回空串，不要伪造 */
export interface ImageTextRecognizer {
  /** 识别器标识，写进历史备注便于排查 */
  readonly id: string;
  recognize(blob: Blob): Promise<string>;
  dispose(): Promise<void>;
}

export interface RecognizeCodesParams {
  blob: Blob;
  /** 文件名只作兜底：图上没读出番号时才用它 */
  fileName: string;
  recognizer?: ImageTextRecognizer;
  queryLibrary: (code: string) => Promise<LibraryRecordLike | undefined>;
}

export type CodeOrigin = 'ocr' | 'filename' | 'none';

export interface RecognizeCodesResult {
  /** 最终拿去查库的番号 */
  codes: string[];
  /** 番号从哪来：图上文字 / 文件名兜底 / 都没有 */
  from: CodeOrigin;
  /** 识别器吐出的原始文本（没识别或失败时是空串） */
  ocrText: string;
  /** OCR 失败原因；失败不影响文件名兜底，但要如实记下来 */
  recognitionError?: string;
  matches: ImageSearchMatch[];
}

/** 原站搜索地址：站内没收录时给用户一个去处 */
export function buildSiteSearchUrl(code: string): string {
  return `https://javdb.com/search?q=${encodeURIComponent(code)}&f=all`;
}

/** 永远返回空串的识别器：环境跑不了 OCR 时用它，让上层走文件名兜底而不是崩掉 */
export function createNullRecognizer(reason = ''): ImageTextRecognizer {
  return {
    id: 'null',
    recognize: async () => reason,
    dispose: async () => {},
  };
}

export interface TesseractRecognizerOptions {
  /** OCR 资源根地址（必须以 / 结尾），默认扩展包内 assets/ocr/ */
  assetBase: string;
  onProgress?: (progress: number, status: string) => void;
  /** 起 worker / 单次识别的等待上限，超时当失败处理，绝不把界面卡在「识别中」 */
  startTimeoutMs?: number;
  recognizeTimeoutMs?: number;
}

/** 给 promise 套一个上限：CSP 挡住 wasm 时 worker 会一直不回来，界面不能跟着挂住 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}：超过 ${Math.round(ms / 1000)} 秒没有结果`));
    }, ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** tesseract 的 OEM.LSTM_ONLY：只用 LSTM 引擎，核心文件也只需要 LSTM 版 */
const OEM_LSTM_ONLY = 1;

/**
 * 真实的本地 OCR：tesseract.js v7 + 随包的 worker/core/traineddata。
 * 只加载一次 worker，后续复用；模型与 wasm 都在扩展包内，不请求任何外部地址。
 */
export function createTesseractRecognizer(options: TesseractRecognizerOptions): ImageTextRecognizer {
  const base = options.assetBase.endsWith('/') ? options.assetBase : `${options.assetBase}/`;
  const startTimeoutMs = options.startTimeoutMs ?? 30_000;
  const recognizeTimeoutMs = options.recognizeTimeoutMs ?? 60_000;
  let workerPromise: Promise<import('tesseract.js').Worker> | null = null;

  const startWorker = async (): Promise<import('tesseract.js').Worker> => {
    const mod = await import('tesseract.js');
    const Tesseract = mod.default ?? mod;
    return Tesseract.createWorker('eng', OEM_LSTM_ONLY, {
      // 三条路径全部指向扩展包内资源，杜绝运行时下载
      workerPath: `${base}worker.min.js`,
      corePath: `${base}tesseract-core-lstm.wasm.js`,
      langPath: `${base}lang/`,
      workerBlobURL: false,
      gzip: true,
      cacheMethod: 'none',
      logger: message => {
        options.onProgress?.(Number(message.progress) || 0, String(message.status || ''));
      },
    });
  };

  return {
    id: 'tesseract',
    recognize: async (blob: Blob): Promise<string> => {
      if (!workerPromise) workerPromise = startWorker();
      let worker: import('tesseract.js').Worker;
      try {
        worker = await withTimeout(workerPromise, startTimeoutMs, '本机 OCR 没能启动');
      } catch (err) {
        // 起 worker 失败（CSP/wasm 被挡、资源缺失）就别把坏掉的 promise 留着，下次还能重试
        workerPromise = null;
        throw err;
      }
      try {
        const result = await withTimeout(worker.recognize(blob), recognizeTimeoutMs, '本机 OCR 识别');
        return String(result?.data?.text ?? '');
      } catch (err) {
        if (err instanceof Error && /超过 \d+ 秒/.test(err.message)) {
          // 卡死的 worker 不再复用，避免下一次也卡住
          workerPromise = null;
          void worker.terminate().catch(() => {});
        }
        throw err;
      }
    },
    dispose: async (): Promise<void> => {
      const pending = workerPromise;
      workerPromise = null;
      if (!pending) return;
      try {
        const worker = await pending;
        await worker.terminate();
      } catch {
        /* 已经坏掉的 worker 不用再管 */
      }
    },
  };
}

let defaultRecognizer: ImageTextRecognizer | null = null;

/**
 * 默认识别器：扩展页面里用 tesseract（懒加载，只有选「站内识别」才会拉到 OCR 资源）；
 * 没有扩展环境时退化成空识别器，上层走文件名兜底。
 */
export function createDefaultRecognizer(): ImageTextRecognizer {
  if (defaultRecognizer) return defaultRecognizer;
  let assetBase = '';
  try {
    assetBase = chrome.runtime.getURL('assets/ocr/');
  } catch {
    assetBase = '';
  }
  if (!assetBase) return createNullRecognizer('当前环境拿不到扩展资源');
  defaultRecognizer = createTesseractRecognizer({ assetBase });
  return defaultRecognizer;
}

async function lookupCode(
  code: string,
  queryLibrary: RecognizeCodesParams['queryLibrary'],
): Promise<ImageSearchMatch> {
  let record: LibraryRecordLike | undefined;
  try {
    record = await queryLibrary(code);
  } catch {
    record = undefined;
  }
  return {
    code,
    title: record?.title,
    actor: record?.actors?.join('、'),
    inLibrary: Boolean(record),
    siteSearchUrl: buildSiteSearchUrl(code),
  };
}

/**
 * 整条站内识别链路：OCR 读字 → 提番号 → 查本地库。
 * 文件名番号只作兜底：OCR 一个字都没读到、或读到了但没有番号时才用。
 */
export async function recognizeCodesFromImage(params: RecognizeCodesParams): Promise<RecognizeCodesResult> {
  const recognizer = params.recognizer ?? createDefaultRecognizer();
  let ocrText = '';
  let recognitionError: string | undefined;

  try {
    ocrText = await recognizer.recognize(params.blob);
  } catch (err) {
    recognitionError = err instanceof Error ? err.message : String(err);
    ocrText = '';
  }

  const fromOcr = extractCodes(ocrText);
  const fromFileName = extractCodes(params.fileName);
  const from: CodeOrigin = fromOcr.length > 0 ? 'ocr' : fromFileName.length > 0 ? 'filename' : 'none';
  const codes = from === 'ocr' ? fromOcr : from === 'filename' ? fromFileName : [];
  const matches = await Promise.all(codes.map(code => lookupCode(code, params.queryLibrary)));

  return { codes, from, ocrText, recognitionError, matches };
}