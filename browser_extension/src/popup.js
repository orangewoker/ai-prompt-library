import {
  fetchCategories,
  fetchProfiles,
  fetchProviders,
  getSettings,
  health,
  normalizeBaseUrl,
  saveSettings,
} from './api.js';

const el = (id) => document.getElementById(id);
let settings = null;
let categories = [];
let providers = [];
let profiles = [];
let lastResult = null;

init();

async function init() {
  settings = await getSettings();
  el('serverLabel').textContent = settings.baseUrl || '未配置服务地址';
  el('retryConnection').addEventListener('click', loadConfig);
  el('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
  el('goOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
  el('saveBtn').addEventListener('click', onSaveDefaults);
  el('collectPage').addEventListener('click', onCollectPage);
  el('openLibrary').addEventListener('click', () => chrome.tabs.create({ url: `${settings.baseUrl}/` }));
  el('copyPrompt').addEventListener('click', onCopyPrompt);
  el('openAsset').addEventListener('click', onOpenAsset);
  // 剪贴板导入
  el('pasteAuto').addEventListener('click', () => pasteInto('auto'));
  el('pasteImage').addEventListener('click', () => pasteInto('image'));
  el('pasteUrl').addEventListener('click', () => pasteInto('url'));
  // 切服务时要先刷新模型下拉，再保存；其余控件直接保存。
  el('provider').addEventListener('change', async () => {
    renderModels();
    await autoSaveDefaults();
  });
  // 分组/模板等一旦改动就立即落盘：避免用户以为选好就生效、实际没点「保存为默认」。
  el('category').addEventListener('change', autoSaveDefaults);
  el('model').addEventListener('change', autoSaveDefaults);
  el('profile').addEventListener('change', autoSaveDefaults);
  el('autoCollect').addEventListener('change', autoSaveDefaults);
  el('showOnHover').addEventListener('change', autoSaveDefaults);

  await loadCaptureStatus();
  await loadConfig();
  await loadLastResult();
  await describeCurrentTab();
}

// ------------------------------------------------------------------ 连线状态

async function loadConfig() {
  setStatus('正在连接…');
  setPasteEnabled(false);
  el('collectPage').disabled = true;
  // 每次打开弹窗都重新读一次设置，避免用到上一次的旧快照。
  settings = await getSettings();
  el('serverLabel').textContent = settings.baseUrl || '未配置服务地址';

  const reply = await chrome.runtime.sendMessage({ type: 'vpl-bootstrap' }).catch((error) => ({ ok: false, error: error.message }));
  if (!reply?.ok) {
    el('needLoginCard').hidden = true;
    el('loggedCard').hidden = true;
    el('clipInfo').textContent = '连接恢复后可用，不需要清除登录信息';
    setStatus(`连接暂时失败（本地登录信息仍保留）：${reply?.error || '未知错误'}`, 'err');
    return;
  }
  const { health: info, categories: rows, authorized, warning } = reply.data;
  categories = rows || [];

  // 未登录时弹窗不再放登录表单，只给一个跳转设置页的入口。
  if (!authorized) {
    setStatus(`服务在线（${info.service}），但凭据已过期或权限不足`, 'warn');
    el('needLoginHint').textContent = `请先到设置页登录你的素材库。${warning ? `（${warning}）` : ''}`;
    el('needLoginCard').hidden = false;
    el('loggedCard').hidden = true;
    setPasteEnabled(false);
    return;
  }

  setStatus(`已连接 ${settings.baseUrl} · 分组 ${categories.length} 个`, 'ok');
  el('needLoginCard').hidden = true;
  el('loggedCard').hidden = false;
  setPasteEnabled(true);
  el('collectPage').disabled = false;
  el('clipInfo').textContent = '读取剪贴板中的图片或图片链接';
  await describeCurrentTab();

  [providers, profiles] = await Promise.all([
    fetchProviders(settings).catch(() => []),
    fetchProfiles(settings).catch(() => []),
  ]);
  renderCategories();
  renderProviders();
  renderProfiles();
  el('autoCollect').checked = settings.autoCollect !== false;
  el('showOnHover').checked = settings.showOnHover !== false;
}

function setStatus(text, kind = '') {
  const node = el('status');
  node.textContent = text;
  node.className = `status ${kind}`.trim();
}

function setPasteEnabled(enabled) {
  for (const id of ['pasteAuto', 'pasteImage', 'pasteUrl']) {
    const node = el(id);
    if (node) node.disabled = !enabled;
  }
  if (!enabled) el('clipInfo').textContent = '登录后可用';
}

// -------------------------------------------------------------- 下拉与默认值

function renderCategories() {
  const select = el('category');
  select.innerHTML = categories.length
    ? categories.map((c) => `<option value="${c.id}">${esc(c.name)}（${c.asset_count ?? 0}）</option>`).join('')
    : '<option value="">（暂无分组）</option>';
  const preferred = settings.categoryIds?.[0];
  if (preferred && categories.some((c) => c.id === preferred)) select.value = String(preferred);
}

function renderProviders() {
  const select = el('provider');
  select.innerHTML =
    '<option value="">（不指定，稍后到网页端分析）</option>' +
    providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (settings.providerId && providers.some((p) => p.id === settings.providerId)) {
    select.value = String(settings.providerId);
  }
  renderModels();
}

function renderModels() {
  const providerId = Number(el('provider').value) || null;
  const provider = providers.find((p) => p.id === providerId);
  const models = provider?.models?.length ? provider.models : provider?.model ? [provider.model] : [];
  const select = el('model');
  select.innerHTML = models.length
    ? models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')
    : '<option value="">（默认模型）</option>';
  if (settings.modelName && models.includes(settings.modelName)) select.value = settings.modelName;
}

function renderProfiles() {
  const select = el('profile');
  select.innerHTML =
    '<option value="">（使用服务端默认模板）</option>' +
    profiles.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (settings.profileId && profiles.some((p) => p.id === settings.profileId)) {
    select.value = String(settings.profileId);
  }
}

async function onSaveDefaults() {
  // 该按钮位于 #loggedCard 内，未登录时整个卡片是 hidden 的；仍做空值防护。
  const categoryId = Number(el('category')?.value);
  if (!categoryId) {
    toast('请先选择一个分组', 'warn');
    return;
  }
  await persistDefaults();
  toast('已保存为默认', 'ok');
}

/** 把当前弹窗里的选择写回默认值；供「保存为默认」与各控件 change 事件复用。 */
async function persistDefaults() {
  const categoryId = Number(el('category')?.value) || null;
  settings = await saveSettings({
    categoryIds: categoryId ? [categoryId] : [],
    providerId: Number(el('provider')?.value) || null,
    modelName: el('model')?.value || '',
    profileId: Number(el('profile')?.value) || null,
    autoCollect: el('autoCollect')?.checked !== false,
    showOnHover: el('showOnHover')?.checked !== false,
  });
  // 通知已打开页面上的 content script 同步新设置（下拉变更用轻提示，不打扰）。
  const categoryName = categories.find((c) => c.id === categoryId)?.name || '';
  setStatus(`已连接 ${settings.baseUrl} · 分组 ${categories.length} 个${categoryName ? ` · 默认「${categoryName}」` : ''}`, 'ok');
  return settings;
}

/** 控件变更时静默保存，避免用户忘记点按钮。 */
async function autoSaveDefaults() {
  try {
    await persistDefaults();
    toast('已更新默认设置', 'ok');
  } catch (error) {
    toast(`保存失败：${error.message}`, 'err');
  }
}

// ------------------------------------------------------------------ 页面动作

async function describeCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    el('pageInfo').textContent = '无法读取当前标签页';
    return;
  }
  let title = tab.title || '';
  try {
    title = new URL(tab.url).hostname + (title ? ` · ${title}` : '');
  } catch {
    title = title || tab.url || '';
  }
  el('pageInfo').textContent = title.slice(0, 160);

  const restricted = /^(chrome|edge|about|chrome-extension|devtools):/i.test(tab.url || '');
  if (restricted) {
    el('collectPage').disabled = true;
    el('collectPage').textContent = '当前页面不支持采集';
  }
}

async function onCollectPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  // 未登录时 #loggedCard 是 hidden 的，其中的控件可能不存在，全部走可选链。
  const categoryId = Number(el('category')?.value) || settings.categoryIds?.[0];
  if (!categoryId) {
    toast('请先登录并选择分组', 'warn');
    return;
  }
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, {
      type: 'vpl-collect-visible',
      payload: {
        categoryId,
        providerId: Number(el('provider')?.value) || null,
        modelName: el('model')?.value || '',
        profileId: Number(el('profile')?.value) || null,
      },
    });
    if (reply?.ok) toast(`已提交 ${reply.count} 张图片`, 'ok');
    else toast(reply?.error || '采集失败', 'err');
  } catch {
    toast('无法在当前页面注入采集脚本', 'err');
  }
}

// ------------------------------------------------------------------ 最近结果

async function loadLastResult() {
  const { lastResult: stored } = await chrome.storage.local.get('lastResult');
  if (!stored) return;
  lastResult = stored;
  el('resultCard').hidden = false;
  const when = new Date(stored.at || Date.now()).toLocaleTimeString();
  el('resultMeta').textContent = `素材 #${stored.assetId} · ${when} · ${stored.status === 'completed' ? '已完成' : stored.status}`;
  el('resultText').value = stored.prompt || '（暂无提示词）';
}

async function onCopyPrompt() {
  const text = el('resultText').value;
  if (!text) return;
  await navigator.clipboard.writeText(text);
  toast('已复制提示词', 'ok');
}

function onOpenAsset() {
  if (!lastResult) return;
  chrome.tabs.create({ url: `${settings.baseUrl}/?asset=${lastResult.assetId}` });
}

// ------------------------------------------------------------------ 剪贴板导入

/**
 * 从剪贴板采集。
 *
 * mode:
 *   'auto'  —— 先看有没有图片，没有再把文本当图片链接
 *   'image' —— 只取图片（剪贴板里是复制的图片、截图）
 *   'url'   —— 只取文本并当作图片地址
 *
 * 注意：读取剪贴板要求弹窗处于 focused 状态，且 navigator.clipboard.read()
 * 在 Chrome 里会因为权限被拒（未声明 clipboardRead 时抛 NotAllowedError），
 * 因此这里用 execCommand('paste') 的兜底路径拿到图片 blob。
 */
async function pasteInto(mode = 'auto') {
  if (!settings) settings = await getSettings();
  const categoryId = Number(el('category')?.value) || settings.categoryIds?.[0] || categories[0]?.id;
  if (!categoryId) {
    toast('请先登录并选择分组', 'warn');
    return;
  }

  setPasteBusy(true);
  try {
    let payload = null;
    if (mode !== 'url') {
      const file = await readClipboardImage();
      if (file) {
        const base64 = await blobToDataUrl(file);
        payload = { base64, url: '', filename: file.name || `paste_${Date.now()}.png` };
        el('clipInfo').textContent = `已读取剪贴板图片（${formatSize(file.size)}）`;
      } else if (mode === 'image') {
        throw new Error('剪贴板里没有图片');
      }
    }

    if (!payload && mode !== 'image') {
      const text = await readClipboardText();
      if (!text) throw new Error('剪贴板里既没有图片也没有文本');
      const url = text.trim();
      if (!looksLikeImageUrl(url)) throw new Error('剪贴板文本不是图片链接');
      payload = { url, base64: '', filename: '' };
      el('clipInfo').textContent = `已读取链接：${url.slice(0, 60)}${url.length > 60 ? '…' : ''}`;
    }

    if (!payload) throw new Error('剪贴板里没有可用内容');

    const reply = await chrome.runtime.sendMessage({
      type: 'vpl-paste-capture',
      payload: {
        ...payload,
        categoryId: Number(categoryId),
        providerId: Number(el('provider')?.value) || null,
        modelName: el('model')?.value || settings.modelName || '',
        profileId: Number(el('profile')?.value) || settings.profileId || null,
        force: false,
      },
    });
    if (!reply?.ok) throw new Error(reply?.error || '采集失败');

    if (reply.status === 'duplicate') toast(`剪贴板图片已存在（#${reply.assetId}）`, 'warn');
    else if (reply.status === 'pending') toast(`已入库 #${reply.assetId}，未指定 AI 服务`, 'warn');
    else toast(`已提交 #${reply.assetId}，正在后台分析…`, 'ok');
  } catch (error) {
    toast(String(error?.message || error), 'err');
  } finally {
    setPasteBusy(false);
  }
}

/** 优先 navigator.clipboard.read()，被拒则回退到 execCommand('paste')。 */
async function readClipboardImage() {
  // 路径 A：现代 Async Clipboard API
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) {
          const blob = await item.getType(type);
          const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg');
          return new File([blob], `paste_${Date.now()}.${ext}`, { type });
        }
      }
    }
  } catch {
    /* 落到路径 B */
  }

  // 路径 B：临时 contenteditable + paste 事件。没有 clipboardRead 权限时这是唯一可行方式。
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.contentEditable = 'true';
    host.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
    document.body.appendChild(host);
    host.focus();

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      host.remove();
      resolve(value);
    };

    host.addEventListener('paste', (event) => {
      const items = event.clipboardData?.items || [];
      for (const item of items) {
        if (item.type?.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            finish(file);
            return;
          }
        }
      }
      finish(null);
    });

    // 用户没有立刻粘贴时不要挂住弹窗
    const timer = setTimeout(() => finish(null), 1200);
    try {
      document.execCommand('paste');
    } catch {
      /* execCommand 被禁用时依赖上面的 paste 事件 */
    }
  });
}

async function readClipboardText() {
  try {
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  } catch {
    /* 下面兜底 */
  }
  return new Promise((resolve) => {
    const host = document.createElement('textarea');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(host);
    host.focus();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      host.remove();
      resolve(value);
    };
    host.addEventListener('paste', (event) => {
      finish(event.clipboardData?.getData('text') || '');
    });
    setTimeout(() => finish(''), 1200);
    try {
      document.execCommand('paste');
    } catch {
      /* ignore */
    }
  });
}

function setPasteBusy(busy) {
  for (const id of ['pasteAuto', 'pasteImage', 'pasteUrl']) {
    const node = el(id);
    if (node) node.disabled = busy;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

function looksLikeImageUrl(value) {
  if (/^data:image\//i.test(value)) return true;
  if (!/^https?:\/\//i.test(value)) return false;
  return /\.(jpe?g|png|webp|gif|avif|bmp)(\?|#|$)/i.test(value) || /image|img|photo|pic/i.test(value);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

// ---------------------------------------------------------------------- 工具

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function toast(text, kind = '') {
  const node = el('toast');
  node.textContent = text;
  node.className = `toast ${kind} visible`.trim();
  clearTimeout(node._timer);
  node._timer = setTimeout(() => node.classList.remove('visible'), 2600);
}

// 保持 normalizeBaseUrl / health 的引用，供后续扩展使用（避免打包器 tree-shaking 报未使用）。
void normalizeBaseUrl;
void health;

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.lastResult) loadLastResult();
  if (area === 'local' && changes.captureStatus) loadCaptureStatus();
});

async function loadCaptureStatus() {
  const { captureStatus } = await chrome.storage.local.get('captureStatus');
  if (!captureStatus) return;
  const stale = captureStatus.status === 'busy' && Date.now() - captureStatus.at > 120000;
  el('captureStatus').textContent = new Date(captureStatus.at).toLocaleTimeString() + ' · ' +
    (stale ? '上次请求尚未确认完成，请检查素材库和网络后重试。' : captureStatus.text);
}
