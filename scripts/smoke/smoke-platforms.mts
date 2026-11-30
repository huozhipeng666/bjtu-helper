/**
 * 三个独立平台（物理在线 / 物理实验 / 演示实验）的连通性与登录冒烟脚本。
 *
 * 用途：排查「应用里三个物理功能全部 fetch failed」这类问题。
 * 直接调用服务端平台客户端（verify* / fetch*），把真实失败原因打出来。
 *
 * 用法：
 *   npx tsx scripts/smoke-platforms.mts
 *
 * 凭据从环境变量读，避免把密码写进仓库：
 *   PV_USER / PV_PASS   物理在线（phyvlab）
 *   PL_USER / PL_PASS   物理实验（59.64.5.228，原 wlsy）
 *   PD_USER / PD_PASS   演示实验（physpace）
 * 只测某一平台：npx tsx scripts/smoke-platforms.mts phyvlab
 */

import { fetchPhyVlabSnapshot, verifyPhyVlabAccount } from '../../server/src/platformPhyvlab.js'
import { fetchPhysicsLabSnapshot, verifyPhysicsLabAccount } from '../../server/src/platformPhysicslab.js'
import { fetchPhyDemoBookings, verifyPhyDemoAccount } from '../../server/src/platformPhydemo.js'
import { PlatformError } from '../../server/src/platformHttp.js'

const only = process.argv[2]

function describe(err: unknown): string {
  if (err instanceof PlatformError) return `[${err.code}] ${err.message}`
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause
    return `${err.name}: ${err.message}${cause ? ` | cause=${cause.code ?? ''} ${cause.message ?? ''}` : ''}`
  }
  return String(err)
}

async function probe(
  label: string,
  cred: { username: string; password: string } | null,
  verify: (c: { username: string; password: string }) => Promise<void>,
  fetchAll: (userId: number, c: { username: string; password: string }) => Promise<unknown>
): Promise<void> {
  console.log(`\n=== ${label} ===`)
  if (!cred) {
    console.log('跳过：未提供凭据')
    return
  }
  console.log(`账号 ${cred.username}`)
  const t0 = Date.now()
  try {
    await verify(cred)
    console.log(`登录探测 OK (${Date.now() - t0}ms)`)
  } catch (err) {
    console.log(`登录探测 FAIL (${Date.now() - t0}ms) -> ${describe(err)}`)
    return
  }
  const t1 = Date.now()
  try {
    const data = await fetchAll(1, cred)
    console.log(`数据拉取 OK (${Date.now() - t1}ms)：${JSON.stringify(data).slice(0, 600)}`)
  } catch (err) {
    console.log(`数据拉取 FAIL (${Date.now() - t1}ms) -> ${describe(err)}`)
  }
}

const pv = process.env.PV_USER ? { username: process.env.PV_USER, password: process.env.PV_PASS ?? '' } : null
const pl = process.env.PL_USER ? { username: process.env.PL_USER, password: process.env.PL_PASS ?? '' } : null
const pd = process.env.PD_USER ? { username: process.env.PD_USER, password: process.env.PD_PASS ?? '' } : null

if (!only || only === 'phyvlab') await probe('物理在线 phyvlab', pv, verifyPhyVlabAccount, fetchPhyVlabSnapshot)
if (!only || only === 'physicslab') await probe('物理实验 59.64.5.228', pl, verifyPhysicsLabAccount, fetchPhysicsLabSnapshot)
if (!only || only === 'phydemo') await probe('演示实验 physpace', pd, verifyPhyDemoAccount, fetchPhyDemoBookings)

process.exit(0)
