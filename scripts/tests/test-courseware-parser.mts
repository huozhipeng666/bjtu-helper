/**
 * 课件解析器单元自测（无需真实网络）。
 *
 * 跑法：npx tsx scripts/test-courseware-parser.mts
 * （同时被 npm run typecheck 的 scripts 项目覆盖）
 */
import { parseCoursewareNodes, parseDownloadTicket } from '../../server/src/coursewareParser.ts'

function ok(name: string, cond: unknown, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) process.exitCode = 1
}

/* 1. 根目录响应（含 folder + file） */
{
  const body = {
    STATUS: '1',
    bagList: [
      { id: '101', bag_name: '课件', teacherName: '张三', inputTime: '2026-09-01' },
      { id: '102', bag_name: '习题', teacherName: '张三', inputTime: '2026-09-02' }
    ],
    resList: [
      {
        resId: '9001',
        rpName: '第一章 引言.pdf',
        rpId: 'rp-abc',
        extName: 'pdf',
        rpSize: '1.2MB',
        teacherName: '张三',
        inputTime: '2026-09-10',
        downloadNum: 12,
        stu_download: '2'
      },
      {
        resId: '9002',
        rpName: '参考链接',
        rpId: 'rp-def',
        extName: 'url',
        rpSize: '',
        teacherName: '',
        inputTime: '2026-09-11',
        downloadNum: 0
        // 故意没带 stu_download
      }
    ]
  }
  const r = parseCoursewareNodes(body, '高数')
  ok('解析后空判定为 false', r.empty === false)
  ok('节点数 = 4（2 文件夹 + 2 文件）', r.nodes.length === 4, `实际 ${r.nodes.length}`)
  const folder = r.nodes.find((n) => n.kind === 'folder')
  ok('文件夹 id 保留为字符串', folder && folder.id === '101')
  ok('文件夹 kind 正确', folder && folder.kind === 'folder')
  const file = r.nodes.find((n) => n.id === '9001')
  ok('文件 rpId 正确', file && file.rpId === 'rp-abc')
  ok('文件 ext 去掉前导点', file && file.ext === 'pdf')
  ok('文件 canDownload=true（stu_download="2"）', file && file.canDownload === true)
  ok('文件 downloadCount=12', file && file.downloadCount === 12)
  const noStu = r.nodes.find((n) => n.id === '9002')
  ok('缺失 stu_download → canDownload=true（默认）', noStu && noStu.canDownload === true)
}

/* 2. 课程无资源（合法空） */
{
  const body = { STATUS: '2', bagList: '', resList: '' }
  const r = parseCoursewareNodes(body, '空课')
  ok('STATUS="2" 视为 empty', r.empty === true)
  ok('empty 时 nodes=[]', r.nodes.length === 0)
}

/* 3. 字段缺失/类型怪异的健壮性 */
{
  const body = { STATUS: '1', bagList: [{ id: 1, bag_name: 'a' }], resList: [{ rpName: 'x', rpId: 'r' }] }
  const r = parseCoursewareNodes(body, '健壮')
  ok('bag.id 是数字也能解析', r.nodes[0] && r.nodes[0].id === '1')
  ok('文件没 resId 也接受（用空字符串当 id）', r.nodes[1] && r.nodes[1].rpId === 'r')
}

/* 4. 解析 null / undefined */
{
  const r1 = parseCoursewareNodes(null, 'x')
  const r2 = parseCoursewareNodes(undefined, 'x')
  ok('null 输入不抛', r1.nodes.length === 0)
  ok('undefined 输入不抛', r2.nodes.length === 0)
}

/* 5. 下载票据 */
{
  /* 票据地址必须落在智慧教学平台域内（S-07）。这里用 BKSY_ORIGIN 拼，而不是
     写死某个域名：默认值是 http://123.121.147.7:88，运维可用环境变量改成
     bksycenter.bjtu.edu.cn —— 写死会让本用例在换域名后误红。 */
  const goodUrl = `${process.env.BKSY_ORIGIN ?? 'http://123.121.147.7:88'}/ve/download/rp-abc`
  const good = parseDownloadTicket({ flag: true, rpUrl: goodUrl, download_type: '1' })
  ok('正常票据返回 url', good === goodUrl)
  let threw = false
  try {
    parseDownloadTicket({ flag: false, rpUrl: '' })
  } catch {
    threw = true
  }
  ok('flag=false 抛错', threw)
  threw = false
  try {
    parseDownloadTicket({ flag: true, rpUrl: '' })
  } catch {
    threw = true
  }
  ok('flag=true 但 url 为空抛错', threw)

  /* S-07：域外地址必须拒绝（否则服务端会被当成 SSRF 读取代理） */
  threw = false
  try {
    parseDownloadTicket({ flag: true, rpUrl: 'https://example.com/private/resource' })
  } catch {
    threw = true
  }
  ok('域外票据地址被拒绝', threw)

  /* 协议必须 http(s)：javascript:/file: 解析出的 host 是空串，只判 host 会被绕过 */
  threw = false
  try {
    parseDownloadTicket({ flag: true, rpUrl: 'javascript:alert(1)' })
  } catch {
    threw = true
  }
  ok('非 http(s) 协议被拒绝', threw)
}

if (process.exitCode) console.log('\n❌ 有失败')
else console.log('\n✅ 全部通过')
