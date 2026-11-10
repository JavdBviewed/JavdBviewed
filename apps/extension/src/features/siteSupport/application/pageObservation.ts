/**
 * @file pageObservation.ts
 * @description 只读页面变化观察与卡片缓存，不包含站点选择器
 * @module features/siteSupport
 */
import type { MovieBinding, MovieSnapshot, SitePage } from '../domain/types';

export const OWNED_NODE_SELECTOR = '[data-javdb-extension-owned]';
export interface ParsedMovieCard { movie: MovieSnapshot; binding: MovieBinding }

function isOwned(node: Node): boolean {
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  return !!element?.closest(OWNED_NODE_SELECTOR);
}

function isSourceMutation(record: MutationRecord): boolean {
  if (isOwned(record.target)) return false;
  if (record.type !== 'childList') return true;
  return [...record.addedNodes, ...record.removedNodes].some(node => !isOwned(node));
}

function bindingsEqual(left: SitePage, right: SitePage): boolean {
  return left.bindings.nativeMagnets?.root === right.bindings.nativeMagnets?.root
    && left.bindings.list?.root === right.bindings.list?.root
    && left.bindings.list?.filterExempt === right.bindings.list?.filterExempt
    && left.bindings.nextPage === right.bindings.nextPage
    && left.bindings.movies.length === right.bindings.movies.length
    && left.bindings.movies.every((binding, index) => {
      const other = right.bindings.movies[index];
      return binding.root === other.root && binding.link === other.link && binding.badgeHost === other.badgeHost;
    });
}

/** 快照与绑定分别比较，原站替换同内容节点也须更新本页绑定。 */
function createPublisher(initial: SitePage, onPage: (page: SitePage) => void) {
  let previous = initial;
  let evidence = JSON.stringify(initial.snapshot);
  let nextHref = initial.bindings.nextPage?.getAttribute('href');
  return (page: SitePage) => {
    const nextEvidence = JSON.stringify(page.snapshot);
    const href = page.bindings.nextPage?.getAttribute('href');
    if (evidence === nextEvidence && nextHref === href && bindingsEqual(previous, page)) return;
    previous = page; evidence = nextEvidence; nextHref = href;
    onPage(page);
  };
}

function observe(document: Document, onMutations: (records: MutationRecord[]) => void, attributes?: readonly string[]): () => void {
  const observer = new MutationObserver(records => {
    const relevant = records.filter(isSourceMutation);
    if (relevant.length) onMutations(relevant);
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    ...(attributes ? { attributeFilter: [...attributes] } : {}),
  });
  return () => observer.disconnect();
}

export function observeMovieCards(options: {
  document: Document;
  initial: SitePage;
  selector: string;
  attributes?: readonly string[];
  readCard(root: Element): ParsedMovieCard | null;
  readPage(cards: ParsedMovieCard[]): SitePage;
  onPage(page: SitePage): void;
}): () => void {
  const { document, initial, selector } = options;
  if (initial.snapshot.kind === 'unsupported') throw new Error('A content page is required to observe cards');
  const cards = new Map<Element, ParsedMovieCard>();
  initial.bindings.movies.forEach((binding, index) => {
    const movie = initial.snapshot.kind !== 'unsupported' ? initial.snapshot.movies[index] : undefined;
    if (movie) cards.set(binding.root, { movie, binding });
  });
  const publish = createPublisher(initial, options.onPage);
  return observe(document, records => {
    const dirty = new Set<Element>();
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      const parentCard = target?.closest(selector);
      if (parentCard) dirty.add(parentCard);
      if (record.type === 'attributes' && target) {
        // 适配器可以把任意属性作为卡片资格的一部分；属性变化可能发生在卡片祖先上。
        if (target.matches(selector) && !isOwned(target)) dirty.add(target);
        target.querySelectorAll(selector).forEach(card => { if (!isOwned(card)) dirty.add(card); });
      }
      if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || isOwned(node)) continue;
          const element = node as Element;
          if (element.matches(selector)) dirty.add(element);
          element.querySelectorAll(selector).forEach(card => { if (!isOwned(card)) dirty.add(card); });
        }
      }
    }
    for (const root of cards.keys()) {
      if (!document.documentElement.contains(root) || !root.matches(selector) || isOwned(root)) cards.delete(root);
    }
    for (const root of dirty) {
      if (!document.documentElement.contains(root) || isOwned(root)) continue;
      const parsed = options.readCard(root);
      if (parsed) cards.set(root, parsed); else cards.delete(root);
    }
    const ordered = [...cards.values()].sort((a, b) => {
      if (a.binding.root === b.binding.root) return 0;
      return a.binding.root.compareDocumentPosition(b.binding.root) & 4 ? -1 : 1;
    });
    publish(options.readPage(ordered));
  }, options.attributes);
}

export function observeSinglePage(document: Document, initial: SitePage, readPage: () => SitePage, onPage: (page: SitePage) => void, attributes?: readonly string[]): () => void {
  const publish = createPublisher(initial, onPage);
  return observe(document, () => publish(readPage()), attributes);
}
