/**
 * 限流器纯函数回归（不需要起服务）。
 *
 * 为什么必须有这个文件：`makeFanoutTracker` 初版用 `Set` 内联实现，**只增不减** ——
 * 等于给每个来源攒了一份永不过期的黑名单，NAT 出口会被永久封死。
 * 那是个不可见的生命周期 bug：本地点几次页面根本发现不了，只有跨过窗口才会暴露。
 * 所以这里用**注入时钟**把"过期"这条性质钉死在测试里。
 *
 * 断言全部围绕两件事：① 计数只在窗口内累计 ② 窗口一过必须彻底恢复。
 */
import { makeFanoutTracker, makeSlidingWindowLimiter } from '../../server/src/rateLimit.js'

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

const HOUR = 60 * 60 * 1000

console.log('\n【1】广度追踪器：基本语义')
{
  const t = makeFanoutTracker(3, HOUR)
  const t0 = 1_000_000_000_000
  check('第 1 个对象放行', t.hit('ip1', 'a', t0) === true)
  check('第 2 个对象放行', t.hit('ip1', 'b', t0) === true)
  check('第 3 个对象放行', t.hit('ip1', 'c', t0) === true)
  check('第 4 个不同对象 → 拦下', t.hit('ip1', 'd', t0) === false, `distinct=${t.distinct('ip1', t0)}`)
  check('distinct 反映窗口内去重后的对象数', t.distinct('ip1', t0) === 4, String(t.distinct('ip1', t0)))
}

console.log('\n【2】重复触达同一对象不涨计数（撞库才涨）')
{
  const t = makeFanoutTracker(3, HOUR)
  const t0 = 1_000_000_000_000
  for (let i = 0; i < 10; i++) t.hit('ip1', 'same', t0 + i)
  check('同一对象失败 10 次仍只算 1', t.distinct('ip1', t0 + 10) === 1, String(t.distinct('ip1', t0 + 10)))
  check('因此不会因为同一账号手滑而被广度闸门挡住', t.hit('ip1', 'same', t0 + 11) === true)
}

console.log('\n【3】★ 关键回归：计数必须随窗口自然过期（初版 Set 就在这里错）')
{
  const t = makeFanoutTracker(3, HOUR)
  const t0 = 1_000_000_000_000
  t.hit('ip1', 'a', t0)
  t.hit('ip1', 'b', t0)
  t.hit('ip1', 'c', t0)
  check('窗口内第 4 个被拦', t.hit('ip1', 'd', t0) === false)

  /* 窗口刚过：旧的 a/b/c 全部失效，计数应回到 0（而不是永远记住 a/b/c） */
  const t1 = t0 + HOUR + 1
  check('窗口过后 distinct 归零', t.distinct('ip1', t1) === 0, String(t.distinct('ip1', t1)))
  check('窗口过后可以重新放行 3 个新对象', t.hit('ip1', 'e', t1) === true)
  check('且可继续放行到第 3 个', t.hit('ip1', 'f', t1) === true && t.hit('ip1', 'g', t1) === true)
  check('第 4 个再次被拦（滚动窗口语义一致）', t.hit('ip1', 'h', t1) === false)
}

console.log('\n【4】部分过期：只有窗口内的对象参与计数')
{
  const t = makeFanoutTracker(3, HOUR)
  const t0 = 1_000_000_000_000
  t.hit('ip1', 'a', t0)
  t.hit('ip1', 'b', t0 + HOUR / 2)
  /* a 已过期，b 还在 */
  const t1 = t0 + HOUR + 1
  check('过期对象被剔除（distinct=1）', t.distinct('ip1', t1) === 1, String(t.distinct('ip1', t1)))
  check('空出两个名额后仍可放行', t.hit('ip1', 'c', t1) === true && t.hit('ip1', 'd', t1) === true)
}

console.log('\n【5】来源之间互不影响（NAT 里一个 IP 出问题不该牵连别的 IP）')
{
  const t = makeFanoutTracker(2, HOUR)
  const t0 = 1_000_000_000_000
  t.hit('natA', 'x', t0)
  t.hit('natA', 'y', t0)
  check('natA 已触顶', t.hit('natA', 'z', t0) === false)
  check('natB 完全不受影响', t.hit('natB', 'x', t0) === true && t.hit('natB', 'y', t0) === true)
}

console.log('\n【6】sweep 回收空来源，避免 Map 无限增长')
{
  const t = makeFanoutTracker(3, HOUR)
  const t0 = 1_000_000_000_000
  t.hit('ip1', 'a', t0)
  t.hit('ip2', 'b', t0)
  check('清扫前有 2 个来源', t.size === 2, String(t.size))
  check('窗口内 sweep 不应删掉活跃来源', t.sweep(t0 + 1000) === 0)
  check('来源仍在', t.size === 2, String(t.size))
  check('窗口过后 sweep 全部回收', t.sweep(t0 + HOUR + 1) === 2, String(t.sweep(t0 + HOUR + 1)))
  check('回收后 size 归零', t.size === 0, String(t.size))
}

console.log('\n【7】滑动窗口限流器（既有实现）语义未被破坏')
{
  const l = makeSlidingWindowLimiter(60_000, 2)
  const key = 'k'
  check('第 1 次在限内', l.hit(key) === true)
  check('第 2 次在限内', l.hit(key) === true)
  check('第 3 次超限', l.hit(key) === false)
  check('isBlocked 判定一致', l.isBlocked(key) === true)
  l.reset(key)
  check('reset 后恢复', l.hit(key) === true)
}

console.log(`\n──────── 汇总 ────────\n  通过 ${pass} / 失败 ${fail}`)
process.exit(fail === 0 ? 0 : 1)