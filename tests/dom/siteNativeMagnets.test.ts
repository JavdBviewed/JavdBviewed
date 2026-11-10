/** @file siteNativeMagnets.test.ts @description 新站原表磁链能力与通用工具 @module tests/dom */
import { afterEach, expect, it, vi } from 'vitest';
import { createSiteRegistry, createSitePageSession, javbusAdapter } from '../../apps/extension/src/features/siteSupport';
import { createNativeMagnetController } from '../../apps/extension/src/features/magnets/ui/nativeMagnetController';
import { requestLocalMovie } from '../../apps/extension/src/features/workMetadata/localMovieClient';
import { handlePushToDrive115 } from '../../apps/extension/src/features/drive115/content';
vi.mock('../../apps/extension/src/features/workMetadata/localMovieClient', () => ({ requestLocalMovie: vi.fn() }));
vi.mock('../../apps/extension/src/features/drive115/content', () => ({ handlePushToDrive115: vi.fn() }));
const hash = (n: number) => String(n).repeat(40);
const row = (n: number, subtitle = false) => `<tr><td><a href="magnet:?xt=urn:btih:${hash(n)}">ABC-001 ${subtitle ? '中文字幕' : 'HD'}</a></td><td>${n} GB</td><td>2026-01-01</td></tr>`;
function setup() {
 document.body.innerHTML = '<div class="container"><h3>ABC-001 Synthetic</h3><div class="movie"><div class="info"><p><span class="header">識別碼:</span>ABC-001</p></div></div></div><table id="magnet-table"><tbody>'+row(1)+row(2,true)+'</tbody></table>';
 const registry = createSiteRegistry([{ adapter: javbusAdapter, origins: [location.origin] }]);
 return registry.parse({url:location.origin+'/ABC-001',document,pageInstanceId:'native-test'});
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
let controller:ReturnType<typeof createNativeMagnetController>|undefined;
afterEach(()=>{controller?.dispose();controller=undefined;document.body.replaceChildren();history.replaceState(null,'','/');vi.resetAllMocks();});
it('adapts native rows without putting DOM or magnets into source metadata',()=>{
 const page=setup();expect(page.bindings.nativeMagnets?.root).toBe(document.querySelector('#magnet-table'));
 expect(page.bindings.nativeMagnets?.read()).toHaveLength(2);expect(JSON.stringify(page.snapshot)).not.toContain('btih');
 document.querySelector('tbody')!.insertAdjacentHTML('beforeend',row(1)+'<tr><td><a href="magnet:?xt=urn:btih:bad">bad</a></td><td>1 GB</td><td>x</td></tr>');
 expect(page.bindings.nativeMagnets?.read()).toHaveLength(2);
});
it('sorts/filters/copies and follows late rows while preserving the native table',async()=>{
 const page=setup();const original=document.querySelector('#magnet-table')!.outerHTML;
 const writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
 controller=createNativeMagnetController({enabled:true,sortMode:'size'});controller.update(page);
 const shadow=document.querySelector('[data-site-native-magnets]')!.shadowRoot!;
 shadow.querySelector<HTMLButtonElement>('[data-toggle]')!.click();expect(shadow.querySelectorAll('article')).toHaveLength(2);
 expect(shadow.querySelector('article')!.textContent).toContain('中文字幕');
 shadow.querySelector<HTMLInputElement>('[data-subtitle]')!.click();expect(shadow.querySelectorAll('article')).toHaveLength(1);
 shadow.querySelector<HTMLButtonElement>('[data-copy]')!.click();await tick();expect(writeText).toHaveBeenCalledWith('magnet:?xt=urn:btih:'+hash(2));
 expect(document.querySelector('#magnet-table')!.outerHTML).toBe(original);
 document.querySelector('tbody')!.insertAdjacentHTML('beforeend',row(3,true));await tick();expect(shadow.querySelectorAll('article')).toHaveLength(2);
 controller.configure({enabled:false,sortMode:'size'});expect(document.querySelector('[data-site-native-magnets]')).toBeNull();expect(document.querySelectorAll('tbody tr')).toHaveLength(3);
});
it('captures exact source authority for push and refuses marking after page disposal',async()=>{
 const page=setup();controller=createNativeMagnetController({enabled:true,sortMode:'default'});controller.update(page);
 const ref={siteId:'javbus',kind:'movie',externalId:'ABC-001'};vi.mocked(requestLocalMovie).mockResolvedValue({movie:{ref:ref as any,bindingRevision:4,updatedAt:1,status:'want',authority:{kind:'local'}}});
 let mark!:()=>Promise<void>;vi.mocked(handlePushToDrive115).mockImplementation(async(_button,_code,_magnet,_name,options)=>{mark=options!.markWatched!;});
 const shadow=document.querySelector('[data-site-native-magnets]')!.shadowRoot!;shadow.querySelector<HTMLButtonElement>('[data-toggle]')!.click();shadow.querySelector<HTMLButtonElement>('[data-push]')!.click();await tick();
 expect(handlePushToDrive115).toHaveBeenCalledWith(expect.anything(),'ABC-001',expect.any(String),expect.any(String),expect.objectContaining({actionIdentity:JSON.stringify(['site',1,'javbus','movie','ABC-001'])}));
 vi.mocked(requestLocalMovie).mockResolvedValueOnce({movie:{ref:ref as any,bindingRevision:4,updatedAt:2,status:'viewed',authority:{kind:'local'}}});
 await mark();expect(requestLocalMovie).toHaveBeenLastCalledWith({type:'SITE_MOVIE:SET_STATUS',ref,status:'viewed',expectedBindingRevision:4,title:'Synthetic'});
 controller.dispose();await expect(mark()).rejects.toThrow('页面');
});
it('renders a future adapter through the same capability without a brand branch',()=>{
 const page=setup();if(page.snapshot.kind!=='detail')throw new Error('fixture');page.snapshot.context.siteId='fourth-site';page.snapshot.movies[0].ref.siteId='fourth-site';
 controller=createNativeMagnetController({enabled:true,sortMode:'default'});controller.update(page);expect(document.querySelector('[data-site-native-magnets]')).not.toBeNull();
});

it('rejects a late success mark immediately after same-document navigation',async()=>{
 const page=setup();controller=createNativeMagnetController({enabled:true,sortMode:'default'});controller.update(page);
 const ref={siteId:'javbus',kind:'movie' as const,externalId:'ABC-001'};
 vi.mocked(requestLocalMovie).mockResolvedValue({movie:{ref,bindingRevision:0,updatedAt:1,status:'want',authority:{kind:'local'}}});
 let mark!:()=>Promise<void>;vi.mocked(handlePushToDrive115).mockImplementation(async(_b,_c,_m,_n,options)=>{mark=options!.markWatched!;});
 const shadow=document.querySelector('[data-site-native-magnets]')!.shadowRoot!;shadow.querySelector<HTMLButtonElement>('[data-toggle]')!.click();shadow.querySelector<HTMLButtonElement>('[data-push]')!.click();await tick();
 history.pushState(null,'','/DEF-002');await expect(mark()).rejects.toThrow('页面');expect(requestLocalMovie).toHaveBeenCalledTimes(1);
});
it('retains explicit retry permission when result controls rerender',async()=>{
 const page=setup();controller=createNativeMagnetController({enabled:true,sortMode:'default'});controller.update(page);
 const ref={siteId:'javbus',kind:'movie' as const,externalId:'ABC-001'};vi.mocked(requestLocalMovie).mockResolvedValue({movie:{ref,bindingRevision:0,updatedAt:1,status:'want',authority:{kind:'local'}}});
 vi.mocked(handlePushToDrive115).mockImplementation(async button=>{button.dataset.drive115Force='1';button.textContent='推送失败';});
 const shadow=document.querySelector('[data-site-native-magnets]')!.shadowRoot!;shadow.querySelector<HTMLButtonElement>('[data-toggle]')!.click();shadow.querySelector<HTMLButtonElement>('[data-push]')!.click();await tick();shadow.querySelector<HTMLButtonElement>('[data-push]')!.click();await tick();
 expect(vi.mocked(handlePushToDrive115).mock.calls[1][4]?.force).toBe(true);
});
it('rejects unsafe links at the shared capability boundary',()=>{
 const page=setup();const binding=page.bindings.nativeMagnets!;const good=binding.read()[0];
 binding.read=()=>[good,{...good,magnet:'javascript:alert(1)'},{...good,magnet:good.magnet+'&xt=urn:btih:'+hash(3)}];
 controller=createNativeMagnetController({enabled:true,sortMode:'default'});controller.update(page);
 const shadow=document.querySelector('[data-site-native-magnets]')!.shadowRoot!;shadow.querySelector<HTMLButtonElement>('[data-toggle]')!.click();expect(shadow.querySelectorAll('article')).toHaveLength(1);
});

it('remounts when an unchanged detail gains or replaces its table',async()=>{
 setup();document.querySelector('#magnet-table')!.remove();controller=createNativeMagnetController({enabled:true,sortMode:'default'});
 const session=createSitePageSession({registry:createSiteRegistry([{adapter:javbusAdapter,origins:[location.origin]}]),onPage:page=>controller!.update(page)});
 try {
  controller.update(session.update({url:location.origin+'/ABC-001',document,pageInstanceId:'p'}));expect(document.querySelector('[data-site-native-magnets]')).toBeNull();
  document.body.insertAdjacentHTML('beforeend','<table id="magnet-table"><tbody>'+row(1)+'</tbody></table>');await tick();expect(document.querySelectorAll('[data-site-native-magnets]')).toHaveLength(1);
  document.querySelector('#magnet-table')!.outerHTML='<table id="magnet-table"><tbody>'+row(2)+row(3)+'</tbody></table>';await tick();expect(document.querySelectorAll('[data-site-native-magnets]')).toHaveLength(1);expect(document.querySelector('[data-site-native-magnets]')!.shadowRoot!.textContent).toContain('2 条');
 }finally{session.dispose();}
});
