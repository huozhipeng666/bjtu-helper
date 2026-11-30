/**
 * Conventional Commits 提交信息校验（commit-msg 钩子调用）。
 *
 * 合法格式：<type>(<optional-scope>): <subject>
 * 允许类型：feat | fix | docs | style | refactor | perf | test | build | ci | chore | revert
 * 同时放行 Git 自动生成的 Merge / Revert 提交标题。
 */
import { readFileSync } from 'node:fs'

const msgFile = process.argv[2]
if (!msgFile) {
  console.error('用法：node scripts/git/commit-msg-check.mjs <COMMIT_EDITMSG>')
  process.exit(1)
}

const raw = readFileSync(msgFile, 'utf8')
const firstLine =
  raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('#')) ?? ''

if (!firstLine) {
  console.error('✗ 提交信息不能为空')
  process.exit(1)
}

if (/^(Merge |Revert |fixup! |squash! )/.test(firstLine)) {
  process.exit(0)
}

const CONV_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?: .{2,}$/
if (!CONV_RE.test(firstLine)) {
  console.error(
    [
      `✗ 提交标题不符合 Conventional Commits 规范：${firstLine}`,
      '  要求格式：<type>(<scope>): <简明描述>',
      '  可用 type：feat / fix / docs / style / refactor / perf / test / build / ci / chore / revert',
      '  示例：feat(eval): 实现课程评价第二阶段接口与敏感词过滤'
    ].join('\n')
  )
  process.exit(1)
}
