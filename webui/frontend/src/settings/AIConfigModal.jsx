import React, { useEffect, useMemo, useState } from "react";
import { api, formatBytes, postJson, toast } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { PromptSkillsPanel } from "./PromptSkillsPanel.jsx";

const DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1";
const DEFAULT_MODEL = "opencode-zen-free/deepseek-v4.1-flash-free";
const PRESET_MODELS = [
  "group/ds",
  "opencode-zen-free/deepseek-v4.1-flash-free",
  "opencode-zen-free/glm-5.3-flash-free",
  "auto/glm-5.3-flash",
];
const CUSTOM_MODEL = "__custom_model__";

function uniqueValues(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

export function AIConfigModal({ settings, onClose, onSaved }) {
  const initialModel = String(settings?.ai_model || DEFAULT_MODEL).trim();
  const [draft, setDraft] = useState({
    ai_base_url: settings?.ai_base_url || DEFAULT_BASE_URL,
    ai_api_key: settings?.ai_api_key || "",
    ai_model: initialModel,
    ai_auto_unload: Boolean(settings?.ai_auto_unload),
  });
  const [customModel, setCustomModel] = useState(
    () => !PRESET_MODELS.includes(initialModel)
  );
  const [remoteModels, setRemoteModels] = useState([]);
  const [modelMessage, setModelMessage] = useState("");
  const [modelMessageError, setModelMessageError] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [keyCleared, setKeyCleared] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [vramInfo, setVramInfo] = useState(null);
  const [vramLoading, setVramLoading] = useState(false);
  const [vramUnloading, setVramUnloading] = useState(false);
  const [vramMessage, setVramMessage] = useState(null);
  const [skillsOpen, setSkillsOpen] = useState(false);

  const loadedCount = Number(vramInfo?.loaded_count || 0);

  const detectLocalLlm = async () => {
    setVramLoading(true);
    try {
      const data = await api("/api/llm/status");
      setVramInfo(data);
    } catch (error) {
      setVramInfo({ ok: false, error: error.message, services: [], loaded_count: 0 });
    } finally {
      setVramLoading(false);
    }
  };

  useEffect(() => {
    detectLocalLlm();
  }, []);

  const unloadLocalLlm = async () => {
    setVramUnloading(true);
    setVramMessage(null);
    try {
      const data = await postJson("/api/llm/unload", {});
      const text = data.message || "已请求释放本地 LLM 显存。";
      setVramMessage({ ok: Boolean(data.ok), text });
      toast(text, data.ok ? "success" : "error", data.ok ? 4200 : 7000);
      await detectLocalLlm();
    } catch (error) {
      setVramMessage({ ok: false, text: error.message });
      toast(error.message, "error", 7000);
    } finally {
      setVramUnloading(false);
    }
  };

  const modelChoices = useMemo(
    () => uniqueValues([...PRESET_MODELS, ...remoteModels, draft.ai_model]),
    [remoteModels, draft.ai_model]
  );

  const update = (key, value) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setTestResult(null);
    if (key === "ai_api_key") setKeyCleared(false);
    if (key === "ai_base_url" || key === "ai_api_key") {
      setRemoteModels([]);
      setModelMessage("");
      setModelMessageError(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await postJson("/api/ai/test", draft);
      setTestResult(result);
      toast(
        result.ok
          ? `AI 接口连接成功：${result.model}`
          : result.error || "AI 接口连接失败。",
        result.ok ? "success" : "error",
        result.ok ? 4200 : 7000
      );
    } catch (error) {
      setTestResult({ ok: false, error: error.message });
      toast(error.message, "error", 7000);
    } finally {
      setTesting(false);
    }
  };

  const loadModels = async () => {
    if (!String(draft.ai_base_url || "").trim()) {
      toast("请先填写接口地址。", "warning", 4200);
      return;
    }
    setLoadingModels(true);
    setModelMessage("");
    setModelMessageError(false);
    try {
      const result = await postJson("/api/ai/models", draft);
      if (!result.ok) {
        throw new Error(result.error || "接口没有返回模型列表。");
      }
      const ids = uniqueValues((result.models || []).map((item) => item.id));
      setRemoteModels(ids);
      setModelMessage(
        ids.length
          ? `已从接口读取 ${ids.length} 个模型，可从下拉框直接选择。`
          : "接口未公布模型列表，请选择「自定义模型 ID」手动填写。"
      );
      if (ids.length) {
        toast(`已读取 ${ids.length} 个可用模型。`, "success", 3600);
      }
    } catch (error) {
      setModelMessage(error.message);
      setModelMessageError(true);
      toast(error.message, "error", 7000);
    } finally {
      setLoadingModels(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = await postJson("/api/ai/config", {
        ...draft,
        ...(keyCleared ? { ai_api_key_clear: true } : {}),
      });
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
  const chatEndpoint = endpoint ? `${endpoint}/chat/completions` : "";
  const modelsEndpoint = endpoint ? `${endpoint}/models` : "";
  const configured = Boolean(draft.ai_base_url && draft.ai_model);
  const connectionState = testResult
    ? (testResult.ok ? "ok" : "error")
    : (configured ? "ready" : "empty");
  const connectionLabel = testResult
    ? (testResult.ok ? "连接正常" : "连接失败")
    : (configured ? "已配置" : "待配置");

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (
          event.target === event.currentTarget
          && !testing
          && !saving
          && !loadingModels
        ) {
          onClose?.();
        }
      }}
    >
      <section
        className="modal-card ai-config-modal"
        role="dialog"
        aria-modal="true"
        aria-label="AI 模型配置"
      >
        <header className="modal-header ai-config-head">
          <div>
            <span className="eyebrow">AI CONNECTION</span>
            <h2>连接 AI 模型</h2>
            <p>用于提示词优化与一句话生成，不会参与画面渲染。</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={testing || saving || loadingModels}
            aria-label="关闭"
          >
            ×
          </button>
        </header>

        <form onSubmit={save}>
          <div className="ai-config-body">
            <div className="ai-config-lead">
              <div className="ai-config-provider">
                <span className="ai-config-provider-mark">AI</span>
                <div>
                  <strong>OpenAI 兼容接口</strong>
                  <span>支持本地网关、OpenAI、Ollama、OpenRouter 及同类服务。</span>
                </div>
              </div>
              <span className={`ai-connection-badge ${connectionState}`}>
                <i />
                {connectionLabel}
              </span>
            </div>

            <div className="ai-config-fields">
              <div className="settings-field">
                <label htmlFor="ai-base-url">接口地址</label>
                <input
                  id="ai-base-url"
                  value={draft.ai_base_url}
                  onChange={(event) => update("ai_base_url", event.target.value)}
                  placeholder={DEFAULT_BASE_URL}
                  spellCheck="false"
                  autoFocus={!customModel}
                />
                <small>
                  可填写 <code>/v1</code> 或完整的 <code>/v1/chat/completions</code>；
                  不带协议时会自动补 <code>http://</code>。
                </small>
              </div>

              <div className="settings-field">
                <label htmlFor="ai-api-key">API Key</label>
                <div className="ai-key-row">
                  <input
                    id="ai-api-key"
                    type={showKey ? "text" : "password"}
                    value={draft.ai_api_key}
                    onChange={(event) => update("ai_api_key", event.target.value)}
                    placeholder={settings?.ai_api_key_set && !keyCleared
                      ? "已加密保存，留空保持不变"
                      : "sk-...（无需鉴权的接口可留空）"}
                    spellCheck="false"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="mini-button"
                    onClick={() => setShowKey((value) => !value)}
                  >
                    {showKey ? "隐藏" : "显示"}
                  </button>
                  {settings?.ai_api_key_set && !keyCleared ? (
                    <button
                      type="button"
                      className="mini-button danger-button"
                      onClick={() => {
                        setDraft((previous) => ({ ...previous, ai_api_key: "" }));
                        setKeyCleared(true);
                        setTestResult(null);
                        toast("保存后将清除已存密钥。", "warning", 3600);
                      }}
                    >
                      清除
                    </button>
                  ) : null}
                </div>
                <small>
                  密钥仅保存在本机：Windows 使用 DPAPI 加密；其他平台优先系统 keyring，
                  不可用时以 0600 权限写入 <code>webui/data/settings.json</code>，不会写入提示词或交给渲染引擎。
                </small>
                {settings?.ai_api_key_error ? (
                  <small className="ai-key-warning" role="alert">{settings.ai_api_key_error}</small>
                ) : null}
              </div>

              <div className="settings-field ai-model-field">
                <div className="ai-field-heading">
                  <label htmlFor="ai-model-select">模型</label>
                  <button
                    type="button"
                    className="ai-inline-action"
                    onClick={loadModels}
                    disabled={
                      loadingModels
                      || testing
                      || saving
                      || !draft.ai_base_url
                    }
                  >
                    {loadingModels ? "读取中…" : "读取可用模型"}
                  </button>
                </div>
                <Select
                  id="ai-model-select"
                  value={customModel ? CUSTOM_MODEL : draft.ai_model}
                  onChange={(event) => {
                    const value = event.target.value;
                    setTestResult(null);
                    if (value === CUSTOM_MODEL) {
                      setCustomModel(true);
                      if (modelChoices.includes(draft.ai_model)) {
                        update("ai_model", "");
                      }
                      return;
                    }
                    setCustomModel(false);
                    update("ai_model", value);
                  }}
                >
                  {modelChoices.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                  <option value={CUSTOM_MODEL}>自定义模型 ID…</option>
                </Select>

                {customModel ? (
                  <input
                    className="ai-custom-model"
                    value={draft.ai_model}
                    onChange={(event) => update("ai_model", event.target.value)}
                    placeholder={DEFAULT_MODEL}
                    spellCheck="false"
                    autoFocus
                  />
                ) : null}

                <small
                  className={`${modelMessage ? "ai-model-message" : ""}${modelMessageError ? " error" : ""}`}
                >
                  {modelMessage || (
                    <>
                      下拉框提供常用模型；也可读取接口 <code>/models</code>{" "}
                      返回的列表，或自定义模型 ID。
                    </>
                  )}
                </small>
              </div>
            </div>

            <div className="llm-vram-panel">
              <div className="llm-vram-head">
                <div>
                  <strong>本地 LLM 显存释放</strong>
                  <small>
                    Ollama / LM Studio 与 Tela 共用显卡时，卸载已加载的本地模型，把显存让给渲染。
                  </small>
                </div>
                <button
                  type="button"
                  className="mini-button"
                  onClick={detectLocalLlm}
                  disabled={vramLoading || vramUnloading}
                >
                  {vramLoading ? "检测中…" : "重新检测"}
                </button>
              </div>

              <div className="llm-vram-services">
                {!vramInfo ? (
                  <span className="llm-vram-empty">正在检测本地 LLM 服务…</span>
                ) : vramInfo.error ? (
                  <span className="llm-vram-empty error">{vramInfo.error}</span>
                ) : (
                  (vramInfo.services || []).map((service) => (
                    <div
                      key={`${service.id}-${service.url}`}
                      className={`llm-vram-service${service.reachable ? " online" : ""}`}
                    >
                      <div className="llm-vram-service-head">
                        <strong>{service.label || service.id}</strong>
                        <code>{service.url}</code>
                        <span className="llm-vram-state">
                          {service.reachable
                            ? (service.loaded?.length
                              ? `已加载 ${service.loaded.length} 个模型`
                              : "运行中 · 无已加载模型")
                            : (service.error || "未运行")}
                        </span>
                      </div>
                      {service.loaded?.length ? (
                        <div className="llm-vram-models">
                          {service.loaded.map((model) => (
                            <span key={model.name}>
                              {model.name}
                              {model.vram_bytes ? ` · ${formatBytes(model.vram_bytes)}` : ""}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>

              {vramMessage ? (
                <div className={`ai-test-result${vramMessage.ok ? " ok" : " error"}`}>
                  <strong>{vramMessage.ok ? "显存释放完成" : "显存释放未完全成功"}</strong>
                  <span>{vramMessage.text}</span>
                </div>
              ) : null}

              <div className="llm-vram-footer">
                <label className="switch-row modal-switch llm-vram-switch">
                  <span>
                    <strong>AI 调用后自动卸载</strong>
                    <small>提示词优化、一句话生成与剧本拆解完成后，自动释放本地 LLM 显存。</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.ai_auto_unload)}
                    onChange={(event) => update("ai_auto_unload", event.target.checked)}
                  />
                  <span className="switch-track" />
                </label>
                <button
                  type="button"
                  className="mini-button accent-outline"
                  onClick={unloadLocalLlm}
                  disabled={vramUnloading || vramLoading || !loadedCount}
                  title={loadedCount ? "卸载本地 LLM 已加载的模型" : "当前未检测到已加载的本地 LLM 模型"}
                >
                  {vramUnloading ? "释放中…" : "释放本地 LLM 显存"}
                </button>
              </div>
            </div>

            <div className="prompt-skills-section">
              <button
                type="button"
                className="prompt-skills-section-toggle"
                onClick={() => setSkillsOpen((value) => !value)}
                aria-expanded={skillsOpen}
              >
                <span>
                  <strong>提示词技能（Skill）</strong>
                  <small>在线编辑/保存系统提示词规则，支持自定义与覆盖内置技能</small>
                </span>
                <i>{skillsOpen ? "收起" : "展开管理"}</i>
              </button>
              {skillsOpen ? <PromptSkillsPanel /> : null}
            </div>

            <div className="ai-endpoint-preview">
              <div>
                <span>CHAT</span>
                <code>{chatEndpoint || "填写接口地址后自动生成"}</code>
              </div>
              <div>
                <span>MODELS</span>
                <code>{modelsEndpoint || "—"}</code>
              </div>
            </div>

            {testResult ? (
              <div className={`ai-test-result${testResult.ok ? " ok" : " error"}`}>
                <strong>{testResult.ok ? "连接测试通过" : "连接测试失败"}</strong>
                <span>
                  {testResult.ok
                    ? `${testResult.model || draft.ai_model} · ${testResult.latency_ms ?? 0} ms · ${testResult.message || "OK"}`
                    : testResult.error}
                </span>
              </div>
            ) : null}
          </div>

          <footer className="modal-actions ai-config-actions">
            <button
              type="button"
              className="mini-button"
              onClick={testConnection}
              disabled={
                testing
                || saving
                || loadingModels
                || !draft.ai_base_url
                || !draft.ai_model
              }
            >
              {testing ? "测试中…" : "测试连接"}
            </button>
            <span className="ai-config-spacer" />
            <button
              type="button"
              className="mini-button"
              onClick={onClose}
              disabled={saving || testing}
            >
              取消
            </button>
            <button
              type="submit"
              className="mini-button accent-button"
              disabled={saving || testing || loadingModels || !configured}
            >
              {saving ? "保存中…" : "保存配置"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
