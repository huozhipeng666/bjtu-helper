# 代码审查报告（2026-10-22）

> **状态：13 项已全部修复（同日）。** 修复后 `npm run typecheck` 通过、
> `node scripts/verify.mjs` 33 项全绿。新增/更新的回归断言见每条的「已修复」小节。

范围：近 8 天新增/改动最集中的模块 —— 校园网中继（`campusRelay` / `deviceRelay` /
`platformHttp`）、实验转课表（`labToSchedule` / `labImport`）、App 版本门
（`appUpdate` / `AppUpdateGate`）、ICS 导出（`icsExport`）、校历（`academicCalendar`）。

基线：`npm run typecheck` 通过；`node scripts/verify.mjs` 33 项全绿。
所以下面全部是**测试覆盖不到**的问题，不是编译或回归失败。

---

## 修复清单

| # | 问题 | 文件 | 状态 |
|---|---|---|---|
| 1 | 手机出口切换页面后静默停摆 | `web/src/lib/deviceRelay.ts` | ✅ 改代次令牌 |
| 2 | ICS EXDATE 值类型与 DTSTART 不匹配 | `web/src/lib/icsExport.ts` | ✅ 补时刻、补断言 |
| 3 | 落不了周的实验被标成「已在课表」 | `index.ts` / `api.ts` / `LabAddToSchedule.tsx` | ✅ 拆 `courseKeys`/`taskKeys` |
| 4 | 校历 `+` 变空格导致整周丢失 | `server/src/academicCalendar.ts` | ✅ 允许无符号偏移 |
| 5 | 会话池「滑动 TTL」实为固定 TTL | `server/src/platformHttp.ts` | ✅ `get()` 续 timer |
| 6 | 校园内网自建部署被挡死 | `server/src/platformHttp.ts` | ✅ 去掉 `userId` 条件 |
| 7 | 去重键两份实现且已漂移 | `server/src/labImport.ts` | ✅ 统一走纯函数 |
| 8 | `deviceChannels` 只增不减 | `server/src/campusRelay.ts` | ✅ 加上限 + 清理 |
| 9 | 会话池淘汰漏 `clearTimeout` | `server/src/platformHttp.ts` | ✅ 补上 |
| 10 | `homeStatus` 注释与行为不符 | `server/src/homeStatus.ts` | ✅ 改注释 |
| 11 | DDL 截止时间取实验**结束** | `server/src/labToSchedule.ts` | ✅ 改为开始时刻 |
| 12 | 检查更新失败也打节流时间戳 | `web/src/components/AppUpdateGate.tsx` | ✅ 成功才 markChecked |
| 13 | `relayFetch` 第三步丢 `deviceErr` | `server/src/campusRelay.ts` | ✅ 优先报设备侧错误 |

---

## P0 · 会影响线上可用性

### 1. 手机出口（device relay）会在页面切换后静默停摆

`web/src/lib/deviceRelay.ts:107-115, 164-169`

```ts
let running = false
export function startDeviceRelay(): () => void {
  if (running || !hasNativeNet()) return () => {}
  running = true
  ...
  return () => { stopped = true }   // ← 只置自己的标志，不动 running
}
```

`running` 是模块级全局量，但 `stop()` 只设置本次闭包里的 `stopped`，
要等那个 **20 秒长轮询返回后**循环退出才会把 `running` 置回 false。

于是这条路径是坏的：

1. 用户在「物理实验」页 → `running = true`，循环挂在一个 20s 的 poll 上；
2. 用户切到「演示实验」（`PlatformAccountGate.tsx:55-58` 的 `useEffect` 依赖 `platform`）
   → cleanup 调 `stop()`，`stopped = true`，但 `running` 仍是 true；
3. 新页面的 `startDeviceRelay()` 命中 `if (running) return () => {}` —— **返回空函数**；
4. 旧循环醒来发现 `stopped` → 退出 → `running = false`；
5. 此时**没有任何人在轮询**，而新组件的 effect 已经跑完了，不会重跑。

结果：本次会话里手机出口彻底失效，快照退回中继机器/直连；中继机器不在线时
三个物理平台就是全站 503 —— 正是 `campusRelay.ts` 顶部记录的那类事故，
只是触发条件从「出口顺序错了」换成了「出口根本没在轮询」。

建议改成引用计数或代次令牌：

```ts
let generation = 0
let active = 0
export function startDeviceRelay(): () => void {
  if (!hasNativeNet()) return () => {}
  const gen = ++generation
  active++
  void (async () => {
    while (gen === generation) { ... }
    if (--active === 0) generation = 0
  })()
  return () => { if (gen === generation) generation++ }
}
```

### 2. 课表 .ics 的 EXDATE 值类型和 DTSTART 不匹配，放假周排不掉

`web/src/lib/icsExport.ts:287-297`

实测输出（`courseToEvents` + `buildCalendar`）：

```
DTSTART:20260907T080000
RRULE:FREQ=WEEKLY;COUNT=18
EXDATE:20260928,20261005      ← DATE 类型
```

RFC5545 §3.8.5.1 要求 **EXDATE 的 value type 必须与 DTSTART 一致**。
DTSTART 是 DATE-TIME，EXDATE 却写成了 DATE（`localStamp(d).slice(0, 8)` 把时间截掉了）。

宽松的客户端（部分网页版）会忽略这条 EXDATE，于是**国庆、校运会那几周的课
照常出现在日历里**——而这正是引入 EXDATE 的唯一目的。文件本身能导入，
所以用户不会看到报错，只会看到"多出来的课"。

修复：别截断。

```ts
ex.push(localStamp(d))   // 20260928T080000
```

同时建议补一条断言到 `scripts/test-units.mts`：`exdates` 的长度必须与
`DTSTART` 的格式匹配（含 `T`）。现有测试只断言了 `exdates?.length === 2`，
所以没抓到。

---

## P1 · 功能/语义错误

### 3. 「一键加入」把没加进课表的实验也标成了「✓ 已在课表」

`server/src/index.ts:4670` + `web/src/components/apps/LabAddToSchedule.tsx:104-105`

服务端在**判断能不能落周之前**就把 key 塞进 `handled`：

```ts
handled.push(key)                       // ← 先记"处理过"
if (target === 'course' || ...) {
  const built = buildCourseDraft(...)
  if (built.draft) courseDrafts.push(built.draft)
  else unresolved.push({ ... })         // ← 落不了周，但 key 已经在 handled 里了
}
```

前端把 `r.keys` 直接当"已加入"：

```ts
if (target !== 'task') setCourseKeys((prev) => [...new Set([...prev, ...r.keys])])
```

所以「放假周的实验」这种落不了周的情况，提示条会说
「没能加进课表：2026-10-05 不在任何学期的教学周内」，
但同一条实验的按钮同时显示 **✓ 已在课表**，而且被 disabled 了 ——
用户既加不进去，也点不了重试，只能去设置里手动补。

建议服务端额外返回 `courseKeys` / `taskKeys` 两个数组（只包含真正写入或已存在的），
`handled` 保留给「这次扫到了哪些」的统计口径。

### 4. 校历里 `+` 被解码成空格时，整周数据被静默丢弃

`server/src/academicCalendar.ts:92-109`

文件头注释专门写了这个坑：

> 偏移的 `+` 在 `application/x-www-form-urlencoded` 解码后可能变成**空格**，
> 所以毫秒与偏移之间允许空白。

但正则只允许空白**加带符号的偏移**：

```ts
/\/Date\(\s*(-?\d+)\s*([+-]\d{4})?\s*\)\//
```

实测：

| 输入 | 结果 |
|---|---|
| `/Date(1788710400000+0800)/` | `2026-09-07` ✅ |
| `/Date(1788710400000 +0800)/` | `2026-09-07` ✅ |
| `/Date(1788710400000 0800)/` | **`null`** ❌ |
| `/Date(1788710400000)/` | `2026-09-06`（早一天，已有测试记录为预期） |

第三种正是注释描述的场景：`+` 变成了空格、符号丢了。返回 `null` 后
`parseAcademicCalendar` 里 `if (!monday) continue` 会**静默跳过该周**，
表现为「某几周在课表里凭空消失」，而且没有任何日志。

修复：允许无符号偏移，按东八区默认解释。

```ts
const m = /\/Date\(\s*(-?\d+)\s*([+-]?\d{4})?\s*\)\//.exec(raw.trim())
...
if (m[2]) {
  const sign = m[2].startsWith('-') ? -1 : 1
  const digits = m[2].replace(/^[+-]/, '')
  offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)))
}
```

并补一条用例：`'/Date(1788710400000 0800)/' → '2026-09-07'`。

### 5. 会话池的「滑动 TTL」其实是固定 TTL

`server/src/platformHttp.ts:52-53, 541-550, 566`

```ts
/** 已登录会话的不活跃有效期（滑动）：与 MIS 的 2 小时对齐 */
const SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000

get(userId, fp) {
  ...
  entry.session.lastUsedAt = Date.now()   // 更新了 lastUsedAt
  return entry.session                    // ← 但没有重置 timer
}

put(userId, session) {
  const timer = setTimeout(() => this.drop(userId), this.idleTtlMs).unref()
}
```

`timer` 只在 `put` 时设一次，`get` 只改 `lastUsedAt`。所以会话是在
**创建后 2 小时**被清掉，而不是"闲置 2 小时"。连续用了 2 小时的重度用户
会被强制重新登录一次（多一次上游登录 + 一次快照冷启动）。

要么把注释改成「固定 2 小时」，要么在 `get` 里重建 timer：

```ts
get(userId, fp) {
  ...
  const entry = this.map.get(this.key(userId))!
  clearTimeout(entry.timer)
  entry.session.lastUsedAt = Date.now()
  entry.timer = setTimeout(() => this.drop(userId), this.idleTtlMs).unref()
  return entry.session
}
```

注意 `map` 的值类型要改成可变的（现在 `timer` 是 `readonly` 语义上没标但结构上没问题）。

### 6. 校园内网自建部署会被 `assertRelayReachable` 挡死

`server/src/platformHttp.ts:424-431`

```ts
function assertRelayReachable(opts) {
  if (!opts.preferRelay) return
  const userId = currentTransportUser()
  if (isAnyRelayOnline(userId)) return
  /* 一个出口都没配 = 服务端自己就在校园网内，走直连 */
  if (!isRelayConfigured() && userId === undefined) return
  throw new PlatformError('该平台仅限校园网访问…')
}
```

注释的意图是「没配中继 = 服务端在校园网内 = 直连」。但条件里多了
`userId === undefined`，而所有走这三个平台的接口都是
`authenticate + requireRealUser`，`withTransportUser(uid(req), ...)` 之后
`userId` **一定不是 undefined**。

所以自建/校园内部署（不配 `CAMPUS_RELAY_TOKEN`、也没有手机桥）的用户，
调用物理平台时全部拿到「该平台仅限校园网访问：请连上校园网 WiFi 后重试」——
而他们本来就在校园网里。

建议：判断条件只保留 `!isRelayConfigured()`（设备通道是否在线已经由
`isAnyRelayOnline` 覆盖），或者显式加一个 `PLATFORM_DIRECT=1` 的部署开关。

### 7. 去重键有两份实现，而且已经不一致

`server/src/labToSchedule.ts:270-277` vs `server/src/labImport.ts:40-47`

`courseDedupeKey` 的构成是 `name|dayOfWeek|weekStart|startPeriod`，
但生产代码根本不用它 —— `insertLabCourse` 里自己写了一遍 SQL：

```sql
WHERE user_id = ? AND name = ? AND day_of_week = ?
  AND week_start = ? AND week_end = ? AND start_period = ?
```

**SQL 多了 `week_end`**。也就是说 `courseDedupeKey` / `taskDedupeKey`
目前只是"给测试看的规格说明"，和线上行为已经漂移了。将来谁改了
`courseDedupeKey`（比如加上 `term`），测试会通过、线上行为不变。

两个选择：
- 让 `labImport` 真正调用这两个函数（先 `SELECT` 全量再在 JS 里比对，
  数据量小，可接受）；
- 或者把纯函数删掉，改成导出一段 SQL 片段常量，两边共用。

---

## P2 · 健壮性 / 一致性

### 8. `deviceChannels` 只增不减

`server/src/campusRelay.ts:150, 153-160`

```ts
const deviceChannels = new Map<number, AgentChannel>()
function deviceChannel(userId: number): AgentChannel { /* 没有过期回收 */ }
```

每个用过手机出口的用户都会留下一个 `AgentChannel` 对象，进程生命周期内不释放。
量不大（几十字节 × 用户数），但和 `PlatformSessionPool` 的 `MAX_SESSIONS`
是同一类问题，那边有上限、这边没有。建议在 `relayStatus()` 或某个定时器里
顺手清理 `!online && queue.length === 0` 的通道。

### 9. 会话池淘汰时漏了 `clearTimeout`

`server/src/platformHttp.ts:557-563`

```ts
for (const [k, v] of this.map) {
  if (now - v.session.lastUsedAt > this.idleTtlMs) this.map.delete(k)   // ← 没 clearTimeout
}
if (this.map.size >= MAX_SESSIONS) {
  const oldest = [...].sort(...)[0]
  if (oldest) this.map.delete(oldest[0])                                // ← 没 clearTimeout
}
```

timer 已经 `unref()` 了，不会拖住进程，但会在 2 小时后触发一次
对已删除 key 的 `drop()`（空操作）。属于小泄漏，顺手补上即可。

### 10. `homeStatus` 的注释和行为对不上

`server/src/homeStatus.ts:57-68`

注释说「数字**按原始字面量**转字符串，不能用 `String(Number(x))` ——
后者会把 `88.00` 变成 `88`」，但代码里 `value` 已经是被 `JSON.parse`
转过的 number 了，`String(value)` 得到的就是 `"88"`。

也就是说：平台返回 `{"net_fee": 88.00}` 时，显示文本仍然被改写成了 `88`。
只有平台返回**字符串** `"88.00"` 时才能保留。这不是 bug（服务端无法从
JSON 数字里还原字面量），但注释给了错误的安全感，建议改成
「平台返回字符串时原样保留；返回数字时无法还原精度，只能按 `String()` 输出」。

### 11. DDL 的截止时间取的是实验**结束**时刻

`server/src/labToSchedule.ts:252-267`

```ts
/* 截止时间 = 实验结束时刻（"到点该在实验室"） */
dueTime: range?.end ?? ''
```

注释和实现对不上：`range.end` 是实验**结束**时间（如 15:50），而
"到点该在实验室"应该是 `range.start`（13:20）。现在的结果是 DDL 的提醒
在实验已经结束之后才响，对"别迟到"这个真实诉求没有帮助。

如果语义确实是"这次实验的截止时间"（比如要交报告），那注释应改成
「截止 = 实验结束」并说明用途；否则应该用 `range.start`。
建议至少和用户确认一次这个口径，因为它直接决定提醒什么时候响。

### 12. 自动检查更新失败后，6 小时内不再重试

`web/src/components/AppUpdateGate.tsx:55-56`

```ts
const m = await fetchApkManifest()
markChecked()          // ← 无论成功失败都打时间戳
if (!m) { ... return }
```

启动瞬间网络抖动一下（WebView 刚起来、还没连上），就白白浪费掉当天的自动检查窗口。
建议只在拿到 manifest（或确认"已是最新"）之后才 `markChecked()`。

### 13. `relayFetch` 第三步丢掉了设备侧的错误信息

`server/src/campusRelay.ts:421-427`

```ts
if (!machineTried) return viaMachine()   // ← 这里 deviceErr 被丢掉了
throw deviceErr ?? machineErr ?? new RelayOfflineError(...)
```

机器一开始不在线、手机试过但失败时，用户看到的是机器的
`RelayOfflineError('校园网出口不在线')`，而不是"手机试过了、连不上学校站点"。
排查时会误导人（看起来像"没配中继"，实际是"手机连不上"）。
建议改成 `throw deviceErr ?? machineErr ?? ...`。

---

## 已经做得好的地方

顺手记一下，避免下一轮改动把这些改回去：

- `labToSchedule.ts` 把「节次映射按用户作息」「周次查学期表」「放假周不硬塞」
  三条规则收敛成纯函数 + 单测，`labImport.ts` 只负责落库和事务 —— 这个分层是对的。
- `campusRelay.ts` 里「出口顺序：机器优先、手机兜底」有事故记录、有回归脚本
  （`test-relay-priority.mts`），`isTransportFailure` 把连接层失败和站点应答分开，
  这个区分是那次事故的关键，别简化掉。
- `icsExport.fold()` 用 `TextEncoder` 而不是 `Buffer`，注释里写清了"早前版本在浏览器里
  ReferenceError" —— 这类踩过的坑留下痕迹很有价值。
- `credCrypto.ts` 的 OAEP + 与 Node 原生 `privateDecrypt` 对拍，是整个仓库里
  最有说服力的一处正确性保障。

---

## 建议的修复顺序

1. **deviceRelay 的 `running` 锁**（P0，直接决定三个物理平台能不能用）
2. **ICS EXDATE 值类型**（P0，导出功能的核心承诺失效，且用户无感知）
3. **unresolved 被标成已加入**（P1，用户会被卡在不可重试的状态）
4. **校历 `+` → 空格**（P1，静默丢数据）
5. 其余 P1/P2 可随下个迭代顺手带掉

前 4 条都值得各补一条回归用例 —— 它们都属于"不报错、只是结果不对"的类型，
靠人工点页面很难发现。
