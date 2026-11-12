/** @file SourceBackup.tsx @description 来源资料文件备份与保留现有数据的导入确认 @module apps/dashboard/pages/sources */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Card } from '../../../../ui/primitives/Card/Card';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import { parseSourceLibraryBackup } from '../../../../features/workMetadata/sourceLibraryBackup';
import { SOURCE_BACKUP_MAX_BYTES, type SourceBackupResponse } from '../../../../shared/protocols/sourceLibraryBackup';
type Preview = { text: string; states: number; sources: number; subscriptions: number; works: number; observations: number };
export function SourceBackup({ onImported }: { onImported: () => void }): ReactElement {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const ticket = useRef(0); const running = useRef(false); const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => { ticket.current++; }, []);
  function begin(): number | undefined {
    if (running.current) return;
    running.current = true; setBusy(true); setMessage(''); setFailed(false);
    return ++ticket.current;
  }
  function finish(id: number): void { if (ticket.current === id) { running.current = false; setBusy(false); } }
  async function exportBackup(): Promise<void> {
    const id = begin(); if (id === undefined) return;
    try {
      const response = await sendRuntimeMessage<SourceBackupResponse>({ type: 'SOURCE_BACKUP:EXPORT' });
      if (ticket.current !== id) return;
      if (!response?.success || !('text' in response)) throw new Error('export');
      parseSourceLibraryBackup(response.text);
      const url = URL.createObjectURL(new Blob([response.text], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url;
      link.download = `javdb-source-library-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      document.body.append(link); link.click(); link.remove();
      // 下载由浏览器异步启动，不能在click同栈提前撤销对象URL。
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage('资料备份已生成，请保存下载的文件。');
    } catch { if (ticket.current === id) { setFailed(true); setMessage('资料备份导出失败，请重试。'); } }
    finally { finish(id); }
  }
  async function previewFile(file?: File): Promise<void> {
    if (!file) return;
    const id = begin(); if (id === undefined) return;
    setPreview(undefined);
    try {
      if (file.size > SOURCE_BACKUP_MAX_BYTES) throw new Error('size');
      const bytes = await file.arrayBuffer();
      if (ticket.current !== id) return;
      // 保留BOM交严格解析器拒绝；坏UTF-8不能被替换后冒充有效备份。
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const backup = parseSourceLibraryBackup(text);
      setPreview({ text, states: backup.movieStates.length, sources: backup.sourceHeads.length, observations: backup.sourceObservations.length, subscriptions: backup.sourceSubscriptions?.length ?? 0, works: backup.sourceWorks?.length ?? 0 });
    } catch { if (ticket.current === id) { setFailed(true); setMessage('无法读取这份资料备份。请使用本页导出的完整JSON文件（不超过32 MiB）。'); } }
    finally { finish(id); }
  }
  async function importBackup(): Promise<void> {
    if (!preview) return;
    const id = begin(); if (id === undefined) return;
    try {
      const response = await sendRuntimeMessage<SourceBackupResponse>({ type: 'SOURCE_BACKUP:IMPORT', text: preview.text });
      if (ticket.current !== id) return;
      if (!response?.success || !('summary' in response)) throw new Error('import');
      const summary = response.summary;
      setPreview(undefined);
      setMessage(`导入完成：新增 ${summary.addedSources} 份来源资料、${summary.addedStates} 条状态；保留本机已有的 ${summary.keptSources} 份资料、${summary.keptStates} 条状态。新增 ${summary.addedSubscriptions ?? 0} 条订阅、${summary.addedWorks ?? 0} 条发现；保留本机已有订阅及已读、隐藏状态。${summary.addedJournal !== undefined ? `新增 ${summary.addedJournal} 条原站写日志、保留 ${summary.keptJournal ?? 0} 条。` : ''}`);
      onImported();
    } catch { if (ticket.current === id) { setFailed(true); setMessage('资料导入失败，现有资料未被覆盖。可以重试。'); } }
    finally { finish(id); }
  }
  return <Card flat title="资料备份" className="min-w-0" data-source-backup>
    <p className="m-0 mb-3 text-xs leading-6 text-[var(--color-fg-muted)]">保存各站来源资料、独立状态、关联、演员订阅及发现。已有影片记录和清单名称不在此文件内，请继续使用完整数据备份。</p>
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={() => void exportBackup()}>导出资料备份</Button>
      <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()}>导入资料备份</Button>
      <input ref={input} type="file" accept=".json,application/json" aria-label="选择来源资料备份" className="hidden" disabled={busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void previewFile(file); }} />
    </div>
    {busy && <p role="status" className="mb-0 text-xs">正在处理资料备份…</p>}
    {preview && <div className="mt-3 rounded-[var(--radius-2)] border border-[var(--color-border)] p-3" role="region" aria-label="资料导入预览">
      <p className="mt-0 text-sm">文件包含 {preview.sources} 份来源资料、{preview.states} 条状态和 {preview.observations} 条资料变化，以及 {preview.subscriptions} 条订阅、{preview.works} 条发现。</p>
      <p className="text-xs leading-6">只补充本机缺少的数据；已有状态、关联、来源资料和订阅发现保持不变；导入不会自动开始检查。关联的旧影片记录或清单若不在本机，需要从完整备份另外恢复。</p>
      <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => void importBackup()}>确认补充导入</Button><Button disabled={busy} variant="secondary" onClick={() => setPreview(undefined)}>取消</Button></div>
    </div>}
    {message && <p role={failed ? 'alert' : 'status'} className="mb-0 text-xs leading-6">{message}</p>}
  </Card>;
}
