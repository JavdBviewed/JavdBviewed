import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createBackupArchive, extractBackupJson, readBackupFileContent } from './backupArchive';

describe('backup archive', () => {
  it('creates a WebDAV-compatible ZIP containing backup.json', async () => {
    const payload = {
      version: '2.1',
      timestamp: '2026-08-06T00:00:00.000Z',
      data: { 'ABC-001': { status: 'viewed' } },
    };

    const archive = await createBackupArchive(payload);
    const json = await extractBackupJson(archive);

    expect(JSON.parse(json)).toEqual(payload);
  });

  it('rejects a ZIP without backup.json before any restore can start', async () => {
    const zip = new JSZip();
    zip.file('notes.txt', 'not a backup');
    const archive = await zip.generateAsync({ type: 'blob' });

    await expect(extractBackupJson(archive)).rejects.toThrow('ZIP 中未找到 backup.json');
  });

  it('rejects a corrupted ZIP with a user-readable error', async () => {
    await expect(extractBackupJson(new Blob(['not a zip']))).rejects.toThrow('备份 ZIP 无法读取');
  });

  it('keeps accepting legacy JSON backup files', async () => {
    const json = '{"version":"2.1","data":{}}';

    await expect(readBackupFileContent('legacy-backup.json', json)).resolves.toBe(json);
  });

  it('rejects unsupported local backup file types', async () => {
    await expect(readBackupFileContent('backup.txt', 'not a backup'))
      .rejects.toThrow('仅支持 ZIP 或 JSON 备份文件');
  });
});

it('refuses invalid UTF-8 in either JSON or ZIP without replacing corrupt bytes', async () => {
  const bytes = new Uint8Array([123, 34, 120, 34, 58, 34, 0xc3, 0x28, 34, 125]);
  await expect(readBackupFileContent('bad.json', bytes)).rejects.toThrow('UTF-8');
  const zip = new JSZip(); zip.file('backup.json', bytes);
  await expect(extractBackupJson(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('无法读取');
});

it('preserves a leading BOM for the format validator to reject instead of silently stripping it', async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 123, 125]);
  expect(await readBackupFileContent('bom.json', bytes)).toBe('\ufeff{}');
});
