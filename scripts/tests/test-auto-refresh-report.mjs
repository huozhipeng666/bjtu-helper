/**
 * 自动更新报告回归测试
 *
 * 覆盖两个本轮最关键的产品规则：
 *   1. 第一次同步（没有旧快照）不报"全部新增"；数据真的发生变化才生成报告；
 *   2. 报告可读一次，打标后不再出现 —— 对应"进入应用提示一次，没有更新不提示"。
 *
 * 用法：npm run test:auto-refresh-report
 * 脚本会先把 server/src 编译到 .tmp/ar-report-src，再在隔离 DATA_DIR 上跑真实 db 模块。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-autorefresh-report-'))
process.env.DATA_DIR = dataDir

const srcDir = resolve(process.env.REPORT_TEST_SRC || '.tmp/ar-report-src')
const mod = (name) => import(pathToFileURL(join(srcDir, name)).href)

const { db } = await mod('db.js')
const {
  appendAutoRefreshReport,
  getUnreadAutoRefreshReport,
  markAutoRefreshReportRead,
  recordPlatformChanges
} = await mod('autoRefreshReport.js')
const { decide, release, isRunCurrent } = await mod('autoRefresh.js')

const inserted = db
  .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
  .run(`report_test_${Date.now()}`, 'test-only')
const userId = Number(inserted.lastInsertRowid)

const base = {
  courses: [{ id: 1, name: '程序设计' }],
  tasks: [{
    id: 11,
    courseId: 1,
    courseName: '程序设计',
    title: '第一次作业',
    url: '',
    programming: false,
    openTime: null,
    dueTime: 1790000000,
    discountTime: null,
    discount: null,
    allowLate: null,
    status: null,
    submitted: false,
    grade: null
  }]
}

// 首轮：没有旧快照 → detectDataChanges 返回空，不能造出报告
const firstChanges = recordPlatformChanges(userId, 'citel', base)
assert.deepEqual(firstChanges, [], '首次同步不应报全部新增')
assert.equal(appendAutoRefreshReport(userId, [{ source: 'citel', changes: firstChanges }]), null,
  '没有真实变化时不该生成报告')
assert.equal(getUnreadAutoRefreshReport(userId), null, '没有真实变化时不该提示')
console.log('  PASS  首次同步无旧快照：不误报、不提示')

// 第二轮：截止时间与提交状态变了 → 生成一条汇总报告
const changed = {
  ...base,
  tasks: [{
    ...base.tasks[0],
    dueTime: 1790086400,
    submitted: true,
    grade: '95'
  }]
}
const changes = recordPlatformChanges(userId, 'citel', changed)
assert.ok(changes.length > 0, '有实际字段变化时必须检测到')
const report = appendAutoRefreshReport(userId, [{ source: 'citel', changes }])
assert.ok(report, '有变化时必须生成报告')
assert.ok(report.payload.total > 0)
assert.ok(report.payload.summary.includes('CITEL'), '摘要应说明来源：' + report.payload.summary)
console.log('  PASS  数据真实变化：生成一条含来源与明细的报告')

// 第三轮：无变化 → 不追加新报告，也不清掉上一轮未读
const noChanges = recordPlatformChanges(userId, 'citel', changed)
assert.deepEqual(noChanges, [])
assert.equal(appendAutoRefreshReport(userId, [{ source: 'citel', changes: noChanges }]), null)
const unread = getUnreadAutoRefreshReport(userId)
assert.equal(unread?.id, report.id, '无变化不应改写未读报告')
console.log('  PASS  重复同步无变化：不新增提示、不覆盖未读报告')

// 读一次 → 打标 → 不再出现
markAutoRefreshReportRead(userId, report.id)
assert.equal(getUnreadAutoRefreshReport(userId), null, '打标后不应重复提示')
console.log('  PASS  报告只展示一次：打标后不再出现')

// 第四轮回归：同一身份跨轮明细更新必须覆盖旧记录，不重复计数
const mod1 = {
  ...changed,
  tasks: [{ ...changed.tasks[0], grade: '96' }]
}
const c1 = recordPlatformChanges(userId, 'citel', mod1)
const r1 = appendAutoRefreshReport(userId, [{ source: 'citel', changes: c1 }])
assert.equal(r1?.payload.total, 1)

const mod2 = {
  ...changed,
  tasks: [{ ...changed.tasks[0], grade: '99' }]
}
const c2 = recordPlatformChanges(userId, 'citel', mod2)
const r2 = appendAutoRefreshReport(userId, [{ source: 'citel', changes: c2 }])
assert.equal(r2?.id, r1?.id, '未读状态下应合并进同一条报告')
assert.equal(r2?.payload.total, 1, '同一身份再次变更应覆盖旧明细，不应重复累加')
assert.equal(r2?.payload.items[0].detail['成绩'], '99', '明细必须保留最后一轮的最新成绩')
markAutoRefreshReportRead(userId, r2.id)
console.log('  PASS  跨轮同一身份覆盖去重：total=1 且保留最新明细')

// 第五轮回归：同名不同 key（不同课程的"实验报告"）不能误合并；超过 40 条时保留最新变更
const manyBase = {
  courses: [{ id: 1, name: '课程A' }, { id: 2, name: '课程B' }],
  tasks: Array.from({ length: 45 }, (_, idx) => ({
    id: 100 + idx,
    courseId: idx % 2 === 0 ? 1 : 2,
    courseName: idx % 2 === 0 ? '课程A' : '课程B',
    title: idx < 2 ? '实验报告' : `作业#${idx + 1}`,
    url: '',
    programming: false,
    openTime: null,
    dueTime: 1790000000,
    discountTime: null,
    discount: null,
    allowLate: null,
    status: null,
    submitted: false,
    grade: null
  }))
}
recordPlatformChanges(userId, 'citel', manyBase) // 建基线
const manyUpdated = {
  ...manyBase,
  tasks: manyBase.tasks.map((t, idx) => ({ ...t, grade: String(60 + idx) }))
}
const manyChanges = recordPlatformChanges(userId, 'citel', manyUpdated)
const rMany = appendAutoRefreshReport(userId, [{ source: 'citel', changes: manyChanges }])
assert.equal(rMany?.payload.total, 45, '同名不同 key 不应误去重，且 total 应反映真实总变动数 45')
assert.equal(rMany?.payload.items.length, 40, '展示明细应上限截断为 40 条')
assert.ok(rMany?.payload.items.some((x) => x.label === '作业#45'), '截断时应保留最新的第 45 条而非最旧的 40 条')
assert.ok(!rMany?.payload.items.some((x) => x.key === 'task:100'), '最旧的第 1 条应被截断出去')
markAutoRefreshReportRead(userId, rMany.id)
console.log('  PASS  同名不同 key 不误合并 + 超限截断保留最新 40 条')

// 第六轮回归：runToken 防超时旧轮次误释放新轮次占位锁
const d1 = decide(userId, 'citel', true)
assert.equal(d1.action, 'run')
assert.ok(release(userId, 'citel', d1.token))
const d2 = decide(userId, 'citel', true)
assert.equal(d2.action, 'run')
assert.equal(release(userId, 'citel', d1.token), false, '旧令牌绝不能释放新轮次的占位锁')
assert.equal(isRunCurrent(userId, 'citel', d2.token), true, '新轮次占位必须依然有效')
assert.ok(release(userId, 'citel', d2.token))
console.log('  PASS  runToken 并发隔离：旧轮次无法误释放新轮次占位')

db.close()
try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
console.log('\n--- 自动更新报告回归全部通过 ---\n')
