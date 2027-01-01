# Network Platform

HTTP clients, proxy configuration, request timeouts, retries, and network error
classification live here.

Business-specific parsers belong in feature adapters.

## Cloudflare 挑战自动过验（12-11 泛化）

三个文件分工固定，改一处先读另两处：

- `cloudflareChallenge.ts`：纯检测，无浏览器 API。强标记命中即挑战；弱标记需状态码在
  403/429/503 或看不到正常页面骨架才判挑战——正常文案、表单自带 turnstile 不该误伤。
  骨架按站登记（`CF_NORMAL_CONTENT_MARKERS_BY_SITE`：javdb / missav / javbus），命中任一站
  骨架即算正常页；标记是原站 HTML 字面量而非 CSS 选择器。
- `cloudflareAutoVerify.ts`：静默过验。后台开目标站点根地址的标签页（不激活）→ 每秒带
  cookie 探测目标 URL → 正文不再是挑战页即通过 → 关标签页。同 host 通过后 10 分钟豁免、
  失败后 3 分钟冷却，且全局串行只开一个验证标签页。
- `cloudflareGuard.ts`：编排。`retryOnCloudflareChallenge(attempt, { url })` 只在判定挑战且
  过验成功时重发一次（重发带 `retry: true`，供调用方补带 clearance cookie）；否则原样返回
  首次结果。

接入点（改这三处之外不需要再挂钩子）：

- `httpClient.ts` 直连路径：403/429/503 与 200 的 HTML 挑战页各嗅探一次（只读前 16KB）。
- `handleExternalDataFetch`（`fetch-external-data`）：`httpClient` 的跨域主路径。
- `registerNetProxyRouter`（`NET:fetchText`/`NET:fetchJSON`）：`clientFetch` 路径；同时提供
  `CF:autoVerify` 消息，供 content script 等没有 tabs 权限的上下文请求过验。

边界：需要真人点击的 turnstile 不会被自动点，超时后进入 host 冷却，原有的人工验证流程
（records 链路的验证弹窗）不受影响。

关闭：后台数据补全/探测类请求可传 `FetchOptions.cloudflareAutoVerify: false` 跳过自动过验
（不开验证标签页，挑战响应按普通失败返回）；演员备注的 Wikipedia/xslist 请求已显式关闭。