/**
 * 老版本更新提示的判定逻辑：npx tsx scripts/test-app-update.mts
 *
 * 为什么单独测：这段逻辑错了不会报错，只会表现成两种"用户以为没问题"的状态 ——
 *   ① 版本比较写错 → **永远不提示**，老用户继续用 1.5（本次要修的问题原样复发）；
 *   ② 比较方向反了 → 已经是最新版的用户每次启动都被催更新（比不提示更烦人）。
 * 而 versionCode 与 versionName 两条口径并存（v1.7+ 有桥给 code，老壳只有 UA 里的名字），
 * 两条都必须钉住。
 */
import { compareVersions, isNewerThanShell, type ApkManifest, type ShellVersion } from '../../web/src/lib/appUpdate'

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

function manifest(versionName: string, versionCode: number): ApkManifest {
  return { versionName, versionCode, fileName: 'x.apk', url: '/download/x.apk' }
}

function shell(versionName: string, versionCode = 0): ShellVersion {
  return { inShell: true, versionName, versionCode, source: versionCode > 0 ? 'native' : 'ua' }
}

console.log('\n▶ 版本号比较（必须按数字，不能按字符串）')
check('1.10 > 1.9', compareVersions('1.10', '1.9') > 0, String(compareVersions('1.10', '1.9')))
check('1.9 < 1.10', compareVersions('1.9', '1.10') < 0)
check('1.6 = 1.6', compareVersions('1.6', '1.6') === 0)
check('1.7 > 1.6', compareVersions('1.7', '1.6') > 0)
check('空串按 0 处理："" < 1.0', compareVersions('', '1.0') < 0)

console.log('\n▶ 有 versionCode 时以 code 为准')
check('壳 code=7（1.6）、清单 code=8（1.7）→ 该提示', isNewerThanShell(manifest('1.7', 8), shell('1.6', 7)))
check('壳 code=8、清单 code=8 → 不提示（已是最新）', !isNewerThanShell(manifest('1.7', 8), shell('1.7', 8)))
check(
  '清单版本名被手改成更小的串，但 code 更大 → 仍按 code 提示',
  isNewerThanShell(manifest('1.6', 9), shell('1.7', 8))
)

console.log('\n▶ 没有 versionCode 时退回版本名（1.3~1.6 的老壳）')
check('壳 UA=1.5、清单 1.7 → 该提示', isNewerThanShell(manifest('1.7', 8), shell('1.5')))
check('壳 UA=1.6、清单 1.7 → 该提示', isNewerThanShell(manifest('1.7', 8), shell('1.6')))
check('壳 UA=1.7、清单 1.7 → 不提示', !isNewerThanShell(manifest('1.7', 8), shell('1.7')))
check('壳 UA=1.10、清单 1.9 → 不提示（数字比较，不是字符串比较）', !isNewerThanShell(manifest('1.9', 9), shell('1.10')))
check('壳版本未知（空串）→ 按最老处理，提示', isNewerThanShell(manifest('1.7', 8), shell('')))

console.log('\n▶ 非壳环境永远不提示（普通浏览器 / 微信内置浏览器）')
check(
  'inShell=false 时即使版本更旧也不提示',
  !isNewerThanShell(manifest('1.7', 8), { inShell: false, versionName: '1.0', versionCode: 0, source: 'none' })
)

console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
