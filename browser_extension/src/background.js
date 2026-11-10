/**
 * 后台 Service Worker：负责所有网络请求（图片抓取 / 上传 / 任务轮询）。
 *
 * 为什么不放在 content script 里直接做：
 *  1) MV3 content script 受页面 CSP 与 CORS 约束，抓跨域图片容易被挡；
 *  2) fetch 需要 host_permissions 才能绕过页面 CSP，只有扩展上下文有；
 *  3) 轮询任务状态要活到页面切换之后。
 */

import {
  ApiError,
  fetchAsset,
  getSettings,
  health,
  login,
  request,
  saveSettings,
  uploadImage,
} from './api.js';

const POLL_INTERVAL_MS = 4000;
const POLL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const activePolls = new Map();

const ICON_PATHS = {
  16: 'icons/icon16.png',
  32: 'icons/icon32.png',
  48: 'icons/icon48.png',
  128: 'icons/icon128.png',
};

chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'vpl-collect-image',
      title: '采集到 AI Prompt Library',
      contexts: ['image'],
    });
    chrome.contextMenus.create({
      id: 'vpl-open-library',
      title: '打开提示词库',
      contexts: ['action'],
    });
  });
  const settings = await getSettings();
  await saveSettings({ baseUrl: settings.baseUrl });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'vpl-collect-image') await captureFromMenu(info, tab);
  if (info.menuItemId === 'vpl-open-library') {
    const settings = await getSettings();
    chrome.tabs.create({ url: settings.baseUrl });
  }
});

// Keep right-click feedback independent of content-script initialization and OS notifications.
async function reportCapture(tabId, status, text, assetId = null) {
  await chrome.storage.local.set({ captureStatus: { status, text, assetId, at: Date.now() } }).catch(() => {});
  setBadge(status === 'error' ? '!' : status === 'busy' ? '…' : '✓', status === 'error' ? '#d94b4b' : '#2f6fed');
  if (tabId) {
    try {
      const ack = await chrome.tabs.sendMessage(tabId, { type: 'vpl-capture-state', payload: { status, text, assetId } });
      if (ack?.ok) return;
    } catch { /* Fall back to standalone notification on pages without the collector. */ }
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (message, kind) => {
          let node = document.getElementById('vpl-context-feedback');
          if (!node) {
            node = document.createElement('div');
            node.id = 'vpl-context-feedback';
            (document.body || document.documentElement).appendChild(node);
          }
          node.style.cssText = 'all:initial;position:fixed;top:20px;right:20px;z-index:2147483647;max-width:420px;padding:16px 20px;border-radius:12px;color:white;font:14px/1.6 system-ui;box-shadow:0 6px 30px #0005;white-space:pre-wrap;cursor:pointer;';
          node.style.background = kind === 'error' ? '#b42318' : '#174ea6';
          node.textContent = '提示词库采集器：' + message;
          node.setAttribute('role', 'status');
          node.onclick = () => node.remove();
          clearTimeout(node._vplTimer);
          if (kind !== 'busy') node._vplTimer = setTimeout(() => node.remove(), 15000);
        },
        args: [text, status],
      });
    } catch { /* Restricted pages still expose persisted feedback in the popup. */ }
  }
}

async function captureFromMenu(info, tab) {
  await reportCapture(tab?.id, 'busy', '已收到采集请求，正在检查连接…');
  try {
    const settings = await getSettings();
    if (!(settings.authMode === 'apikey' ? settings.apiKey : settings.token || settings.apiKey)) {
      throw new Error('请打开扩展设置，填写访问密钥并点击「登录并保存」');
    }
    const categories = await request(settings, '/api/v1/categories', { query: { enabled_only: 'true' } });
    let categoryId = settings.categoryIds?.[0];
    if (!categories.some((row) => row.id === categoryId)) {
      if (categories.length !== 1) throw new Error('请先打开扩展弹窗选择默认分组，再点击「保存为默认」');
      categoryId = categories[0].id;
      await saveSettings({ categoryIds: [categoryId] });
    }
    await reportCapture(tab?.id, 'busy', '正在读取图片并上传，请稍候…');
    const result = await runCapture({ url: info.srcUrl, categoryId, settings, tabId: tab?.id, source: 'context-menu' });
    const text = result.status === 'duplicate'
      ? `图片已经存在${result.assetId ? '，素材 #' + result.assetId : ''}，没有重复上传。`
      : result.status === 'pending'
        ? `已保存素材 #${result.assetId}；未指定 AI 服务，本次不反推。`
        : `已保存素材 #${result.assetId}，正在后台反推；完成后可在扩展弹窗复制提示词。`;
    await reportCapture(tab?.id, 'ok', text, result.assetId);
  } catch (error) {
    await reportCapture(tab?.id, 'error', error.message || String(error));
  }
}

chrome.commands?.onCommand.addListener((command) => {
  if (command !== 'collect-hovered') return;
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'vpl-collect-hovered' }).catch(() => {});
  });
});

/** 消息总线：content script 与 popup 都通过它触发采集。 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'vpl-capture': {
          const settings = await getSettings();
          const result = await runCapture({
            ...message.payload,
            settings,
            tabId: sender?.tab?.id,
            source: 'content',
          });
          sendResponse({ ok: true, ...result });
          break;
        }
        /**
         * 剪贴板采集。与 vpl-capture 的区别：发起方通常是弹窗（没有 tab），
         * 且字节可能来自 dataURL 而非任何页面元素。
         */
        case 'vpl-paste-capture': {
          const settings = await getSettings();
          const result = await runCapture({
            ...message.payload,
            settings,
            tabId: sender?.tab?.id,
            source: 'clipboard',
          });
          sendResponse({ ok: true, ...result });
          break;
        }
        case 'vpl-health': {
          const settings = await getSettings();
          const data = await health(settings);
          sendResponse({ ok: true, data });
          break;
        }
        case 'vpl-login': {
          sendResponse({ ok: true, data: await doLogin(message.payload) });
          break;
        }
        case 'vpl-bootstrap': {
          sendResponse({ ok: true, data: await bootstrap() });
          break;
        }
        case 'vpl-open-library': {
          const settings = await getSettings();
          chrome.tabs.create({ url: `${settings.baseUrl}/` });
          sendResponse({ ok: true });
          break;
        }
        case 'vpl-refresh-badge': {
          await refreshBadge();
          sendResponse({ ok: true });
          break;
        }
        case 'vpl-persist-settings': {
          sendResponse({ ok: true, data: await saveSettings(message.payload || {}) });
          break;
        }
        case 'vpl-collect-refresh': {
          sendResponse({ ok: true, data: await loadResources() });
          break;
        }
        default:
          sendResponse({ ok: false, error: '未知消息类型' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: String(error?.message || error), status: error?.status });
    }
  })();
  return true; // 保持异步 sendResponse 通道
});

async function doLogin({ username, password, baseUrl }) {
  const settings = await getSettings();
  const target = { ...settings, baseUrl: baseUrl || settings.baseUrl };
  const data = await login(target, username, password);
  await saveSettings({
    baseUrl: target.baseUrl,
    token: data.access_token,
    authMode: 'token',
    username: data.username,
    role: data.role,
    apiKey: '',
  });
  return { username: data.username, role: data.role, categoryIds: data.category_ids || [] };
}

/** 拉取 content script 选择面板需要的三份下拉数据。 */
async function loadResources() {
  const settings = await getSettings();
  const [categories, providers, profiles] = await Promise.all([
    request(settings, '/api/v1/categories', { query: { enabled_only: 'true' } }),
    request(settings, '/api/v1/providers').catch(() => []),
    request(settings, '/api/v1/prompt-profiles').catch(() => []),
  ]);
  return {
    categories: Array.isArray(categories) ? categories : [],
    providers: (Array.isArray(providers) ? providers : []).filter((item) => item.enabled),
    profiles: (Array.isArray(profiles) ? profiles : []).filter((item) => item.enabled),
  };
}

/** 首次连接自检：服务在线 + 当前凭据可用 + 能读到分类。 */
async function bootstrap() {
  const settings = await getSettings();
  const info = await health(settings);
  let categories = [];
  let authorized = true;
  let warning = '';
  try {
    categories = await request(settings, '/api/v1/categories', { query: { enabled_only: 'true' } });
  } catch (error) {
    if (error.status !== 401 && error.status !== 403) throw error;
    authorized = false;
    warning = error.message;
  }
  return { health: info, categories: categories || [], authorized, warning, settings };
}

/**
 * 主流程：抓图 → 校验 → 上传 → 轮询分析结果。
 * 返回 { assetId, jobId, status, prompt, thumbnailUrl }。
 */
async function runCapture({ url, base64, filename, categoryId, providerId, modelName, profileId, force, settings, tabId, source }) {
  await pollsReady;
  if (!categoryId) throw new ApiError('请先选择分组', 0);
  if (!settings?.baseUrl) throw new ApiError('请先在扩展设置中填写服务地址', 0);

  const blobInfo = await resolveImageBytes({ url, base64, settings, tabId });
  const result = await uploadImage(settings, {
    // 剪贴板来源会自带文件名（如 paste_123.png），优先使用它。
    bytes: blobInfo.bytes,
    filename: filename || blobInfo.filename,
    contentType: blobInfo.contentType,
    categoryId,
    providerId: providerId === undefined ? settings.providerId : providerId,
    modelName: modelName ?? settings.modelName,
    profileId: profileId ?? settings.profileId,
    force: Boolean(force),
  });

  const duplicate = result?.duplicates?.[0];
  const item = result?.items?.[0];
  if (duplicate && !item) {
    return {
      assetId: duplicate.asset_id,
      jobId: null,
      status: 'duplicate',
      message: '该图片已存在（SHA256 命中），未重复上传',
      ...(tabId ? { tabId } : {}),
    };
  }
  if (!item) throw new ApiError(result?.errors?.map((entry) => entry.error || entry.message || JSON.stringify(entry)).join('；') || '上传未返回素材，请检查服务端日志', 0);

  if (item.status === 'unprocessed' || item.status === 'saved') {
    return { assetId: item.id, jobId: null, status: 'pending', message: '图片已保存，未启用反推', asset: item };
  }
  // Track the asset, not the administrator-only jobs endpoint.
  const trackId = `${settings.baseUrl}|${item.id}`;
  await trackJob(trackId, { assetId: item.id, baseUrl: settings.baseUrl, tabId, source });
  return { assetId: item.id, jobId: null, status: 'processing', asset: item };
}


/**
 * 轮询任务直到 completed/failed，并把结果推送给发起页面。
 *
 * MV3 的 service worker 会在空闲约 30 秒后被回收，setInterval 也随之销毁，
 * 因此这里把待轮询任务写入 storage.local，由 vpl-badge 心跳 alarm 重新拉起。
 */
async function trackJob(jobId, meta) {
  if (activePolls.has(jobId)) return;
  const startedAt = meta.startedAt || Date.now();
  const entry = { ...meta, startedAt };
  activePolls.set(jobId, entry);
  await persistPolls();
  setBadge('…', '#2f6fed');
  schedulePollTick(jobId);
}

function schedulePollTick(jobId) {
  const entry = activePolls.get(jobId);
  if (!entry) return;
  entry.timer = setTimeout(() => pollJob(jobId), POLL_INTERVAL_MS);
}

async function pollJob(jobId) {
  const entry = activePolls.get(jobId);
  if (!entry) return;
  try {
    const settings = await getSettings();
    if (entry.baseUrl !== settings.baseUrl) { schedulePollTick(jobId); return; }
    const job = await fetchAsset(settings, entry.assetId);

    if (job?.status === 'completed') {
      const prompt = job.prompt_text || '';
      await chrome.storage.local.set({
        lastResult: {
          assetId: entry.assetId,
          jobId,
          status: 'completed',
          prompt,
          thumbnailUrl: job.thumbnail_url,
          at: Date.now(),
        },
      });
      await finishJob(jobId, { status: 'completed', ...entry, prompt, thumbnailUrl: job.thumbnail_url });
      return;
    }
    if (job?.status === 'failed') {
      await finishJob(jobId, { status: 'failed', ...entry, error: job.error_message || '分析失败' });
      return;
    }
    if (Date.now() - entry.startedAt > POLL_TIMEOUT_MS) {
      await finishJob(jobId, { status: 'timeout', ...entry });
      return;
    }
  } catch {
    if (Date.now() - entry.startedAt > POLL_TIMEOUT_MS) {
      await finishJob(jobId, { status: 'timeout', ...entry });
      return;
    }
  }
  schedulePollTick(jobId);
}

async function finishJob(jobId, payload) {
  const entry = activePolls.get(jobId);
  if (entry?.timer) clearTimeout(entry.timer);
  activePolls.delete(jobId);
  await persistPolls();

  const settings = await getSettings();
  if (!settings.silentMode) {
    const label = payload.status === 'completed' ? '分析完成' : payload.status === 'failed' ? '分析失败' : '任务超时';
    const body = payload.status === 'completed' ? '提示词已写入素材库' : payload.error || '请到网页端任务列表查看';
    notify(label, `素材 #${payload.assetId}：${body}`);
  }
  setBadge(payload.status === 'completed' ? '✓' : '!', payload.status === 'completed' ? '#1f9d55' : '#d94b4b');
  setTimeout(() => refreshBadge(), 6000);
  if (payload.tabId) {
    chrome.tabs.sendMessage(payload.tabId, { type: 'vpl-job-finished', payload }).catch(() => {});
  }
  refreshBadge();
}

/** 只持久化元数据，timer 句柄不入存储（不可序列化）。 */
let pollWrites = Promise.resolve();
async function persistPolls() {
  const write = async () => {
    const pending = {};
    for (const [id, entry] of activePolls) {
      pending[id] = { assetId: entry.assetId, tabId: entry.tabId, source: entry.source,
        startedAt: entry.startedAt, baseUrl: entry.baseUrl };
    }
    await chrome.storage.local.set({ pendingPolls: pending });
  };
  const next = pollWrites.then(write, write);
  pollWrites = next.catch(() => {});
  return next;
}

async function resumePolls() {
  const { pendingPolls = {} } = await chrome.storage.local.get('pendingPolls');
  for (const [id, meta] of Object.entries(pendingPolls)) {
    if (!activePolls.has(id) && meta.baseUrl) {
      activePolls.set(id, meta);
      schedulePollTick(id);
    }
  }
}

async function refreshBadge() {
  try {
    const settings = await getSettings();
    if (!settings.baseUrl || (!settings.token && !settings.apiKey)) {
      setBadge('', '#2f6fed');
      return;
    }
    const running = [...activePolls.values()].filter((entry) => entry.baseUrl === settings.baseUrl).length;
    setBadge(running ? String(running) : '', '#2f6fed');
  } catch {
    /* 离线时静默 */
  }
}

function setBadge(text, color) {
  try {
    chrome.action.setBadgeBackgroundColor({ color });
    chrome.action.setBadgeText({ text });
  } catch {
    /* action 不可用时忽略 */
  }
}

function notify(title, message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL(ICON_PATHS[128]),
      title,
      message,
    })?.catch(() => {});
  } catch {
    /* 通知权限被拒时忽略 */
  }
}

/**
 * 把各种来源统一成字节流：
 *  - content script 传回来的 dataURL / base64
 *  - 图片 URL：先试扩展侧 fetch（可用扩展的 hosts 权限与 cookie）
 *  - 失败则退回页面侧 canvas 抓取（页面有 canvas 污染限制时）
 */
async function resolveImageBytes({ url, base64, settings, tabId }) {
  if (base64) {
    const parsed = parseDataUrl(base64);
    if (parsed) return parsed;
  }
  if (!url) throw new ApiError('没有可采集的图片地址', 0);

  const { blob, contentType } = await fetchImageBlob(url, settings, tabId);
  if (!blob || blob.size === 0) throw new ApiError('图片内容为空，可能是懒加载占位图', 0);
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    filename: filenameFromUrl(url, contentType),
    contentType: contentType || 'image/jpeg',
  };
}

async function fetchImageBlob(url, settings, sourceTabId) {
  let fetchError = '';
  const absolute = url.startsWith('data:') ? null : url;
  if (absolute) {
    const imageUrl = new URL(absolute);
    if (!['http:', 'https:', 'blob:'].includes(imageUrl.protocol)) throw new ApiError('不支持的图片地址协议', 0);
    if (imageUrl.protocol !== 'blob:' && chrome.permissions?.contains) {
      const granted = await chrome.permissions.contains({ origins: [`${imageUrl.origin}/*`] });
      if (!granted) {
        throw new ApiError(`扩展没有读取图床 ${imageUrl.hostname} 的权限。请在扩展详情的「站点访问权限」中允许所有网站，然后刷新原网页重试。`, 0);
      }
    }
    // Public CDN images need no cookies. Never reuse a page's cached opaque image response.
    // Do not use no-cors: its opaque response cannot be read or uploaded.
    const publicCdn = imageUrl.hostname === 'pinimg.com' || imageUrl.hostname.endsWith('.pinimg.com');
    for (const credentials of publicCdn ? ['omit'] : ['omit', 'include']) {
      try {
        const response = await fetch(absolute, {
          credentials, cache: 'no-store', referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) { fetchError = `图床返回 HTTP ${response.status}`; continue; }
        const contentType = (response.headers.get('Content-Type') || '').split(';')[0].trim();
        if (!contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
          fetchError = `返回的不是图片（${contentType}）`;
          continue;
        }
        const blob = await response.blob();
        if (blob.size > 0) return { blob, contentType };
        fetchError = '图床返回空图片';
      } catch (error) {
        fetchError = error.name === 'TimeoutError' ? '读取图片超过 20 秒' : error.message;
      }
    }
  }

  // 退回：让页面自己用 canvas 读像素（同源图或带 CORS 头的图）。
  const tabId = sourceTabId;
  if (tabId) {
    const reply = await chrome.tabs
      .sendMessage(tabId, { type: 'vpl-grab-image', url, source: url })
      .catch(() => null);
    if (reply?.ok && reply.base64) {
      const parsed = parseDataUrl(reply.base64);
      if (parsed) return { blob: new Blob([parsed.bytes], { type: parsed.contentType }), contentType: parsed.contentType };
    }
  }
  if (url.startsWith('data:')) {
    const parsed = parseDataUrl(url);
    if (parsed) return { blob: new Blob([parsed.bytes], { type: parsed.contentType }), contentType: parsed.contentType };
  }
  throw new ApiError(`无法读取图片${fetchError ? '：' + fetchError : ''}。可尝试复制图片后，在扩展中点击「粘贴图片」。`, 0);
}

function parseDataUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return null;
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(value);
  if (!match) return null;
  const contentType = match[1] || 'image/jpeg';
  const payload = match[3];
  try {
    if (match[2]) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return { bytes, filename: filenameFromUrl(contentType, contentType), contentType };
    }
    return {
      bytes: new TextEncoder().encode(decodeURIComponent(payload)),
      filename: filenameFromUrl(contentType, contentType),
      contentType,
    };
  } catch {
    return null;
  }
}

function filenameFromUrl(url, contentType) {
  const extensionMap = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/avif': '.avif',
    'image/bmp': '.bmp',
  };
  let name = '';
  try {
    const parsed = new URL(url);
    name = decodeURIComponent(parsed.pathname.split('/').pop() || '');
  } catch {
    name = '';
  }
  const safe = name.replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').slice(0, 120);
  const fallbackExt = extensionMap[contentType] || '.jpg';
  if (!safe) return `capture_${Date.now()}${fallbackExt}`;
  if (!/\.(jpg|jpeg|png|webp|gif|avif|bmp)$/i.test(safe)) return `${safe}${fallbackExt}`;
  return safe;
}

// MV3 Worker 随时可能被回收，用 alarm 兜底做心跳：既刷新角标，也重新挂起丢失的轮询。
chrome.alarms?.create?.('vpl-badge', { periodInMinutes: 1 });
chrome.alarms?.onAlarm?.addListener(async (alarm) => {
  if (alarm.name !== 'vpl-badge') return;
  await pollsReady;
  await refreshBadge();
});

chrome.runtime.onStartup?.addListener(() => {
  pollsReady.then(refreshBadge);
});

// Worker 冷启动时也恢复一次（onStartup 只在浏览器启动时触发）。
const pollsReady = resumePolls();
pollsReady.catch(() => {});
