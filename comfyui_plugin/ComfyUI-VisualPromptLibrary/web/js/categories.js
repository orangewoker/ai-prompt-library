import { app } from "../../../scripts/app.js";

// The server explicitly supports CORS. Requests go only to the user-configured
// library address, never to ComfyUI's server or a third-party relay.
app.registerExtension({
  name: "VisualPromptLibrary.Categories",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "VisualPromptRandom") return;
    const original = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = original?.apply(this, arguments);
      this.addWidget("button", "刷新分类", null, async () => {
        const widget = name => this.widgets?.find(w => w.name === name);
        const base = String(widget("服务器地址")?.value || "").trim().replace(/\/+$/, "");
        let url;
        try {
          url = new URL(base);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error();
        } catch { alert("请填写完整的 http:// 或 https:// 服务根地址"); return; }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
          const response = await fetch(`${base}/api/v1/categories?enabled_only=true`, {
            headers: { "X-API-Key": String(widget("API Key")?.value || "").trim() },
            signal: controller.signal,
            redirect: "error",
            credentials: "omit",
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const rows = await response.json();
          if (!Array.isArray(rows)) throw new Error("分类响应格式错误");
          const dialog = document.createElement("dialog");
          dialog.style.cssText = "max-width:480px;max-height:75vh;overflow:auto;padding:24px;border-radius:12px;color:#eee;background:#252525";
          const title = document.createElement("h3"); title.textContent = "选择提示词分类";
          dialog.append(title);
          const description = document.createElement("p");
          description.textContent = "不勾选表示全部启用分类；密钥权限仍然生效。";
          dialog.append(description);
          const selected = new Set(String(widget("分类")?.value || "").replace(/，/g, ",").split(",").map(s => s.trim()));
          const inputs = [];
          for (const row of rows) {
            const label = document.createElement("label");
            label.style.cssText = "display:block;margin:10px 0";
            const input = document.createElement("input");
            input.type = "checkbox"; input.value = String(row.id);
            input.checked = selected.has(String(row.id)) || selected.has(row.name);
            inputs.push(input);
            label.append(input, document.createTextNode(` ${row.name}`));
            dialog.append(label);
          }
          const apply = document.createElement("button"); apply.textContent = "应用选择";
          apply.onclick = () => {
            const target = widget("分类");
            if (target) {
              target.value = inputs.filter(i => i.checked).map(i => i.value).join(",");
              target.callback?.(target.value);
            }
            app.graph.setDirtyCanvas(true, true);
            dialog.close();
          };
          const cancel = document.createElement("button"); cancel.textContent = "取消";
          cancel.onclick = () => dialog.close();
          dialog.append(apply, document.createTextNode(" "), cancel);
          dialog.addEventListener("close", () => dialog.remove(), { once: true });
          document.body.append(dialog); dialog.showModal();
        } catch (error) {
          alert(`分类读取失败：${error.message}。请检查服务地址、密钥、网络和浏览器跨域/HTTPS 设置。`);
        } finally { clearTimeout(timer); }
      }, { serialize: false });
      return result;
    };
  },
});
