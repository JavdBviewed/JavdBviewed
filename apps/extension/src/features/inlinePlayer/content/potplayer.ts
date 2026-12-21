/**
 * @file potplayer.ts
 * @description 「用 PotPlayer 打开」：把直链与请求头写入剪贴板，再唤起 potplayer:// 剪贴板协议
 * @module features/inlinePlayer
 */
export const POTPLAYER_CLIPBOARD_PROTOCOL = 'potplayer:///current/clipboard';

/** PotPlayer 剪贴板协议文本：首行直链，其后带 Referer / Title 供播放器识别 */
export function buildPotPlayerClipboardText(url: string, referer: string, title: string): string {
  const lines = [String(url || '').trim()];
  if (referer) lines.push(`Referer: ${referer}`);
  if (title) lines.push(`Title: ${title}`);
  return lines.join('\n');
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
  if (!url) return false;
  const copied = await copyText(buildPotPlayerClipboardText(url, referer, title));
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
