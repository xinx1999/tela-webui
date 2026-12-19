import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, formatBytes, postJson, toast } from "./api.js";
import { Select } from "./Select.jsx";

const STATUS_LABELS = {
  queued: "排队",
  downloading: "下载中",
  verifying: "校验中",
  completed: "已完成",
  failed: "失败",
  canceled: "已取消",
  interrupted: "已中断",
};

function filenameFromURL(value) {
  try {
    const parsed = new URL(value);
    const name = decodeURIComponent(parsed.pathname.split("/").pop() || "");
    return name.endsWith(".safetensors") ? name : "";
  } catch {
    return "";
  }
}

function formatSpeed(value) {
  const bytes = Number(value || 0);
  return bytes > 0 ? `${formatBytes(bytes)}/s` : "";
}

function formatETA(value) {
  const seconds = Number(value || 0);
  if (!seconds) return "";
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.ceil(seconds / 60)} 分钟`;
}

export function ModelManager({ modelsDir, onClose, onCompleted }) {
  const [data, setData] = useState({ downloads: [], categories: [] });
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [url, setURL] = useState("");
  const [category, setCategory] = useState("checkpoints");
  const [filename, setFilename] = useState("");
  const [filenameTouched, setFilenameTouched] = useState(false);
  const completedSeen = useRef(new Set());
  const initialized = useRef(false);

  const active = useMemo(
    () => (data.downloads || []).some((item) => ["queued", "downloading", "verifying"].includes(item.status)),
    [data.downloads]
  );

  const refresh = async () => {
    try {
      const payload = await api("/api/model-downloads");
      setData(payload);
      const completed = (payload.downloads || []).filter((item) => item.status === "completed");
      let newlyCompleted = false;
      if (!initialized.current) {
        for (const item of completed) completedSeen.current.add(item.id);
        initialized.current = true;
      }
      for (const item of completed) {
        if (!completedSeen.current.has(item.id)) {
          completedSeen.current.add(item.id);
          newlyCompleted = true;
        }
      }
      if (newlyCompleted && onCompleted) onCompleted();
    } catch (error) {
      toast(error.message, "error", 5000);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [active]);

  const updateURL = (value) => {
    setURL(value);
    if (!filenameTouched) setFilename(filenameFromURL(value));
  };

  const start = async (event) => {
    event.preventDefault();
    if (!url.trim()) {
      toast("请填写 HTTPS 模型下载地址。", "warning");
      return;
    }
    setStarting(true);
    try {
      await postJson("/api/model-downloads", {
        url: url.trim(),
        category,
        filename: filename.trim(),
      });
      setURL("");
      setFilename("");
      setFilenameTouched(false);
      toast("模型下载已加入后台队列。", "success", 4500);
      await refresh();
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setStarting(false);
    }
  };

  const cancel = async (item) => {
    try {
      await postJson(`/api/model-downloads/${encodeURIComponent(item.id)}/cancel`, {});
      toast("已发送取消请求。", "warning");
      await refresh();
    } catch (error) {
      toast(error.message, "error");
    }
  };

  const categories = data.categories?.length ? data.categories : [
    { value: "checkpoints", label: "DiT 主模型", directory: "diffusion_models" },
    { value: "loras", label: "LoRA", directory: "loras" },
    { value: "text_encoders", label: "文本编码器", directory: "text_encoders" },
    { value: "vaes", label: "VAE", directory: "vae" },
    { value: "upscalers", label: "超分模型", directory: "upscale_models" },
  ];
  const selectedCategory = categories.find((item) => item.value === category) || categories[0];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card model-manager-card" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">MODEL MANAGER</span>
            <h2>模型下载管理</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="model-manager-body">
          <div className="model-manager-note">
            <strong>安全下载</strong>
            <span>仅允许 HTTPS、仅写入模型根目录下的已知子目录，完成前先写 <code>.part</code> 并校验 safetensors 文件头。</span>
            <code>{modelsDir || "未配置模型根目录"}</code>
          </div>

          <form className="model-download-form" onSubmit={start}>
            <div className="settings-field">
              <label>下载到</label>
              <Select value={category} onChange={(event) => setCategory(event.target.value)}>
                {categories.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label} · {item.directory}
                  </option>
                ))}
              </Select>
              <small>目标目录：{selectedCategory?.directory || "—"}</small>
            </div>
            <div className="settings-field">
              <label>HTTPS 下载地址</label>
              <input
                value={url}
                onChange={(event) => updateURL(event.target.value)}
                placeholder="https://huggingface.co/.../model.safetensors"
                spellCheck="false"
              />
              <small>支持 Hugging Face、ModelScope 等提供 .safetensors 直链的站点。</small>
            </div>
            <div className="settings-field">
              <label>保存文件名</label>
              <input
                value={filename}
                onChange={(event) => { setFilename(event.target.value); setFilenameTouched(true); }}
                placeholder="自动从链接识别"
                spellCheck="false"
              />
            </div>
            <button type="submit" className="button model-path-button" disabled={starting || !modelsDir}>
              {starting ? "正在创建…" : "开始后台下载"}
            </button>
          </form>

          <div className="download-history-head">
            <h3>下载任务</h3>
            <button type="button" className="mini-button" onClick={refresh} disabled={loading}>刷新</button>
          </div>
          <div className="download-list">
            {data.downloads?.length ? data.downloads.map((item) => {
              const isActive = ["queued", "downloading", "verifying"].includes(item.status);
              return (
                <div className="download-row" key={item.id} data-status={item.status}>
                  <div className="download-row-head">
                    <div>
                      <strong title={item.filename}>{item.filename}</strong>
                      <span>{item.category_label} · {item.host}</span>
                    </div>
                    <span className="download-status">{STATUS_LABELS[item.status] || item.status}</span>
                  </div>
                  <div className="download-progress">
                    <span style={{ width: `${item.progress || 0}%` }} />
                  </div>
                  <div className="download-row-foot">
                    <span>
                      {formatBytes(item.bytes_received)}
                      {item.total_bytes ? ` / ${formatBytes(item.total_bytes)}` : ""}
                      {item.speed_bps ? ` · ${formatSpeed(item.speed_bps)}` : ""}
                      {item.eta_s ? ` · 剩余 ${formatETA(item.eta_s)}` : ""}
                    </span>
                    {isActive ? (
                      <button type="button" className="mini-button danger-button" onClick={() => cancel(item)}>取消</button>
                    ) : null}
                  </div>
                  {item.error ? <div className="download-error">{item.error}</div> : null}
                </div>
              );
            }) : (
              <div className="download-empty">{loading ? "正在读取下载任务…" : "还没有在线下载任务。"}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
