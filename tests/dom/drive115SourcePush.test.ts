/** @file drive115SourcePush.test.ts @description 真实推送函数的新站标记出口隔离 @module tests/dom */
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
const f=vi.hoisted(()=>({add:vi.fn(),settings:vi.fn(),register:vi.fn(),complete:vi.fn(),fail:vi.fn(),legacy:vi.fn(),toast:vi.fn()}));
vi.mock('../../apps/extension/src/features/drive115/router',()=>({isDrive115Enabled:async()=>true,addTaskUrlsV2:f.add,downloadOffline:vi.fn()}));
vi.mock('../../apps/extension/src/features/drive115/v2/logs',()=>({addLogV2:vi.fn()}));
vi.mock('../../apps/extension/src/utils/storage',()=>({getSettings:f.settings,saveSettings:vi.fn()}));
vi.mock('../../apps/extension/src/platform/browser/toast',()=>({showToast:f.toast}));
vi.mock('../../apps/extension/src/features/contentState',()=>({log:vi.fn(),setContentRecord:f.legacy}));
vi.mock('../../apps/extension/src/platform/browser',()=>({getPageContext:()=>({pageInstanceId:'p',pageUrl:'https://www.javbus.com/ABC-001',pageType:'detail',mainId:'ABC-001'}),extractVideoIdFromPage:()=> 'ABC-001'}));
vi.mock('../../apps/extension/src/platform/tasks',()=>({createManagedTaskDescriptor:(x:unknown)=>x,ensureManagedTaskRegistered:f.register,requestTaskLease:async()=>({granted:true}),completeManagedTask:f.complete,progressManagedTask:vi.fn(),failManagedTask:f.fail,saveSubtaskDetail:vi.fn(),waitForTaskLease:vi.fn(),runChunkedWork:vi.fn(),yieldToMainThread:vi.fn()}));
beforeEach(()=>{vi.resetModules();vi.useFakeTimers();f.settings.mockResolvedValue({drive115:{downloadDir:'10',skipManualPushDirectoryPicker:true,lastManualPushDirectory:'10'},videoEnhancement:{autoMarkWatchedAfter115:true}});f.add.mockResolvedValue({success:true});f.register.mockResolvedValue({taskId:'t',status:'registered',reused:false});});
afterEach(()=>{document.body.replaceChildren();vi.clearAllTimers();vi.useRealTimers();vi.clearAllMocks();});
it('marks only the supplied source target after success, with an isolated action identity',async()=>{
 const {handlePushToDrive115}=await import('../../apps/extension/src/features/drive115/content');const markWatched=vi.fn().mockResolvedValue(undefined);const button=document.createElement('button');button.textContent='推送115';
 await handlePushToDrive115(button,'ABC-001','magnet:?xt=urn:btih:'+'1'.repeat(40),'Synthetic',{actionIdentity:'source-key',markWatched});
 expect(f.add).toHaveBeenCalledOnce();expect(markWatched).toHaveBeenCalledOnce();expect(f.legacy).not.toHaveBeenCalled();expect(f.register).toHaveBeenCalledWith(expect.objectContaining({dedupeKey:expect.stringContaining('source-key')}));expect(f.complete).toHaveBeenCalledOnce();
 await vi.advanceTimersByTimeAsync(3000);expect(button.disabled).toBe(false);
});
it.each(['disabled','failed'])('does not mark when %s',async mode=>{
 if(mode==='disabled')f.settings.mockResolvedValue({drive115:{downloadDir:'10',skipManualPushDirectoryPicker:true,lastManualPushDirectory:'10'},videoEnhancement:{autoMarkWatchedAfter115:false}});else f.add.mockResolvedValue({success:false,message:'synthetic failure'});
 const {handlePushToDrive115}=await import('../../apps/extension/src/features/drive115/content');const markWatched=vi.fn();
 await handlePushToDrive115(document.createElement('button'),'ABC-001','magnet:?xt=urn:btih:'+'1'.repeat(40),'Synthetic',{markWatched});expect(markWatched).not.toHaveBeenCalled();expect(f.legacy).not.toHaveBeenCalled();
});

it('keeps a successful download successful when the source status callback is rejected',async()=>{
 const {handlePushToDrive115}=await import('../../apps/extension/src/features/drive115/content');
 await handlePushToDrive115(document.createElement('button'),'ABC-001','magnet:?xt=urn:btih:'+'1'.repeat(40),'Synthetic',{markWatched:async()=>{throw new Error('关联已变化');}});
 expect(f.complete).toHaveBeenCalledOnce();expect(f.fail).not.toHaveBeenCalled();expect(f.legacy).not.toHaveBeenCalled();expect(f.toast).toHaveBeenCalledWith(expect.stringContaining('关联已变化'),'info');
});
it('retains the existing JavDB status writer when no source callback is supplied',async()=>{
 document.body.innerHTML='<span class="tag">我看過這部影片</span>';
 const send=vi.spyOn(chrome.runtime,'sendMessage').mockImplementation(((message:unknown,callback:(value:unknown)=>void)=>{callback({success:true,record:{id:'ABC-001',status:'viewed'}});return Promise.resolve();}) as typeof chrome.runtime.sendMessage);
 try {
  const {handlePushToDrive115}=await import('../../apps/extension/src/features/drive115/content');await handlePushToDrive115(document.createElement('button'),'ABC-001','magnet:?xt=urn:btih:'+'1'.repeat(40),'Synthetic');
  expect(send).toHaveBeenCalledWith({type:'UPDATE_WATCHED_STATUS',videoId:'ABC-001',status:'watched'},expect.any(Function));expect(f.legacy).toHaveBeenCalledOnce();expect(f.complete).toHaveBeenCalledOnce();
 }finally{send.mockRestore();}
});
it('marks the tab icon red after a failed push and clears it after a successful retry',async()=>{
 const {handlePushToDrive115}=await import('../../apps/extension/src/features/drive115/content');
 const {getStatusFaviconOverlay}=await import('../../apps/extension/src/features/videoStatus/statusFaviconOverlay');
 const magnet='magnet:?xt=urn:btih:'+'2'.repeat(40);
 f.add.mockResolvedValueOnce({success:false,message:'synthetic failure'});
 await handlePushToDrive115(document.createElement('button'),'ABC-001',magnet,'Synthetic',{markWatched:vi.fn().mockResolvedValue(undefined)});
 expect(getStatusFaviconOverlay()).toBe('pushFailed');
 f.add.mockResolvedValueOnce({success:true});
 await handlePushToDrive115(document.createElement('button'),'ABC-001',magnet,'Synthetic',{markWatched:vi.fn().mockResolvedValue(undefined)});
 expect(getStatusFaviconOverlay()).toBeNull();
});
