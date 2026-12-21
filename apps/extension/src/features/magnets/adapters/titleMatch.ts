/**
 * @file titleMatch.ts
 * @description 参考 javbuddy 的磁力标题番号匹配（宽松：忽略分隔符与前导零）
 * @module features/magnets
 */

export function compactMagnetKeyword(keyword: string): string {
  return String(keyword || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * 判断标题是否命中番号关键字。
 * 例：`SSIS-001` 可命中 `SSIS001`、`ssis 001`、`SSIS-0001`，不命中 `SSIS-0011`。
 */
export function matchesMagnetTitleCode(title: string, keyword: string): boolean {
  const rawTitle = String(title || '').toUpperCase();
  const compactKw = compactMagnetKeyword(keyword);
  if (!rawTitle || !compactKw) return false;

  const code = compactKw.match(/^([A-Z]{2,15})0*(\d{2,10})$/);
  if (code) {
    const number = code[2].replace(/^0+(?=\d)/, '');
    const pattern = new RegExp(`(?:^|[^A-Z0-9])${code[1]}[\\s._-]*0*${number}(?!\\d)`, 'i');
    return pattern.test(rawTitle);
  }
  return rawTitle.replace(/[^A-Z0-9]/g, '').includes(compactKw);
}
