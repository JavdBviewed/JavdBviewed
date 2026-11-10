/** 仅追随原页下一链接；闭集参数防止读取路径夹带其他账号操作。 */
export function javbusCollectionIdentity(url: URL): string | null {
  if (url.username || url.password || url.hash || url.search) return null;
  const match = /^(\/(?:en\/|ja\/|ko\/)?member\/)(&(?:[^/]+))$/.exec(url.pathname);
  if (!match) return null;
  const params = new URLSearchParams(match[2].slice(1));
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length || keys.some(key => !['mdl', 'mod', 'sort', 'page'].includes(key))
    || params.get('mdl') !== 'favor' || params.get('mod') !== 'ce'
    || params.has('sort') && !/^[0-9]$/.test(params.get('sort') || '')
    || params.has('page') && !/^[1-9][0-9]{0,5}$/.test(params.get('page') || '')) return null;
  return JSON.stringify([match[1], 'favor', 'ce', params.get('sort') ?? '0']);
}
