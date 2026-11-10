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

init();

async function init() {
  settings = await getSettings();
  el('baseUrl').value = settings.baseUrl || '';
  el('authMode').value = settings.authMode || 'token';
  el('username').value = settings.username || '';
  el('apiKey').value = settings.apiKey || '';
  el('showOnHover').checked = settings.showOnHover !== false;
  el('autoCollect').checked = settings.autoCollect !== false;
  el('silentMode').checked = Boolean(settings.silentMode);
  el('hoverDelay').value = settings.hoverDelay ?? 100;
  el('minImageSize').value = settings.minImageSize ?? 120;

  el('loginBtn').addEventListener('click', onLogin);
  el('testBtn').addEventListener('click', onTest);
  el('logoutBtn').addEventListener('click', onLogout);
  el('saveBtn').addEventListener('click', onSave);
  el('historyBtn').addEventListener('click', onImportFromWeb);
  el('copyPrompt').addEventListener('click', onCopyPrompt);
  el('provider').addEventListener('change', renderModels);
  el('authMode').addEventListener('change', () => {
    const isKey = el('authMode').value === 'apikey';
    el('apiKey').closest('.kv').querySelector('[for="username"]').style.opacity = isKey ? '.4' : '1';
  });

  await loadResult();
  if (settings.token || settings.apiKey) await loadResources();
  else setStatus('填写服务地址与账号后点击「登录并保存」', 'warn');
}

function setStatus(text, kind = '') {
  const node = el('status');
  node.textContent = text;
  node.className = `status ${kind}`.trim();
}

// ------------------------------------------------------------------ 连接与鉴权

async function onLogin() {
  const baseUrl = normalizeBaseUrl(el('baseUrl').value);
  if (!baseUrl) {
    setStatus('请填写服务地址', 'err');
    return;
  }
  const authMode = el('authMode').value;
  el('loginBtn').disabled = true;
  try {
    if (authMode === 'apikey') {
      const apiKey = el('apiKey').value.trim();
      if (!apiKey) throw new Error('请填写访问密钥');
      const candidate = { ...(await getSettings()), baseUrl, authMode, apiKey, token: '' };
      await health(candidate);
      await fetchCategories(candidate); // 顺手验证密钥可用
      settings = await saveSettings({ baseUrl: candidate.baseUrl, authMode: candidate.authMode, apiKey: candidate.apiKey, token: candidate.token, username: candidate.username });
      setStatus('密钥可用，已保存', 'ok');
    } else {
      const username = el('username').value.trim();
      const password = el('password').value;
      if (!username || !password) throw new Error('请填写账号与密码');
      const reply = await chrome.runtime.sendMessage({ type: 'vpl-login', payload: { username, password, baseUrl } });
      if (!reply?.ok) throw new Error(reply?.error || '登录失败');
      settings = await getSettings();
      el('password').value = '';
      setStatus(`已以 ${reply.data.username} 登录（token 24 小时有效）`, 'ok');
    }
    await loadResources();
  } catch (error) {
    setStatus(String(error?.message || error), 'err');
  } finally {
    el('loginBtn').disabled = false;
  }
}

async function onTest() {
  const baseUrl = normalizeBaseUrl(el('baseUrl').value);
  if (!baseUrl) {
    setStatus('请填写服务地址', 'err');
    return;
  }
  setStatus('正在测试…');
  try {
    const current = await getSettings();
    if (baseUrl !== current.baseUrl && el('authMode').value !== 'apikey') throw new Error('服务地址已改变，请先登录新服务');
    const saved = { ...current, baseUrl, authMode: el('authMode').value, apiKey: el('apiKey').value.trim() };
    const info = await health(saved);
    const rows = await fetchCategories(saved);
    setStatus(`连接成功：${info.service} · 可读分组 ${rows.length} 个`, 'ok');
  } catch (error) {
    setStatus(String(error?.message || error), 'err');
  }
}

async function onLogout() {
  settings = await saveSettings({ token: '', apiKey: '', username: '', role: '' });
  el('password').value = '';
  el('apiKey').value = '';
  setStatus('已清除本地凭据', 'warn');
}

/** 从已登录的网页端 localStorage 读取 token，省去在扩展里重复输入密码。 */
async function onImportFromWeb() {
  const base = normalizeBaseUrl(el('baseUrl').value);
  if (!base) {
    setStatus('请先填写服务地址', 'err');
    return;
  }
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((item) => {
    try { return new URL(item.url).origin === new URL(base).origin; } catch { return false; }
  });
  if (!tab?.id) {
    setStatus('请先在浏览器中打开该服务并完成登录，再回到这里点击导入', 'warn');
    return;
  }
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        token: window.localStorage.getItem('vpl_token') || '',
        user: window.localStorage.getItem('vpl_user') || '',
      }),
    });
    const { token, user } = injection?.result || {};
    if (!token) {
      setStatus('未在网页端检测到登录态，请先在网页登录', 'warn');
      return;
    }
    let username = '';
    try {
      username = JSON.parse(user)?.username || '';
    } catch {
      username = '';
    }
    const candidate = { ...(await getSettings()), baseUrl: base, authMode: 'token', token, username, apiKey: '' };
    await fetchCategories(candidate);
    settings = await saveSettings({ baseUrl: candidate.baseUrl, authMode: candidate.authMode, apiKey: candidate.apiKey, token: candidate.token, username: candidate.username });
    setStatus(`已导入登录态${username ? `（${username}）` : ''}`, 'ok');
    await loadResources();
  } catch (error) {
    setStatus(`导入失败：${error.message}`, 'err');
  }
}

// -------------------------------------------------------------------- 资源加载

async function loadResources() {
  settings = await getSettings();
  try {
    [categories, providers, profiles] = await Promise.all([
      fetchCategories(settings),
      fetchProviders(settings),
      fetchProfiles(settings),
    ]);
  } catch (error) {
    setStatus(`读取分组失败：${error.message}`, 'err');
    return;
  }
  renderCategories();
  renderProviders();
  renderProfiles();
  setStatus(settings.authMode === 'apikey' ? '已连接 · 访问密钥已保存在本机（不会因关闭浏览器丢失）' : '已连接 · 账号 token 有效期 24 小时，长期使用建议改用访问密钥', 'ok');
}

function renderCategories() {
  el('category').innerHTML = categories.length
    ? categories.map((c) => `<option value="${c.id}">${esc(c.name)}（${c.asset_count ?? 0}）</option>`).join('')
    : '<option value="">（暂无分组）</option>';
  const preferred = settings.categoryIds?.[0];
  if (preferred && categories.some((c) => c.id === preferred)) el('category').value = String(preferred);
}

function renderProviders() {
  el('provider').innerHTML =
    '<option value="">（不指定）</option>' +
    providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (settings.providerId && providers.some((p) => p.id === settings.providerId)) {
    el('provider').value = String(settings.providerId);
  }
  renderModels();
}

function renderModels() {
  const providerId = Number(el('provider').value) || null;
  const provider = providers.find((p) => p.id === providerId);
  const models = provider?.models?.length ? provider.models : provider?.model ? [provider.model] : [];
  el('model').innerHTML = models.length
    ? models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')
    : '<option value="">（默认模型）</option>';
  if (settings.modelName && models.includes(settings.modelName)) el('model').value = settings.modelName;
}

function renderProfiles() {
  el('profile').innerHTML =
    '<option value="">（使用服务端默认模板）</option>' +
    profiles.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (settings.profileId && profiles.some((p) => p.id === settings.profileId)) {
    el('profile').value = String(settings.profileId);
  }
}

async function onSave() {
  const categoryId = Number(el('category').value) || null;
  settings = await saveSettings({
    categoryIds: categoryId ? [categoryId] : [],
    providerId: Number(el('provider').value) || null,
    modelName: el('model').value || '',
    profileId: Number(el('profile').value) || null,
    showOnHover: el('showOnHover').checked,
    autoCollect: el('autoCollect').checked,
    silentMode: el('silentMode').checked,
    hoverDelay: clamp(Number(el('hoverDelay').value), 0, 1500, 100),
    minImageSize: clamp(Number(el('minImageSize').value), 0, 2000, 120),
  });
  toast('采集设置已保存；修改凭据请点击「登录并保存」', 'ok');
}

// -------------------------------------------------------------------- 最近结果

async function loadResult() {
  const { lastResult } = await chrome.storage.local.get('lastResult');
  if (!lastResult) {
    el('resultMeta').textContent = '还没有采集记录';
    return;
  }
  const when = new Date(lastResult.at || Date.now()).toLocaleString();
  el('resultMeta').textContent = `素材 #${lastResult.assetId} · ${when} · ${lastResult.status}`;
  el('resultText').value = lastResult.prompt || '（暂无提示词）';
}

async function onCopyPrompt() {
  const text = el('resultText').value;
  if (!text) return;
  await navigator.clipboard.writeText(text);
  toast('已复制', 'ok');
}

// ------------------------------------------------------------------------ 工具

function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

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
