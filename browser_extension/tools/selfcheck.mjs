// 扩展自检：导入导出对齐、消息类型收发闭环、DOM id 与 JS 引用对齐、静态资源存在。
// 用法：node browser_extension/tools/selfcheck.mjs
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const problems = [];
const notes = [];

// ---------------------------------------------------------------- 1. 导入导出
const apiExports = [...read('src/api.js').matchAll(/export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
for (const file of ['src/background.js', 'src/popup.js', 'src/options.js']) {
  const src = read(file);
  const match = /import\s*\{([^}]+)\}\s*from\s*'\.\/api\.js'/.exec(src);
  if (!match) continue;
  const names = match[1].split(',').map((s) => s.trim()).filter(Boolean);
  for (const name of names) {
    if (!apiExports.includes(name)) problems.push(`${file}: 导入了未导出的 ${name}`);
  }
}
notes.push(`api.js 导出 ${apiExports.length} 个符号`);

// ------------------------------------------------ 2. 消息类型收发闭环
const files = ['src/background.js', 'src/content.js', 'src/popup.js', 'src/options.js'];
const sent = new Map();
const handled = new Set();
for (const file of files) {
  const src = read(file);
  // 只把 vpl- 前缀的字符串当作扩展内部消息，避免误抓 chrome.notifications 的 type:'basic'。
  for (const m of src.matchAll(/type:\s*'(vpl-[a-z-]+)'/g)) {
    if (!sent.has(m[1])) sent.set(m[1], new Set());
    sent.get(m[1]).add(file);
  }
  for (const m of src.matchAll(/case\s+'(vpl-[a-z-]+)':/g)) handled.add(m[1]);
  for (const m of src.matchAll(/message\?\.type\s*===\s*'(vpl-[a-z-]+)'/g)) handled.add(m[1]);
}
// 这些类型由 background 的中央 switch 统一消费，content/popup 只是发送方。
for (const type of sent.keys()) {
  if (!handled.has(type)) problems.push(`消息 '${type}'（来自 ${[...sent.get(type)].join(', ')}）没有对应的接收分支`);
}
notes.push(`消息类型：发送 ${sent.size} 种，接收分支 ${handled.size} 处`);

// --------------------------------------------- 3. HTML id 与 JS 引用对齐
for (const [html, js] of [['src/popup.html', 'src/popup.js'], ['src/options.html', 'src/options.js']]) {
  const htmlSrc = read(html);
  const jsSrc = read(js);
  const ids = new Set([...htmlSrc.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([...jsSrc.matchAll(/el\('([^']+)'\)/g)].map((m) => m[1]));
  for (const id of used) {
    if (!ids.has(id)) problems.push(`${js}: 引用了 ${html} 中不存在的 id '${id}'`);
  }
  const unused = [...ids].filter((id) => !used.has(id) && !/^(loginCard|loggedCard|resultCard)$/.test(id));
  if (unused.length) notes.push(`${js}: 未在 JS 中引用的 id（可能仅用于 CSS/结构）：${unused.join(', ')}`);
}

// ------------------------------------------------- 4. 静态资源与 manifest
const manifest = JSON.parse(read('manifest.json'));
const referenced = new Set();
for (const section of [manifest.background, manifest.action, { js: null }]) {
  if (section?.service_worker) referenced.add(section.service_worker);
  if (section?.default_popup) referenced.add(section.default_popup);
  for (const p of Object.values(section?.default_icon || {})) referenced.add(p);
}
for (const cs of manifest.content_scripts || []) {
  for (const p of [...(cs.js || []), ...(cs.css || [])]) referenced.add(p);
}
for (const p of Object.values(manifest.icons || {})) referenced.add(p);
if (manifest.options_page) referenced.add(manifest.options_page);
for (const locale of ['zh_CN', 'en']) referenced.add(`_locales/${locale}/messages.json`);
const beforeManifestCheck = problems.length;
for (const p of referenced) {
  if (!existsSync(resolve(ROOT, p))) problems.push(`manifest 引用了不存在的文件：${p}`);
}
notes.push(`manifest 引用 ${referenced.size} 个文件，缺失 ${problems.length - beforeManifestCheck} 个`);

// ------------------------------------------------------ 5. HTML 引用的脚本
for (const html of ['src/popup.html', 'src/options.html']) {
  for (const m of read(html).matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g)) {
    if (!existsSync(resolve(ROOT, 'src', m[1]))) problems.push(`${html} 引用了不存在的 ${m[1]}`);
  }
}

// ------------------------------------------------------------- 6. 关键语义
const bg = read('src/background.js');
if (!/return true;/.test(bg)) problems.push('background.js 缺少 return true，异步 sendResponse 会失效');
if (!/chrome\.storage\.local\.set\(\{ pendingPolls/.test(bg)) problems.push('background.js 未持久化待轮询任务，worker 回收后会丢轮询');
const api = read('src/api.js');
const autoDefault = /autoCollect:\s*true/.test(api);
if (!autoDefault) problems.push('api.js 的 autoCollect 默认值应为 true，与 UI 语义一致');
const content = read('src/content.js');
if (!/autoCollect === false/.test(content)) problems.push('content.js 的自动采集判定应写 autoCollect === false');

console.log('=== 自检结果 ===');
for (const n of notes) console.log('  ·', n);
if (problems.length) {
  console.log('\n发现问题：');
  for (const p of problems) console.log('  ✗', p);
  process.exitCode = 1;
} else {
  console.log('\n✓ 全部检查通过，无阻塞问题');
}
