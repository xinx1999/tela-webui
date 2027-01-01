import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, formatBytes, postJson, toast } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import Modal from "../ui/Modal.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const BUDGET_STEPS = [4, 6, 8, 12, 16, 24, 32];

const WATERMARK_POSITIONS = [
  { id: "top_left", label: "左上角" },
  { id: "top_right", label: "右上角" },
  { id: "bottom_left", label: "左下角" },
  { id: "bottom_right", label: "右下角" },
];

const STORAGE_ITEM_LABELS = {
  output: "作品输出",
  uploads: "上传与素材",
  thumb_cache: "缩略图缓存",
  projects: "画布与短剧项目",
  jobs: "任务记录",
  skills: "提示词技能",
};

const TABS = [
  { id: "paths", label: "模型与路径" },
  { id: "memory", label: "显存与内存" },
  { id: "automation", label: "通知与自动化" },
  { id: "watermark", label: "成片水印" },
  { id: "serve", label: "常驻服务" },
];

function formatGib(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(1)} GB` : "—";
}

function normalizeScanSummary(raw) {
  if (!raw) return null;
  if (typeof raw.models === "number" || typeof raw.loras === "number") {
    return {
      models: raw.models ?? 0,
      loras: raw.loras ?? 0,
      invalid: raw.invalid ?? 0,
    };
  }
  return {
    models: raw.models?.checkpoints?.length ?? 0,
    loras: raw.models?.loras?.length ?? 0,
    invalid: raw.invalid_models?.length ?? 0,
  };
}

function ServeSection({ settings, draft, setDraft }) {
  const { t } = useI18n();
  const listenId = useId();
  const idleId = useId();
  const apiKeyId = useId();
  const workDirId = useId();
  const ttlId = useId();
  const queueId = useId();
  const logFormatId = useId();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = Boolean(status?.running);

  const refresh = () => api("/api/serve/status").then(setStatus).catch(() => {});
  useEffect(() => { refresh(); }, []);

  const act = async (path) => {
    setBusy(true);
    try {
      const result = await postJson(`/api/serve/${path}`, {});
      setStatus(result);
      toast(path === "start" ? t("Tela Serve 已启动。") : t("Tela Serve 已停止。"), "success", 4000);
    } catch (error) {
      toast(t(error.message), "error", 6000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-section serve-section">
      <h3>{t("常驻引擎（tela serve）")}</h3>
      <p className="serve-intro">{t("可选：启动一个常驻 Tela HTTP 服务，供 ComfyUI 等 OpenAI 兼容客户端复用热权重。WebUI 自身的创作向导仍走 tela render，功能不受影响。")}</p>
      <div className="settings-field split-field">
        <div>
          <label htmlFor={listenId}>{t("监听地址")}</label>
          <input id={listenId} value={draft.serve_listen} placeholder="127.0.0.1:8765" onChange={(e) => setDraft({ ...draft, serve_listen: e.target.value })} />
          <small>{t("非本机地址必须设置 API Key。")}</small>
        </div>
        <div>
          <label htmlFor={idleId}>{t("空闲卸载（秒）")}</label>
          <input id={idleId} type="number" min="0" max="31536000" value={draft.serve_idle_unload_seconds} onChange={(e) => setDraft({ ...draft, serve_idle_unload_seconds: e.target.value })} />
          <small>{t("0 表示常驻不卸载；空闲后自动释放显存，下次请求透明重载。")}</small>
        </div>
      </div>
      <div className="settings-field split-field">
        <div>
          <label htmlFor={workDirId}>{t("工作目录（--work-dir）")}</label>
          <input id={workDirId} value={draft.serve_work_dir} placeholder={t("留空使用引擎默认目录")} onChange={(e) => setDraft({ ...draft, serve_work_dir: e.target.value })} />
          <small>{t("serve 的上传与中间产物目录；留空用引擎默认位置。")}</small>
        </div>
        <div>
          <label htmlFor={logFormatId}>{t("日志格式（--log-format）")}</label>
          <Select id={logFormatId} value={draft.serve_log_format} onChange={(e) => setDraft({ ...draft, serve_log_format: e.target.value })}>
            <option value="text">text</option>
            <option value="json">json</option>
          </Select>
          <small>{t("serve 日志输出格式。")}</small>
        </div>
      </div>
      <div className="settings-field split-field">
        <div>
          <label htmlFor={ttlId}>{t("任务保留（秒，--job-ttl-s）")}</label>
          <input id={ttlId} type="number" min="0" max="31536000" value={draft.serve_job_ttl_s} onChange={(e) => setDraft({ ...draft, serve_job_ttl_s: e.target.value })} />
          <small>{t("已完成任务的保留时长（默认 3600 秒）。")}</small>
        </div>
        <div>
          <label htmlFor={queueId}>{t("队列上限（--max-queue）")}</label>
          <input id={queueId} type="number" min="1" max="10000" value={draft.serve_max_queue} onChange={(e) => setDraft({ ...draft, serve_max_queue: e.target.value })} />
          <small>{t("排队/保留的视频任务上限（默认 64）。")}</small>
        </div>
      </div>
      <p className="serve-intro">{t("以上存储与队列参数需要 Tela 0.6.3+，旧版引擎会自动跳过这些参数。")}</p>
      <label className="switch-row modal-switch">
        <span><strong>{t("零权重启动（--start-free）")}</strong><small>{t("服务先启动，首次请求再加载权重。")}</small></span>
        <input type="checkbox" checked={draft.serve_start_free} onChange={(e) => setDraft({ ...draft, serve_start_free: e.target.checked })} />
        <span className="switch-track" />
      </label>
      <label className="switch-row modal-switch">
        <span><strong>{t("本地模型用于常驻（--models）")}</strong><small>{t("把上方「模型根目录」显式交给常驻服务，配方下载的模型可直接复用；关闭则用引擎默认位置。")}</small></span>
        <input type="checkbox" checked={draft.serve_use_local_models} onChange={(e) => setDraft({ ...draft, serve_use_local_models: e.target.checked })} />
        <span className="switch-track" />
      </label>
      <label className="switch-row modal-switch">
        <span><strong>{t("允许本地路径（--allow-local-paths）")}</strong><small>{t("允许客户端传本机文件路径；仅建议可信本地客户端开启。")}</small></span>
        <input type="checkbox" checked={draft.serve_allow_local_paths} onChange={(e) => setDraft({ ...draft, serve_allow_local_paths: e.target.checked })} />
        <span className="switch-track" />
      </label>
      <div className="settings-field">
        <label htmlFor={apiKeyId}>{t("API Key（可选）")}</label>
        <input id={apiKeyId} type="password" placeholder={settings?.serve_api_key_set ? t("已设置，留空保持不变") : t("留空则不校验")} value={draft.serve_api_key} onChange={(e) => setDraft({ ...draft, serve_api_key: e.target.value })} />
        <small>{t("加密保存；用于 /v1/* 等接口的 Bearer 鉴权。")}</small>
      </div>
      <div className="serve-status-row">
        <span className={`serve-dot${running ? " on" : ""}`} />
        <span>{running ? `${t("运行中")} · ${status?.listen || ""} · PID ${status?.pid || "-"}` : t("未运行")}</span>
        <button type="button" className="mini-button" disabled={busy || running} onClick={() => act("start")}>{t("启动")}</button>
        <button type="button" className="mini-button" disabled={busy || !running} onClick={() => act("stop")}>{t("停止")}</button>
      </div>
      {running && status?.health && (
        <div className="serve-metrics-hint">
          <code>/health</code>: {String(status.health.status || "unknown")} · <code>/metrics</code>: {(status.metrics || "").split("\n").length} {t("行")}
        </div>
      )}
      {status?.error && <div className="serve-error">{status.error}</div>}
    </div>
  );
}

// Hardware-scaled auto rule (mirrors vram_guard.compute_safe_vram_gb):
// reserve 1 GB for desktop/system, give the rest to Tela (8G -> 7gb, 16G -> 15gb).
function computeSafeVramGb(totalGb, freeGb = 0) {
  if (!(totalGb > 0)) return 0;
  const idleAvail = Math.max(3.5, totalGb - 1);
  const jitterBand = Math.max(0.8, idleAvail * 0.2);
  if (freeGb > 0 && freeGb >= totalGb * 0.45 && freeGb < idleAvail - jitterBand) {
    return Math.max(3.5, Math.round((freeGb - 0.4) * 10) / 10);
  }
  return Math.round(idleAvail * 10) / 10;
}

function recommendedBudget(gpu) {
  if (!gpu?.vram_total_mb) return "";
  const totalGb = gpu.vram_total_mb / 1024;
  const freeGb = gpu.vram_free_mb ? gpu.vram_free_mb / 1024 : 0;
  const safe = computeSafeVramGb(totalGb, freeGb);
  if (totalGb <= 7) {
    return safe >= 4.5 ? "4600mb" : `${Math.max(4, Math.floor(safe + 0.5))}gb`;
  }
  const rounded = Math.max(4, Math.floor(safe + 0.5));
  const capped = Math.min(rounded, Math.max(4, Math.floor(totalGb - 0.5)));
  return `${capped}gb`;
}

function PathPicker({ kind, extensions, initial, onPick, onClose }) {
  const { t } = useI18n();
  const [current, setCurrent] = useState("");
  const [parent, setParent] = useState("");
  const [address, setAddress] = useState(initial || "");
  const [entries, setEntries] = useState([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);

  const extensionsRef = useRef(extensions);
  extensionsRef.current = extensions;

  const load = useCallback(async (path) => {
    setLoading(true);
    try {
      const data = await postJson("/api/browse-paths", { path, kind, extensions: extensionsRef.current });
      setCurrent(data.current || "");
      setParent(data.parent || "");
      setAddress(data.current || "");
      setEntries(data.entries || []);
      setSelected("");
    } catch (error) {
      toast(t(error.message), "error", 5000);
    } finally {
      setLoading(false);
    }
  }, [kind, t]);

  useEffect(() => {
    load(initial || "");
  }, [initial, load]);

  const openItem = (item) => {
    if (item.kind === "directory") {
      load(item.path);
    } else {
      onPick(item.path);
    }
  };

  const addressId = useId();
  return (
    <Modal
      open
      onClose={onClose}
      title={kind === "file" ? t("选择文件") : t("选择目录")}
      width="md"
      className="picker-card"
    >
      <div className="picker-toolbar">
        <button type="button" className="mini-button" onClick={() => load(parent)}>{t("↑ 上级")}</button>
        <button type="button" className="mini-button" onClick={() => load("")}>{t("此电脑")}</button>
        <input
          id={addressId}
          aria-label={t("输入路径")}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") load(address); }}
          spellCheck="false"
          placeholder={t("输入路径后按回车")}
        />
        <button type="button" className="mini-button" onClick={() => load(address)} disabled={loading}>{t("前往")}</button>
      </div>
      <div className="picker-list">
        {entries.length === 0 && !loading ? (
          <div className="picker-empty">{t("没有可显示的项目")}</div>
        ) : null}
        {entries.map((item) => (
          <button
            type="button"
            key={item.path}
            className={`picker-item${selected === item.path ? " selected" : ""}`}
            onClick={() => setSelected(item.path)}
            onDoubleClick={() => openItem(item)}
            title={item.path}
          >
            <span className="picker-icon">{item.kind === "directory" ? "▣" : "◇"}</span>
            <span className="picker-name">{item.name}</span>
          </button>
        ))}
      </div>
      <div className="picker-footer">
        <span className="picker-current" title={current || t("此电脑")}>{current || t("此电脑")}</span>
        <div className="picker-actions">
          <button type="button" className="mini-button" onClick={onClose}>{t("取消")}</button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={() => onPick(selected || current)}
            disabled={loading || (!selected && !current)}
          >
            {t("确定")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function PathRow({ label, value, onChange, kind, extensions, hint, emphasized }) {
  const { t } = useI18n();
  const fieldId = useId();
  const [picking, setPicking] = useState(false);
  return (
    <div className={`settings-field${emphasized ? " emphasized" : ""}`}>
      <label htmlFor={fieldId}>{t(label)}</label>
      <div className="input-with-button">
        <input id={fieldId} value={value} onChange={(e) => onChange(e.target.value)} spellCheck="false" />
        <button type="button" className="mini-button" onClick={() => setPicking(true)} aria-label={t("选择{label}", { label: t(label) })}>{t("选择")}</button>
      </div>
      {hint ? <small>{typeof hint === "string" ? t(hint) : hint}</small> : null}
      {picking ? (
        <PathPicker
          kind={kind}
          extensions={extensions}
          initial={value}
          onClose={() => setPicking(false)}
          onPick={(path) => { onChange(path); setPicking(false); }}
        />
      ) : null}
    </div>
  );
}

function TelaPullEntry({ settings, onOpen }) {
  const { t } = useI18n();
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    let alive = true;
    api("/api/model-requirements")
      .then((data) => {
        if (!alive) return;
        setSummary({ installed: data.installed || 0, total: data.total || 0 });
      })
      .catch(() => { if (alive) setSummary({ error: true }); });
    return () => { alive = false; };
  }, []);
  let summaryText = "";
  if (summary && typeof summary.installed === "number") {
    summaryText = t("已安装 {a} / {b}", { a: summary.installed, b: summary.total });
  } else if (summary?.error) summaryText = t("点击打开模型下载");

  return (
    <div className="settings-field">
      <div className="field-label">{t("模型下载与管理")}</div>
      <button type="button" className="button model-download-open" onClick={onOpen}>
        {t("打开模型管理 · 一键补齐缺失模型")}
      </button>
      <small>
        {t("列出项目需要的模型文件：已有的标记已安装，缺失的可单独下载或一键全部补齐。")}
        {summaryText ? ` ${summaryText}` : ""}
      </small>
    </div>
  );
}

export function SettingsModal({ settings, system, models, onClose, onSaved, onOpenModels, scanSummary }) {
  const { t } = useI18n();
  const deviceId = useId();
  const vramId = useId();
  const ramId = useId();
  const spillId = useId();
  const killId = useId();
  const shutdownId = useId();
  const delayId = useId();
  const watermarkTextId = useId();
  const [draft, setDraft] = useState({
    models_dir: settings?.models_dir || "",
    tela_path: settings?.tela_path || "",
    output_dir: settings?.output_dir || "",
    offline: Boolean(settings?.offline),
    device: String(settings?.device ?? "0"),
    vram_budget: settings?.vram_budget || "",
    ram_budget: settings?.ram_budget || "",
    spill_dir: settings?.spill_dir || "",
    ram_clean_kill_list: settings?.ram_clean_kill_list || "",
    ram_clean_kill_enabled: Boolean(settings?.ram_clean_kill_enabled),
    auto_shutdown: settings?.auto_shutdown || "",
    shutdown_delay_s: String(settings?.shutdown_delay_s || "60"),
    desktop_notify: settings?.desktop_notify !== false,
    notify_sound: settings?.notify_sound !== false,
    serve_listen: settings?.serve_listen || "127.0.0.1:8765",
    serve_start_free: settings?.serve_start_free !== false,
    serve_idle_unload_seconds: String(settings?.serve_idle_unload_seconds ?? "300"),
    serve_work_dir: settings?.serve_work_dir || "",
    serve_job_ttl_s: String(settings?.serve_job_ttl_s ?? "3600"),
    serve_max_queue: String(settings?.serve_max_queue ?? "64"),
    serve_log_format: settings?.serve_log_format || "text",
    serve_allow_local_paths: Boolean(settings?.serve_allow_local_paths),
    serve_use_local_models: settings?.serve_use_local_models !== false,
    serve_api_key: "",
    latent_chain_export: Boolean(settings?.latent_chain_export),
    watermark_enabled: settings?.watermark_enabled !== false,
    watermark_text: settings?.watermark_text || "xin",
    watermark_position: settings?.watermark_position || "bottom_right",
  });
  const baselineRef = useRef(JSON.stringify(draft));
  const [saving, setSaving] = useState(false);
  const [pickingSpill, setPickingSpill] = useState(false);
  const [memory, setMemory] = useState(null);
  const [storage, setStorage] = useState(null);
  const [tab, setTab] = useState("paths");
  const [dirtyPrompt, setDirtyPrompt] = useState(false);
  const [savedScan, setSavedScan] = useState(null);
  const [notifyPermission, setNotifyPermission] = useState(() => (
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  ));

  const isDirty = JSON.stringify(draft) !== baselineRef.current;
  const notifyDenied = notifyPermission === "denied";

  useEffect(() => {
    let alive = true;
    const query = `?ram_budget=${encodeURIComponent(draft.ram_budget || "")}`
      + `&vram_budget=${encodeURIComponent(draft.vram_budget || "")}`
      + `&device=${encodeURIComponent(draft.device || "")}`;
    api(`/api/system/memory${query}`)
      .then((data) => { if (alive) setMemory(data); })
      .catch(() => {});
    return () => { alive = false; };
  }, [draft.ram_budget, draft.vram_budget, draft.device]);

  useEffect(() => {
    let alive = true;
    api("/api/system/storage")
      .then((data) => { if (alive) setStorage(data); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const requestClose = () => {
    if (saving) return;
    if (isDirty) setDirtyPrompt(true);
    else onClose?.();
  };

  const toggleDesktopNotify = async (checked) => {
    if (checked && typeof Notification !== "undefined" && Notification.requestPermission) {
      let result;
      try {
        result = await Notification.requestPermission();
      } catch {
        result = Notification.permission;
      }
      setNotifyPermission(result);
      if (result === "denied") {
        setDraft((prev) => ({ ...prev, desktop_notify: false }));
        return;
      }
    }
    setDraft((prev) => ({ ...prev, desktop_notify: checked }));
  };

  const save = async (e) => {
    e?.preventDefault?.();
    if (saving) return;
    setSaving(true);
    try {
      const payload = await postJson("/api/settings", draft);
      const nextBaseline = { ...draft, serve_api_key: "" };
      baselineRef.current = JSON.stringify(nextBaseline);
      setDraft((prev) => ({ ...prev, serve_api_key: "" }));
      const summary = normalizeScanSummary(scanSummary || payload) || normalizeScanSummary({ models, invalid_models: [] });
      setSavedScan(summary);
      setDirtyPrompt(false);
      onSaved(payload);
    } catch (error) {
      toast(t(error.message), "error", 6500);
    } finally {
      setSaving(false);
    }
  };

  const latentChainSupported = Boolean(system?.capabilities?.features?.latent_chain?.supported);
  const gpus = system.gpus || [];
  const selectedGpu = gpus.find((g) => String(g.index) === String(draft.device)) || gpus[0] || null;
  const selectedVramGb = selectedGpu?.vram_total_mb ? Math.round(selectedGpu.vram_total_mb / 1024) : 0;
  const selectedVramFreeGb = selectedGpu?.vram_free_mb ? selectedGpu.vram_free_mb / 1024 : 0;
  const safeVramGb = computeSafeVramGb(selectedVramGb, selectedVramFreeGb);
  const recommended = recommendedBudget(selectedGpu);
  const recommendedGb = recommended ? Number(recommended.replace(/gb$/i, "")) : 0;
  const budgetGb = draft.vram_budget ? Number(String(draft.vram_budget).replace(/gb$/i, "")) : 0;
  const budgetTooHigh = selectedVramGb > 0 && budgetGb > 0
    && (budgetGb > selectedVramGb || (safeVramGb > 0 && budgetGb > safeVramGb + 0.05));
  const vramOptionValues = [...new Set([
    ...BUDGET_STEPS,
    ...(recommendedGb ? [recommendedGb] : []),
  ])].sort((a, b) => a - b);
  const deviceOptions = gpus.length
    ? gpus.map((g) => [String(g.index), t("显卡 {i} · {name}（{gb} GB）", { i: g.index, name: g.name, gb: Math.round(g.vram_total_mb / 1024) })])
    : [["0", t("显卡 0（默认）")], ["1", t("显卡 1")], ["2", t("显卡 2")], ["3", t("显卡 3")]];
  if (String(draft.device) !== "auto" && !deviceOptions.some(([value]) => value === String(draft.device))) {
    deviceOptions.push([String(draft.device), t("显卡 {i}", { i: draft.device })]);
  }
  deviceOptions.push(["auto", t("自动")]);
  const GPU_SUPPORT_LABELS = {
    supported: "已支持",
    untested: "未测试",
    unsupported: "不支持",
    cuda_error: "CUDA 异常",
    no_kernel_image: "缺少内核镜像",
  };
  const summary = [
    t("引擎：{v}", { v: system.version || t("未检测到") }),
    t("显卡：{list}", {
      list: gpus.map((g) => `${g.name}(${Math.round(g.vram_total_mb / 1024)}GB${g.support ? ` · ${GPU_SUPPORT_LABELS[g.support] ? t(GPU_SUPPORT_LABELS[g.support]) : g.support}` : ""})`).join("、") || t("无"),
    }),
    t("主模型：{a} · LoRA：{b}", { a: models.checkpoints.length, b: models.loras.length }),
  ].join("\n");

  const notifyHint = notifyPermission === "granted"
    ? t("已允许")
    : notifyPermission === "denied"
      ? t("已拒绝：需在站点设置中改允许")
      : notifyPermission === "default"
        ? t("未询问")
        : t("当前浏览器不支持通知");
  const watermarkPreviewText = String(draft.watermark_text || "xin").trim() || "xin";
  const watermarkPosition = WATERMARK_POSITIONS.find((item) => item.id === draft.watermark_position) || WATERMARK_POSITIONS[3];

  return (
    <>
    <Modal
      open
      onClose={requestClose}
      closeDisabled={saving}
      title={t("设置")}
      width="md"
      className="settings-modal"
    >
        <div className="settings-tabs" role="tablist" aria-label={t("设置分类")}>
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`settings-tab${tab === item.id ? " active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              {t(item.label)}
            </button>
          ))}
        </div>
        <form onSubmit={save}>
          <div className="settings-tab-panel" role="tabpanel" hidden={tab !== "paths"}>
            <PathRow
              emphasized
              label={t("模型根目录")}
              value={draft.models_dir}
              onChange={(value) => setDraft({ ...draft, models_dir: value })}
              kind="directory"
              hint={<>{t("对应")} <code>TELA_MODELS</code>。{t("Tela 会从以下子目录读取")}：<code>diffusion_models</code>、<code>loras</code>、<code>text_encoders</code>、<code>vae</code>。</>}
            />
            <PathRow
              label={t("Tela 可执行文件")}
              value={draft.tela_path}
              onChange={(value) => setDraft({ ...draft, tela_path: value })}
              kind="file"
              extensions={[".exe"]}
            />
            <PathRow
              label={t("作品输出目录")}
              value={draft.output_dir}
              onChange={(value) => setDraft({ ...draft, output_dir: value })}
              kind="directory"
            />
            <div className="settings-field">
              <label htmlFor={deviceId}>{t("使用显卡")}</label>
              <Select id={deviceId} value={draft.device} onChange={(e) => setDraft({ ...draft, device: e.target.value })}>
                {deviceOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
              <small>{t("多卡机器可指定渲染所用显卡。检测到的显卡见扫描摘要。")}</small>
            </div>
            <TelaPullEntry settings={settings} onOpen={onOpenModels} />
            <div className="scan-summary">{summary}</div>
            {savedScan ? (
              <div className="scan-summary" role="status" data-state="saved">
                {t("已扫描到 {a} 个主模型 / {b} 个 LoRA / {c} 个不可用", {
                  a: savedScan.models ?? 0,
                  b: savedScan.loras ?? 0,
                  c: savedScan.invalid ?? 0,
                })}
              </div>
            ) : null}
          </div>

          <div className="settings-tab-panel" role="tabpanel" hidden={tab !== "memory"}>
            <div className="settings-field split-field">
              <div>
                <label htmlFor={vramId}>{t("显存预算")}</label>
                <Select
                  id={vramId}
                  value={draft.vram_budget}
                  aria-invalid={budgetTooHigh ? "true" : undefined}
                  aria-describedby={budgetTooHigh ? `${vramId}-warning` : undefined}
                  onChange={(e) => setDraft({ ...draft, vram_budget: e.target.value })}
                >
                  <option value="">{t("自动（按显卡推荐 {v}）", { v: recommended || "…" })}</option>
                  {vramOptionValues.map((gb) => <option key={gb} value={`${gb}gb`}>{gb} GB</option>)}
                </Select>
                {recommended ? (
                  <small className="budget-hint">
                    {t("{total} GB 显存，推荐预算 {gb} GB（已预留约 1 GB 给桌面与系统）", { total: selectedVramGb, gb: recommendedGb })}
                    {draft.vram_budget !== recommended ? (
                      <button type="button" className="budget-apply" onClick={() => setDraft({ ...draft, vram_budget: recommended })}>{t("应用")}</button>
                    ) : null}
                  </small>
                ) : null}
                {budgetTooHigh ? (
                  <small id={`${vramId}-warning`} className="budget-warning">
                    {t("预算接近或超过桌面安全线")}{recommendedGb ? t("（建议不高于 {gb} GB）", { gb: recommendedGb }) : ""}{t("，浏览器/桌面占显存时可能触发换出或 OOM。")}
                  </small>
                ) : null}
                <small>
                  {t("「自动」按显卡总显存预留约 1 GB 给桌面与系统，其余交给 Tela 规划（8 GB→7 GB、16 GB→15 GB），遇到其它程序大量占显存时自动下调；显存不超过 13.5 GB 时自动关闭编解码预载并启用 QKV 分块。")}
                </small>
              </div>
              <div>
                <label htmlFor={ramId}>{t("内存预算")}</label>
                <Select id={ramId} value={draft.ram_budget} onChange={(e) => setDraft({ ...draft, ram_budget: e.target.value })}>
                  <option value="">{t("自动")}</option>
                  <option value="3gb">3 GB</option>
                  <option value="6gb">6 GB</option>
                  <option value="8gb">8 GB</option>
                  <option value="12gb">12 GB</option>
                  <option value="16gb">16 GB</option>
                  <option value="24gb">24 GB</option>
                  <option value="32gb">32 GB</option>
                  <option value="48gb">48 GB</option>
                  <option value="64gb">64 GB</option>
                </Select>
                <small>
                  {t("物理内存不超过 32 GB 的机器建议把 Windows 虚拟内存（页面文件）设为 45–65 GB 并放到 SSD 上。")}
                </small>
              </div>
            </div>
            {memory?.available ? (
              <div className="settings-field memory-status">
                <div className="field-label">{t("当前主机内存（解码安全余量）")}</div>
                <div className="memory-status-grid">
                  <span>{t("物理内存")} {formatGib(memory.physical_total_gib)} · {t("可用")} {formatGib(memory.physical_available_gib)}</span>
                  <span>{t("提交余量")} {formatGib(memory.commit_available_gib)} / {t("上限")} {formatGib(memory.commit_limit_gib)}</span>
                  <span>
                    {t("解码可用余量 ≈ {gb}", { gb: formatGib(memory.headroom_gib) })}（{t("内存预算")}{" "}
                    {memory.budget_source === "auto_tight"
                      ? t("自动护航 {gb}", { gb: memory.budget_gib ? `${Math.round(memory.budget_gib)} GB` : "" })
                      : memory.budget_gib ? t("手动 {gb}", { gb: `${Math.round(memory.budget_gib)} GB` }) : t("自动 · 未设上限")}）
                  </span>
                  {memory.vram && Number(memory.vram.total_gb) > 0 ? (
                    <span>
                      {t("显存")} {memory.vram.name || t("显卡 {i}", { i: memory.vram.device ?? "" })} {formatGib(memory.vram.total_gb)}
                      {" · "}{t("安全线")} {formatGib(memory.vram.safe_gb)}
                      {" · "}
                      {memory.vram.source === "explicit"
                        ? t("手动 {v}", { v: memory.effective?.vram_budget || "" })
                        : memory.vram.source === "auto_safe"
                          ? t("自动护航 {v}", { v: memory.effective?.vram_budget || "" })
                          : t("自动（引擎决定）")}
                      {memory.vram.low_vram ? t(" · 低显存自动关闭编解码预载") : ""}
                    </span>
                  ) : null}
                  {Array.isArray(memory.pagefiles) && memory.pagefiles.length ? (
                    <span>
                      {t("页面文件")}：{memory.pagefiles.map((pf) => `${pf.path} ${pf.max_mb ? t("上限 {gb} GB", { gb: (pf.max_mb / 1024).toFixed(0) }) : t("系统管理")}`).join("；")}
                    </span>
                  ) : null}
                </div>
                {memory.warning ? <small className="budget-warning">{t(memory.warning)}</small> : null}
                <small>{t("启动渲染前 WebUI 会按引擎同一口径检查余量：不足时先暂停启动、等待内存释放，而不是采样完才在解码阶段失败。")}</small>
              </div>
            ) : null}
            <div className="settings-field">
              <label htmlFor={spillId}>{t("显存溢出目录")}</label>
              <div className="input-with-button">
                <input id={spillId} value={draft.spill_dir} onChange={(e) => setDraft({ ...draft, spill_dir: e.target.value })} spellCheck="false" placeholder={t("留空自动使用输出目录下的 spill 子目录")} />
                <button type="button" className="mini-button" onClick={() => setPickingSpill(true)} aria-label={t("选择显存溢出目录")}>{t("选择")}</button>
                <button type="button" className="mini-button" aria-label={t("打开显存溢出目录")} onClick={() => postJson("/api/open-spill", {}).catch((err) => toast(err.message, "error"))}>{t("打开")}</button>
              </div>
              {pickingSpill ? (
                <PathPicker
                  kind="directory"
                  initial={draft.spill_dir}
                  onClose={() => setPickingSpill(false)}
                  onPick={(path) => { setDraft({ ...draft, spill_dir: path }); setPickingSpill(false); }}
                />
              ) : null}
              <small>{t("显存不足时的换出目录（--spill-dir），请指向 NVMe/SSD 而不是内存盘。留空自动使用输出目录下的 spill 子目录。")}</small>
            </div>
            <div className="settings-field">
              <label htmlFor={killId}>{t("渲染内存不足时允许自动结束的后台程序")}</label>
              <label className="switch-row inline" htmlFor={`${killId}-enabled`}>
                <span>
                  <strong>{t("启用白名单自动结束")}</strong>
                  <small>{t("默认关闭；开启后仅在低内存清理时才会结束下列程序。")}</small>
                </span>
                <input
                  id={`${killId}-enabled`}
                  type="checkbox"
                  checked={draft.ram_clean_kill_enabled}
                  onChange={(e) => setDraft({ ...draft, ram_clean_kill_enabled: e.target.checked })}
                />
                <span className="switch-track" aria-hidden="true" />
              </label>
              <input
                id={killId}
                value={draft.ram_clean_kill_list}
                onChange={(e) => setDraft({ ...draft, ram_clean_kill_list: e.target.value })}
                spellCheck="false"
                placeholder={t("留空不结束任何程序，例如：chrome.exe, WorkBuddy-app.exe")}
              />
              <small>{t("仅在渲染内存不足时按 exe 名精确匹配结束后台进程，真正释放被占用的内存；不会结束 tela.exe、系统关键进程、当前前台程序和 WebUI 自身。")}</small>
            </div>
            <div className="settings-field">
              <label>{t("本地数据占用")}</label>
              {storage ? (
                <>
                  <ul className="storage-usage-list">
                    {(storage.items || []).map((item) => (
                      <li key={item.key}>
                        <span>{t(STORAGE_ITEM_LABELS[item.key] || item.key)}</span>
                        <em>{formatBytes(item.bytes)}</em>
                      </li>
                    ))}
                  </ul>
                  <small>{t("共 {size} · {files} 个文件", { size: formatBytes(storage.total_bytes), files: storage.total_files })}</small>
                  <small>{t("数据目录：{dir}", { dir: storage.data_dir })}</small>
                </>
              ) : (
                <small>{t("正在读取存储占用…")}</small>
              )}
            </div>
          </div>

          <div className="settings-tab-panel" role="tabpanel" hidden={tab !== "automation"}>
            <div className="settings-field split-field">
              <div>
                <label htmlFor={shutdownId}>{t("任务完成后自动关机")}</label>
                <Select id={shutdownId} value={draft.auto_shutdown} onChange={(e) => setDraft({ ...draft, auto_shutdown: e.target.value })}>
                  <option value="">{t("关闭")}</option>
                  <option value="success">{t("仅全部成功")}</option>
                  <option value="always">{t("任意结果")}</option>
                </Select>
                <small>{t("队列清空后执行，默认倒计时 60 秒，可在顶部横幅取消。")}</small>
              </div>
              <div>
                <label htmlFor={delayId}>{t("关机倒计时（秒）")}</label>
                <input
                  id={delayId}
                  type="number"
                  min="10"
                  max="3600"
                  value={draft.shutdown_delay_s}
                  disabled={!draft.auto_shutdown}
                  onChange={(e) => setDraft({ ...draft, shutdown_delay_s: e.target.value })}
                />
                <small>{t("10–3600 秒；留出取消与保存时间。")}</small>
              </div>
            </div>
            <div className="modal-switch-group">
              <label className="switch-row modal-switch">
                <span>
                  <strong>{t("桌面通知")}</strong>
                  <small>{t("任务完成/失败时发送浏览器通知（需授予通知权限）。")}</small>
                  <small className="notify-permission" data-state={notifyPermission}>{notifyHint}</small>
                </span>
                <input
                  type="checkbox"
                  checked={draft.desktop_notify && !notifyDenied}
                  disabled={notifyDenied}
                  onChange={(e) => toggleDesktopNotify(e.target.checked)}
                />
                <span className="switch-track" />
              </label>
              <label className="switch-row modal-switch">
                <span><strong>{t("提示音")}</strong><small>{t("任务完成或失败时播放提示音。")}</small></span>
                <input type="checkbox" checked={draft.notify_sound} onChange={(e) => setDraft({ ...draft, notify_sound: e.target.checked })} />
                <span className="switch-track" />
              </label>
              <label className="switch-row modal-switch">
                <span><strong>{t("离线模式")}</strong><small>{t("禁止 Tela 从网络下载缺失权重。模型已齐全时建议开启。")}</small></span>
                <input type="checkbox" checked={draft.offline} onChange={(e) => setDraft({ ...draft, offline: e.target.checked })} />
                <span className="switch-track" />
              </label>
              <label className="switch-row modal-switch">
                <span>
                  <strong>{t("保存最终视频潜变量（连续解码）")}</strong>
                  <small>{t("Tela 0.6.0+：先导出轻量最终视频潜变量，再独立解码为 MP4；保留 .latent.safetensors 供连续解码或重新解码，画质无损。")}</small>
                  {!latentChainSupported ? (
                    <small className="notify-permission" data-state="denied">{t("当前引擎不支持，需升级到 Tela 0.6.0 或更高版本。")}</small>
                  ) : null}
                </span>
                <input
                  type="checkbox"
                  checked={draft.latent_chain_export && latentChainSupported}
                  disabled={!latentChainSupported}
                  onChange={(e) => setDraft({ ...draft, latent_chain_export: e.target.checked })}
                />
                <span className="switch-track" />
              </label>
            </div>
          </div>

          <div className="settings-tab-panel" role="tabpanel" hidden={tab !== "watermark"}>
            <div className="modal-switch-group">
              <label className="switch-row modal-switch">
                <span>
                  <strong>{t("成片水印总开关")}</strong>
                  <small>{t("全局生效：创作向导、画布、短剧、超分与素材重跑等所有图片和视频输出统一叠加水印；关闭则全部不加。")}</small>
                </span>
                <input
                  type="checkbox"
                  checked={draft.watermark_enabled}
                  onChange={(e) => setDraft({ ...draft, watermark_enabled: e.target.checked })}
                />
                <span className="switch-track" />
              </label>
            </div>
            <div className={`settings-field split-field watermark-settings-row${draft.watermark_enabled ? "" : " is-disabled"}`}>
              <div>
                <label htmlFor={watermarkTextId}>{t("水印文字")}</label>
                <input
                  id={watermarkTextId}
                  type="text"
                  maxLength="40"
                  placeholder="xin"
                  disabled={!draft.watermark_enabled}
                  value={draft.watermark_text}
                  onChange={(e) => setDraft({ ...draft, watermark_text: e.target.value })}
                />
                <small>{t("默认 `xin`，支持中文；留空时使用 `xin`，最多 40 字。")}</small>
              </div>
              <div>
                <label>{t("水印位置")}</label>
                <div className="watermark-position-grid" role="radiogroup" aria-label={t("水印位置")}>
                  {WATERMARK_POSITIONS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={draft.watermark_position === item.id}
                      disabled={!draft.watermark_enabled}
                      className={`watermark-position-option${draft.watermark_position === item.id ? " active" : ""}`}
                      onClick={() => setDraft({ ...draft, watermark_position: item.id })}
                    >
                      <span className="watermark-position-mini" data-position={item.id} aria-hidden="true"><i /></span>
                      {t(item.label)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {draft.watermark_enabled ? (
              <div className="settings-field watermark-preview-field">
                <label>{t("水印效果预览")}</label>
                <div
                  className="watermark-preview-stage"
                  data-position={draft.watermark_position}
                  role="img"
                  aria-label={t("水印效果预览：{text}，灰色，{position}", { text: watermarkPreviewText, position: t(watermarkPosition.label) })}
                >
                  <div className="watermark-preview-frame" aria-hidden="true" />
                  <em aria-hidden="true">{watermarkPreviewText}</em>
                </div>
                <small>{t("灰色半透明 · {position} · 由 ffmpeg 在生成完成后叠加，不改写提示词。", { position: t(watermarkPosition.label) })}</small>
              </div>
            ) : null}
          </div>

          <div className="settings-tab-panel" role="tabpanel" hidden={tab !== "serve"}>
            <ServeSection settings={settings} draft={draft} setDraft={setDraft} />
          </div>

          <div className="modal-actions">
            <button type="button" className="button secondary-button" onClick={requestClose} disabled={saving}>{t("取消")}</button>
            <button type="submit" className="button model-path-button" disabled={saving} aria-busy={saving}>
              {saving ? <>{t("正在扫描…")}</> : t("保存")}
            </button>
          </div>
        </form>
    </Modal>
      {dirtyPrompt ? (
        <Modal
          open
          onClose={() => setDirtyPrompt(false)}
          title={t("有未保存的修改")}
          width="sm"
        >
          <div className="confirm-copy settings-dirty-copy">
            <p className="confirm-message">{t("设置已修改，是否保存后再关闭？")}</p>
          </div>
          <div className="modal-actions">
            <button type="button" className="button secondary-button" onClick={() => setDirtyPrompt(false)}>{t("继续编辑")}</button>
            <button type="button" className="button secondary-button" onClick={() => { setDirtyPrompt(false); onClose?.(); }}>{t("放弃修改")}</button>
            <button type="button" className="button model-path-button" disabled={saving} onClick={(e) => save(e)}>{t("保存")}</button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
