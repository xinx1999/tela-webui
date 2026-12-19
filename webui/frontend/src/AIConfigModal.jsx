import React, { useState } from "react";
import { postJson, toast } from "./api.js";

const DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1";
const DEFAULT_MODEL = "opencode-zen-free/deepseek-v4.1-flash-free";

export function AIConfigModal({ settings, onClose, onSaved }) {
  const [draft, setDraft] = useState({
    ai_base_url: settings?.ai_base_url || DEFAULT_BASE_URL,
    ai_api_key: settings?.ai_api_key || "",
    ai_model: settings?.ai_model || DEFAULT_MODEL,
  });
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const update = (key, value) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setTestResult(null);
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await postJson("/api/ai/test", draft);
      setTestResult(result);
      if (result.ok) {
        toast(`AI 接口连接成功：${result.model}`, "success", 4200);
      } else {
        toast(result.error || "AI 接口连接失败。", "error", 7000);
      }
    } catch (error) {
      const result = { ok: false, error: error.message };
      setTestResult(result);
      toast(error.message, "error", 7000);
    } finally {
      setTesting(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = await postJson("/api/ai/config", draft);
      onSaved?.(payload.settings || payload);
      toast("AI 模型配置已保存。", "success", 3600);
    } catch (error) {
      toast(error.message, "error", 7000);
    } finally {
      setSaving(false);
    }
  };

  const endpoint = String(draft.ai_base_url || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/, "");

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !testing && !saving) onClose?.();
      }}
    >
      <section className="modal-card ai-config-modal" role="dialog" aria-modal="true" aria-label="AI 模型配置">
        <header className="modal-header">
          <div>
            <span className="eyebrow">AI CONNECTION</span>
            <h2>连接 AI 模型</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={testing || saving} aria-label="关闭">×</button>
        </header>

        <form onSubmit={save}>
          <div className="ai-config-body">
            <div className="ai-config-lead">
              <strong>OpenAI 兼容接口</strong>
              <span>提示词模板助手会通过这里配置的模型优化提示词，或根据一句话生成完整提示词。</span>
            </div>

            <div className="settings-field">
              <label>接口地址</label>
              <input
                value={draft.ai_base_url}
                onChange={(event) => update("ai_base_url", event.target.value)}
                placeholder={DEFAULT_BASE_URL}
                spellCheck="false"
                autoFocus
              />
              <small>
                支持 <code>/v1</code> 或完整的 <code>/v1/chat/completions</code>；不带协议时会自动补 <code>http://</code>。
              </small>
            </div>

            <div className="settings-field">
              <label>API Key</label>
              <div className="ai-key-row">
                <input
                  type={showKey ? "text" : "password"}
                  value={draft.ai_api_key}
                  onChange={(event) => update("ai_api_key", event.target.value)}
                  placeholder="sk-...（接口无需鉴权时可留空）"
                  spellCheck="false"
                  autoComplete="off"
                />
                <button type="button" className="mini-button" onClick={() => setShowKey((value) => !value)}>
                  {showKey ? "隐藏" : "显示"}
                </button>
              </div>
              <small>密钥仅保存在本机 <code>webui/data/settings.json</code>，不会写入提示词或提交给渲染引擎。</small>
            </div>

            <div className="settings-field">
              <label>模型名称</label>
              <input
                value={draft.ai_model}
                onChange={(event) => update("ai_model", event.target.value)}
                placeholder={DEFAULT_MODEL}
                spellCheck="false"
                list="ai-model-suggestions"
              />
              <datalist id="ai-model-suggestions">
                <option value="opencode-zen-free/deepseek-v4.1-flash-free" />
                <option value="opencode-zen-free/glm-5.3-flash-free" />
                <option value="group/ds" />
                <option value="auto/glm-5.3-flash" />
              </datalist>
              <small>填写服务商提供的模型 ID，例如 <code>opencode-zen-free/deepseek-v4.1-flash-free</code>。</small>
            </div>

            <div className="ai-endpoint-preview">
              <span>实际请求</span>
              <code>{endpoint || "请填写接口地址"}{endpoint ? "/chat/completions" : ""}</code>
            </div>

            {testResult ? (
              <div className={`ai-test-result${testResult.ok ? " ok" : " error"}`}>
                <strong>{testResult.ok ? "连接成功" : "连接失败"}</strong>
                <span>
                  {testResult.ok
                    ? `${testResult.model || draft.ai_model} · ${testResult.latency_ms ?? 0} ms · ${testResult.message || "OK"}`
                    : testResult.error}
                </span>
              </div>
            ) : null}
          </div>

          <footer className="modal-actions ai-config-actions">
            <button type="button" className="mini-button" onClick={testConnection} disabled={testing || saving || !draft.ai_base_url || !draft.ai_model}>
              {testing ? "测试中…" : "测试连接"}
            </button>
            <span className="ai-config-spacer" />
            <button type="button" className="mini-button" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="mini-button accent-button" disabled={saving || testing}>
              {saving ? "保存中…" : "保存配置"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
