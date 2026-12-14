import { showConfirm } from '../components/confirmModal';
import { buildRemoteSearchUrl, uploadImageForSearch } from './imageSearchProviders';
import { dbViewedQuery } from '../../dashboard/dbClient';
import { recognizeCodesFromImage } from './imageSearchRecognition';
import {
  filterRecords,
  paginate,
  pushRecord,
  IMAGE_SEARCH_MAX_RECORDS,
  IMAGE_SEARCH_PAGE_SIZE,
  type ImageSearchMatch,
  type ImageSearchRecord,
  type ImageSearchSource,
  type ImageSearchStatus,
} from './imageSearchModel';


const STORAGE_KEY = 'imageSearchHistory';
const THUMB_MAX_BYTES = 64 * 1024;

const SOURCE_LABEL: Record<ImageSearchSource, string> = {
  lens: 'Google Lens',
  yandex: 'Yandex',
  local: '站内',
};

const STATUS_LABEL: Record<ImageSearchStatus, string> = {
  success: '成功',
  empty: '无结果',
  failed: '失败',
  started: '已发起',
};

async function readHistory(): Promise<ImageSearchRecord[]> {
  try {
    const got = await chrome.storage.local.get(STORAGE_KEY);
    const raw = got?.[STORAGE_KEY];
    return Array.isArray(raw) ? (raw as ImageSearchRecord[]) : [];
  } catch {
    return [];
  }
}

async function writeHistory(list: ImageSearchRecord[]): Promise<void> {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: list });
  } catch {
    /* 存不下不影响当前会话展示 */
  }
}

function formatTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

let initialized = false;
let selectedFile: File | null = null;
let records: ImageSearchRecord[] = [];
let filter = 'all';
let page = 1;

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function currentSource(): ImageSearchSource {
  const checked = document.querySelector<HTMLInputElement>('input[name="image-search-source"]:checked');
  const value = checked?.value;
  return value === 'lens' || value === 'yandex' ? value : 'local';
}

function renderSelected(): void {
  const box = $('image-search-selected');
  const drop = $('image-search-drop');
  const thumb = $('image-search-thumb') as HTMLImageElement | null;
  const name = $('image-search-name');
  const size = $('image-search-size');
  if (!box || !drop) return;

  if (!selectedFile) {
    box.hidden = true;
    drop.hidden = false;
    if (thumb) thumb.removeAttribute('src');
    return;
  }
  box.hidden = false;
  drop.hidden = true;
  if (name) name.textContent = selectedFile.name || 'clipboard.png';
  if (size) size.textContent = formatSize(selectedFile.size);
  void readAsDataUrl(selectedFile).then(url => {
    if (thumb && url) thumb.src = url;
  });
}

function renderResult(title: string, hint: string, body: HTMLElement | string): void {
  const t = $('image-search-result-title');
  const h = $('image-search-result-hint');
  const b = $('image-search-result-body');
  if (t) t.textContent = title;
  if (h) h.textContent = hint;
  if (!b) return;
  b.textContent = '';
  if (typeof body === 'string') {
    const p = document.createElement('p');
    p.className = 'image-search-empty';
    p.textContent = body;
    b.appendChild(p);
    return;
  }
  b.appendChild(body);
}

function renderMatches(matches: ImageSearchMatch[], source: ImageSearchSource): void {
  const wrap = document.createElement('div');
  wrap.className = 'image-search-match-list';
  for (const m of matches) {
    const row = document.createElement('div');
    row.className = 'image-search-match';

    const codeEl = document.createElement('strong');
    codeEl.textContent = m.code;
    row.appendChild(codeEl);

    const meta = document.createElement('span');
    meta.textContent = [m.title, m.actor].filter(Boolean).join(' · ')
      || (source === 'local' ? (m.inLibrary ? '本地库里有这条' : '本地库里没有这条') : SOURCE_LABEL[source]);
    row.appendChild(meta);

    if (source === 'local') {
      const badge = document.createElement('span');
      badge.className = `image-search-pill ${m.inLibrary ? 'is-success' : 'is-empty'}`;
      badge.textContent = m.inLibrary ? '已收录' : '未收录';
      row.appendChild(badge);
    }

    if (m.inLibrary) {
      const open = document.createElement('a');
      open.className = 'image-search-link';
      open.textContent = '打开番号页';
      open.href = `#tab-records/${encodeURIComponent(m.code)}`;
      row.appendChild(open);
    }
    if (m.siteSearchUrl) {
      const search = document.createElement('a');
      search.className = 'image-search-link';
      search.textContent = '在原站搜索';
      search.href = m.siteSearchUrl;
      search.target = '_blank';
      search.rel = 'noopener noreferrer';
      row.appendChild(search);
    }

    wrap.appendChild(row);
  }
  renderResult(`识别结果 · ${matches.length} 条命中`, '', wrap);
}

function renderHistory(): void {
  const table = $('image-search-table');
  const rows = $('image-search-rows');
  const empty = $('image-search-history-empty');
  const pager = $('image-search-pager');
  const title = $('image-search-history-title');
  if (!table || !rows || !empty || !pager) return;

  const filtered = filterRecords(records, filter);
  if (title) title.textContent = `识图历史 · 共 ${filtered.length} 条`;

  if (filtered.length === 0) {
    table.hidden = true;
    pager.hidden = true;
    empty.hidden = false;
    return;
  }

  const sliced = paginate(filtered, page, IMAGE_SEARCH_PAGE_SIZE);
  page = sliced.page;
  empty.hidden = true;
  table.hidden = false;
  pager.hidden = sliced.pages <= 1;

  rows.textContent = '';
  for (const rec of sliced.rows) {
    const row = document.createElement('div');
    row.className = 'image-search-tr';

    const time = document.createElement('span');
    time.className = 'col-time';
    time.textContent = formatTime(rec.at);

    const thumb = document.createElement('span');
    thumb.className = 'col-thumb';
    if (rec.thumb) {
      const img = document.createElement('img');
      img.src = rec.thumb;
      img.alt = '';
      thumb.appendChild(img);
    }

    const source = document.createElement('span');
    source.className = 'col-source';
    source.textContent = SOURCE_LABEL[rec.source];

    const result = document.createElement('span');
    result.className = 'col-result';
    result.textContent = rec.matches.length
      ? `${rec.matches[0].code}${rec.matches.length > 1 ? ` 等 ${rec.matches.length} 个番号` : ''}`
      : rec.note || STATUS_LABEL[rec.status];

    const status = document.createElement('span');
    status.className = 'col-status';
    const pill = document.createElement('span');
    pill.className = `image-search-pill is-${rec.status}`;
    pill.textContent = STATUS_LABEL[rec.status];
    status.appendChild(pill);

    const ops = document.createElement('span');
    ops.className = 'col-ops';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'image-search-link image-search-danger';
    del.textContent = '删除';
    del.addEventListener('click', () => {
      void removeRecord(rec.id);
    });
    ops.appendChild(del);

    row.append(time, thumb, source, result, status, ops);
    rows.appendChild(row);
  }

  const text = $('image-search-pager-text');
  if (text) text.textContent = `${sliced.page}/${sliced.pages} · 共 ${filtered.length} 条`;
  const prev = $('image-search-prev') as HTMLButtonElement | null;
  const next = $('image-search-next') as HTMLButtonElement | null;
  if (prev) prev.disabled = sliced.page <= 1;
  if (next) next.disabled = sliced.page >= sliced.pages;
}

async function removeRecord(id: string): Promise<void> {
  const ok = await showConfirm({
    title: '删除这条识图记录？',
    message: '只删识图历史，不影响已入库的番号。',
    confirmText: '删除',
    cancelText: '取消',
    type: 'danger',
  });
  if (!ok) return;
  records = records.filter(r => r.id !== id);
  await writeHistory(records);
  renderHistory();
}

async function clearHistory(): Promise<void> {
  const ok = await showConfirm({
    title: '清空识图历史？',
    message: '将删除全部识图记录（不影响番号库）。',
    confirmText: '清空',
    cancelText: '取消',
    type: 'danger',
  });
  if (!ok) return;
  records = [];
  page = 1;
  await writeHistory(records);
  renderHistory();
}

function pickFile(file: File | null): void {
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    renderResult('识别结果', '', '这不是图片文件，换一张再试。');
    return;
  }
  selectedFile = file;
  renderSelected();
}

async function runSearch(): Promise<void> {
  if (!selectedFile) {
    renderResult('识别结果', '', '先选一张图。');
    return;
  }
  const source = currentSource();
  const started = Date.now();
  const name = selectedFile.name || 'clipboard.png';
  const thumb = selectedFile.size <= THUMB_MAX_BYTES ? await readAsDataUrl(selectedFile) : undefined;

  if (source !== 'local') {
    renderResult('识别结果', '', '正在把图片传到中转图床，随后打开搜图入口…');
    const uploaded = await uploadImageForSearch(await readAsDataUrl(selectedFile));
    if (!uploaded.ok || !uploaded.url) {
      const failed: ImageSearchRecord = {
        id: crypto.randomUUID(),
        at: started,
        source,
        status: 'failed',
        imageName: name,
        thumb,
        matches: [],
        note: uploaded.error || '图片上传失败',
      };
      records = pushRecord(records, failed);
      await writeHistory(records);
      renderResult('识别结果', '', `图片上传失败：${failed.note}。可以换一张再试，或改用「站内识别」。`);
      renderHistory();
      return;
    }
    const searchUrl = buildRemoteSearchUrl(source, uploaded.url);
    try {
      await chrome.tabs.create({ url: searchUrl });
    } catch {
      /* 打不开也不影响留下记录 */
    }
    const record: ImageSearchRecord = {
      id: crypto.randomUUID(),
      at: started,
      source,
      status: 'started',
      imageName: name,
      thumb,
      matches: [],
      note: `已在 ${SOURCE_LABEL[source]} 打开识图`,
    };
    records = pushRecord(records, record);
    await writeHistory(records);
    renderResult('识别结果', '', `已把图片交给 ${SOURCE_LABEL[source]}，在新标签页里查看结果。`);
    renderHistory();
    return;
  }

  // 站内识别 = 在本机读图上的文字找番号，再查**你自己的番号库**（全程不联网）。
  // 文件名里的番号只作兜底：图上没读出番号时才回退。
  const startButton = $('image-search-start') as HTMLButtonElement | null;
  const startLabel = startButton?.textContent || '开始识图';
  const setBusy = (busy: boolean): void => {
    if (!startButton) return;
    startButton.disabled = busy;
    startButton.textContent = busy ? '识别中…' : startLabel;
  };

  setBusy(true);
  const hint = $('image-search-result-hint');
  if (hint) hint.textContent = '本机读图上的文字，不联网';
  renderResult('识别结果', '', '识别中…正在本机读这张图上的文字。');

  try {
    const outcome = await recognizeCodesFromImage({
      blob: selectedFile,
      fileName: name,
      queryLibrary: async code => {
        const result = await dbViewedQuery({ search: code, limit: 1 });
        const item = result.items?.[0];
        if (!item) return undefined;
        return { title: item.title, actors: item.actors };
      },
    });

    const matches: ImageSearchMatch[] = outcome.matches;
    const note = outcome.from === 'ocr'
      ? `图上读出 ${matches.length} 个番号`
      : outcome.from === 'filename'
        ? (outcome.recognitionError
          ? `图上没读出文字，按文件名识别（${outcome.recognitionError}）`
          : '图上没读出番号，按文件名识别')
        : '这张图里没读出番号';

    const record: ImageSearchRecord = {
      id: crypto.randomUUID(),
      at: started,
      source,
      status: matches.length > 0 ? 'success' : 'empty',
      imageName: name,
      thumb,
      matches,
      note,
    };
    records = pushRecord(records, record);
    await writeHistory(records);

    if (matches.length > 0) {
      renderMatches(matches, source);
    } else if (outcome.recognitionError) {
      renderResult('识别结果', '', `这张图里没读出番号（本机识别没跑起来：${outcome.recognitionError}）。可以换一张更清楚的截图，或改用 Lens / Yandex。`);
    } else {
      renderResult('识别结果', '', '这张图里没读出番号。换一张番号更清楚的截图再试，或改用 Lens / Yandex。');
    }
    renderHistory();
  } finally {
    setBusy(false);
    if (hint) hint.textContent = '';
  }
}

/** 标签页初始化（重复调用安全） */
export async function initImageSearchTab(): Promise<void> {
  const root = $('image-search-root');
  if (!root) return;
  if (initialized) {
    renderHistory();
    return;
  }
  initialized = true;

  records = await readHistory();
  renderSelected();
  renderHistory();

  const drop = $('image-search-drop');
  const fileInput = $('image-search-file') as HTMLInputElement | null;

  drop?.addEventListener('click', () => fileInput?.click());
  drop?.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      fileInput?.click();
    }
  });

  fileInput?.addEventListener('change', () => {
    pickFile(fileInput.files?.[0] ?? null);
    fileInput.value = '';
  });

  for (const type of ['dragenter', 'dragover']) {
    drop?.addEventListener(type, ev => {
      ev.preventDefault();
      drop.classList.add('is-dragover');
    });
  }
  for (const type of ['dragleave', 'drop']) {
    drop?.addEventListener(type, ev => {
      ev.preventDefault();
      drop.classList.remove('is-dragover');
    });
  }
  drop?.addEventListener('drop', ev => {
    const dt = (ev as DragEvent).dataTransfer;
    pickFile(dt?.files?.[0] ?? null);
  });

  root.addEventListener('paste', ev => {
    const items = (ev as ClipboardEvent).clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          ev.preventDefault();
          pickFile(file);
          return;
        }
      }
    }
  });

  $('image-search-replace')?.addEventListener('click', () => fileInput?.click());
  $('image-search-remove')?.addEventListener('click', () => {
    selectedFile = null;
    renderSelected();
  });
  $('image-search-start')?.addEventListener('click', () => {
    void runSearch();
  });

  $('image-search-clear')?.addEventListener('click', () => {
    void clearHistory();
  });

  for (const chip of document.querySelectorAll<HTMLButtonElement>('.image-search-chip')) {
    chip.addEventListener('click', () => {
      filter = chip.dataset.filter || 'all';
      page = 1;
      for (const other of document.querySelectorAll('.image-search-chip')) other.classList.remove('is-active');
      chip.classList.add('is-active');
      renderHistory();
    });
  }

  $('image-search-prev')?.addEventListener('click', () => {
    page -= 1;
    renderHistory();
  });
  $('image-search-next')?.addEventListener('click', () => {
    page += 1;
    renderHistory();
  });
}
