/**
 * WebDAV 恢复流程步骤条状态。
 * 1 选择备份 / 2 选择内容 / 3 执行恢复 / 4 完成。
 */
export function setRestoreStep(step: number): void {
  const bar = document.getElementById('webdavRestoreSteps');
  if (!bar) return;
  bar.querySelectorAll<HTMLElement>('.restore-step').forEach((el) => {
    const n = Number(el.dataset.step || '0');
    el.classList.toggle('active', n === step);
    el.classList.toggle('done', n < step);
  });
}
