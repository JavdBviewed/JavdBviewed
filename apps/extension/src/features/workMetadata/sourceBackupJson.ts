/** @file sourceBackupJson.ts @description 本地备份JSON先逐对象检查重复字段，再构造对象 @module features/workMetadata */
import { SOURCE_BACKUP_MAX_BYTES } from '../../shared/protocols/sourceLibraryBackup';
const invalid = (): never => { throw new Error('备份文件格式无效，未导入任何资料'); };
/** 本地整文件解析；不提供Cloud流式解析或JCS协议。 */
export function parseSourceBackupJson(text: string): unknown {
  if (text.length > SOURCE_BACKUP_MAX_BYTES || new TextEncoder().encode(text).byteLength > SOURCE_BACKUP_MAX_BYTES) throw new Error('资料备份文件不能超过32 MiB');
  let at = 0; let nodes = 0;
  const space = () => { while (' \t\r\n'.includes(text[at] ?? '\0')) at++; };
  const count = () => { if (++nodes > 2_000_000) invalid(); };
  function string(): string {
    const start = at;
    if (text[at++] !== '"') invalid();
    while (at < text.length) {
      const char = text[at++];
      if (char === '"') {
        const value: string = JSON.parse(text.slice(start, at));
        for (const scalar of value) {
          const code = scalar.codePointAt(0)!;
          if (code >= 0xd800 && code <= 0xdfff) invalid();
        }
        return value;
      }
      if (char.charCodeAt(0) < 32) invalid();
      if (char === '\\') {
        const escaped = text[at++];
        if (escaped === 'u') {
          if (!/^[a-fA-F0-9]{4}$/.test(text.slice(at, at + 4))) invalid();
          at += 4;
        } else if (!escaped || !'"\\/bfnrt'.includes(escaped)) invalid();
      }
    }
    return invalid();
  }
  function value(depth: number, field = ''): void {
    space(); count();
    const char = text[at];
    if (char === '{' || char === '[') {
      if (depth >= 32) invalid();
      at++; space();
      const object = char === '{'; const end = object ? '}' : ']'; const seen = new Set<string>();
      if (text[at] === end) { at++; return; }
      for (;;) {
        let key = field;
        if (object) {
          count(); key = string(); if (seen.has(key)) invalid(); seen.add(key); space();
          if (text[at++] !== ':') invalid();
        }
        value(depth + 1, key); space();
        const separator = text[at++];
        if (separator === end) return;
        if (separator !== ',') invalid();
        space();
      }
    }
    if (char === '"') { string(); return; }
    for (const literal of ['true', 'false', 'null']) if (text.startsWith(literal, at)) { at += literal.length; return; }
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(at));
    if (!match || !Number.isFinite(Number(match[0]))) invalid();
    const token = match![0];
    // 当前文件格式的版本/主键序号写为十进制整数，避免JSON.parse先把非整数舍入。
    if (['version', 'schemaVersion', 'revision', 'bindingRevision', 'key'].includes(field)
      && (!/^(0|[1-9][0-9]*)$/.test(token) || !Number.isSafeInteger(Number(token)))) invalid();
    at += token.length;
  }
  try { value(0); space(); if (at !== text.length) invalid(); return JSON.parse(text) as unknown; }
  catch { return invalid(); }
}
