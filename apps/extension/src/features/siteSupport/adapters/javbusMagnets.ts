/** @file javbusMagnets.ts @description 原生AJAX磁链表的只读能力 @module features/siteSupport */
import { normalizeNativeMagnetResults } from '../../magnets/application/nativeMagnetResults';
import { parseJavbusMagnetRows } from '../../magnets/adapters/javbus/source';
import type { PageBindings } from '../domain/types';
export function readNativeJavbusMagnets(document: Document, code: string): Pick<PageBindings, 'nativeMagnets'> {
  const root = document.querySelector('#magnet-table') ?? document.querySelector('table:has(a[href^="magnet:"])');
  if (!root) return {};
  return { nativeMagnets: { root, read() {
    return normalizeNativeMagnetResults(parseJavbusMagnetRows(root.outerHTML, code));
  } } };
}
