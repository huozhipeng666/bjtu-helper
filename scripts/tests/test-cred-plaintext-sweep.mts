/**
 * 存量明文凭据的启动清扫（回归）。
 *
 * 背景（线上实测发现）：`readAccount()` 的惰性迁移只在「用户真的去同步那个平台」时
 * 才触发。线上库里 10 条独立平台凭据有 **4 条到现在仍是明文**，都是 10-21/10-22
 * 那批老数据 —— 用户只是没再点过那个平台。备份里带着这 4 个密码，
 * 而"加密落盘"这条承诺在这个缺口下是不成立的。
 *
 * 修法是启动时扫一遍全表，把非空且无 `enc:v1:` 前缀的行加密回写。
 * 这里用假 db + 假加密函数钉住三条性质：
 *   ① 只动明文行，已经加密的行一个字节都不碰（否则每次启动都重写全表，
 *      还会因为 iv 每次不同而把密文全部翻新 —— 白白放大磁盘写与 WAL）；
 *   ② 空串（=「沿用原密码」的占位）必须原样保留，加密成密文会让
 *      `CASE WHEN excluded.password = ''` 的判断失效，用户下次换用户名时
 *      旧密码会被抹掉；
 *   ③ 单行加密失败不许让启动失败，但要如实计入 failed，让日志能报出来。
 *
 * 用法：npx tsx scripts/test-cred-plaintext-sweep.mts
 */
import { sweepPlaintextCredentials } from '../../server/src/credMigration.js'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

const ENC = (plain: string) => `enc:v1:<iv>:<tag>:${Buffer.from(plain).toString('base64')}`

/** 最小假 db：只实现 sweepPlaintextCredentials 会用到的那几个方法 */
function fakeDb(rows: Array<{ id: number; user_id: number; platform: string; password: string }>) {
  const updates: Array<{ id: number; password: string }> = []
  return {
    updates,
    prepare(sql: string) {
      if (/^\s*SELECT/i.test(sql)) {
        return {
          all: () => rows.map((r) => ({ ...r })),
          get: () => rows[0] && { ...rows[0] }
        }
      }
      return {
        run: (password: string, id: number) => {
          updates.push({ id, password })
          const row = rows.find((r) => r.id === id)
          if (row) row.password = password
          return { changes: 1 }
        }
      }
    }
  }
}

console.log('\n存量明文凭据清扫\n')

console.log('【1】只动明文行')
{
  const db = fakeDb([
    { id: 1, user_id: 100, platform: 'citel', password: 'enc:v1:aaa:bbb:Y2l0ZWw=' },
    { id: 2, user_id: 101, platform: 'phydemo', password: 'Lpg@1234' },
    { id: 3, user_id: 102, platform: 'physicslab', password: '' },
    { id: 4, user_id: 103, platform: 'phyvlab', password: '25521647' }
  ])
  const r = sweepPlaintextCredentials(db as never, ENC)
  check('扫描了 4 行', r.scanned === 4, JSON.stringify(r))
  check('迁移了 2 行明文', r.migrated === 2, JSON.stringify(r))
  check('失败 0 行', r.failed === 0, JSON.stringify(r))
  check('只写了那 2 行', db.updates.length === 2, JSON.stringify(db.updates.map((u) => u.id)))
  check('写的是密文（带 enc:v1: 前缀）', db.updates.every((u) => u.password.startsWith('enc:v1:')))
  check('已加密行 id=1 没被重写', !db.updates.some((u) => u.id === 1))
  check('空串行 id=3 没被重写', !db.updates.some((u) => u.id === 3))
}

console.log('\n【2】空串必须原样保留（"沿用原密码"的哨兵）')
{
  const db = fakeDb([{ id: 9, user_id: 100, platform: 'citel', password: '' }])
  const r = sweepPlaintextCredentials(db as never, ENC)
  check('空串不计入 migrated', r.migrated === 0, JSON.stringify(r))
  check('空串没有被写库', db.updates.length === 0)
  check('空串也没有被计入 failed', r.failed === 0, JSON.stringify(r))
}

console.log('\n【3】全部已加密时不做任何写操作')
{
  const db = fakeDb([
    { id: 1, user_id: 100, platform: 'citel', password: 'enc:v1:a:b:c' },
    { id: 2, user_id: 101, platform: 'phydemo', password: 'enc:v1:d:e:f' }
  ])
  const r = sweepPlaintextCredentials(db as never, ENC)
  check('scanned=2 migrated=0', r.scanned === 2 && r.migrated === 0, JSON.stringify(r))
  check('零次 UPDATE', db.updates.length === 0)
}

console.log('\n【4】单行加密失败不影响其它行，且如实计入 failed')
{
  const db = fakeDb([
    { id: 1, user_id: 100, platform: 'citel', password: 'BOOM' },
    { id: 2, user_id: 101, platform: 'phydemo', password: 'fine' }
  ])
  const enc = (p: string) => {
    if (p === 'BOOM') throw new Error('密钥不可用')
    return ENC(p)
  }
  const r = sweepPlaintextCredentials(db as never, enc)
  check('没有抛错（启动不被拖垮）', true)
  check('migrated=1 failed=1', r.migrated === 1 && r.failed === 1, JSON.stringify(r))
  check('失败行保持明文（宁可留着报警，也不要静默丢密码）',
    db.updates.length === 1 && db.updates[0].id === 2, JSON.stringify(db.updates))
}

console.log('\n【5】加密函数返回空串时不许把密码抹成空')
{
  const db = fakeDb([{ id: 1, user_id: 100, platform: 'citel', password: 'secret' }])
  const r = sweepPlaintextCredentials(db as never, () => '')
  check('返回空串计入 failed', r.failed === 1 && r.migrated === 0, JSON.stringify(r))
  check('原密码没有被覆盖成空串', db.updates.length === 0)
}

console.log('\n【6】查询失败时不抛（表不存在/字段缺失的库也要能启动）')
{
  const db = {
    prepare() {
      throw new Error('no such table: independent_accounts')
    }
  }
  const r = sweepPlaintextCredentials(db as never, ENC)
  check('返回零值而不是抛错', r.scanned === 0 && r.migrated === 0 && r.failed === 0, JSON.stringify(r))
}

console.log('\n──────── 汇总 ────────')
console.log(`  通过 ${pass} / 失败 ${fail}`)
process.exit(fail === 0 ? 0 : 1)
