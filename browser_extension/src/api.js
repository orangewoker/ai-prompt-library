/**
 * AI Prompt Library 采集器 —— 与自建服务通信的 API 客户端。
 *
 * 服务地址形如 http://127.0.0.1:8765（不要带 /api/v1）。
 * 鉴权沿用网页端的两条链路：
 *   1) 账号态  Authorization: Bearer <token>
 *   2) 密钥态  X-API-Key: <comfyui key>
 * 与 backend/app/security.py 的 require_auth 完全一致。
 */

export const DEFAULTS = {
  baseUrl: 'http://127.0.0.1:8765',
  authMode: 'token', // 'token' | 'apikey'
  token: '',
  apiKey: '',
  username: '',
  role: '',
  categoryIds: [],
  providerId: null,
  modelName: '',
  profileId: null,
  // 与 popup/options 的 `settings.autoCollect !== false` 语义保持一致：
  // 未设置时视为开启，点击悬浮按钮直接采集。
  autoCollect: true,
  showOnHover: true,
  hoverDelay: 100,
  minImageSize: 120,
  silentMode: false,
};

/** 规范服务地址：去空白、去尾部斜杠、剥掉误填的 /api/v1 与具体接口后缀。 */
export function normalizeBaseUrl(value) {
  let result = String(value || '').trim();
  if (!result) return '';
  if (!/^https?:\/\//i.test(result)) result = `http://${result}`;
  while (result.endsWith('/')) result = result.slice(0, -1);
  for (const suffix of ['/api/v1', '/api']) {
    if (result.toLowerCase().endsWith(suffix)) {
      result = result.slice(0, -suffix.length);
      break;
    }
  }
  return result;
}

export async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(stored.settings || {}) };
}

// Web Locks serializes read-modify-write across popup, options and worker.
let settingsQueue = Promise.resolve();
export async function saveSettings(patch) {
  const write = async () => {
    const current = await getSettings();
    const next = { ...current, ...patch };
    next.baseUrl = normalizeBaseUrl(next.baseUrl) || DEFAULTS.baseUrl;
    await chrome.storage.local.set({ settings: next });
    return next;
  };
  if (globalThis.navigator?.locks) return navigator.locks.request('vpl-settings', write);
  const pending = settingsQueue.then(write, write);
  settingsQueue = pending.catch(() => {});
  return pending;
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function authHeaders(settings) {
  if (settings.authMode === 'apikey' && settings.apiKey) {
    return { 'X-API-Key': settings.apiKey };
  }
  if (settings.token) return { Authorization: `Bearer ${settings.token}` };
  if (settings.apiKey) return { 'X-API-Key': settings.apiKey };
  return {};
}

/** 手写 multipart/form-data，避免 content script 里依赖 FormData + fetch 的兼容差异。 */
function buildMultipart(fields, file) {
  const boundary = `----VPLBoundary${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const chunks = [];
  const encoder = new TextEncoder();

  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\n` +
        `Content-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  chunks.push(file.bytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    body.set(part, offset);
    offset += part.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function parseError(response) {
  let detail = '';
  try {
    const text = await response.text();
    try {
      const body = JSON.parse(text);
      detail = body?.detail ? String(body.detail) : text.slice(0, 300);
    } catch {
      detail = text.slice(0, 300);
    }
  } catch {
    detail = '';
  }
  if (response.status === 401) return '凭据无效或账号登录已过期（有效期 24 小时）；本地凭据未删除。请重新登录，或改用长期访问密钥。';
  return detail || `服务器请求失败（${response.status}）`;
}

export async function request(settings, path, { method = 'GET', body, query } = {}) {
  const base = normalizeBaseUrl(settings.baseUrl);
  if (!base) throw new ApiError('尚未配置服务地址', 0);
  const url = new URL(`${base}${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
  }
  const headers = { Accept: 'application/json', ...authHeaders(settings) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(url.toString(), {
      method,
      signal: AbortSignal.timeout(20000),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError(`无法连接服务（${base}）：${error.message}`, 0);
  }
  if (!response.ok) throw new ApiError(await parseError(response), response.status);
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export async function login(settings, username, password) {
  const base = normalizeBaseUrl(settings.baseUrl);
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) throw new ApiError(await parseError(response), response.status);
  return response.json();
}

export async function fetchCategories(settings) {
  const rows = await request(settings, '/api/v1/categories', { query: { enabled_only: 'true' } });
  return Array.isArray(rows) ? rows : [];
}

export async function fetchProviders(settings) {
  const rows = await request(settings, '/api/v1/providers');
  return Array.isArray(rows) ? rows.filter((item) => item.enabled) : [];
}

export async function fetchProfiles(settings) {
  const rows = await request(settings, '/api/v1/prompt-profiles');
  return Array.isArray(rows) ? rows.filter((item) => item.enabled) : [];
}

/** 服务端没有单任务查询接口，列表后按 id 过滤；失败返回 null 而不抛错。 */
export async function fetchJob(settings, jobId) {
  const rows = await request(settings, '/api/v1/jobs').catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.find((row) => row.id === jobId) || null;
}

/** 取某素材最近一条任务（服务端按 created_at desc 返回）。 */
export async function fetchJobForAsset(settings, assetId) {
  const rows = await request(settings, '/api/v1/jobs').catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows
    .filter((row) => row.asset_id === assetId)
    .sort((a, b) => b.id - a.id)[0] || null;
}

export async function fetchAsset(settings, assetId) {
  return request(settings, `/api/v1/assets/${assetId}`);
}

/**
 * 上传单张图片。图片以原始字节提交，服务端会统一压缩为最长边 1024 的 JPEG
 * 并生成 WEBP 缩略图，因此这里不需要在浏览器侧做缩放。
 */
export async function uploadImage(settings, { bytes, filename, contentType, categoryId, providerId, modelName, profileId, force }) {
  const base = normalizeBaseUrl(settings.baseUrl);
  const fields = {
    mode: providerId ? 'analyze' : 'image_only',
    category_id: categoryId,
    provider_id: providerId ?? '',
    model_name: modelName || '',
    prompt_profile_id: profileId ?? '',
    force: force ? 'true' : 'false',
  };
  const { body, contentType: multipartType } = buildMultipart(fields, {
    field: 'files',
    filename: filename || 'capture.jpg',
    contentType: contentType || 'image/jpeg',
    bytes,
  });
  let response;
  try {
    response = await fetch(`${base}/api/v1/assets/upload`, {
      method: 'POST',
      signal: AbortSignal.timeout(25000),
      headers: { ...authHeaders(settings), 'Content-Type': multipartType },
      body,
    });
  } catch (error) {
    throw new ApiError(`上传失败或等待超时：${error.message}。请检查素材库是否已收到图片，避免重复上传`, 0);
  }
  if (!response.ok) throw new ApiError(await parseError(response), response.status);
  return response.json();
}

export async function health(settings) {
  return request(settings, '/api/v1/health');
}
