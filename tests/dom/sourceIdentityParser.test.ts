import { describe, expect, it } from 'vitest';
import { readJavbusIdentityFacts } from '../../apps/extension/src/features/siteSupport/adapters/javbusIdentity';
const cover='https://img.example/cover.jpg';
function read(script:string, extra='') { document.body.innerHTML=`<script>${script}</script>${extra}`;return readJavbusIdentityFacts(document,cover); }
const script=(uc:string)=>`var gid = 123;\nvar uc = ${uc};\nvar img = '${cover}';`;
describe('JavBus current-work classification facts',()=>{
 it.each(['0','1'])('reads actual scalar declarations for category %s',value=>expect(read(script(value))).toEqual([{name:'javbus.uc',value}]));
 it.each([script('2'),script('0').replace(cover,'https://img.example/other.jpg'),`/* ${script('0')} */`,script('0')+'alert(1);',script('0').replace('123','-1'),script('0').replace("'https:","'javascript:")])('refuses ambiguous, unrelated or executable declarations',value=>expect(read(value)).toEqual([]));
 it('does not take a navigation label or a second main declaration as proof',()=>{
  expect(read('', '<nav>有碼</nav>')).toEqual([]);
  expect(read(script('0'),`<script>${script('1')}</script>`)).toEqual([]);
 });
});
