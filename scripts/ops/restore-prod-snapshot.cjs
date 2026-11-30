/*
 * 生产源码快照恢复工具（零依赖，纯 Node）
 * ------------------------------------------------------------------
 * 用途：在「账号信息自动更新」改造过程中，随时完整回溯到改造前状态。
 *
 *   node scripts/restore-prod-snapshot.cjs list
 *   node scripts/restore-prod-snapshot.cjs restore prod-20261129-145124 --yes
 *
 * 安全设计：
 *   1. 不带 --yes 只预览，不写任何文件；
 *   2. 恢复前把当前 server/src、web/src、web/public 整体备份到
 *      snapshots/.pre-restore-<时间戳>/，可二次回溯；
 *   3. 恢复采用「整目录替换」，因此改造中新增的文件也会被移除，
 *      真正回到快照时刻，而不是留下半新半旧的混合状态；
 *   4. 只允许恢复 snapshots/ 下名字以 prod- 开头的目录，防止误指路径。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SNAPS = path.join(ROOT, 'snapshots');
const DIRS = [
  { from: 'server-src', to: 'server/src' },
  { from: 'web-src', to: 'web/src' },
  { from: 'web-public', to: 'web/public' }
];
const FILES = ['package.json', 'tsconfig.scripts.json'];
const NAME_RE = /^prod-[A-Za-z0-9._-]+$/;

function list() {
  if (!fs.existsSync(SNAPS)) { console.log('暂无快照目录。'); return; }
  const dirs = fs.readdirSync(SNAPS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && NAME_RE.test(d.name))
    .sort()
    .reverse();
  if (!dirs.length) { console.log('暂无生产源码快照。'); return; }
  console.log('\n可用生产源码快照（越新越靠前）：');
  for (const d of dirs) {
    const full = path.join(SNAPS, d.name);
    let count = 0;
    try { count = fs.readdirSync(path.join(full, 'server-src')).length + fs.readdirSync(path.join(full, 'web-src')).length; }
    catch (e) { count = -1; }
    console.log('  ' + d.name.padEnd(30) + (count >= 0 ? 'server/src ' + count + ' 项' : '结构不完整'));
  }
  console.log('');
}

function save(name) {
  if (!NAME_RE.test(name || '')) {
    console.error('快照名不合法，只允许 prod- 开头的目录名。');
    process.exit(1);
  }
  const target = path.join(SNAPS, name);
  if (fs.existsSync(target)) {
    console.error('快照 ' + name + ' 已存在，save 不会覆盖。请换一个名字。');
    process.exit(1);
  }
  fs.mkdirSync(target, { recursive: true });
  let count = 0;
  DIRS.forEach((d) => {
    const cur = path.join(ROOT, d.to);
    if (fs.existsSync(cur)) {
      fs.cpSync(cur, path.join(target, d.from), { recursive: true });
      count++;
    }
  });
  FILES.forEach((f) => {
    const cur = path.join(ROOT, f);
    if (fs.existsSync(cur)) {
      fs.copyFileSync(cur, path.join(target, f));
      count++;
    }
  });
  console.log('已保存快照 ' + name + '（' + count + ' 项）→ ' + target);
}

function restore(name, yes) {
  if (!NAME_RE.test(name || '')) {
    console.error('快照名不合法，只允许 prod- 开头的目录名。');
    process.exit(1);
  }
  const srcRoot = path.join(SNAPS, name);
  if (!fs.existsSync(srcRoot)) {
    console.error('快照不存在：' + name);
    process.exit(1);
  }
  const missing = DIRS.filter((d) => !fs.existsSync(path.join(srcRoot, d.from)));
  if (missing.length) {
    console.error('快照结构不完整，缺少：' + missing.map((m) => m.from).join(', '));
    process.exit(1);
  }

  console.log('\n即将把以下目录整体替换为快照 ' + name + ' 的内容：');
  DIRS.forEach((d) => console.log('  ' + d.to));
  FILES.forEach((f) => { if (fs.existsSync(path.join(srcRoot, f))) console.log('  ' + f); });
  console.log('\n当前这些目录里的所有改动（包括新增文件）都会消失。');
  if (!yes) {
    console.log('这只是预览。确认后加 --yes 重新执行：');
    console.log('  node scripts/restore-prod-snapshot.cjs restore ' + name + ' --yes\n');
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(SNAPS, '.pre-restore-' + stamp);
  fs.mkdirSync(backup, { recursive: true });
  DIRS.forEach((d) => {
    const cur = path.join(ROOT, d.to);
    if (fs.existsSync(cur)) fs.cpSync(cur, path.join(backup, d.from), { recursive: true });
  });
  FILES.forEach((f) => {
    const cur = path.join(ROOT, f);
    if (fs.existsSync(cur)) fs.copyFileSync(cur, path.join(backup, f));
  });

  DIRS.forEach((d) => {
    const cur = path.join(ROOT, d.to);
    if (fs.existsSync(cur)) fs.rmSync(cur, { recursive: true, force: true });
    fs.cpSync(path.join(srcRoot, d.from), cur, { recursive: true });
  });
  FILES.forEach((f) => {
    const s = path.join(srcRoot, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(ROOT, f));
  });

  console.log('\n恢复完成。恢复前的状态已备份到：');
  console.log('  snapshots/.pre-restore-' + stamp);
  console.log('如需撤销本次恢复，把该备份目录内容复制回项目根目录对应位置即可。\n');
}

function main() {
  const [cmd, arg, flag] = process.argv.slice(2);
  if (cmd === 'list' || !cmd) return list();
  if (cmd === 'save') return save(arg);
  if (cmd === 'restore') return restore(arg, flag === '--yes');
  console.log('用法：\n  node scripts/restore-prod-snapshot.cjs list\n  node scripts/restore-prod-snapshot.cjs save <快照名>\n  node scripts/restore-prod-snapshot.cjs restore <快照名> [--yes]');
  process.exit(1);
}
main();
