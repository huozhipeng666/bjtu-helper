/**
 * 安全策略纯函数回归：密码策略 + 图片类型嗅探（P2 修复）。
 *
 * 为什么必须常驻回归：
 *  - 密码策略分散在 3 个调用点（注册/后台建号/后台重置），任何一处漏接都会开出一个
 *    "弱口令后门"。这里锁住策略本身的语义，调用点由类型/代码审查保证。
 *  - 图片嗅探是**多层防御中的一层**。它的价值只有在其他层被改动时才显现，
 *    所以不能靠"现在没问题"来判断，必须用测试固定"伪装文件一定被拒"这个契约。
 */
import { checkPasswordStrength, PASSWORD_MIN, PASSWORD_MAX } from '../../server/src/passwordPolicy.js'
import { sniffImageType, checkImageConsistency } from '../../server/src/imageType.js'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.log(`  ❌ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

/* ---------------- 构造真实文件头 ---------------- */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('0000000d49484452', 'hex'), // IHDR 起始
  Buffer.alloc(20)
])
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)])
/** RIFF + 4 字节长度 + WEBP */
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'), Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'latin1'), Buffer.from('VP8 ', 'latin1'), Buffer.alloc(16)
])
const SVG_TEXT = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(20)])

console.log('\n【1】图片嗅探：识别真实类型')
{
  check('PNG 被识别', sniffImageType(PNG) === 'image/png', String(sniffImageType(PNG)))
  check('JPEG 被识别', sniffImageType(JPEG) === 'image/jpeg', String(sniffImageType(JPEG)))
  check('WebP 被识别', sniffImageType(WEBP) === 'image/webp', String(sniffImageType(WEBP)))
}

console.log('\n【2】图片嗅探：拒绝伪装与非图片')
{
  check('SVG 文本 → null（这是 M-1 的攻击载荷）', sniffImageType(SVG_TEXT) === null)
  check('GIF 不在白名单 → null', sniffImageType(GIF) === null)
  check('空 buffer → null', sniffImageType(Buffer.alloc(0)) === null)
  check('过短 buffer → null（防越界读取）', sniffImageType(Buffer.from([0x89, 0x50])) === null)
  /* 只有 RIFF 头、偏移 8 处不是 WEBP：不能误判为 webp */
  const fakeRiff = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('AVI ', 'latin1'), Buffer.alloc(8)])
  check('RIFF 但不是 WEBP → null', sniffImageType(fakeRiff) === null)
}

console.log('\n【3】声明与实际必须一致（防改名绕过）')
{
  check('PNG 声明 png → 通过', checkImageConsistency('image/png', PNG) === null)
  check('SVG 声明 png → 拒绝（核心断言）', checkImageConsistency('image/png', SVG_TEXT) !== null)
  check('GIF 声明 png → 拒绝', checkImageConsistency('image/png', GIF) !== null)
  check(
    'JPEG 声明 png → 拒绝（内容与声明不符）',
    checkImageConsistency('image/png', JPEG) !== null
  )
  check('WebP 声明 webp → 通过', checkImageConsistency('image/webp', WEBP) === null)
}

console.log('\n【4】密码策略：长度')
{
  check(`短于 ${PASSWORD_MIN} 位被拒`, checkPasswordStrength('Ab1!xyz') !== null)
  check(`${PASSWORD_MIN} 位且不弱 → 通过`, checkPasswordStrength('Ab3!kLm9') === null, String(checkPasswordStrength('Ab3!kLm9')))
  check('超长被拒', checkPasswordStrength('a'.repeat(PASSWORD_MAX + 1) + 'B3!') !== null)
  check('上限内通过', checkPasswordStrength('Ab3!' + 'x'.repeat(60)) === null)
  check('非字符串被拒', checkPasswordStrength(null as unknown as string) !== null)
}

console.log('\n【5】密码策略：弱口令黑名单（含校园高频）')
{
  for (const w of ['12345678', 'password', 'password123', 'qwertyui', 'admin123', 'bjtu1234', 'iloveyou']) {
    check(`拒绝常见弱口令 ${w}`, checkPasswordStrength(w) !== null)
  }
  /* 黑名单是**小写比对**，所以大小写变体必须都被拦。
     早先这里写成 `a !== null || b !== null`，`||` 让断言几乎恒真，等于没测。 */
  check('PASSWORD 大小写变体均被拦', checkPasswordStrength('PASSWORD') !== null && checkPasswordStrength('PassWord') !== null)
}

console.log('\n【6】密码策略：结构性弱密码')
{
  check('纯数字被拒（如生日/学号）', checkPasswordStrength('20231234') !== null)
  check('全同字符被拒', checkPasswordStrength('aaaaaaaa') !== null)
  check('递增序列被拒', checkPasswordStrength('123456789') !== null)
  check('递减序列被拒', checkPasswordStrength('987654321') !== null)
  check('字母递增序列被拒', checkPasswordStrength('abcdefghij') !== null)
  check('含控制字符被拒', checkPasswordStrength('Ab3!kLm9\u0000') !== null)
}

console.log('\n【7】密码策略：不得与账号相关（撞库字典第一条）')
{
  check('密码 == 账号 → 拒绝', checkPasswordStrength('2023123456', { username: '2023123456' }) !== null)
  check('密码包含账号 → 拒绝', checkPasswordStrength('abc2023123456xyz', { username: '2023123456' }) !== null)
  check('大小写不同的账号也拦', checkPasswordStrength('ABCdef2023', { username: 'abcdef2023' }) !== null)
  check('与账号无关的强密码 → 通过', checkPasswordStrength('Kp7#mQz2', { username: '2023123456' }) === null)
  /* "含账号"这条只在**传了账号**时才生效：不传时同一个串应当放行。
     之前这行写成 `!== null`（期待被拒）是断言写错了 —— 该串含字母、不属弱口令，
     本来就该通过。这里改成对照式断言，反而把"条件生效"这件事测得更准。 */
  const ambiguous = '2023123456wu'
  check('不传账号时不做"含账号"校验 → 放行', checkPasswordStrength(ambiguous) === null, String(checkPasswordStrength(ambiguous)))
  check('传了账号则同一串被拒', checkPasswordStrength(ambiguous, { username: '2023123456' }) !== null)
}

console.log('\n【8】密码策略：正常用户不应被过度拦截（可用性回归）')
{
  /* 这些是"普通人会设、且不算弱"的密码，误伤它们会引发大量注册失败 */
  const shouldPass = [
    'woaini1314',      // 常见但非榜单内 + 长度够
    'MyCat2024x',      // 姓名+年份+字母
    'hxq*850716',      // 缩写+生日
    'zxcvbnm123',      // 键盘序但非纯序列
    'Bjtustudy2026'    // 含学校缩写但整体够长
  ]
  for (const p of shouldPass) {
    const r = checkPasswordStrength(p)
    check(`放行正常密码 ${p}`, r === null, String(r))
  }
}

console.log(`\n──────── 汇总 ────────\n  通过 ${pass} / 失败 ${fail}`)
process.exit(fail === 0 ? 0 : 1)