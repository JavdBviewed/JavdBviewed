/**
 * @file newWorksBatchOpenModal.ts
 * @description 「批量打开未读」的弹窗：确认弹窗（带持续模式勾选）+ 持续模式运行中 / 完成弹窗
 * @module dashboard/tabs
 *
 * 复用现有 confirm-modal 的样式类（.confirm-modal / .modal-content / .modal-footer 等），
 * 不另开一套弹窗体系；持续模式独有的排版走 .nwb-* 类。
 */

export interface BatchOpenConfirmDialogOptions {
  /** 正文（可含 HTML）：沿用调用方拼好的文案 */
  messageHtml: string;
  /** 勾选「持续模式」后替换显示的正文（可含 HTML）；不传则正文不变 */
  continuousMessageHtml?: string;
  /** 持续模式勾选默认状态（默认不勾选） */
  defaultContinuous?: boolean;
  confirmText?: string;
  cancelText?: string;
}

export interface BatchOpenConfirmDialogResult {
  confirmed: boolean;
  continuous: boolean;
}

const CONTINUOUS_CHECKBOX_ID = 'nwb-continuous-checkbox';
const CONTINUOUS_OPTION_HTML = `
<label class="nwb-continuous-option" for="${CONTINUOUS_CHECKBOX_ID}">
  <input type="checkbox" id="${CONTINUOUS_CHECKBOX_ID}" data-nwb-continuous>
  <span class="nwb-continuous-text">
    <span class="nwb-continuous-title">开启持续模式（自动续批）</span>
    <span class="nwb-continuous-hint">按全部未读排队：本次打开的影片页少于 5 个时自动打开下一批；弹窗保持打开并显示进度，随时可停。</span>
  </span>
</label>`;

/**
 * 弹出「批量打开未读」确认弹窗（含持续模式勾选）。返回是否确认、是否勾选持续模式。
 * 取消 / 关闭遮罩 / Esc 都按「未确认」收口。
 */
export function showBatchOpenConfirmDialog(
  options: BatchOpenConfirmDialogOptions,
): Promise<BatchOpenConfirmDialogResult> {
  return new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'confirm-modal nwb-batch-modal';
    modal.setAttribute('data-type', 'warning');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const content = document.createElement('div');
    content.className = 'modal-content confirm-modal-content';

    const header = document.createElement('div');
    header.className = 'modal-header';
    const title = document.createElement('h3');
    title.textContent = '批量打开未读';
    header.appendChild(title);

    const body = document.createElement('div');
    body.className = 'modal-body';
    const message = document.createElement('div');
    message.innerHTML = options.messageHtml;
    body.appendChild(message);
    const optionWrap = document.createElement('div');
    optionWrap.innerHTML = CONTINUOUS_OPTION_HTML;
    const option = optionWrap.firstElementChild as HTMLElement;
    body.appendChild(option);
    const checkbox = option.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (checkbox) {
      checkbox.checked = options.defaultContinuous === true;
      checkbox.addEventListener('change', () => {
        if (!options.continuousMessageHtml) return;
        message.innerHTML = checkbox.checked ? options.continuousMessageHtml : options.messageHtml;
      });
    }

    const footer = document.createElement('div');
    footer.className = 'modal-footer';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.setAttribute('data-nwb-action', 'cancel');
    cancelBtn.textContent = options.cancelText || '取消';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn-primary';
    confirmBtn.setAttribute('data-nwb-action', 'confirm');
    confirmBtn.textContent = options.confirmText || '继续';
    footer.append(cancelBtn, confirmBtn);

    content.append(header, body, footer);
    overlay.appendChild(content);
    modal.appendChild(overlay);

    let settled = false;
    const cleanup = (): void => {
      document.removeEventListener('keydown', onKeydown, true);
      modal.remove();
      document.body.style.overflow = '';
    };
    const settle = (result: BatchOpenConfirmDialogResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        settle({ confirmed: false, continuous: false });
        return;
      }
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        settle({ confirmed: true, continuous: checkbox?.checked === true });
      }
    };

    cancelBtn.addEventListener('click', () => settle({ confirmed: false, continuous: false }));
    confirmBtn.addEventListener('click', () => settle({ confirmed: true, continuous: checkbox?.checked === true }));
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) settle({ confirmed: false, continuous: false });
    });
    document.addEventListener('keydown', onKeydown, true);

    document.body.appendChild(modal);
    document.body.style.overflow = 'hidden';
    modal.style.display = 'block';
    overlay.classList.add('visible');
    confirmBtn.focus();
  });
}

export interface BatchOpenProgressState {
  /** 已打开（本次持续模式累计成功打开的作品数） */
  opened: number;
  /** 这次持续模式要处理的未读总数 */
  total: number;
  /** 当前仍开着的本次影片页数量 */
  liveTabs: number;
  /** 每批大小，也是续批阈值 */
  batchSize: number;
}

export interface BatchOpenProgressController {
  update(state: BatchOpenProgressState): void;
  complete(summary: { opened: number; total: number }): void;
  close(): void;
  isOpen(): boolean;
}

export interface BatchOpenProgressOptions {
  /** 点「停止」时回调（调用方负责停掉后台续批逻辑） */
  onStop: () => void;
  /** 完成后点「关闭」时回调（调用方清理引用；不传则只关弹窗） */
  onClosed?: () => void;
  /** 点「停止」以外的关闭（目前只有完成后的关闭按钮） */
  batchSize?: number;
}

/**
 * 持续模式的运行中弹窗：保持打开，展示进度与当前影片页数量，提供「停止」。
 * 完成时原地切换为完成态并显示「关闭」。
 */
export function showBatchOpenProgressModal(options: BatchOpenProgressOptions): BatchOpenProgressController {
  const batchSize = Math.max(1, options.batchSize ?? 5);
  const modal = document.createElement('div');
  modal.className = 'confirm-modal nwb-batch-modal nwb-batch-progress';
  modal.setAttribute('data-type', 'info');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const content = document.createElement('div');
  content.className = 'modal-content confirm-modal-content';

  const header = document.createElement('div');
  header.className = 'modal-header nwb-run-header';
  const title = document.createElement('h3');
  title.textContent = '批量打开未读';
  const pill = document.createElement('span');
  pill.className = 'nwb-run-pill';
  pill.innerHTML = '<span class="nwb-run-pill-dot"></span><span data-nwb-pill-text>持续模式运行中</span>';
  header.append(title, pill);

  const body = document.createElement('div');
  body.className = 'modal-body';
  body.innerHTML = `
    <div class="nwb-run-status">
      <span class="nwb-run-spinner" aria-hidden="true"></span>
      <span class="nwb-run-status-text">持续模式运行中</span>
    </div>
    <div class="nwb-run-stats" data-nwb-stats>已打开 0 / 0 个未读作品</div>
    <div class="nwb-run-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-nwb-track>
      <div class="nwb-run-fill" data-nwb-fill style="width: 0%;"></div>
    </div>
    <p class="nwb-run-line" data-nwb-live>当前影片页：0 个，少于 ${batchSize} 个时自动打开下一批</p>
    <p class="nwb-run-line">每批 ${batchSize} 个、批次间隔 10 秒；点「停止」不会关闭已打开的标签页</p>`;

  const footer = document.createElement('div');
  footer.className = 'modal-footer';
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'btn-secondary';
  stopBtn.setAttribute('data-nwb-action', 'stop');
  stopBtn.textContent = '停止';
  footer.appendChild(stopBtn);

  content.append(header, body, footer);
  overlay.appendChild(content);
  modal.appendChild(overlay);
  document.body.appendChild(modal);
  document.body.style.overflow = 'hidden';
  modal.style.display = 'block';
  overlay.classList.add('visible');

  let open = true;
  let completed = false;

  const cleanup = (): void => {
    document.removeEventListener('keydown', onKeydown, true);
    modal.remove();
    document.body.style.overflow = '';
    open = false;
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && completed) {
      event.preventDefault();
      close();
    }
  };
  const close = (): void => {
    if (!open) return;
    cleanup();
    options.onClosed?.();
  };
  stopBtn.addEventListener('click', () => {
    if (completed) {
      close();
      return;
    }
    options.onStop();
  });
  document.addEventListener('keydown', onKeydown, true);

  const stats = body.querySelector<HTMLElement>('[data-nwb-stats]');
  const live = body.querySelector<HTMLElement>('[data-nwb-live]');
  const fill = body.querySelector<HTMLElement>('[data-nwb-fill]');
  const track = body.querySelector<HTMLElement>('[data-nwb-track]');

  return {
    update(state: BatchOpenProgressState): void {
      if (!open) return;
      if (stats) stats.textContent = `已打开 ${state.opened} / ${state.total} 个未读作品`;
      if (live) live.textContent = `当前影片页：${state.liveTabs} 个，少于 ${state.batchSize} 个时自动打开下一批`;
      const percent = state.total > 0 ? Math.min(100, Math.round((state.opened / state.total) * 100)) : 0;
      if (fill) fill.style.width = `${percent}%`;
      if (track) track.setAttribute('aria-valuenow', String(percent));
    },
    complete(summary): void {
      if (!open || completed) return;
      completed = true;
      const pillText = pill.querySelector<HTMLElement>('[data-nwb-pill-text]');
      if (pillText) pillText.textContent = '已完成';
      pill.classList.add('is-done');
      const status = body.querySelector<HTMLElement>('.nwb-run-status');
      if (status) status.remove();
      const statsEl = body.querySelector<HTMLElement>('[data-nwb-stats]');
      if (statsEl) statsEl.remove();
      const trackEl = body.querySelector<HTMLElement>('[data-nwb-track]');
      if (trackEl) trackEl.remove();
      const lines = body.querySelectorAll<HTMLElement>('.nwb-run-line');
      lines.forEach((line) => line.remove());
      const done = document.createElement('p');
      done.className = 'nwb-run-done';
      done.textContent = summary.total > 0
        ? `${summary.opened} 个未读作品已全部打开，没有剩余未读。`
        : '没有可打开的未读作品。';
      body.appendChild(done);
      stopBtn.textContent = '关闭';
      stopBtn.className = 'btn-primary';
    },
    close,
    isOpen: () => open,
  };
}
