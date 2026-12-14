import { describe, expect, it, vi } from 'vitest';
import {
  buildSiteSearchUrl,
  createNullRecognizer,
  recognizeCodesFromImage,
  type ImageTextRecognizer,
  type LibraryRecordLike,
} from './imageSearchRecognition';
import type { ImageSearchMatch } from './imageSearchModel';

/** 桩识别器：明确给出"读到什么"或"读不到/报错"，不涉及真实 OCR */
function stubRecognizer(text: string, options: { fail?: string } = {}): ImageTextRecognizer {
  return {
    id: 'stub',
    recognize: async () => {
      if (options.fail) throw new Error(options.fail);
      return text;
    },
    dispose: async () => {},
  };
}

const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

function libraryOf(...records: Array<[string, LibraryRecordLike]>): (code: string) => Promise<LibraryRecordLike | undefined> {
  const table = new Map(records);
  return async (code: string) => table.get(code);
}

describe('recognizeCodesFromImage', () => {
  it('从 OCR 文本提番号，并带上本地库命中信息与原站搜索地址', async () => {
    const queryLibrary = vi.fn(libraryOf(
      ['SSIS-001', { title: '某标题', actors: ['某演员'] }],
    ));
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'shot.png',
      recognizer: stubRecognizer('S S I S - 0 0 1\nMIDE-012'),
      queryLibrary,
    });

    expect(result.from).toBe('ocr');
    expect(result.codes).toEqual(['SSIS-001', 'MIDE-012']);
    expect(queryLibrary).toHaveBeenCalledWith('SSIS-001');
    expect(queryLibrary).toHaveBeenCalledWith('MIDE-012');

    const [hit, miss] = result.matches as [ImageSearchMatch, ImageSearchMatch];
    expect(hit).toMatchObject({
      code: 'SSIS-001',
      title: '某标题',
      actor: '某演员',
      inLibrary: true,
      siteSearchUrl: 'https://javdb.com/search?q=SSIS-001&f=all',
    });
    expect(miss).toMatchObject({ code: 'MIDE-012', inLibrary: false });
  });

  it('OCR 一个字都没读到时才回退文件名番号', async () => {
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'MIDE-012 4K.png',
      recognizer: stubRecognizer(''),
      queryLibrary: libraryOf(),
    });

    expect(result.from).toBe('filename');
    expect(result.codes).toEqual(['MIDE-012']);
    expect(result.ocrText).toBe('');
    expect(result.recognitionError).toBeUndefined();
  });

  it('OCR 读到了字但里面没有番号时同样回退文件名', async () => {
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'SSIS-001.png',
      recognizer: stubRecognizer('hello world'),
      queryLibrary: libraryOf(),
    });

    expect(result.from).toBe('filename');
    expect(result.codes).toEqual(['SSIS-001']);
  });

  it('图上读到番号就以 OCR 为准，不再看文件名', async () => {
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'SSIS-001.png',
      recognizer: stubRecognizer('XVSR-219'),
      queryLibrary: libraryOf(),
    });

    expect(result.from).toBe('ocr');
    expect(result.codes).toEqual(['XVSR-219']);
  });

  it('识别器报错时如实记录原因，并按文件名兜底', async () => {
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'SSIS-001.png',
      recognizer: stubRecognizer('', { fail: 'worker 起不来' }),
      queryLibrary: libraryOf(),
    });

    expect(result.recognitionError).toBe('worker 起不来');
    expect(result.from).toBe('filename');
    expect(result.codes).toEqual(['SSIS-001']);
  });

  it('图和文件名都没番号时就是空结果，不编造', async () => {
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'clipboard.png',
      recognizer: stubRecognizer('这里没有番号'),
      queryLibrary: libraryOf(),
    });

    expect(result).toMatchObject({ from: 'none', codes: [], matches: [] });
  });

  it('查库抛错也不炸，只是标成未收录', async () => {
    const result = await recognizeCodesFromImage({
      blob,
      fileName: 'shot.png',
      recognizer: stubRecognizer('SSIS-001'),
      queryLibrary: async () => {
        throw new Error('DB 挂了');
      },
    });

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ code: 'SSIS-001', inLibrary: false });
  });
});

describe('createNullRecognizer / buildSiteSearchUrl', () => {
  it('空识别器返回空串', async () => {
    const recognizer = createNullRecognizer();
    await expect(recognizer.recognize(blob)).resolves.toBe('');
    expect(recognizer.id).toBe('null');
  });

  it('原站搜索地址按番号编码', () => {
    expect(buildSiteSearchUrl('SSIS-001')).toBe('https://javdb.com/search?q=SSIS-001&f=all');
    expect(buildSiteSearchUrl('A B')).toBe('https://javdb.com/search?q=A%20B&f=all');
  });
});