import { describe, expect, it, vi } from 'vitest';
const read=vi.hoisted(()=>vi.fn());
vi.mock('../../apps/extension/src/platform/storage/sourceProjectionStore',()=>({readSourceProjectionMembers:read}));
import { handleSourceMovieRead } from '../../apps/extension/src/apps/background/sourceMovieReadHandler';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
const fixture=sourceBackupFixture();const key=fixture.sourceHeads[0].key;
describe('source projection sender and errors',()=>{
 it('rejects website and popup requests before reading any membership',async()=>{
  for(const url of ['https://www.javbus.com/ABC-001',chrome.runtime.getURL('popup/popup.html')])expect((await handleSourceMovieRead({type:'SOURCE_MOVIE:PROJECT',key},{id:chrome.runtime.id,frameId:0,url})).success).toBe(false);
  expect(read).not.toHaveBeenCalled();
 });
 it('rejects extra input fields and does not expose internal storage errors',async()=>{
  const sender={id:chrome.runtime.id,frameId:0,url:chrome.runtime.getURL('dashboard/dashboard.html')};
  expect((await handleSourceMovieRead({type:'SOURCE_MOVIE:PROJECT',key,extra:true},sender)).success).toBe(false);expect(read).not.toHaveBeenCalled();
  read.mockRejectedValueOnce(new Error('Synthetic private value'));
  const response=await handleSourceMovieRead({type:'SOURCE_MOVIE:PROJECT',key},sender);expect(response.success).toBe(false);expect(JSON.stringify(response)).not.toContain('Synthetic private');
 });
});
