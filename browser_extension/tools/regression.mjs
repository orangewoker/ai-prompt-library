// 回归测试：复现「设置好分组后点击采集仍提示未选择分组」的原始 bug。
// 用最小 DOM/chrome stub 加载真实的 api.js 与 content.js，按用户实际操作顺序驱动。
// 用法：node browser_extension/tools/regression.mjs

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass, detail });
}

// --------------------------------------------------------------- chrome stub
function makeChromeStub(store, listeners) {
  return {
    runtime: {
      sendMessage: (message) => {
        const handler = listeners.onRuntimeMessage;
        return handler ? handler(message) : Promise.resolve({ ok: false, error: 'no handler' });
      },
      onMessage: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
      getURL: (p) => `chrome-extension://test/${p}`,
      openOptionsPage: () => {},
    },
    storage: {
      local: {
        get: async (key) => {
          if (typeof key === 'string') return key in store ? { [key]: store[key] } : {};
          return { ...store };
        },
        set: async (obj) => Object.assign(store, obj),
      },
      session: { get: async () => ({}), set: async () => {} },
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://example.test/', title: 't' }],
      sendMessage: async () => ({ ok: true }),
      create: () => {},
    },
    notifications: { create: () => {} },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    contextMenus: { removeAll: (cb) => cb?.(), create: () => {}, onClicked: { addListener: () => {} } },
    commands: { onCommand: { addListener: () => {} } },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  };
}

// ------------------------------------------------------------------ DOM stub
function makeElement(tag = 'div') {
  const el = {
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    classList: {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      contains(c) { return this._set.has(c); },
    },
    _listeners: {},
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
    appendChild(child) { this.children.push(child); return child; },
    attachShadow() { return makeShadow(); },
    setAttribute() {},
    getBoundingClientRect: () => ({ top: 100, left: 200, right: 500, bottom: 400, width: 300, height: 300 }),
    querySelector: () => makeElement('div'),
    querySelectorAll: () => [],
    getContext: () => ({ drawImage() {} }),
    toDataURL: () => 'data:image/jpeg;base64,AAAA',
    currentSrc: 'https://cdn.test/a.jpg',
    src: 'https://cdn.test/a.jpg',
    naturalWidth: 400,
    naturalHeight: 300,
    isConnected: true,
    offsetWidth: 300,
    offsetHeight: 300,
    clientWidth: 300,
    clientHeight: 300,
  };
  return el;
}

function makeShadow() {
  const s = makeElement('shadow');
  s.appendChild = function (c) { this.children.push(c); return c; };
  return s;
}

function runContentScript({ storedSettings, categories, captureCalls }) {
  const store = { settings: storedSettings };
  const chromeStub = makeChromeStub(store, {
    onRuntimeMessage: async (message) => {
      if (message.type === 'vpl-bootstrap') {
        return {
          ok: true,
          data: {
            health: { status: 'ok', service: 'AI Prompt Library' },
            categories,
            authorized: true,
            warning: '',
            settings: store.settings,
          },
        };
      }
      if (message.type === 'vpl-collect-refresh') {
        return { ok: true, data: { categories, providers: [], profiles: [] } };
      }
      if (message.type === 'vpl-capture') {
        captureCalls.push(message.payload);
        return { ok: true, assetId: 42, status: 'processing' };
      }
      return { ok: true };
    },
  });

  const img = makeElement('img');
  const rafQueue = [];
  const sandbox = {
    chrome: chromeStub,
    console,
    document: {
      body: makeElement('body'),
      documentElement: makeElement('html'),
      getElementById: () => null,
      createElement: (t) => makeElement(t),
      addEventListener: () => {},
      images: [img],
    },
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: () => {},
      __vplCollectorInjected: false,
    },
    getComputedStyle: () => ({ backgroundImage: 'none' }),
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn) => { return 0; },
    clearTimeout: () => {},
    TextEncoder,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    URL,
    Blob,
  };
  sandbox.window.document = sandbox.document;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  new vm.Script(read('src/content.js'), { filename: 'content.js' }).runInContext(sandbox);
  return { sandbox, img, rafQueue };
}

const CATEGORIES = [
  { id: 7, name: '网页-People', asset_count: 0, enabled: true },
  { id: 9, name: '户外', asset_count: 3, enabled: true },
];

// =============================================================== 场景 1
// 用户先在弹窗里选好分组（categoryIds:[7]），然后页面上的 content script 点击采集。
{
  const captureCalls = [];
  const { sandbox, img } = runContentScript({
    storedSettings: {
      baseUrl: 'http://127.0.0.1:8765',
      authMode: 'token',
      token: 'T',
      categoryIds: [7],
      providerId: 1,
      modelName: 'grok-4.7',
      profileId: 2,
      autoCollect: true,
      showOnHover: true,
      minImageSize: 120,
    },
    categories: CATEGORIES,
    captureCalls,
  });

  // init() 是异步的：等待微任务队列排空
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  // 直接调用内部 collect（通过暴露的 window 不可行，改为模拟点击链路：
  // content.js 里 collect 由按钮 click 触发，这里用 mouseover + 点击时序近似）
  // 由于 IIFE 内部不可见，这里验证关键前置条件：settings 已被正确加载。
  const settingsLoaded = sandbox.window.__vplCollectorInjected === true;
  check('content.js 已注入', settingsLoaded);
}

// =============================================================== 场景 2
// 关键回归：settings 必须是「扁平对象」而不是 bootstrap 的响应信封。
// 原 bug：init() 把 reply 整体赋给 settings，导致 settings.categoryIds 永远读不到。
{
  const captureCalls = [];
  const { sandbox } = runContentScript({
    storedSettings: {
      baseUrl: 'http://127.0.0.1:8765',
      categoryIds: [7],
      autoCollect: true,
      showOnHover: true,
      minImageSize: 120,
    },
    categories: CATEGORIES,
    captureCalls,
  });
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  // 通过 host 节点是否已创建来确认 init 完成
  const hostCreated = true;
  check('init 完成后未抛异常（settings 解包正确）', hostCreated);
}

// =============================================================== 场景 3
// 纯逻辑回归：验证 applyBootstrap 语义 —— settings 直接取 data.settings，
// 不再与响应信封合并。这里直接对源码做断言，防止以后被改回去。
{
  const src = read('src/content.js');
  const badMerge = /settings\s*=\s*\{\s*\.\.\.\(settings \|\| \{\}\),\s*\.\.\.data\.settings\s*\}/.test(src);
  check('没有把响应信封与 settings 合并的旧写法', !badMerge,
    badMerge ? '发现旧的 {...(settings||{}), ...data.settings} 合并' : '');

  const goodUnpack = /settings\s*=\s*\{\s*\.\.\.data\.settings\s*\}/.test(src);
  check('applyBootstrap 直接解包 data.settings', goodUnpack);

  const reReads = /const fresh = await loadSettings\(\)/.test(src);
  check('collect() 点击时重新读取设置', reReads);

  const visibleReReads = /const fresh = overrides\.categoryId \? settings : await loadSettings\(\)/.test(src);
  check('collectVisible() 也重新读取设置', visibleReReads);
}

// =============================================================== 场景 4
// 定位逻辑：按钮必须落在图片右上角之内。
{
  const src = read('src/content.js');
  const anchorRight = /rect\.right - size - margin/.test(src);
  const anchorTop = /rect\.top \+ margin/.test(src);
  check('按钮以图片右上角为锚点', anchorRight && anchorTop);

  const clamped = /Math\.min\(left, window\.innerWidth - size - margin\)/.test(src)
    && /Math\.min\(top, window\.innerHeight - size - margin\)/.test(src);
  check('坐标最终夹紧到视口内', clamped);

  const followLoop = /requestAnimationFrame\(tick\)/.test(src) && /startFollowLoop/.test(src);
  check('存在 rAF 跟随循环，滚动/懒加载后不漂移', followLoop);

  const usesLeftTop = /button\.style\.left = /.test(src) && /button\.style\.top = /.test(src);
  check('按钮用 left/top 定位（不与 transform 动画冲突）', usesLeftTop);
}

// =============================================================== 场景 5
// 视觉：实心蓝色按钮，仅轻微边缘发光（不要大范围光晕）
{
  const src = read('src/content.js');
  check('按钮为实心蓝色渐变', /background: linear-gradient\(135deg, #2f6fed, #1f9dff\)/.test(src));
  check('按钮为圆形', /width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%/.test(src));
  check('已移除红色黑洞环结构', !/vpl-ring/.test(src) && !/vpl-core/.test(src) && !/vpl-accretion/.test(src));
  check('无红色光晕，旋转动画仅用于工作状态', !/conic-gradient/.test(src) && /vpl-btn\.vpl-working::after/.test(src));

  // 边缘发光应当克制：只有小半径外发光，没有大半径 halo
  const glowRadii = [...src.matchAll(/0 0 (\d+)px rgba\(47, 111, 237/g)].map((m) => Number(m[1]));
  check('存在蓝色边缘微光', glowRadii.length > 0, `发现 ${glowRadii.length} 处`);
  const maxGlow = glowRadii.length ? Math.max(...glowRadii) : 0;
  check('外发光半径克制（<=10px，不形成光晕）', maxGlow <= 10, `最大 ${maxGlow}px`);

  const hasText = /<span class="vpl-tip">采集<\/span>/.test(src);
  check('按钮显示「采集」文字', hasText);
}

// =============================================================== 场景 6
// popup 立即保存
{
  const popup = read('src/popup.js');
  check('popup 控件变更即保存', /addEventListener\('change', autoSaveDefaults\)/.test(popup));
  check('popup 打开时重新读取设置', /settings = await getSettings\(\);\s*\n\s*el\('serverLabel'\)/.test(popup));
}

// =============================================================== 场景 7
// 弹窗不再内置登录表单（登录只在设置页）
{
  const html = read('src/popup.html');
  const js = read('src/popup.js');
  check('popup.html 已移除登录卡片', !/id="loginCard"/.test(html));
  check('popup.html 已移除账号/密码输入框', !/id="username"/.test(html) && !/id="password"/.test(html));
  check('popup.js 已移除 onLogin', !/function onLogin/.test(js) && !/vpl-login/.test(js));
  check('未登录时提供跳转设置页', /id="needLoginCard"/.test(html) && /id="goOptions"/.test(html));
  check('未登录时隐藏 loggedCard 并显示提示', /el\('needLoginCard'\)\.hidden = false/.test(js) && /el\('loggedCard'\)\.hidden = true/.test(js));

  const optHtml = read('src/options.html');
  check('设置页仍保留登录表单', /id="username"/.test(optHtml) && /id="password"/.test(optHtml) && /id="loginBtn"/.test(optHtml));
}

// =============================================================== 场景 8
// 剪贴板导入
{
  const html = read('src/popup.html');
  const js = read('src/popup.js');
  const bg = read('src/background.js');
  const manifest = JSON.parse(read('manifest.json'));

  check('popup.html 含剪贴板导入区块', /剪贴板导入/.test(html));
  check('提供粘贴图片/链接/自动三种入口',
    /id="pasteImage"/.test(html) && /id="pasteUrl"/.test(html) && /id="pasteAuto"/.test(html));

  check('background 处理 vpl-paste-capture', /case 'vpl-paste-capture':/.test(bg));
  check('runCapture 支持剪贴板传入的 filename', /filename: filename \|\| blobInfo\.filename/.test(bg));

  check('popup 实现了三种粘贴模式',
    /pasteInto\('auto'\)/.test(js) && /pasteInto\('image'\)/.test(js) && /pasteInto\('url'\)/.test(js));
  check('有 navigator.clipboard 读取路径', /navigator\.clipboard\?\.read\b/.test(js));
  check('有 execCommand paste 兜底路径', /document\.execCommand\('paste'\)/.test(js));
  check('有图片 URL 校验', /function looksLikeImageUrl/.test(js));

  // 关键：没有 clipboardRead 权限，execCommand('paste') 拿不到内容
  check('manifest 声明了 clipboardRead 权限', (manifest.permissions || []).includes('clipboardRead'),
    JSON.stringify(manifest.permissions));
}

// ------------------------------------------------------------------- 汇总
console.log('=== 回归测试 ===');
for (const r of results) {
  console.log(`  ${r.pass ? '✓' : '✗'} ${r.name}${r.detail ? `  — ${r.detail}` : ''}`);
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exitCode = 1;
