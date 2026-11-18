/**
 * @file tests/fixtures/javbus.ts
 * @description WP-C2 合成夹具：按 adapters/javbus.ts 的 parseCard/parseDetail/listPage 声明形态构造。
 *   注意：reference/ 无 JavBus 演员页真机存档、真站受 CF 挑战间歇 403，本文件为**合成结构（低置信）**，
 *   仅锁「适配器契约 → 增强链路」的接线行为，不构成真机 DOM 证据；真机转正前不得据此调整选择器。
 */
export const javbusOrigin = 'https://www.javbus.com';

/** 列表卡（含 uncensored 列表语义下的 .item>movie-box 结构）；`<date>` 承载番号（parseCard codeSelectors 口径）。 */
export const javbusCard = (code = 'SSIS-001', title = 'SSIS-001 Synthetic Title') =>
  `<div class="item"><a class="movie-box" href="${javbusOrigin}/${code}">`
  + `<div class="photo-frame"><img src="data:image/png;base64,AA" title="${title}"></div>`
  + `<div class="photo-info"><span>${title}</span><date>${code}</date></div>`
  + `</a></div>`;

/**
 * 详情页（parseDetail 契约：.movie>.info 标签行 + .container>h3 标题 + .star-box 演员锚点）。
 * 演员 href=/star/<id> → resolveEntityRoute 产出裸 externalId（无前缀）。
 */
export const javbusDetail = (code = 'SSIS-001', actorAnchors = `<a href="${javbusOrigin}/star/2mV8DnmRj">Actor A</a>`) =>
  `<div class="container"><h3>${code} Synthetic Title</h3><div class="movie">`
  + `<div class="photo-block"><a class="bigImage" href="${javbusOrigin}/pic/cover.jpg"><img src="${javbusOrigin}/pic/cover.jpg"></a></div>`
  + `<div class="info">`
  + `<p><span class="header">識別碼:</span> ${code}</p>`
  + `<p><span class="header">發行日期:</span> 2024-06-01</p>`
  + `<p><span class="header">類別:</span> <a href="${javbusOrigin}/genre/1">無碼</a></p>`
  + `</div>`
  + `<div class="star-box">${actorAnchors}</div>`
  + `</div></div>`;

/** 演员页（classify /star/<id> kind=actor；卡片走同一 #waterfall .item，页头走 .avatar-box .photo-info）。 */
export const javbusActorPage = (starId = '2mV8DnmRj', cards = javbusCard()) =>
  `<div class="container"><div class="avatar-box"><div class="photo-info"><span>Actor A</span></div></div></div>`
  + `<div id="waterfall">${cards}<div class="col-xs-6 col-sm-6 col-md-6 col-lg-4 col-xl-3 clear">`
  + `<a id="next" class="next" href="${javbusOrigin}/star/${starId}/2">next</a></div></div>`;
