import React, { useEffect, useId, useMemo, useState } from "react";
import "../styles/ai-config.css";
import { api, formatBytes, postJson, toast } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import Modal from "../ui/Modal.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1";
const DEFAULT_MODEL_PLACEHOLDER = "qwen3-8b-agent:latest";
const CUSTOM_MODEL = "__custom_model__";
const MODEL_KEY_SEP = "||";

function uniqueValues(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function normalizeBase(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function AIConfigModal({ settings, onClose, onSaved }) {
  const { t } = useI18n();
  const customId = useId();
  const initialModel = String(settings?.ai_model || "").trim();
  const [draft, setDraft] = useState({
    ai_base_url: settings?.ai_base_url || DEFAULT_BASE_URL,
    ai_api_key: settings?.ai_api_key || "",
    ai_model: initialModel,
    ai_auto_unload: Boolean(settings?.ai_auto_unload),
  });
  const [customModel, setCustomModel] = useState(false);
  const [remoteModels, setRemoteModels] = useState([]);
  const [modelMessage, setModelMessage] = useState("");
  const [modelMessageError, setModelMessageError] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanSources, setScanSources] = useState([]);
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
      const text = data.message || t("已请求释放本地 LLM 显存。");
      setVramMessage({ ok: Boolean(data.ok), text });
      toast(text, data.ok ? "success" : "error", data.ok ? 4200 : 7000);
      await detectLocalLlm();
    } catch (error) {
      setVramMessage({ ok: false, text: error.message });
      toast(t(error.message), "error", 7000);
    } finally {
      setVramUnloading(false);
    }
  };

  // 模型下拉完全由扫描 / 接口读取结果生成，不再写死预设列表。
  const modelEntries = useMemo(() => {
    const entries = [];
    const seen = new Set();
    const add = (baseUrl, id, sourceLabel = "") => {
      const model = String(id || "").trim();
      const base = normalizeBase(baseUrl);
      if (!model || !base) return;
      const key = `${base}${MODEL_KEY_SEP}${model}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ key, baseUrl: base, id: model, sourceLabel });
    };
    for (const source of scanSources) {
      for (const id of source.models || []) add(source.base_url, id, source.label);
    }
    for (const id of remoteModels) add(draft.ai_base_url, id);
    // 当前已保存/手填的模型即使未出现在扫描结果里也保留为一个选项，避免下拉显示空白。
    if (draft.ai_model) add(draft.ai_base_url, draft.ai_model);
    return entries;
  }, [scanSources, remoteModels, draft.ai_base_url, draft.ai_model]);

  const selectedModelKey = useMemo(() => {
    if (customModel) return CUSTOM_MODEL;
    const base = normalizeBase(draft.ai_base_url);
    const match = modelEntries.find((entry) => entry.id === draft.ai_model && entry.baseUrl === base);
    return match ? match.key : (draft.ai_model ? CUSTOM_MODEL : "");
  }, [customModel, draft.ai_base_url, draft.ai_model, modelEntries]);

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
          ? t("AI 接口连接成功：{model}", { model: result.model })
          : result.error || t("AI 接口连接失败。"),
        result.ok ? "success" : "error",
        result.ok ? 4200 : 7000
      );
    } catch (error) {
      setTestResult({ ok: false, error: error.message });
      toast(t(error.message), "error", 7000);
    } finally {
      setTesting(false);
    }
  };

  const loadModels = async () => {
    if (!String(draft.ai_base_url || "").trim()) {
      toast(t("请先填写接口地址。"), "warning", 4200);
      return;
    }
    setLoadingModels(true);
    setModelMessage("");
    setModelMessageError(false);
    try {
      const result = await postJson("/api/ai/models", draft);
      if (!result.ok) {
        throw new Error(result.error || t("接口没有返回模型列表。"));
      }
      const ids = uniqueValues((result.models || []).map((item) => item.id));
      setRemoteModels(ids);
      setModelMessage(
        ids.length
          ? t("已从接口读取 {n} 个模型，可从下拉框直接选择。", { n: ids.length })
          : t("接口未公布模型列表，请选择「自定义模型 ID」手动填写。")
      );
      if (ids.length) {
        toast(t("已读取 {n} 个可用模型。", { n: ids.length }), "success", 3600);
      }
    } catch (error) {
      setModelMessage(error.message);
      setModelMessageError(true);
      toast(t(error.message), "error", 7000);
    } finally {
      setLoadingModels(false);
    }
  };

  const scanModels = async () => {
    setScanning(true);
    setScanSources([]);
    setModelMessage("");
    setModelMessageError(false);
    try {
      const result = await postJson("/api/ai/scan", draft);
      const sources = (result.sources || []).filter((source) => (source.models || []).length > 0);
      setScanSources(sources);
      const total = sources.reduce((sum, source) => sum + source.models.length, 0);
      if (total > 0) {
        setModelMessage(t("已扫描到 {n} 个模型，可从下拉框直接选择。", { n: total }));
      } else {
        setModelMessageError(true);
        setModelMessage(t("未扫描到可用模型，请确认 Ollama / LM Studio 已启动，或手动填写接口地址和模型 ID。"));
      }
    } catch (error) {
      setModelMessage(error.message);
      setModelMessageError(true);
      toast(t(error.message), "error", 7000);
    } finally {
      setScanning(false);
    }
  };

  // 打开弹窗时自动扫描一次，下拉框直接来自扫描结果。
  useEffect(() => {
    scanModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickModelEntry = (entry) => {
    setCustomModel(false);
    setDraft((previous) => ({ ...previous, ai_base_url: entry.baseUrl, ai_model: entry.id }));
    setRemoteModels([]);
    setTestResult(null);
    setModelMessage(t("已选择 {model}（{url}）", { model: entry.id, url: entry.baseUrl }));
    setModelMessageError(false);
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
      toast(t("AI 模型配置已保存。"), "success", 3600);
    } catch (error) {
      toast(t(error.message), "error", 7000);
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
    ? (testResult.ok ? t("连接正常") : t("连接失败"))
    : (configured ? t("已配置") : t("待配置"));
  const busy = testing || saving || loadingModels || scanning;

  return (
    <Modal
      open
      onClose={onClose}
      closeDisabled={busy}
      title={t("连接 AI 模型")}
      width="md"
      className="ai-config-modal"
    >
        <form onSubmit={save}>
          <div className="ai-config-body">
            <div className="ai-config-lead">
              <div className="ai-config-provider">
                <span className="ai-config-provider-mark">AI</span>
                <div>
                  <strong>{t("OpenAI 兼容接口")}</strong>
                  <span>{t("支持本地网关、OpenAI、Ollama、OpenRouter 及同类服务。")}</span>
                </div>
              </div>
              <span className={`ai-connection-badge ${connectionState}`}>
                <i />
                {connectionLabel}
              </span>
            </div>

            <div className="ai-config-fields">
              <div className="settings-field">
                <label htmlFor="ai-base-url">{t("接口地址")}</label>
                <input
                  id="ai-base-url"
                  value={draft.ai_base_url}
                  onChange={(event) => update("ai_base_url", event.target.value)}
                  placeholder={DEFAULT_BASE_URL}
                  spellCheck="false"
                  autoFocus={!customModel}
                />
                <small>
                  {t("可填写")} <code>/v1</code> {t("或完整的")} <code>/v1/chat/completions</code>；
                  {t("不带协议时会自动补")} <code>http://</code>。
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
                      ? t("已加密保存，留空保持不变")
                      : t("sk-...（无需鉴权的接口可留空）")}
                    spellCheck="false"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="mini-button"
                    aria-label={showKey ? t("隐藏密钥") : t("显示密钥")}
                    onClick={() => setShowKey((value) => !value)}
                  >
                    {showKey ? t("隐藏") : t("显示")}
                  </button>
                  {settings?.ai_api_key_set && !keyCleared ? (
                    <button
                      type="button"
                      className="mini-button danger-button"
                      onClick={() => {
                        setDraft((previous) => ({ ...previous, ai_api_key: "" }));
                        setKeyCleared(true);
                        setTestResult(null);
                        toast(t("保存后将清除已存密钥。"), "warning", 3600);
                      }}
                    >
                      {t("清除")}
                    </button>
                  ) : null}
                </div>
                <small>
                  {t("密钥仅保存在本机：Windows 使用 DPAPI 加密；其他平台优先系统 keyring，不可用时以 0600 权限写入")} <code>webui/data/settings.json</code>，{t("不会写入提示词或交给渲染引擎。")}
                </small>
                {settings?.ai_api_key_error ? (
                  <small className="ai-key-warning" role="alert">{settings.ai_api_key_error}</small>
                ) : null}
              </div>

              <div className="settings-field ai-model-field">
                <div className="ai-field-heading">
                  <label htmlFor="ai-model-select">{t("模型")}</label>
                  <div className="ai-field-actions">
                    <button
                      type="button"
                      className="ai-inline-action"
                      onClick={scanModels}
                      disabled={busy}
                    >
                      {scanning ? t("扫描中…") : t("扫描模型")}
                    </button>
                    <button
                      type="button"
                      className="ai-inline-action"
                      onClick={loadModels}
                      disabled={busy || !draft.ai_base_url}
                    >
                      {loadingModels ? t("读取中…") : t("读取可用模型")}
                    </button>
                  </div>
                </div>
                <Select
                  id="ai-model-select"
                  value={selectedModelKey}
                  onChange={(event) => {
                    const value = event.target.value;
                    setTestResult(null);
                    if (value === CUSTOM_MODEL) {
                      setCustomModel(true);
                      if (modelEntries.some((entry) => entry.id === draft.ai_model)) {
                        update("ai_model", "");
                      }
                      return;
                    }
                    const entry = modelEntries.find((item) => item.key === value);
                    if (entry) pickModelEntry(entry);
                  }}
                >
                  {modelEntries.map((entry) => (
                    <option key={entry.key} value={entry.key}>
                      {entry.sourceLabel ? `${entry.id} · ${t(entry.sourceLabel)}` : entry.id}
                    </option>
                  ))}
                  <option value={CUSTOM_MODEL}>{t("自定义模型 ID…")}</option>
                </Select>

                {customModel ? (
                  <input
                    id={customId}
                    aria-label={t("自定义模型 ID")}
                    className="ai-custom-model"
                    value={draft.ai_model}
                    onChange={(event) => update("ai_model", event.target.value)}
                    placeholder={DEFAULT_MODEL_PLACEHOLDER}
                    spellCheck="false"
                    autoFocus
                  />
                ) : null}

                <small
                  className={`${modelMessage ? "ai-model-message" : ""}${modelMessageError ? " error" : ""}`}
                  role={modelMessageError ? "alert" : undefined}
                >
                  {modelMessage || (
                    <>
                      {t("点击「扫描模型」获取可用模型，或选择「自定义模型 ID」手动填写。")}
                    </>
                  )}
                </small>
              </div>
            </div>

            <div className="llm-vram-panel">
              <div className="llm-vram-head">
                <div>
                  <strong>{t("本地 LLM 显存释放")}</strong>
                  <small>
                    {t("Ollama / LM Studio 与 Tela 共用显卡时，卸载已加载的本地模型，把显存让给渲染。")}
                  </small>
                </div>
                <button
                  type="button"
                  className="mini-button"
                  onClick={detectLocalLlm}
                  disabled={vramLoading || vramUnloading}
                >
                  {vramLoading ? t("检测中…") : t("重新检测")}
                </button>
              </div>

              <div className="llm-vram-services">
                {!vramInfo ? (
                  <span className="llm-vram-empty">{t("正在检测本地 LLM 服务…")}</span>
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
                              ? t("已加载 {n} 个模型", { n: service.loaded.length })
                              : t("运行中 · 无已加载模型"))
                            : (service.error || t("未运行"))}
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
                  <strong>{vramMessage.ok ? t("显存释放完成") : t("显存释放未完全成功")}</strong>
                  <span>{vramMessage.text}</span>
                </div>
              ) : null}

              <div className="llm-vram-footer">
                <label className="switch-row modal-switch llm-vram-switch">
                  <span>
                    <strong>{t("AI 调用后自动卸载")}</strong>
                    <small>{t("提示词优化、一句话生成与剧本拆解完成后，自动释放本地 LLM 显存。")}</small>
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
                  title={loadedCount ? t("卸载本地 LLM 已加载的模型") : t("当前未检测到已加载的本地 LLM 模型")}
                >
                  {vramUnloading ? t("释放中…") : t("释放本地 LLM 显存")}
                </button>
              </div>
            </div>

            <div className="ai-endpoint-preview">
              <div>
                <span>CHAT</span>
                <code>{chatEndpoint || t("填写接口地址后自动生成")}</code>
              </div>
              <div>
                <span>MODELS</span>
                <code>{modelsEndpoint || "—"}</code>
              </div>
            </div>

            {testResult ? (
              <div className={`ai-test-result${testResult.ok ? " ok" : " error"}`}>
                <strong>{testResult.ok ? t("连接测试通过") : t("连接测试失败")}</strong>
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
              disabled={busy || !draft.ai_base_url || !draft.ai_model}
            >
              {testing ? t("测试中…") : t("测试连接")}
            </button>
            <span className="ai-config-spacer" />
            <button
              type="button"
              className="mini-button"
              onClick={onClose}
              disabled={busy}
            >
              {t("取消")}
            </button>
            <button
              type="submit"
              className="mini-button accent-button"
              disabled={busy || !configured}
            >
              {saving ? t("保存中…") : t("保存配置")}
            </button>
          </footer>
        </form>
    </Modal>
  );
}
