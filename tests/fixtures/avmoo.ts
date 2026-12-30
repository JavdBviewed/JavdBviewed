/**
 * @file tests/fixtures/avmoo.ts
 * @description WP-C2 合成夹具：按 adapters/avmoo.ts 的 classifyAvmooRoute/parseCard/parseDetail/listPage 声明形态构造。
 *   注意：真站是 Vue SPA（语言前缀 ja|en|tw|cn）且间歇受 CF 挑战，本文件为**合成结构（低置信）**，
 *   仅锁「适配器契约 → 增强链路」的接线行为，不构成真机 DOM 证据；真站转正前不得据此调整选择器。
 *   封面 URL 含 /poster/ps.jpg（缩略）与 /poster/pl.jpg（源图），与 coverSource 变换同口径。
 */
export const avmooOrigin = 'https://avmoo.shop';

/** 列表卡：.masonry-wall > .movie-card > a[href=/ja/movies/<id>] > img.poster；信息区 .movie-info > (.movie-name, .movie-meta)。href 用相对路径，镜像 origin 下同样可解析。 */
export const avmooCard = (code = 'ABC-001', title = 'ABC-001 Synthetic Title') =>
  `<div class="movie-card"><a href="/ja/movies/${code}">`
  + `<img class="poster" src="${avmooOrigin}/pic/poster/ps.jpg" alt="${title}">`
  + `</a><div class="movie-info"><div class="movie-name"><span>${title}</span></div>`
  + `<div class="movie-meta"><span>${code}</span><span>2024-06-01</span></div></div></div>`;

/** 列表页容器（.movie-card 的公共根）。 */
export const avmooList = (cards = avmooCard()) => `<div class="masonry-wall">${cards}</div>`;

/**
 * 详情页：h1 标题带番号前缀 + .detail-list > .detail-row（.detail-label/.detail-value）+ img.poster。
 * 实体 href 为语言前缀形态（/ja/actresses/<id>、/ja/genres/<id>），resolveEntityRoute 去前缀后可解析。
 */
export const avmooDetail = (code = 'ABC-001') =>
  `<h1>${code} Synthetic Detail</h1>`
  + `<img class="poster" src="${avmooOrigin}/pic/poster/pl.jpg">`
  + `<div class="detail-list">`
  + `<div class="detail-row"><span class="detail-label">識別碼:</span><span class="detail-value">${code}</span></div>`
  + `<div class="detail-row"><span class="detail-label">發行時間:</span><span class="detail-value">2024-06-01</span></div>`
  + `<div class="detail-row"><span class="detail-label">類別:</span><span class="detail-value"><a href="${avmooOrigin}/ja/genres/uncensored">Uncensored</a></span></div>`
  + `<div class="detail-row"><span class="detail-label">演員:</span><span class="detail-value"><a href="${avmooOrigin}/ja/actresses/actor-a">Actor A</a></span></div>`
  + `</div>`;

/** 演员页：/ja/actresses/<id>，正文仍是 .movie-card 卡片。 */
export const avmooActorPage = (actorId = 'actor-a', cards = avmooCard()) =>
  `<h1>Actor A</h1><div class="masonry-wall">${cards}</div>`;