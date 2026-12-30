/**
 * @file tests/fixtures/javlibrary.ts
 * @description WP-C2 合成夹具：按 adapters/javlibrary.ts 的 classifyJavlibraryRoute/parseCard/parseDetail/listPage 声明形态构造。
 *   注意：真站带 Cloudflare 盾，选择器取自维护中的油猴脚本（封面大图 / larger thumbnails），
 *   路由按老司机脚本与站内 .php/.html 形态推断；本文件为**合成结构（低置信）**，
 *   仅锁「适配器契约 → 增强链路」的接线行为，不构成真机 DOM 证据；真站转正前不得据此调整选择器。
 *   封面缩略 ps.jpg、源图 pl.jpg，与 coverSource 变换同口径（pixhost 例外不换）。
 */
export const javlibraryOrigin = 'https://www.javlibrary.com';

/** 列表卡：.videothumblist > .video > a[href=/cn/?v=<id>] > img；番号 .id、标题 .title。href 用相对路径，镜像 origin 下同样可解析。 */
export const javlibraryCard = (code = 'ABC-001', title = 'ABC-001 Synthetic Title') =>
  `<div class="video">`
  + `<a href="/cn/?v=${code}"><img src="${javlibraryOrigin}/pic/thumb/ps.jpg" title="${title}"></a>`
  + `<div class="id">${code}</div><div class="title">${title}</div></div>`;

/** 列表页容器（.video 的公共根，带下一页链接 a.page.next）。 */
export const javlibraryList = (cards = javlibraryCard()) =>
  `<div class="videothumblist">${cards}</div>`
  + `<a class="page next" href="${javlibraryOrigin}/cn/?p=2">Next</a>`;

/**
 * 详情页：h1.video_title 带番号前缀 + #video_info 表（td.header 为标签）+ #video_jacket_info 封面。
 * 实体 href 形态（/cn/vlstar.php?v=<id>、/cn/vlgenre.php?v=<id>）为推断，待真站转正复核。
 */
export const javlibraryDetail = (code = 'ABC-001') =>
  `<h1 class="video_title">${code} Synthetic Detail</h1>`
  + `<table id="video_info">`
  + `<tr><td class="header">識別碼:</td><td>${code}</td></tr>`
  + `<tr><td class="header">發行日期:</td><td>2024-06-01</td></tr>`
  + `<tr><td class="header">類別:</td><td><a href="${javlibraryOrigin}/cn/vlgenre.php?v=uncensored">Uncensored</a></td></tr>`
  + `<tr><td class="header">演員:</td><td><a href="${javlibraryOrigin}/cn/vlstar.php?v=actor-a">Actor A</a></td></tr>`
  + `</table>`
  + `<div id="video_jacket_info"><img src="${javlibraryOrigin}/pic/cover/pl.jpg"></div>`;