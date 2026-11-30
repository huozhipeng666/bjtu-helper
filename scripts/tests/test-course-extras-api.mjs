#!/usr/bin/env node
/**
 * 单门课程扩展信息（成绩占比 / 资料链接）API 回归。
 *
 * 用法：node scripts/test-course-extras-api.mjs http://127.0.0.1:3990/api
 *
 * 为什么必须跑真接口，而不是只测前端表单：
 *   这两个字段是**用户手工填的**，而教务整表导入（/api/courses/import-replace）走的是
 *   DELETE + INSERT，课程 id 全变。如果导入时不按自然键把旧值捞回来，
 *   用户每次「重新导入课表」都会静默丢掉自己写的成绩占比与资料链接 ——
 *   不报错、不崩溃，数据就是没了，而且极难联想到是"重新导入"造成的。
 *   这条路径只有真跑一遍导入才覆盖得到。
 */
const base = process.argv[2] ?? 'http://localhost:3001/api'

let pass = 0
let fail = 0
let token = ''

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? ` -> ${detail}` : ''}`)
  }
}

const section = (t) => console.log(`\n▶ ${t}`)

async function req(method, path, body) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error ?? JSON.stringify(data)}`)
  return data
}

/** 一门结构完整、可直接提交的课程 */
const courseBody = (over = {}) => ({
  name: '数据结构',
  teacher: '王老师',
  location: '逸夫楼 305',
  dayOfWeek: 2,
  weekStart: 1,
  weekEnd: 16,
  weekType: 'all',
  weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  startPeriod: 3,
  endPeriod: 4,
  color: '#4f7cff',
  credits: 3,
  ...over
})

async function main() {
  /* 用游客账号即可（课程读写对游客开放），避免污染真实账号 */
  const guest = await req('POST', '/auth/guest', {})
  token = guest.token
  check('取得游客会话', !!token)

  section('创建课程时可写入扩展字段')
  const grading = '平时出勤 30% + 大作业 30% + 期末 40%'
  const created = await req('POST', '/courses', courseBody({ gradingPolicy: grading }))
  check('创建返回 200/201 且带 id', Number.isInteger(created.id))
  check('gradingPolicy 原样落库', created.gradingPolicy === grading, created.gradingPolicy)

  section('★ links 字段已下线：接口不得再返回、也不得再接受')
  {
    check('创建响应里没有 links', !('links' in created), JSON.stringify(Object.keys(created)))
    const withLinks = await req('POST', '/courses', courseBody({ name: '带links', gradingPolicy: 'x', links: 'should-be-ignored' }))
    check('即使传了 links 也不回显', !('links' in withLinks), JSON.stringify(Object.keys(withLinks)))
    const listed = await req('GET', '/courses')
    check('列表里也没有 links', listed.every((c) => !('links' in c)))
    await req('DELETE', `/courses/${withLinks.id}`)
  }

  section('列表接口也返回扩展字段（课表卡片要用）')
  const list = await req('GET', '/courses')
  const mine = list.find((c) => c.id === created.id)
  check('列表里能找到该课程', !!mine)
  check('列表中 gradingPolicy 正确', mine?.gradingPolicy === grading)

  section('PUT 可局部更新扩展字段')
  const renamed = await req('PUT', `/courses/${created.id}`, { gradingPolicy: '期末 100%' })
  check('只传 gradingPolicy → 已更新', renamed.gradingPolicy === '期末 100%', renamed.gradingPolicy)
  check('未传的课程名保持不变', renamed.name === '数据结构', renamed.name)

  /* 复原成稍后要验证"导入后仍在"的值 */
  await req('PUT', `/courses/${created.id}`, { gradingPolicy: grading })

  section('留空 → 存空串而非 null（前端据此判断是否展示）')
  const cleared = await req('PUT', `/courses/${created.id}`, { gradingPolicy: '' })
  check('gradingPolicy 清空为空串', cleared.gradingPolicy === '', JSON.stringify(cleared.gradingPolicy))
  await req('PUT', `/courses/${created.id}`, { gradingPolicy: grading })

  section('★ 整表导入（import-replace）不得丢掉手工填写的扩展字段')
  {
    // 与已存在课程完全相同的自然键：课名 + 星期 + 起止节次 + 精确周集合
    const before = await req('GET', '/courses')
    const target = before.find((c) => c.id === created.id)
    check('前置：导入前扩展字段确实有值', target?.gradingPolicy === grading)

    const result = await req('POST', '/courses/import-replace', {
      courses: [courseBody()]
    })
    check('导入成功', result.ok === true)
    check('导入后课程仍在', result.courses.length >= 1)

    const after = result.courses.find((c) => c.name === '数据结构')
    check('导入后能找到该课程', !!after)
    check('★ 导入后 gradingPolicy 被保留', after?.gradingPolicy === grading, after?.gradingPolicy)
    check('导入确实换掉了课程 id（证明是删后插而非原地改）', after?.id !== created.id, `${created.id} -> ${after?.id}`)
  }

  section('导入时字段缺失 → 落为空串而不是 undefined')
  {
    const result = await req('POST', '/courses/import-replace', {
      courses: [courseBody({ name: '全新课程', startPeriod: 7, endPeriod: 8, weeks: [1, 2, 3] })]
    })
    const fresh = result.courses.find((c) => c.name === '全新课程')
    check('新课程 gradingPolicy 为空串', fresh?.gradingPolicy === '', JSON.stringify(fresh?.gradingPolicy))
  }

  section('长度上限 500 字符（防超长文本撑爆卡片）')
  {
    const long = 'x'.repeat(800)
    const saved = await req('POST', '/courses', courseBody({ name: '超长测试', gradingPolicy: long }))
    check('gradingPolicy 被截断到 500', saved.gradingPolicy.length === 500, String(saved.gradingPolicy.length))
    await req('DELETE', `/courses/${saved.id}`)
  }

  section('导入的校验依然生效（回归保护）')
  {
    let status = 0
    try {
      await req('POST', '/courses/import-replace', { courses: [] })
    } catch (e) {
      status = Number(/-> (\d+):/.exec(e.message)?.[1] ?? 0)
    }
    check('空课程数组被拒（400）', status === 400, String(status))
  }

  console.log('\n──────── 结果 ────────')
  if (fail === 0) {
    console.log(`通过 ${pass} 项，失败 0 项`)
    console.log('全部通过 ✅')
    process.exit(0)
  }
  console.log(`通过 ${pass} 项，失败 ${fail} 项 ❌`)
  process.exit(1)
}

main().catch((e) => {
  console.error(`\n💥 脚本异常：${e.message}`)
  process.exit(1)
})
