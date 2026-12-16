import { showConfirm } from '../components/confirmModal';
import { buildRemoteSearchUrl, uploadImageForSearch } from './imageSearchProviders';
import {
  filterRecords,
  isImageUrl,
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
  // 站内识别已下线（12-14）；老记录仍按这个标签显示
  local: '站内（已下线）',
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
  let previous: ImageSearchRecord[] = [];
  try {
    const got = await chrome.storage.local.get(STORAGE_KEY);
    if (Array.isArray(got?.[STORAGE_KEY])) previous = got[STORAGE_KEY] as ImageSearchRecord[];
  } catch {
    previous = [];
  }
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: list });
  } catch {
    /* 存不下不影响当前会话展示 */
    return;
  }
  // 云同步按条入队：只推新增/变化的记录，删掉/清空的发墓碑；失败不阻塞本地写
  try {
    const prevById = new Map(previous.map(rec => [rec.id, JSON.stringify(rec)]));
    const nextIds = new Set(list.map(rec => rec.id));
    const changed = list.filter(rec => prevById.get(rec.id) !== JSON.stringify(rec));
    const removed = previous.filter(rec => rec?.id && !nextIds.has(rec.id)).map(rec => rec.id);
    if (changed.length || removed.length) {
      void import('../../features/cloudSync/enqueueLocalChange')
        .then(mod => mod.enqueueImageSearchRecords(changed, removed))
        .catch(() => {});
    }
  } catch {
    /* 同步入队失败不影响本地 */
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
let imageUrl = '';
let records: ImageSearchRecord[] = [];
let filter = 'all';
let page = 1;

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function currentSource(): ImageSearchSource {
  const checked = document.querySelector<HTMLInputElement>('input[name="image-search-source"]:checked');
  const value = checked?.value;
  return value === 'yandex' ? 'yandex' : 'lens';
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
    syncUrlRow();
    return;
  }
  box.hidden = false;
  drop.hidden = true;
  if (name) name.textContent = selectedFile.name || 'clipboard.png';
  if (size) size.textContent = formatSize(selectedFile.size);
  void readAsDataUrl(selectedFile).then(url => {
    if (thumb && url) thumb.src = url;
  });
  syncUrlRow();
}


/** 图片地址行：有本地文件时整行禁用；否则按地址是否合法决定「直搜」可不可点。 */
function syncUrlRow(): void {
  const input = $('image-search-url-input') as HTMLInputElement | null;
  const start = $('image-search-url-start') as HTMLButtonElement | null;
  const note = $('image-search-url-note');
  const row = $('image-search-url-row');
  if (!input || !start) return;

  const blockedByFile = selectedFile !== null;
  input.disabled = blockedByFile;
  row?.classList.toggle('is-disabled', blockedByFile);

  const text = input.value.trim();
  const valid = text.length > 0 && isImageUrl(text);
  const showError = !blockedByFile && text.length > 0 && !valid;
  start.disabled = blockedByFile || !valid;
  row?.classList.toggle('is-invalid', showError);

  if (note) {
    if (blockedByFile) {
      note.textContent = '清空已选文件后才能用地址直搜';
      note.classList.remove('is-error');
    } else if (showError) {
      note.textContent = '地址要以 http:// 或 https:// 开头';
      note.classList.add('is-error');
    } else {
      note.textContent = '从任意网页右键「复制图片地址」即可；有本地文件时这一行不可用。';
      note.classList.remove('is-error');
    }
  }
}

/** 用图片地址直搜：不经过图床，直接把地址拼进外站入口。 */
async function runUrlSearch(): Promise<void> {
  const source: import('./imageSearchProviders').RemoteSource = currentSource() === 'yandex' ? 'yandex' : 'lens';
  const url = imageUrl.trim();
  if (!isImageUrl(url)) {
    renderResult('识别结果', '', '先粘贴一个以 http:// 或 https:// 开头的图片地址。');
    return;
  }
  const started = Date.now();
  const searchUrl = buildRemoteSearchUrl(source, url);
  try {
    await chrome.tabs.create({ url: searchUrl });
  } catch {
    /* 打不开也留一条记录 */
  }
  let name = '图片地址';
  try {
    const path = new URL(url).pathname;
    name = decodeURIComponent(path.split('/').filter(Boolean).pop() || '图片地址');
  } catch { /* 用默认名 */ }
  const record: ImageSearchRecord = {
    id: crypto.randomUUID(),
    at: started,
    source,
    status: 'started',
    imageName: name,
    matches: [],
    note: `用图片地址直搜：${name} · 已在 ${SOURCE_LABEL[source]} 打开`,
  };
  records = pushRecord(records, record);
  await writeHistory(records);
  renderResult('识别结果', '', `已用图片地址在 ${SOURCE_LABEL[source]} 打开，在新标签页里查看结果。`);
  renderHistory();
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
  // 站内识别已下线（用户 12-14 定：只认番号没意义），现在只有两个外站
  const source: import('./imageSearchProviders').RemoteSource = currentSource() === 'yandex' ? 'yandex' : 'lens';
  const started = Date.now();
  const name = selectedFile.name || 'clipboard.png';
  const thumb = selectedFile.size <= THUMB_MAX_BYTES ? await readAsDataUrl(selectedFile) : undefined;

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
    renderResult('识别结果', '', `图片上传失败：${failed.note}。可以换一张再试。`);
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
  syncUrlRow();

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
  const urlInput = $('image-search-url-input') as HTMLInputElement | null;
  const urlStart = $('image-search-url-start') as HTMLButtonElement | null;
  urlInput?.addEventListener('input', () => {
    imageUrl = urlInput.value;
    syncUrlRow();
  });
  urlInput?.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (imageUrl.trim() && isImageUrl(imageUrl) && !selectedFile) void runUrlSearch();
    }
  });
  urlStart?.addEventListener('click', () => { void runUrlSearch(); });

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
