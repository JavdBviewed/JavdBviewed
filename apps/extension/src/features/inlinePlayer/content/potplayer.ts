/**
 * @file potplayer.ts
 * @description 「用 PotPlayer 打开」：把直链与请求头写入剪贴板，再唤起 potplayer:// 剪贴板协议
 * @module features/inlinePlayer
 */
export const POTPLAYER_CLIPBOARD_PROTOCOL = 'potplayer:///current/clipboard';

/**
 * PotPlayer 剪贴板协议文本：与参考项目 115 播放的指令格式一致——
 * `potplayer://<URL> /current /user_agent="..." /referer="..." /title="..."`。
 * PotPlayer 的 /current/clipboard 入口按命令行参数解析这份文本，不是「URL 加几行头」。
 */
export function buildPotPlayerClipboardText(
  url: string,
  referer: string,
  title: string,
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): string {
  const clean = (value: string): string => String(value || '').replace(/[\r\n]/g, ' ').replace(/"/g, ' ').trim();
  const cleanUrl = clean(url);
  if (!cleanUrl) return '';
  const parts = [
    `potplayer://${encodeURI(cleanUrl)}`,
    '/current',
    userAgent ? `/user_agent="${clean(userAgent)}"` : '',
    referer ? `/referer="${clean(referer)}"` : '',
    title ? `/title="${clean(title)}"` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到 execCommand 兜底 */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 写剪贴板并唤起协议；返回是否已发起唤起（真实客户端是否启动由本机协议处理程序决定） */
export async function launchPotPlayer(url: string, referer: string, title: string): Promise<boolean> {
  const command = buildPotPlayerClipboardText(url, referer, title);
  if (!command) return false;
  const copied = await copyText(command);
  if (!copied) return false;
  try {
    const anchor = document.createElement('a');
    anchor.href = POTPLAYER_CLIPBOARD_PROTOCOL;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch {
    return false;
  }
}
