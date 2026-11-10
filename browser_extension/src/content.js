/* AI Prompt Library 采集器 —— 页面悬浮采集按钮。
 *
 * 设计要点：
 *  - 全部 UI 挂在 Shadow DOM 里，避免被站点 CSS 污染，也不污染站点；
 *  - 用 mouseover 事件委托 + 元素尺寸/可视性判定，懒加载与动态插入的图都能捕获；
 *  - 大图上直接点击按钮 = 用默认模板与分组静默执行；按住 Shift 点击 = 打开选择面板；
 *  - 页面快捷键 Alt+S 采集鼠标当前指向的图。
 */

(() => {
  if (window.__vplCollectorInjected) return;
  window.__vplCollectorInjected = true;

  const HOST_ID = 'vpl-collector-root';
  const SUPPORTED_EXT = /\.(jpe?g|png|webp|gif|avif|bmp)(\?|#|$)/i;

  let settings = { showOnHover: true, hoverDelay: 100, minImageSize: 120 };
  let dockPosition = null;
  let drag = null;
  let suppressClick = false;
  let resultCard = null;
  let activeAssetId = null;
  let waiting = false;
  const finished = new Map();
  let categories = [];
  let providers = [];
  let profiles = [];
  let host = null;
  let shadow = null;
  let button = null;
  let panel = null;
  let toast = null;
  let currentImg = null;
  let hoverTimer = null;
  let hideTimer = null;
  let followRaf = 0;
  let buttonPosition = { x: 0, y: 0 };
  const BUTTON_SIZE = 36;

  const state = {
    busy: false,
    lastHovered: null,
  };


  async function init() {
    // Build UI before any network request; offline/expired login must not hide controls.
    buildUi();
    bindEvents();
    buttonPosition = { x: window.innerWidth - 64, y: 160 };
    placeButton();
    button.classList.add('vpl-visible');
    chrome.storage.local.get(['settings', 'collectorPosition']).then((saved) => {
      settings = { ...settings, ...(saved.settings || {}) };
      if (saved.collectorPosition && Number.isFinite(saved.collectorPosition.x) && Number.isFinite(saved.collectorPosition.y)) {
        dockPosition = saved.collectorPosition;
        buttonPosition = dockPosition;
        placeButton();
      }
      if (settings.showOnHover === false) hideButton();
    }).catch(() => {});
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === 'local' && changes.settings) {
        settings = { ...settings, ...changes.settings.newValue };
        if (settings.showOnHover === false && !waiting) hideButton();
        else button.classList.add('vpl-visible');
      }
    });
    await loadSettings();
    send({ type: 'vpl-refresh-badge' }).catch(() => {});
    refreshRemoteData();
  }

  /**
   * 每次都从后台重新读取设置。
   *
   * content script 的生命周期跟页面一样长，而用户随时可能去弹窗里改分组/模板，
   * 所以不能在加载时快照一次 settings —— 那样改完设置回来点击仍然是旧值。
   */
  async function loadSettings() {
    const reply = await send({ type: 'vpl-bootstrap' }).catch(() => null);
    if (reply?.ok && reply.data) applyBootstrap(reply.data);
    return settings;
  }

  function applyBootstrap(data) {
    if (Array.isArray(data.categories)) categories = data.categories;
    if (data.settings) settings = { ...data.settings };
    return settings;
  }

  function send(message) {
    return chrome.runtime.sendMessage(message);
  }

  async function refreshRemoteData() {
    const reply = await send({ type: 'vpl-collect-refresh' }).catch(() => null);
    if (reply?.ok && reply.data) {
      categories = reply.data.categories || categories;
      providers = reply.data.providers || [];
      profiles = reply.data.profiles || [];
      renderPanelOptions();
    }
  }

  // ---------------------------------------------------------------- UI 构建

  function buildUi() {
    if (document.getElementById(HOST_ID)) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;';
    shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    shadow.appendChild(style);

    button = document.createElement('button');
    button.className = 'vpl-btn';
    button.type = 'button';
    button.title = '拖动可移动；先指向图片再点击采集；Shift 点击设置';
    button.innerHTML = '<span class="vpl-tip">采集</span>';
    button.addEventListener('click', onButtonClick, true);
    button.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    button.addEventListener('mouseleave', scheduleHide);
    shadow.appendChild(button);
    bindDrag();

    panel = document.createElement('div');
    panel.className = 'vpl-panel';
    panel.innerHTML = PANEL_TEMPLATE;
    shadow.appendChild(panel);
    bindPanel();

    toast = document.createElement('div');
    toast.className = 'vpl-toast';
    shadow.appendChild(toast);
    resultCard = document.createElement('div');
    resultCard.className = 'vpl-result';
    resultCard.innerHTML = '<header><div class="vpl-result-heading"><span class="vpl-result-eyebrow">PROMPT LIBRARY</span><strong class="vpl-result-title">采集结果</strong></div><button class="vpl-result-close" type="button">收起</button></header><textarea class="vpl-result-text" aria-label="提示词或任务状态" readonly></textarea><button class="vpl-result-copy" type="button">复制完整提示词</button>';
    resultCard.querySelector('.vpl-result-close').addEventListener('click', () => {
      resultCard.classList.remove('vpl-visible');
    });
    resultCard.querySelector('.vpl-result-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(resultCard.querySelector('.vpl-result-text').value);
        showToast('提示词已复制', 'ok');
      } catch { showToast('复制被浏览器阻止，请在文本框中选中复制', 'error'); }
    });
    shadow.appendChild(resultCard);

    (document.body || document.documentElement).appendChild(host);
  }

  const PANEL_TEMPLATE = `
    <div class="vpl-panel-head">
      <span class="vpl-panel-title">采集到提示词库</span>
      <span class="vpl-panel-close" title="关闭">✕</span>
    </div>
    <div class="vpl-panel-body">
      <label class="vpl-field">
        <span>分组</span>
        <select class="vpl-category"></select>
      </label>
      <label class="vpl-field">
        <span>AI 服务</span>
        <select class="vpl-provider"></select>
      </label>
      <label class="vpl-field">
        <span>模型</span>
        <select class="vpl-model"></select>
      </label>
      <label class="vpl-field">
        <span>反推模板</span>
        <select class="vpl-profile"></select>
      </label>
      <label class="vpl-check">
        <input type="checkbox" class="vpl-force" />
        <span>忽略重复，强制重新上传</span>
      </label>
      <label class="vpl-check">
        <input type="checkbox" class="vpl-default" />
        <span>记住为默认选择</span>
      </label>
    </div>
    <div class="vpl-panel-foot">
      <button class="vpl-primary vpl-submit" type="button">开始采集分析</button>
    </div>
    <div class="vpl-panel-hint"></div>
  `;

  function bindPanel() {
    panel.querySelector('.vpl-panel-close').addEventListener('click', hidePanel);
    panel.querySelector('.vpl-submit').addEventListener('click', submitPanel);
    panel.querySelector('.vpl-provider').addEventListener('change', renderModelOptions);
    panel.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    panel.addEventListener('mouseleave', scheduleHide);
  }

  function renderPanelOptions() {
    renderCategoryOptions();
    renderProviderOptions();
    renderProfileOptions();
  }

  function renderCategoryOptions() {
    const select = panel.querySelector('.vpl-category');
    const preferred = settings?.categoryIds?.[0];
    if (!categories.length) {
      select.innerHTML = '<option value="">（未读取到分组，请检查登录状态）</option>';
      return;
    }
    select.innerHTML = categories
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}（${c.asset_count ?? 0}）</option>`)
      .join('');
    if (preferred && categories.some((c) => c.id === preferred)) select.value = String(preferred);
  }

  function renderProviderOptions() {
    const select = panel.querySelector('.vpl-provider');
    select.innerHTML =
      '<option value="">（不指定，稍后到网页端分析）</option>' +
      providers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
    if (settings?.providerId && providers.some((p) => p.id === settings.providerId)) {
      select.value = String(settings.providerId);
    }
    renderModelOptions();
  }

  function renderModelOptions() {
    const providerId = Number(panel.querySelector('.vpl-provider').value) || null;
    const select = panel.querySelector('.vpl-model');
    const provider = providers.find((p) => p.id === providerId);
    const models = provider?.models?.length ? provider.models : provider?.model ? [provider.model] : [];
    if (!models.length) {
      select.innerHTML = '<option value="">（默认模型）</option>';
      return;
    }
    select.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    const preferred = settings?.modelName;
    if (preferred && models.includes(preferred)) select.value = preferred;
  }

  function renderProfileOptions() {
    const select = panel.querySelector('.vpl-profile');
    select.innerHTML =
      '<option value="">（使用服务端默认模板）</option>' +
      profiles.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
    if (settings?.profileId && profiles.some((p) => p.id === settings.profileId)) {
      select.value = String(settings.profileId);
    }
  }

  // ------------------------------------------------------------ 事件与定位

  function bindEvents() {
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mousemove', onMouseMove, true);
    // 滚动/尺寸变化由 startFollowLoop 的 rAF 处理；这里只在面板打开时同步面板位置。
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', () => {
      placeButton();
      hidePanel();
    });
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message?.type === 'vpl-capture-state') {
        const { status, text, assetId } = message.payload;
        activeAssetId = assetId;
        const pending = status === 'busy' || (status === 'ok' && /正在后台反推/.test(text));
        setActivity(pending ? (assetId ? '反推' : '上传') : '采集', pending);
        showResult(status === 'error' ? '采集失败' : '采集状态', text);
        if (assetId && finished.has(assetId)) onJobFinished(finished.get(assetId));
        sendResponse({ ok: true });
        return;
      }
      if (message?.type === 'vpl-job-finished') onJobFinished(message.payload);
      if (message?.type === 'vpl-collect-hovered') {
        const target = state.lastHovered || currentImg;
        if (target) collect(target, { silent: true });
        sendResponse?.({ ok: true });
      }
      if (message?.type === 'vpl-collect-visible') {
        collectVisible(message.payload || {}).then(sendResponse);
        return true;
      }
      if (message?.type === 'vpl-grab-image') {
        grabImage(message.url).then(sendResponse);
        return true;
      }
      return undefined;
    });
  }

  /** 视口变化时面板会脱离图片，直接收起，避免面板停在半空。 */
  function onViewportChange() {
    if (panel?.classList.contains('vpl-visible')) hidePanel();
  }

  function onMouseOver(event) {
    if (event.composedPath?.().includes(host)) return;
    const img = imageAt(event);
    if (!img) return;
    state.lastHovered = img;
    if (settings.showOnHover === false || waiting || state.busy || drag) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => showButtonFor(img), settings.hoverDelay ?? 100);
  }

  function onMouseMove(event) {
    if (event.composedPath?.().includes(host) || waiting || state.busy || drag) return;
    if (button && button.classList.contains('vpl-visible')) {
      // 鼠标离开图片区域进入按钮时不要隐藏。
      const img = imageAt(event);
      if (!img && event.target !== button) scheduleHide(240);
      else if (img) {
        currentImg = img;
        clearTimeout(hideTimer);
        positionFor(img);
      }
    }
  }

  // Pinterest and other sites place overlays on top of <img> elements.
  function imageAt(event) {
    const direct = findImage(event.target);
    if (direct) return direct;
    const stack = document.elementsFromPoint?.(event.clientX, event.clientY) || [];
    for (const node of stack) {
      if (node.tagName === 'IMG' && isValidImage(node)) return node;
    }
    return null;
  }

  function placeButton() {
    buttonPosition = {
      x: Math.max(8, Math.min(buttonPosition.x, window.innerWidth - BUTTON_SIZE - 8)),
      y: Math.max(8, Math.min(buttonPosition.y, window.innerHeight - BUTTON_SIZE - 8)),
    };
    button.style.left = `${buttonPosition.x}px`;
    button.style.top = `${buttonPosition.y}px`;
    if (resultCard?.classList.contains('vpl-visible')) {
      const width = Math.min(360, window.innerWidth - 16);
      // Keep results below the icon; move the icon up if near the bottom.
      const cardHeight = Math.min(resultCard.classList.contains('vpl-result-compact') ? 168 : 320, window.innerHeight - BUTTON_SIZE - 24);
      buttonPosition.y = Math.min(buttonPosition.y, Math.max(8, window.innerHeight - cardHeight - BUTTON_SIZE - 16));
      button.style.top = `${buttonPosition.y}px`;
      resultCard.style.width = `${width}px`;
      resultCard.style.maxHeight = `${cardHeight}px`;
      resultCard.style.left = `${Math.max(8, Math.min(buttonPosition.x, window.innerWidth - width - 8))}px`;
      resultCard.style.top = `${buttonPosition.y + BUTTON_SIZE + 8}px`;
    }
  }

  function bindDrag() {
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      suppressClick = false;
      drag = { x: event.clientX, y: event.clientY, start: { ...buttonPosition }, moved: false };
      button.setPointerCapture(event.pointerId);
      event.stopPropagation();
    });
    button.addEventListener('pointermove', (event) => {
      if (!drag) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      suppressClick = true;
      stopFollowLoop();
      buttonPosition = { x: drag.start.x + dx, y: drag.start.y + dy };
      placeButton();
      dockPosition = { ...buttonPosition };
    });
    const end = () => {
      if (drag?.moved) chrome.storage.local.set({ collectorPosition: dockPosition }).catch(() => {});
      drag = null;
    };
    button.addEventListener('pointerup', end);
    button.addEventListener('pointercancel', end);
    button.addEventListener('lostpointercapture', end);
  }

  function setActivity(label, spinning) {
    waiting = spinning;
    button.classList.remove('vpl-working');
    if (spinning) button.classList.add('vpl-working');
    button.querySelector('.vpl-tip').textContent = label;
    button.setAttribute('aria-busy', String(spinning));
    button.classList.add('vpl-visible');
    stopFollowLoop();
    placeButton();
  }

  function showResult(title, text, copyable = false) {
    resultCard.querySelector('.vpl-result-title').textContent = title;
    resultCard.querySelector('.vpl-result-text').value = text;
    resultCard.querySelector('.vpl-result-copy').disabled = !copyable;
    resultCard.classList.remove('vpl-result-compact', 'vpl-result-pending');
    if (!copyable) resultCard.classList.add('vpl-result-compact');
    if (waiting) resultCard.classList.add('vpl-result-pending');
    resultCard.classList.add('vpl-visible');
    button.classList.add('vpl-visible');
    placeButton();
  }

  function findImage(node) {
    let el = node;
    while (el && el !== document.body && el.nodeType === 1) {
      if (el.tagName === 'IMG') return isValidImage(el) ? el : null;
      const bg = getComputedStyle(el).backgroundImage;
      if (bg && bg !== 'none' && /^url\(/.test(bg) && isValidBackground(el)) {
        el.dataset.vplBg = bg;
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  function isValidImage(img) {
    const min = settings?.minImageSize ?? 120;
    const rect = img.getBoundingClientRect();
    const width = rect.width || img.naturalWidth || 0;
    const height = rect.height || img.naturalHeight || 0;
    if (width < min || height < min) return false;
    if (img.dataset?.vplSkip === '1') return false;
    const src = img.currentSrc || img.src || '';
    if (!src) return false;
    if (src.startsWith('data:image/svg')) return false;
    return src.startsWith('data:') || src.startsWith('blob:') || /^(https?:)?\/\//.test(src) || SUPPORTED_EXT.test(src);
  }

  function isValidBackground(el) {
    const min = settings?.minImageSize ?? 120;
    const rect = el.getBoundingClientRect();
    return rect.width >= min && rect.height >= min;
  }

  /**
   * 把按钮钉在图片可视区域内的右上角。
   *
   * 要点：只用 rect 的左上角判断图片是否在视口内，然后按「图片右上角」对齐，
   * 最后再把坐标夹紧到视口范围，避免图片被裁切时按钮跑到图片外面漂移。
   */
  function positionFor(img) {
    if (!button) return;
    if (dockPosition || drag || waiting || state.busy || resultCard?.classList.contains('vpl-visible')) {
      if (dockPosition && !drag) buttonPosition = { ...dockPosition };
      placeButton();
      return;
    }
    const rect = img.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;

    const size = BUTTON_SIZE;
    const margin = 8;

    // 以图片右上角为锚点
    let left = rect.right - size - margin;
    let top = rect.top + margin;

    // 图片顶部被裁掉时（rect.top < 0），贴到图片可见部分的顶部
    if (top < margin) top = Math.max(margin, rect.top + margin);
    // 图片底部不足以容纳按钮时，贴到可见区域底部
    if (top + size > Math.min(rect.bottom, window.innerHeight) - margin) {
      top = Math.min(rect.bottom, window.innerHeight) - size - margin;
    }
    // 水平方向同理：始终留在图片横向可见范围内
    if (left < margin) left = Math.max(margin, rect.left + margin);
    if (left + size > Math.min(rect.right, window.innerWidth) - margin) {
      left = Math.min(rect.right, window.innerWidth) - size - margin;
    }

    // 最终夹紧到视口，保证任何情况下都不飘出可视区
    left = Math.max(margin, Math.min(left, window.innerWidth - size - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - size - margin));

    buttonPosition = { x: left, y: top };
    // 用 left/top 而不是 transform，避免与 hover 的 scale 动画互相覆盖。
    button.style.left = `${left}px`;
    button.style.top = `${top}px`;
  }

  function showButtonFor(img) {
    if (waiting || state.busy || drag) return;
    currentImg = img;
    buildUi();
    positionFor(img);
    button.classList.add('vpl-visible');
    startFollowLoop();
    clearTimeout(hideTimer);
  }

  /**
   * 跟随循环：滚动、图片懒加载撑开、布局变化都会让 rect 改变，
   * 单次定位不够，用 rAF 在按钮可见期间持续校正。
   */
  function startFollowLoop() {
    if (followRaf) return;
    const tick = () => {
      followRaf = 0;
      if (!currentImg || !button?.classList.contains('vpl-visible')) return;
      if (waiting || resultCard?.classList.contains('vpl-visible') || dockPosition) { placeButton(); return; }
      if (!currentImg.isConnected) {
        hideButton();
        hidePanel();
        return;
      }
      positionFor(currentImg);
      followRaf = requestAnimationFrame(tick);
    };
    followRaf = requestAnimationFrame(tick);
  }

  function stopFollowLoop() {
    if (followRaf) cancelAnimationFrame(followRaf);
    followRaf = 0;
  }

  function scheduleHide(delay = 300) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (settings.showOnHover !== false || waiting || state.busy || drag || resultCard?.classList.contains('vpl-visible') || panel?.classList.contains('vpl-visible')) return;
      hideButton();
    }, delay);
  }

  function hideButton() {
    button?.classList.remove('vpl-visible');
    stopFollowLoop();
  }

  function hidePanel() {
    panel?.classList.remove('vpl-visible');
    scheduleHide(120);
  }

  // ---------------------------------------------------------------- 采集流程

  async function onButtonClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (suppressClick) { suppressClick = false; return; }
    if (waiting || state.busy) { showToast('正在处理，请等待当前任务完成'); return; }
    const img = currentImg || state.lastHovered;
    if (!img) { showToast('先将鼠标移到要采集的图片上，再点击此按钮；可拖动按钮避开内容', 'info', 5000); return; }
    if (event.shiftKey || settings?.autoCollect === false) {
      openPanel();
      return;
    }
    await collect(img);
  }

  function openPanel() {
    if (!currentImg) return;
    renderPanelOptions();
    panel.querySelector('.vpl-force').checked = false;
    panel.classList.add('vpl-visible');

    // 面板优先贴在按钮左侧；左侧空间不足时改为右侧，再不行就夹紧到视口。
    const rect = button.getBoundingClientRect();
    const width = panel.offsetWidth || 296;
    const height = panel.offsetHeight || 300;
    let left = rect.left - width - 10;
    if (left < 8) left = rect.right + 10;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    let top = rect.top;
    if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8);
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(8, top)}px`;
    clearTimeout(hideTimer);
  }

  async function submitPanel() {
    const categoryId = Number(panel.querySelector('.vpl-category').value);
    const providerId = Number(panel.querySelector('.vpl-provider').value) || null;
    const modelName = panel.querySelector('.vpl-model').value || '';
    const profileId = Number(panel.querySelector('.vpl-profile').value) || null;
    const force = panel.querySelector('.vpl-force').checked;
    const remember = panel.querySelector('.vpl-default').checked;
    if (!categoryId) {
      showToast('请先选择一个分组', 'error');
      return;
    }
    if (remember) {
      await send({
        type: 'vpl-persist-settings',
        payload: { categoryIds: [categoryId], providerId, modelName, profileId },
      }).catch(() => {});
      settings = { ...(settings || {}), categoryIds: [categoryId], providerId, modelName, profileId };
    }
    hidePanel();
    await collect(currentImg, { categoryId, providerId, modelName, profileId, force });
  }

  /**
   * 把图片交给后台：优先用 canvas 取字节（最忠实原图），
   * canvas 被 CORS 污染时退回只传 URL，由后台带 cookie 重新抓取。
   */
  async function collect(img, overrides = {}) {
    if (!img || state.busy) return;
    state.busy = true;
    activeAssetId = null;
    resultCard.classList.remove('vpl-visible');
    setActivity('上传', true);
    showToast('正在采集…', 'info', 1500);
    markCollecting(img, true);

    try {
      const packed = packImage(img);

      // 点击瞬间重新拉一次设置与分类，避免用到页面加载时的旧快照。
      const fresh = await loadSettings();
      if (!categories.length) await refreshRemoteData();

      const categoryId =
        overrides.categoryId ||
        fresh?.categoryIds?.[0] ||
        categories[0]?.id ||
        null;

      if (!categoryId) {
        // 分类列表为空通常是没登录或服务不可达，给出可行动的原因而不是笼统报错。
        const reason = categories.length === 0 ? '读取不到分组，请检查扩展是否已登录、服务是否可达' : '未选择分组，请点击扩展图标选择';
        throw new Error(reason);
      }

      const reply = await send({
        type: 'vpl-capture',
        payload: {
          url: packed.url,
          base64: packed.base64,
          categoryId: Number(categoryId),
          providerId: overrides.providerId ?? fresh?.providerId ?? null,
          modelName: overrides.modelName ?? fresh?.modelName ?? '',
          profileId: overrides.profileId ?? fresh?.profileId ?? null,
          force: Boolean(overrides.force),
        },
      });
      if (!reply?.ok) throw new Error(reply?.error || '采集失败');
      activeAssetId = reply.assetId;
      if (reply.status === 'duplicate') {
        setActivity('采集', false);
        showResult('图片已存在', `素材 #${reply.assetId || '受限'} 已存在，没有重复上传。请在素材库查看已有提示词。`);
      } else if (reply.status === 'pending') {
        setActivity('采集', false);
        showResult('图片已保存', `素材 #${reply.assetId} 已保存，未指定 AI 服务，本次未反推。Shift 点击按钮可选择 AI 服务。`);
      } else {
        setActivity('反推', true);
        showResult(`素材 #${reply.assetId} · 反推中`, '图片已上传，正在等待服务端生成提示词…');
        if (finished.has(reply.assetId)) onJobFinished(finished.get(reply.assetId));
      }
    } catch (error) {
      setActivity('采集', false);
      showResult('采集失败', String(error?.message || error));
      showToast(String(error?.message || error), 'error', 5000);
    } finally {
      state.busy = false;
      markCollecting(img, false);
    }
  }

  /** 批量采集当前视口内的图片，逐张串行提交避免打爆服务端队列。 */
  async function collectVisible(overrides = {}) {
    // 弹窗可能在页面打开很久之后才改设置，这里同样重新读取。
    const fresh = overrides.categoryId ? settings : await loadSettings();
    if (!categories.length) await refreshRemoteData();
    const min = fresh?.minImageSize ?? 120;
    const seen = new Set();
    const targets = [];
    for (const img of document.images) {
      if (!isValidImage(img)) continue;
      const rect = img.getBoundingClientRect();
      const visible = rect.bottom > 0 && rect.top < window.innerHeight && rect.width >= min && rect.height >= min;
      if (!visible) continue;
      const key = img.currentSrc || img.src;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      targets.push(img);
    }
    if (!targets.length) return { ok: false, error: '当前视口内没有可采集的图片' };

    const limit = 20;
    let count = 0;
    let failed = 0;
    for (const img of targets.slice(0, limit)) {
      try {
        const packed = packImage(img);
        const categoryId = overrides.categoryId || fresh?.categoryIds?.[0] || categories[0]?.id;
        if (!categoryId) return { ok: false, error: '未选择分组' };
        const reply = await send({
          type: 'vpl-capture',
          payload: {
            url: packed.url,
            base64: packed.base64,
            categoryId: Number(categoryId),
            providerId: overrides.providerId ?? fresh?.providerId ?? null,
            modelName: overrides.modelName ?? fresh?.modelName ?? '',
            profileId: overrides.profileId ?? fresh?.profileId ?? null,
            force: Boolean(overrides.force),
          },
        });
        if (reply?.ok) count += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
    const suffix = targets.length > limit ? `（仅前 ${limit} 张）` : '';
    const failNote = failed ? `，${failed} 张失败` : '';
    showToast(`已提交 ${count} 张图片${failNote}${suffix}`, count ? 'ok' : 'error', 5000);
    return { ok: true, count, failed, total: targets.length, limited: targets.length > limit };
  }

  function packImage(el) {
    if (el.tagName === 'IMG') {
      const url = el.currentSrc || el.src || '';
      const fromCanvas = readCanvas(el);
      return { url, base64: fromCanvas };
    }
    const bgUrl = extractBackgroundUrl(el.dataset.vplBg || getComputedStyle(el).backgroundImage);
    const fromCanvas = readCanvas(el);
    return { url: bgUrl, base64: fromCanvas };
  }

  function extractBackgroundUrl(value) {
    const match = /url\((['"]?)(.*?)\1\)/.exec(value || '');
    return match ? match[2] : '';
  }

  function readCanvas(el) {
    try {
      const canvas = document.createElement('canvas');
      const width = el.naturalWidth || el.clientWidth || el.offsetWidth;
      const height = el.naturalHeight || el.clientHeight || el.offsetHeight;
      if (!width || !height) return '';
      const maxSide = 2048;
      const scale = Math.min(1, maxSide / Math.max(width, height));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
      // 被 CORS 污染的 canvas 在这里会抛 SecurityError。
      return canvas.toDataURL('image/jpeg', 0.92);
    } catch {
      return '';
    }
  }

  /** 后台请求的兜底通道：页面侧抓图并回传 dataURL。 */
  function grabImage(url) {
    const img = [...document.images].find((item) => item.currentSrc === url || item.src === url);
    if (!img) return Promise.resolve({ ok: false, error: '页面中找不到该图片元素' });
    const base64 = readCanvas(img);
    return Promise.resolve(base64 ? { ok: true, base64 } : { ok: false, error: 'canvas 读取失败' });
  }

  function markCollecting(img, active) {
    if (img?.tagName !== 'IMG') return;
    img.style.outline = active ? '2px solid #2f6fed' : '';
    img.style.outlineOffset = active ? '1px' : '';
  }

  function onJobFinished(payload) {
    finished.set(payload.assetId, payload);
    if (finished.size > 40) finished.delete(finished.keys().next().value);
    // A completion for another image must not replace the currently uploading image.
    if (state.busy && activeAssetId === null) return;
    if (activeAssetId !== null && payload.assetId !== activeAssetId) return;
    activeAssetId = payload.assetId;
    setActivity('采集', false);
    if (payload.status === 'completed') {
      showResult(`素材 #${payload.assetId} · 反推完成`, payload.prompt || '服务端返回了空提示词，请到素材库检查。', Boolean(payload.prompt));
    } else {
      showResult(`素材 #${payload.assetId} · ${payload.status === 'timeout' ? '等待超时' : '反推失败'}`, payload.error || '请到素材库查看任务状态；已上传图片不会被删除。');
    }
  }

  function showToast(text, kind = 'info', duration = 3000) {
    if (!toast) return;
    toast.textContent = text;
    toast.className = `vpl-toast vpl-toast-${kind} vpl-visible`;
    toast.style.left = '16px';
    toast.style.top = '16px';
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('vpl-visible'), duration);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  const CSS_TEXT = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
    /* 实心蓝色圆形按钮：右上角锚定，仅保留极轻微的边缘发光 */
    .vpl-btn {
      position: fixed; display: none;
      width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%;
      cursor: grab; touch-action: none;
      background: linear-gradient(135deg, #2f6fed, #1f9dff);
      opacity: 0; transform: scale(.72);
      transition: opacity .14s ease, transform .14s cubic-bezier(.34,1.56,.64,1);
      pointer-events: none; user-select: none;
      /* 边缘微光：一圈很淡的蓝色描边 + 极浅外发光，不做大范围光晕 */
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, .22),
        0 1px 3px rgba(16, 40, 96, .28),
        0 0 6px rgba(47, 111, 237, .45);
    }
    .vpl-btn.vpl-visible { display: block; opacity: 1; transform: scale(1); pointer-events: auto; }
    .vpl-btn:hover {
      transform: scale(1.08);
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, .3),
        0 1px 4px rgba(16, 40, 96, .3),
        0 0 10px rgba(47, 111, 237, .7);
    }
    .vpl-btn:active { transform: scale(.96); }

    /* 中心文字 */
    .vpl-tip {
      position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
      font-size: 12px; font-weight: 600; letter-spacing: .5px;
      color: #fff; line-height: 1; white-space: nowrap;
      text-shadow: 0 1px 2px rgba(12, 30, 70, .35);
      pointer-events: none;
    }
    .vpl-panel {
      pointer-events: auto;
      position: fixed; display: none; width: 296px; padding: 0;
      background: #ffffff; color: #1c2230; border-radius: 14px; overflow: hidden;
      box-shadow: 0 18px 48px rgba(12, 26, 61, .28); border: 1px solid rgba(20, 40, 80, .08);
    }
    .vpl-panel.vpl-visible { display: block; }
    .vpl-panel-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; background: #f5f7fb; border-bottom: 1px solid #e8ecf4; }
    .vpl-panel-title { font-size: 13px; font-weight: 700; }
    .vpl-panel-close { cursor: pointer; color: #7c8698; font-size: 12px; padding: 2px 6px; border-radius: 6px; }
    .vpl-panel-close:hover { background: #e8ecf4; color: #1c2230; }
    .vpl-panel-body { padding: 12px 14px; display: grid; gap: 10px; }
    .vpl-field { display: grid; gap: 4px; font-size: 12px; color: #55607a; }
    .vpl-field select { width: 100%; height: 32px; padding: 0 8px; font-size: 13px; color: #1c2230; background: #fff; border: 1px solid #d7dEEA; border-radius: 8px; }
    .vpl-check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #55607a; }
    .vpl-panel-foot { padding: 0 14px 12px; }
    .vpl-primary { width: 100%; height: 36px; border: 0; border-radius: 10px; cursor: pointer; font-size: 13px; font-weight: 600; color: #fff; background: linear-gradient(135deg, #2f6fed, #1f9dff); }
    .vpl-primary:disabled { opacity: .6; cursor: default; }
    .vpl-panel-hint { padding: 0 14px 12px; font-size: 11px; color: #98a1b3; }
    .vpl-toast {
      pointer-events: auto;
      position: fixed; display: none; max-width: 380px; padding: 10px 14px;
      border-radius: 10px; font-size: 12.5px; line-height: 1.5; color: #fff; background: #2b3242;
      box-shadow: 0 10px 30px rgba(10, 20, 40, .3);
    }
    .vpl-toast.vpl-visible { display: block; }
    .vpl-toast-ok { background: #1f9d55; }
    .vpl-toast-error { background: #d94b4b; }
    .vpl-toast-warn { background: #d98324; }
    .vpl-btn.vpl-working::after { content: ''; position: absolute; inset: -4px; border: 2px solid #b8d7ff; border-top-color: #1458cc; border-radius: 50%; animation: vpl-spin .8s linear infinite; pointer-events: none; }
    @keyframes vpl-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .vpl-btn.vpl-working::after { animation: none; border-style: dashed; } }
    .vpl-result {
      pointer-events: auto; position: fixed; display: none; width: 360px;
      background: #f2f2f7; color: #1c1c1e; padding: 0;
      border: 1px solid rgba(60,60,67,.12); border-radius: 18px;
      box-shadow: 0 4px 16px rgba(0,0,0,.10); overflow: auto;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", sans-serif;
      font-size: 13px; -webkit-font-smoothing: antialiased;
    }
    .vpl-result.vpl-visible { display: flex; flex-direction: column; }
    .vpl-result header { display: flex; flex: none; justify-content: space-between; align-items: center; gap: 12px; padding: 16px 16px 13px; }
    .vpl-result-heading { display: grid; gap: 5px; min-width: 0; }
    .vpl-result-eyebrow { color: #8e8e93; font-size: 9px; line-height: 1; font-weight: 600; letter-spacing: 1.2px; }
    .vpl-result-title { font-size: 14px; font-weight: 600; line-height: 1.4; letter-spacing: -.2px; }
    .vpl-result button { font: inherit; cursor: pointer; border: 0; background: transparent; color: #007aff; transition: background .15s; }
    .vpl-result .vpl-result-close { flex: none; font-size: 12px; padding: 8px 10px; border-radius: 9px; background: #e5e5ea; color: #636366; }
    .vpl-result .vpl-result-close:hover { background: #dcdce2; }
    .vpl-result textarea {
      flex: none; display: block; width: calc(100% - 24px); height: 164px; margin: 0 12px 12px;
      resize: none; border: 0; border-radius: 11px; padding: 13px 14px;
      font: 13px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      color: #3a3a3c; background: #fff; outline: none; scrollbar-width: thin;
    }
    .vpl-result textarea:focus-visible { outline: 2px solid #007aff; outline-offset: -2px; }
    .vpl-result .vpl-result-copy { flex: none; width: 100%; border-top: 1px solid rgba(60,60,67,.12); padding: 13px 16px; font-size: 13px; font-weight: 500; }
    .vpl-result .vpl-result-copy:hover { background: #e7eaf2; }
    .vpl-result button:focus-visible { outline: 2px solid #007aff; outline-offset: -3px; }
    .vpl-result-compact textarea { height: 72px; background: transparent; padding: 0 4px 8px; color: #636366; margin-bottom: 0; }
    .vpl-result-compact .vpl-result-copy { display: none; }
    .vpl-result-pending .vpl-result-title::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 7px; border-radius: 50%; background: #007aff; vertical-align: 2px; }


  `;
  init().catch((error) => { console.error('采集器初始化失败', error); });
})();
