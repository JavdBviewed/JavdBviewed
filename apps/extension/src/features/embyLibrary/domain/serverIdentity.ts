/**
 * @file serverIdentity.ts
 * @description 媒体服务器地址的唯一口径：判定用键、副本身份、展示/回连用地址，各一个函数
 * @module features/embyLibrary/domain
 *
 * 立约原因（`.trellis/spec/frontend/records-derived-states.md` §3.1）：
 * 全仓曾同时存在三套「服务器地址规范化」（大小写敏感的 `normalizeServerUrl`、小写的
 * `normalizeServerKey`、媒体库页基于 `new URL()` 的 `normalizeMediaServerUrl`），
 * 再加上清理面板/播放器上报/云端合并里手写的第四、第五份。读侧用了大小写敏感那把时，
 * 用户在设置里改一次地址大小写，「已入库 / 真实已看」两枚牌子整台消失且不报错。
 *
 * 本模块是这些口径**唯一的定义点**，对外只给三个语义清晰的函数（外加一个拼键原语）：
 *
 * | 函数 | 用在哪儿 | 是否忽略大小写 |
 * |---|---|---|
 * | `serverKeyOf` | 判定、比较、去重、拼键（「这台是不是那台」） | 是 |
 * | `entryCopyId` | 副本身份（同一份物理文件的证据/撤销围栏键） | 是 |
 * | `displayServerUrl` | 展示给用户、拼回连地址、落库存原样 | 否（保留用户写法） |
 * | `serverUrlKey` | 上面两把的组成部分，单独给「只要地址、不带类型」的键用 | 是 |
 *
 * 规矩：新增代码不得在别处再写 `.trim().replace(/\/+$/, '')` / 对地址 `toLowerCase()` /
 * 手拼 `${type}:${url}`。`tests/regression/serverIdentitySingleKey.test.ts` 会扫源码拦住。
 *
 * 已知残留（本轮有意**不**动，细节见该用例的白名单注释）：
 * 设置页表单写入、Chrome match pattern、本地图封面鉴权前缀，以及
 * `handlers.ts` 里「按地址找服务器配置」那一族比较——它们要么必须保留用户写法，
 * 要么改成大小写不敏感会扩大真实网络动作，等用户单独拍板。
 */

/** 参与身份判定的最小条目形态（索引条目、清理副本、播放器上报都满足）。 */
export type ServerCopyParts = {
  serverType: string;
  serverUrl: string;
  itemId: string;
};

/**
 * 展示 / 回连用的地址：去掉首尾空白与末尾斜杠，**大小写原样保留**。
 *
 * 用在：拼 API 请求地址、写回设置或索引条目的 `serverUrl` 字段、界面显示、
 * 清理面板回连删文件。这些地方改了大小写就等于改用户填的东西，不许动。
 * 参与判定/比较时请改用 `serverKeyOf` / `entryCopyId`。
 */
export function displayServerUrl(value: unknown): string {
  return String(value ?? '').trim().replace(/\/+$/, '');
}

/**
 * 地址部分的判定键：`displayServerUrl` 再转小写。
 *
 * 只在「不带服务器类型」的键里单独用（例如服务器指纹、诊断里的地址对照）。
 * 需要服务器身份时一律用 `serverKeyOf`，因为 `emby` 与 `jellyfin` 同一地址是两台服务器。
 */
export function serverUrlKey(value: unknown): string {
  return displayServerUrl(value).toLowerCase();
}

/**
 * 服务器身份键：`{服务器类型}:{大小写不敏感的地址}`——**判定用那把钥匙**。
 *
 * 尾斜杠、协议与 host 的大小写、地址里多余的空格都不影响它；服务器类型不同则是两台。
 * 「已入库 / 真实已看」的徽章过滤、来源对账、清理面板孤儿判定、已看证据投影全部走这里。
 */
export function serverKeyOf(serverType: string, serverUrl: unknown): string {
  return `${serverType}:${serverUrlKey(serverUrl)}`;
}

/**
 * 同一份物理副本的身份键：`{服务器类型}:{大小写不敏感的地址}:{媒体条目 ID}`。
 *
 * 持久观看证据、来源撤销围栏、清理面板的副本行都拿它当主键。历史上这里有两套写法
 * （一份保留地址大小写、一份转小写），地址含大写时同一副本会落成两个桶，
 * 「取消已看」只压得住其中一个 → 静默失效。新代码一律走这里，
 * 地址本来就小写时键形态不变；历史混合大小写键不做迁移（只堵新入）。
 */
export function entryCopyId(entry: ServerCopyParts): string {
  const itemId = String(entry.itemId ?? '').trim();
  return `${serverKeyOf(entry.serverType, entry.serverUrl)}:${itemId}`;
}
