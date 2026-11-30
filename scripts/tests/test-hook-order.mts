/**
 * React Hooks 调用顺序静态检查：npx tsx scripts/test-hook-order.mts
 *
 * 为什么需要它：
 *   「hook 写在提前 return 之后」是一类**类型系统完全看不见**的致命错误 ——
 *   tsc 不会报错，编译也能过，而是在组件第二次渲染时由 React 抛出
 *   "Rendered more hooks than during the previous render"，然后**卸载整棵组件树**。
 *   用户看到的是：首屏"加载中"闪一下，接着整个页面变成一片深色空白（body 背景还在，
 *   #root 已经空了）。这个现象和"Service Worker 缓存坏了""JS 没加载"长得一模一样，
 *   极易误诊 —— 本项目就真的为它排查错过一次方向（先怀疑了 Service Worker）。
 *
 * 本脚本先做**自检**（用内联样例确认"能抓到已知 bug"），再扫真实源码。
 * 自检不能省：一个抓不到目标 bug 的检查器等于没有检查器。
 *
 * 覆盖两类违规：
 *   ① 函数体里出现在**顶层 return 之后**的 hook 调用（本次事故的形态）；
 *   ② 出现在**顶层 if 分支里**的 hook 调用（条件式 hook，同样破坏 hook 顺序）。
 * 只统计不跨越函数边界的调用：嵌套箭头函数里的 `useXxx()` 属于另一个函数体
 * （它若本身是组件，会被单独分析），在这里不算违规，避免误报。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

const ROOT = resolve(process.cwd())
const SRC = join(ROOT, 'web', 'src')

interface Violation {
  line: number
  col: number
  fnName: string
  why: string
}

/* ------------------------------------------------------------------ *
 * 分析核心（对源码文本 → 违规列表）
 * ------------------------------------------------------------------ */

/** useXxx / useXxxYyy —— 只认大写开头的自定义 hook 命名约定 */
function isHookName(name: string): boolean {
  return /^use[A-Z0-9]/.test(name)
}

function isHookCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false
  const callee = node.expression
  if (ts.isIdentifier(callee)) return isHookName(callee.text)
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) {
    return isHookName(callee.name.text) // React.useState 形式
  }
  return false
}

/** 收集 node 内所有 hook 调用，但**不跨越函数边界**（避免把回调里的调用算成违规） */
function collectHookCalls(node: ts.Node, out: ts.CallExpression[] = []): ts.CallExpression[] {
  const visit = (n: ts.Node) => {
    if (isHookCall(n)) out.push(n as ts.CallExpression)
    if (
      ts.isArrowFunction(n) ||
      ts.isFunctionExpression(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isGetAccessorDeclaration(n) ||
      ts.isSetAccessorDeclaration(n)
    ) {
      return // 换作用域，停止深入
    }
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(node, visit)
  return out
}

/** 只有「函数体是块」且「名字像组件或 hook」的函数才检查 */
function isCheckable(fn: ts.FunctionLikeDeclaration, name: string | undefined): boolean {
  if (!fn.body || !ts.isBlock(fn.body)) return false
  if (!name) return false
  return /^[A-Z]/.test(name) || isHookName(name)
}

/**
 * 该语句是否包含「提前退出」（return / throw），且不跨越函数边界。
 *
 * ⚠️ 这是本检查器的关键点，第一版就是在这里错的：
 *   真实的提前 return 几乎总是包在 if 里 —— `if (!booted) { return <加载中/> }`，
 *   而不是裸的顶层 `return`。只跟踪裸 return 的话，检查器会漏掉 100% 的真实案例，
 *   却因为自检样例也写成了裸 return 而"看起来通过"。
 *   （现在自检样例刻意写成 if 包裹形态，就是为了钉住这一点。）
 */
function containsEarlyExit(node: ts.Node): boolean {
  let found = false
  const visit = (n: ts.Node) => {
    if (found) return
    if (ts.isReturnStatement(n) || ts.isThrowStatement(n)) {
      found = true
      return
    }
    if (
      ts.isArrowFunction(n) ||
      ts.isFunctionExpression(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isMethodDeclaration(n)
    ) {
      return // 换作用域，不算作本层的提前退出
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

export function analyzeSource(fileName: string, text: string): Violation[] {
  const out: Violation[] = []
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)

  const add = (node: ts.Node, fnName: string, why: string) => {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    out.push({ line: line + 1, col: character + 1, fnName, why })
  }

  const checkBody = (fn: ts.FunctionLikeDeclaration, name: string) => {
    const body = fn.body as ts.Block
    /**
     * 前面是否已经存在"可能提前退出"的路径。
     * 一旦为真，后续任何 hook 都可能与其它渲染路径的 hook 数量不一致。
     */
    let mayHaveExited = false

    for (const stmt of body.statements) {
      if (ts.isReturnStatement(stmt)) {
        for (const call of collectHookCalls(stmt)) {
          add(call, name, 'return 表达式里调用了 hook')
        }
        mayHaveExited = true
        continue
      }

      if (ts.isIfStatement(stmt)) {
        // hook 直接写在条件分支里：无论是否提前返回都是违规
        for (const call of collectHookCalls(stmt)) {
          add(call, name, 'hook 被写在条件分支里（应无条件调用）')
        }
        if (containsEarlyExit(stmt)) mayHaveExited = true
        continue
      }

      const calls = collectHookCalls(stmt)
      if (calls.length > 0 && mayHaveExited) {
        for (const call of calls) {
          add(call, name, 'hook 出现在提前 return 之后（hook 数量会变化 → React 卸载整棵树 → 黑屏）')
        }
      }
      // 其它形态的提前退出（switch/循环/try 里的 return、throw 等）同样会让后续 hook 处于风险中
      if (containsEarlyExit(stmt)) mayHaveExited = true
    }
  }

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && isCheckable(node, node.name.text)) {
      checkBody(node, node.name.text)
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const init = node.initializer
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && isCheckable(init, node.name.text)) {
        checkBody(init, node.name.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/* ------------------------------------------------------------------ *
 * 1. 自检：必须能抓到已知 bug，且不误报合法写法
 * ------------------------------------------------------------------ */

let selfTestFailed = false

function expectDetect(label: string, code: string, wantFound: boolean) {
  const found = analyzeSource('fixture.tsx', code)
  const ok = wantFound ? found.length > 0 : found.length === 0
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `  → 期望${wantFound ? '检出' : '无违规'}，实际 ${found.length} 处`}`)
  if (!ok) selfTestFailed = true
}

console.log('▶ 检查器自检（先证明它抓得到目标 bug）')

expectDetect(
  '★ 复现本次事故：hook 写在提前 return 之后 → 必须检出',
  `
  function App() {
    const [user, setUser] = useState(null)
    if (!user) { return null }
    const isOnline = useOnlineStatus()
    return <div>{String(isOnline)}</div>
  }
  `,
  true
)

expectDetect(
  'hook 写在 if 分支里 → 必须检出',
  `
  function App() {
    if (cond) { useEffect(() => {}, []) }
    return null
  }
  `,
  true
)

expectDetect(
  '正确写法：hook 全部在提前 return 之前 → 不得误报',
  `
  function App() {
    const isOnline = useOnlineStatus()
    const [user] = useState(null)
    if (!user) { return null }
    return <div>{String(isOnline)}</div>
  }
  `,
  false
)

expectDetect(
  '回调里出现 useXxx（属于另一个函数体）→ 不得误报',
  `
  function App() {
    const [user] = useState(null)
    if (!user) { return null }
    return <button onClick={() => { useSomething() }}>x</button>
  }
  `,
  false
)

expectDetect(
  '提前 return 之后只有普通代码（无 hook）→ 不得误报',
  `
  function App() {
    const [user] = useState(null)
    if (!user) { return null }
    const label = user.name.toUpperCase()
    return <div>{label}</div>
  }
  `,
  false
)

expectDetect(
  '自定义 hook 函数（useThing）同样受检 → 必须检出',
  `
  export function useThing(flag: boolean) {
    if (!flag) { return null }
    const v = useMemo(() => 1, [])
    return v
  }
  `,
  true
)

if (selfTestFailed) {
  console.log('\n✗ 自检未通过：检查器本身有问题，先修它，不要相信下面的扫描结果。')
  process.exit(1)
}
console.log('  自检通过\n')

/* ------------------------------------------------------------------ *
 * 2. 扫描真实源码
 * ------------------------------------------------------------------ */

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(p)) out.push(p)
  }
  return out
}

console.log(`▶ 扫描 ${relative(ROOT, SRC).replace(/\\/g, '/')}`)

let filesScanned = 0
let violations = 0

for (const file of walk(SRC)) {
  const text = readFileSync(file, 'utf8')
  if (!/\buse[A-Z0-9]/.test(text)) continue // 没有 hook 痕迹，不必建 AST
  filesScanned++

  for (const v of analyzeSource(file, text)) {
    violations++
    const rel = relative(ROOT, file).replace(/\\/g, '/')
    console.log(`  ✗ ${rel}:${v.line}:${v.col}  ${v.fnName}()  ${v.why}`)
  }
}

console.log(`\n  扫描文件 ${filesScanned} 个`)
console.log('\n──────── 结果 ────────')
if (violations === 0) {
  console.log('未发现 hook 顺序违规 ✅')
  process.exit(0)
}
console.log(`发现 ${violations} 处 hook 顺序违规 ❌`)
process.exit(1)
