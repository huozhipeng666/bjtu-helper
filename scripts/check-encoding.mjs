/**
 * 编码体检：确认关键源文件没有 U+FFFD（替换字符）、没有 BOM、没有典型 GBK 乱码。
 *
 * 背景：本次改造中曾用 PowerShell 的 Get-Content/Set-Content 往返改中文，
 * 导致 UTF-8 被按 GBK 误解码，字节永久丢失。这个脚本用来防止同类问题复发。
 *
 * 运行：node scripts/check-encoding.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const files = [
  'server/src/mis.ts',
  'server/src/ssoSm2.ts',
  'server/src/ssoSm2.source.ts',
  'server/src/index.ts',
  'server/src/bksy.ts',
  'server/src/mailbox.ts',
  'server/src/ddlDraft.ts',
  'server/src/ddlImport.ts',
  'server/src/contentFilter.ts',
  'server/src/evaluations.ts',
  'server/src/evalWindow.ts',
  'server/src/courseIdentity.ts',
  'web/src/api.ts',
  'web/src/components/AuthForm.tsx',
  'web/src/components/apps/DdlImport.tsx',
  'web/src/components/apps/MisLoginForm.tsx',
  'web/src/components/CourseMisImport.tsx',
  'web/src/components/ExamMisImport.tsx',
  'web/src/lib/misSession.ts',
  'web/src/lib/evalHelpers.ts',
  'web/src/lib/releaseNotice.ts',
  'web/src/components/CourseDetailModal.tsx',
  'web/src/components/EvaluationModal.tsx',
  'web/src/components/TeacherReviewsModal.tsx',
  'web/src/components/EvalReviewCard.tsx',
  'web/src/components/AdminEvaluations.tsx',
  'web/src/components/ReleaseNoticeBar.tsx'
]

let bad = 0
for (const rel of files) {
  const abs = join(root, rel)
  let buf
  try {
    buf = readFileSync(abs)
  } catch {
    console.log(`SKIP  ${rel}（不存在）`)
    continue
  }
  const text = buf.toString('utf8')
  const fffd = (text.match(/\uFFFD/g) ?? []).length
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  // GBK-as-Latin1 乱码的典型产物：Latin-1 补充区字符紧邻汉字
  const suspect = (text.match(/[\u00c0-\u00ff][\u4e00-\u9fff]/g) ?? []).length
  const flag = fffd > 0 || bom || suspect > 0
  if (flag) bad++
  console.log(
    `${flag ? 'BAD ' : 'ok  '}${rel}  U+FFFD=${fffd} BOM=${bom} 可疑=${suspect} 行=${text.split('\n').length}`
  )
}

if (bad > 0) {
  console.error(`\n[FAIL] ${bad} 个文件的编码有问题`)
  process.exit(1)
}
console.log('\n[PASS] 全部干净')
