#!/usr/bin/env bash
# 归属校验：给定一个候选 commit，检查它是否"属于这条版本线、且能被别人拿到"。
#
# 依据 .trellis/spec/shared/version-branch-lines.md §4（机器拦，而不是人记）：
#   1) 相对发布线的 diff 命中路径黑名单 ⇒ 红（大版本内容混进发布线）
#   2) rc/<版本>-rN 标签存在但与 commit 不一致 ⇒ 红
#   3) commit 从 origin/main 或某条 v<大版本> 线都不可达 ⇒ 红（只存在于本机）
#
# 人为执行：每次出件与每次合入版本线之前手动跑一次；任一红就不许出件/不许合并。
set -uo pipefail

COMMIT=""
TARGET_LINE=""
RC_TAG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --commit) COMMIT="$2"; shift 2 ;;
    --line) TARGET_LINE="$2"; shift 2 ;;
    --rc) RC_TAG="$2"; shift 2 ;;
    -h|--help)
      echo "用法: bash scripts/check-branch-lineage.sh --commit <sha> [--line v3.0] [--rc rc/v3.0.0-r1]"
      exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$COMMIT" ]] || { echo "缺少 --commit" >&2; exit 2; }
git rev-parse --verify "$COMMIT^{commit}" >/dev/null 2>&1 || { echo "[红] 找不到 commit: $COMMIT" >&2; exit 1; }
FULL=$(git rev-parse "$COMMIT^{commit}")

fail=0
note() { printf '%s\n' "$*"; }
red() { printf '[红] %s\n' "$*"; fail=1; }
ok() { printf '[绿] %s\n' "$*"; }

# —— 3) 可达性：必须能从 origin/main 或某条版本线走到 ——
reached=""
for ref in origin/main main $(git for-each-ref --format='%(refname:short)' 'refs/heads/v*' 'refs/remotes/origin/v*'); do
  if git merge-base --is-ancestor "$FULL" "$ref" 2>/dev/null; then reached="$ref"; break; fi
done
if [[ -n "$reached" ]]; then ok "可达：可从 $reached 走到 $FULL"; else red "不可达：$FULL 不在 origin/main，也不在任何版本线上（只存在于本机）"; fi

# —— 2) rc 标签绑定 ——
if [[ -n "$RC_TAG" ]]; then
  if git rev-parse --verify "refs/tags/$RC_TAG" >/dev/null 2>&1; then
    tagged=$(git rev-parse "$RC_TAG^{commit}")
    if [[ "$tagged" == "$FULL" ]]; then ok "标签：$RC_TAG 指向 $FULL"; else red "标签错位：$RC_TAG 指向 $tagged，不是 $FULL"; fi
  else
    red "标签不存在：$RC_TAG（出件必须打标签并绑提交）"
  fi
fi

# —— 1) 发布线黑名单 ——
if [[ -n "$TARGET_LINE" ]]; then
  case "$TARGET_LINE" in
    v2.1|v1.4)
      base=$(git merge-base "$FULL" "$TARGET_LINE" 2>/dev/null || true)
      if [[ -n "$base" ]]; then
        hits=$(git diff --name-only "$base" "$FULL" -- \
          'internal/sitedata' 'apps/extension/src/features/siteData' \
          'apps/extension/src/features/siteSupport' 'apps/extension/src/services/siteRegistry.ts' 2>/dev/null || true)
        if [[ -n "$hits" ]]; then red "目标线 $TARGET_LINE 是发布线，但 diff 命中大版本路径："; printf '     %s\n' $hits; else ok "目标线 $TARGET_LINE：diff 未命中大版本路径"; fi
      else
        note "[跳过] 无法计算 $TARGET_LINE 的 merge-base"
      fi
      ;;
    *) ok "目标线 $TARGET_LINE 是大版本线，路径黑名单不适用" ;;
  esac
else
  note "[跳过] 未指定 --line，只做了可达性与标签检查"
fi

if [[ $fail -ne 0 ]]; then echo "----- 结论：红，不许出件/不许合并 -----"; exit 1; fi
echo "----- 结论：绿 -----"
