/**
 * @file backupDiagEntry.ts
 * @description 资料备份诊断的调用入口：在扩展自己的页面控制台里敲一行，拿本机六张表的违规位点清单
 * @module dashboard
 *
 * **这是只读入口，可以直接用**：只开只读事务读六张表，不写、不发请求、不改数据。
 *
 * 用法（控制面板 dashboard 的开发者控制台）：
 *   1. `await window.__JAVDB_BACKUP_DIAG__()` —— 只读扫一遍本机六张表，返回逐段逐规则的计数清单；
 *   2. 要交给我们：`copy(JSON.stringify(await window.__JAVDB_BACKUP_DIAG__(), null, 2))`。
 *
 * 这个入口**只读**：用只读事务读六张表，一个字节都不写、不上传、不改任何数据；
 * 输出里**没有任何字段值**，只有段名、行序号、键名、规则名与计数（番号、标题、备注、
 * 页面地址、账号信息都不会出现在里面）。跟 structureProbeEntry / stripchatFollowsEntry 一样，
 * 只在扩展页面暴露，网页拿不到。
 */
/** 诊断结果类型（只在类型位引用，不产生运行时依赖）。 */
export type BackupDiagResult = import('../features/workMetadata/sourceLibraryDiagnose').BackupDiagResult;

/** 调一次只读诊断：整棵备份校验子树（约 15KB 源码）按需加载，不进 dashboard 入口闭包。 */
async function runBackupDiag(): Promise<BackupDiagResult> {
  const { diagnoseSourceLibraryBackup } = await import('../features/workMetadata/sourceLibraryDiagnose');
  return diagnoseSourceLibraryBackup();
}

declare global {
  interface Window {
    __JAVDB_BACKUP_DIAG__?: () => Promise<BackupDiagResult>;
  }
}

/** 挂到 window 上供控制台调用（幂等：重复调用不覆盖成多个包装）。 */
export function installBackupDiagConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_BACKUP_DIAG__) return;
  host.__JAVDB_BACKUP_DIAG__ = () => runBackupDiag();
}
