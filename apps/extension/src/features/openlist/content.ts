import { showToast } from '../../platform/browser/toast';
import { getSettings } from '../../utils/storage';
import { addOfflineDownload } from './openlistClient';
import { normalizeOpenListSettings } from './openlistSettingsModel';
import { beginMagnetPushFavicon, endMagnetPushFavicon } from '../videoStatus/pushFavicon';

const observers = new WeakMap<Element, MutationObserver>();

export async function initOpenListPush(documentRef: Document = document): Promise<void> {
  const settings = normalizeOpenListSettings((await getSettings()).openlist);
  const container = documentRef.querySelector('#magnets-content');
  if (!container) return;
  observers.get(container)?.disconnect();
  observers.delete(container);
  if (!settings.baseUrl || !settings.token) return;

  const rawHref = (el: HTMLAnchorElement): string => {
    // ed2k 等非特殊协议用 getAttribute 读取，避免 href 属性被 URL 规范化编码
    const attr = el.getAttribute('href') || '';
    return /^ed2k:/i.test(attr.trim()) ? attr.trim() : el.href;
  };

  const createPushButton = (link: HTMLAnchorElement, label: string, extraClass: string): HTMLButtonElement => {
    const button = documentRef.createElement('button');
    button.type = 'button';
    button.className = `button is-success is-small openlist-push-btn${extraClass ? ` ${extraClass}` : ''}`;
    button.textContent = label;
    button.addEventListener('click', () => {
      if (button.disabled) return;
      button.disabled = true;
      beginMagnetPushFavicon();
      let succeeded = false;
      void getSettings().then(current => {
        const latest = normalizeOpenListSettings(current.openlist);
        if (!latest.baseUrl || !latest.token) throw new Error('请先配置 OpenList 服务器地址和令牌');
        return addOfflineDownload({ ...latest, urls: [rawHref(link)] });
      }).then((result) => {
        if (!result.success) {
          showToast(result.message || 'OpenList 推送失败', 'error');
          return;
        }
        succeeded = true;
        showToast(`已推送 OpenList${result.tasks?.[0]?.id ? ` · ${result.tasks[0].id}` : ''}`, 'success');
      }).catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : 'OpenList 推送失败', 'error');
      }).finally(() => {
        button.disabled = false;
        endMagnetPushFavicon(succeeded);
      });
    });
    return button;
  };

  const addButtons = () => {
    for (const item of container.querySelectorAll<HTMLElement>('.item')) {
      const magnet = item.querySelector<HTMLAnchorElement>('a[href^="magnet:"]');
      const ed2k = item.querySelector<HTMLAnchorElement>('a[href^="ed2k://"]');
      if (!magnet && !ed2k) continue;
      let buttons = item.querySelector<HTMLElement>('.buttons');
      if (!buttons) {
        buttons = documentRef.createElement('div');
        buttons.className = 'buttons column';
        item.appendChild(buttons);
      }
      // 主按钮：磁力优先，仅 ed2k 的条目回退到 ed2k
      if (!item.querySelector('.openlist-push-btn:not(.jdb-ed2k-openlist-btn)')) {
        buttons.appendChild(createPushButton(magnet || ed2k!, '推送 OpenList', ''));
      }
      // 磁力 + ed2k 双链接条目：追加独立 ed2k 推送按钮
      if (magnet && ed2k && !item.querySelector('.jdb-ed2k-openlist-btn')) {
        buttons.appendChild(createPushButton(ed2k, 'OpenList ed2k', 'jdb-ed2k-openlist-btn'));
      }
    }
  };
  addButtons();
  const observer = new MutationObserver(addButtons);
  observer.observe(container, { childList: true });
  observers.set(container, observer);
}
