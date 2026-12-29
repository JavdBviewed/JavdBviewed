/**
 * @file potplayer.ts
 * @description 「用 PotPlayer 打开」：直接以 potplayer://<直链> 协议拉起外部播放器，同时把纯直链写入剪贴板作为手工兜底
 * @module features/inlinePlayer
 */
export const POTPLAYER_CLIPBOARD_PROTOCOL = 'potplayer:///current/clipboard';

/**
 * PotPlayer 剪贴板文本：只放一条纯直链。
 * PotPlayer 的 /clipboard 语义是「把剪贴板里的条目加入播放列表并播放」，
 * 因此剪贴板里应是 URL 本身；此前把 `potplayer://... /current /user_agent=...` 整段指令写进剪贴板，
 * 会被当作一个带参数的 URL 条目解析，外部 HLS 直链在 PotPlayer 里报「服务器已关闭或地址错误」。
 * 也与参考实现一致：剪贴板只存直链，协议未注册/被拦时用户可在 PotPlayer 里 Ctrl+U 粘贴打开。
 */
export function buildPotPlayerClipboardText(url: string): string {
  return String(url || '').trim();
}

/** 直接交给 PotPlayer URL 协议的地址：potplayer://<直链>（参考实现同一写法，不带 /current/clipboard）。 */
export function buildPotPlayerProtocolUrl(url: string): string {
  const cleanUrl = buildPotPlayerClipboardText(url);
  return cleanUrl ? `potplayer://${cleanUrl}` : '';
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

/**
 * 拉起 PotPlayer：剪贴板写入纯直链（尽力而为，作为 Ctrl+U 手工兜底），
 * 再通过 potplayer://<直链> 直接交给本机协议处理程序。
 * 返回是否已发起唤起（真实客户端是否启动由本机协议处理程序决定）。
 */
export async function launchPotPlayer(url: string, _referer = '', _title = ''): Promise<boolean> {
  const protocolUrl = buildPotPlayerProtocolUrl(url);
  if (!protocolUrl) return false;
  // 剪贴板只是兜底，失败不阻止直接协议拉起
  try {
    await copyText(buildPotPlayerClipboardText(url));
  } catch {
    /* ignore */
  }
  try {
    const anchor = document.createElement('a');
    anchor.href = protocolUrl;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch {
    return false;
  }
}
