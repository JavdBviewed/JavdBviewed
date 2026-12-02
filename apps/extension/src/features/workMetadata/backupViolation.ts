/**
 * @file backupViolation.ts
 * @description 资料备份校验失败时的结构化原因与给人看的说法：只带「哪一段、第几行、哪个键、违反哪条」，
 *   绝不带任何字段值（番号、标题、备注、URL、令牌、账号信息都可能落在值里）。
 * @module features/workMetadata
 *
 * 为什么要有这个文件：校验器原先把所有失败压成同一句「资料备份不完整或格式无效，未导入任何资料」，
 * 用户看到它既不知道是哪张表、也不知道是哪一行，无法自助定位，也无法向我们描述现象。
 * 这里把「原因」变成数据（BackupViolation），对外再由 formatBackupViolation 翻译成人话。
 */

/** 备份里的段名（对应本机六张表；backup 表示备份本身的外壳）。 */
export type BackupSectionId =
  | 'backup'
  | 'movieStates'
  | 'sourceHeads'
  | 'sourceObservations'
  | 'sourceSubscriptions'
  | 'sourceWorks'
  | 'nativeWriteJournal';

/** 违反的规则种类；新增规则时必须同时给出给人看的说法，否则编译期就得改 RULE_TEXT。 */
export type BackupRuleId =
  | 'not-object'
  | 'missing'
  | 'unknown-field'
  | 'not-number'
  | 'number-too-small'
  | 'duplicate'
  | 'out-of-range'
  | 'empty-text'
  | 'too-long'
  | 'has-control-char'
  | 'invalid-url'
  | 'list-empty'
  | 'list-too-many'
  | 'list-not-unique'
  | 'list-item-invalid'
  | 'mismatch'
  | 'history-incomplete'
  | 'sv2-only-field'
  | 'row-unparsable';

/** 一条定位结果。row 为该段内 1 起的序号；主键含用户数据时一律只报序号。
 * field 是从行根出发的键名路径（如 ['mediaStateOverrides','inLibrary']），只有键名、没有值。 */
export interface BackupViolation {
  section: BackupSectionId;
  row: number;
  /** 出问题的键名路径（代码里的字段名，用于我们对照；对用户显示时逐个翻译成中文）。 */
  field?: readonly string[];
  rule: BackupRuleId;
  /** 与主键/另一字段对照时的第二个键名。 */
  other?: readonly string[];
}

/** 段名 → 用户看得懂的说法（表名是代码概念，不外露）。 */
export const SECTION_LABEL: Record<BackupSectionId, string> = {
  backup: '这份备份',
  movieStates: '影片状态',
  sourceHeads: '来源资料',
  sourceObservations: '来源资料变化记录',
  sourceSubscriptions: '演员订阅',
  sourceWorks: '新发现作品',
  nativeWriteJournal: '原站操作记录',
};

/** 键名 → 用户看得懂的说法；没收录的键名按原名显示（键名是字段名，不含用户数据）。 */
const FIELD_LABEL: Record<string, string> = {
  key: '记录标识',
  schemaVersion: '资料结构版本',
  ref: '影片身份',
  siteId: '站点',
  kind: '条目类型',
  externalId: '编号',
  status: '观看状态',
  statusChoice: '状态选择',
  listChoices: '清单选择',
  listIds: '所属清单',
  stateRevision: '状态版本',
  stateChoices: '发现状态选择',
  updatedAt: '更新时间',
  createdAt: '创建时间',
  bindingRevision: '关联版本',
  revision: '版本号',
  isFavorite: '收藏标记',
  favoritedAt: '收藏时间',
  title: '标题',
  legacyRecordId: '旧记录对应',
  sourceTarget: '指定作品',
  categories: '类别',
  inheritedAt: '继承时间',
  tags: '标签',
  userTags: '用户标签',
  userNotes: '用户备注',
  userRating: '评分',
  mediaStateOverrides: '媒体状态覆盖',
  inLibrary: '媒体库中',
  realWatched: '确已看完',
  sourceType: '播放来源',
  sourceId: '播放来源编号',
  positionMs: '播放位置',
  durationMs: '总时长',
  completed: '看完标记',
  actors: '演员',
  sourceUrl: '来源页面地址',
  localeHint: '页面语言',
  fields: '资料字段',
  field: '字段',
  observedAt: '采集时间',
  signature: '内容指纹',
  headKey: '所属来源资料',
  input: '当次采集内容',
  identity: '身份依据',
  scheme: '身份方案',
  code: '编号',
  facts: '身份事实',
  value: '内容',
  coverage: '完整程度',
  name: '名称',
  url: '地址',
  enabled: '启用标记',
  removedAt: '取消订阅时间',
  lastCheckedAt: '上次检查时间',
  scan: '检查进度',
  runId: '检查批次',
  visited: '已检查页面',
  pages: '已检查页数',
  nextUrl: '下一个页面地址',
  movie: '影片资料',
  sources: '来源订阅',
  discoveredAt: '发现时间',
  isRead: '已读标记',
  isHidden: '隐藏标记',
  subscriptionKey: '订阅标识',
  id: '记录编号',
  origin: '站点地址',
  target: '目标编号',
  intent: '操作类型',
  at: '操作时间',
  result: '操作结果',
  reason: '说明',
  format: '备份格式',
  version: '备份版本',
  exportedAt: '导出时间',
  movies: '影片条目',
};

/** 规则 → 完整人话句子；{section} {row} {field} {other} 由 format 填充。 */
const RULE_TEXT: Record<BackupRuleId, string> = {
  'not-object': '「{section}」第 {row} 行不是一条有效记录',
  missing: '「{section}」第 {row} 行缺少{field}',
  'unknown-field': '「{section}」第 {row} 行有个本机不认识的项{field}',
  'not-number': '「{section}」第 {row} 行的{field}不是有效数字',
  'number-too-small': '「{section}」第 {row} 行的{field}低于允许的最小值',
  duplicate: '「{section}」第 {row} 行与前面某一行的标识相同',
  'out-of-range': '「{section}」第 {row} 行的{field}不在允许的取值范围内',
  'empty-text': '「{section}」第 {row} 行的{field}是空的',
  'too-long': '「{section}」第 {row} 行的{field}内容过长，超出允许长度',
  'has-control-char': '「{section}」第 {row} 行的{field}含有无法保存的控制字符',
  'invalid-url': '「{section}」第 {row} 行的{field}不是可以保存的网页地址',
  'list-empty': '「{section}」第 {row} 行的{field}不能是空列表',
  'list-too-many': '「{section}」第 {row} 行的{field}条目过多，超出允许上限',
  'list-not-unique': '「{section}」第 {row} 行的{field}里有重复条目',
  'list-item-invalid': '「{section}」第 {row} 行的{field}里有不合规的条目',
  mismatch: '「{section}」第 {row} 行的{field}与{other}互相对不上',
  'history-incomplete': '「{section}」第 {row} 行还原不出完整的历次变化，缺页或顺序对不上',
  'sv2-only-field': '「{section}」第 {row} 行的{field}只有从旧库继承来的记录才允许带，这一行不是',
  'row-unparsable': '「{section}」第 {row} 行的内容没有通过检查',
};

/** 外壳级问题（整段缺失之类）的说法。 */
const SHELL_TEXT: Partial<Record<BackupRuleId, string>> = {
  missing: '这份备份缺少「{section}」这一段',
  'not-object': '这份备份不是一个有效的资料对象',
  'list-empty': '这份备份的「{section}」不是一份列表',
  'unknown-field': '这份备份顶层有个本机不认识的项{field}',
  'out-of-range': '这份备份的{field}不是本机支持的取值',
  'not-number': '这份备份的{field}不是有效数字',
};

/** 键名路径 → 带书名号的显示片段；未知键按原名显示（字段名不是用户数据）。 */
export function fieldLabel(field: readonly string[] | undefined): string {
  if (!field || field.length === 0) return '';
  return field.map(key => `「${FIELD_LABEL[key] ?? key}」`).join('里的');
}

/** 把一条定位结果翻译成人话（不含任何字段值）。 */
export function formatBackupViolation(violation: BackupViolation): string {
  const section = SECTION_LABEL[violation.section] ?? violation.section;
  if (violation.section === 'backup') {
    const shell = SHELL_TEXT[violation.rule];
    if (shell) return fill(shell, violation, section);
  }
  return fill(RULE_TEXT[violation.rule], violation, section);
}

function fill(template: string, violation: BackupViolation, section: string): string {
  return template
    .replace('{section}', section)
    .replace('{row}', String(violation.row))
    .replace('{field}', fieldLabel(violation.field) || '的内容')
    .replace('{other}', fieldLabel(violation.other) || '的对应项');
}

/** 校验失败异常：带结构化原因；message 已是人话，可直接进对外文案。 */
export class BackupShapeError extends Error {
  readonly violation: BackupViolation;

  constructor(violation: BackupViolation) {
    super(formatBackupViolation(violation));
    this.name = 'BackupShapeError';
    this.violation = violation;
  }
}

/** 是否本模块的结构化失败（跨模块边界安全，不用 instanceof 判断未知异常）。 */
export function isBackupShapeError(error: unknown): error is BackupShapeError {
  return error instanceof BackupShapeError;
}
