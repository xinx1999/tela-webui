import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, formatBytes, postJson, toast } from "./api.js";
import { LibraryAssetPicker } from "./LibraryAssetPicker.jsx";
import { Select } from "./Select.jsx";

const RETENTION_OPTIONS = [
  ["", "默认（1.0）"],
  ["fully_preserved", "fully_preserved · 严格保持"],
  ["partially_preserved", "partially_preserved · 部分保持"],
  ["attribute_transfer", "attribute_transfer · 迁移属性"],
  ["weak_reference", "weak_reference · 弱参考"],
];

const SIZE_OPTIONS = [
  ["", "默认（按原图面积）"],
  ["match", "match · 匹配输出面积"],
  ["max", "max · 短边上限 2048"],
  ["0.5mp", "0.5 MP · 轻量"],
  ["1.0mp", "1.0 MP · 推荐"],
  ["2.0mp", "2.0 MP · 高细节"],
];

const UPSCALE_SOURCE_EXTENSIONS = /^(png|jpg|jpeg|webp|bmp)$/i;

function kindFromName(name) {
  const extension = String(name || "").split(".").pop().toLowerCase();
  if (/^(mp4|mov|webm|mkv)$/.test(extension)) return "video";
  if (/^(wav|mp3|flac|ogg|m4a)$/.test(extension)) return "audio";
  return "image";
}

function refmodUsage(item) {
  if (!item.valid) return item.error || "文件无效";
  const pieces = [];
  if (item.kind === "bundle") pieces.push(`${item.members || 1} 个成员`);
  if (item.source_kind) pieces.push(item.source_kind);
  if (item.tokens) pieces.push(`${item.tokens} tokens`);
  if (item.dtype) pieces.push(item.dtype.toUpperCase());
  if (item.size) pieces.push(formatBytes(item.size));
  return pieces.join(" · ");
}

export function RefModManager({ modelsDir, jobs = [], onClose, onChanged, onUse }) {
  const [data, setData] = useState({ directory: "", exists: false, refmods: [] });
  const [loading, setLoading] = useState(true);
  const [refs, setRefs] = useState([]);
  const [mask, setMask] = useState(null);
  const [form, setForm] = useState({
    name: "",
    label: "",
    concept: "character",
    description: "",
    retention: "fully_preserved",
    dtype: "f32",
    maxSeconds: "",
    frames: "",
    size: "",
    overwrite: false,
  });
  const [advanced, setAdvanced] = useState(false);
  const [baking, setBaking] = useState(false);
  const [bakeJob, setBakeJob] = useState(null);
  const [deleting, setDeleting] = useState("");
  const [editing, setEditing] = useState(null);
  const [thumbPreview, setThumbPreview] = useState(null);
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false);
  const fileInputRef = useRef(null);
  const maskInputRef = useRef(null);

  const activeJob = useMemo(
    () => bakeJob && ["queued", "running"].includes(bakeJob.status),
    [bakeJob]
  );

  const refresh = async () => {
    try {
      const payload = await api("/api/refmods");
      setData(payload);
    } catch (error) {
      toast(error.message, "error", 5000);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { refresh(); }, []);

  useEffect(() => {
    if (!activeJob || !bakeJob?.id) return undefined;
    const timer = window.setInterval(async () => {
      try {
        const payload = await api(`/api/jobs/${encodeURIComponent(bakeJob.id)}`);
        setBakeJob(payload);
        if (payload.status === "completed") {
          toast(`RefMod「${payload.params?.name || form.name}」烘焙完成。`, "success", 5000);
          await refresh();
          onChanged?.();
        } else if (payload.status === "failed") {
          toast(payload.error || "RefMod 烘焙失败。", "error", 7000);
        }
      } catch (error) {
        toast(error.message, "error", 5000);
      }
    }, 1600);
    return () => window.clearInterval(timer);
  }, [activeJob, bakeJob?.id, form.name]);

  const upload = async (file) => {
    const response = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file,
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.error || "上传失败");
    return payload;
  };

  const addRefs = async (fileList) => {
    for (const file of [...fileList]) {
      try {
        const payload = await upload(file);
        setRefs((previous) => [
          ...previous,
          {
            path: payload.path,
            url: payload.url,
            name: file.name,
            kind: kindFromName(file.name),
            size: kindFromName(file.name) === "audio" ? "" : "1.0mp",
          },
        ]);
      } catch (error) {
        toast(error.message, "error", 5000);
      }
    }
  };

  const addMask = async (file) => {
    if (!file) return;
    try {
      const payload = await upload(file);
      setMask({ path: payload.path, url: payload.url, name: file.name });
    } catch (error) {
      toast(error.message, "error", 5000);
    }
  };

  const moveRef = (index, direction) => {
    const destination = index + direction;
    if (destination < 0 || destination >= refs.length) return;
    setRefs((previous) => {
      const next = [...previous];
      [next[index], next[destination]] = [next[destination], next[index]];
      return next;
    });
  };

  const updateRef = (index, patch) => {
    setRefs((previous) => previous.map((item, current) => (
      current === index ? { ...item, ...patch } : item
    )));
  };

  const startBake = async (event) => {
    event.preventDefault();
    if (!refs.length) {
      toast("请先添加至少一个参考图片、视频或音频。", "warning");
      return;
    }
    if (!form.name.trim()) {
      toast("请填写 RefMod 名称。", "warning");
      return;
    }
    setBaking(true);
    try {
      const payload = await postJson("/api/refmods/bake", {
        name: editing ? editing.name : form.name.trim(),
        label: form.label.trim(),
        concept: form.concept.trim(),
        description: form.description.trim(),
        retention: form.retention,
        dtype: form.dtype,
        mask: mask?.path || "",
        max_seconds: form.maxSeconds,
        frames: form.frames,
        size: form.size,
        overwrite: editing ? true : form.overwrite,
        refs: refs.map((item) => ({ path: item.path, size: item.size })),
      });
      setBakeJob(payload);
      toast("RefMod 烘焙已加入后台队列。", "success", 4600);
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setBaking(false);
    }
  };

  const removeRefmod = async (item) => {
    if (deleting !== item.name) {
      setDeleting(item.name);
      return;
    }
    try {
      const result = await postJson("/api/refmods/delete", { file: item.file });
      const extra = result?.thumb_removed ? "，并清理了配套缩略图" : "";
      toast(`已删除 RefMod「${item.name}」${extra}。`, "success");
      setDeleting("");
      await refresh();
      onChanged?.();
    } catch (error) {
      toast(error.message, "error", 6000);
    }
  };

  const beginEdit = (item) => {
    setEditing({ name: item.name, file: item.file, label: item.label || item.name });
    setForm((previous) => ({
      ...previous,
      name: item.name,
      label: item.label || item.name,
      concept: item.concept || "character",
      description: item.description || "",
      retention: item.retention ? String(item.retention) : "",
      dtype: item.dtype || "f32",
    }));
    setRefs([]);
    setMask(null);
    setBakeJob(null);
    setAdvanced(false);
    toast(`已载入「${item.label || item.name}」，可修改信息，或重新选择素材覆盖烘焙。`, "success", 5200);
  };

  const cancelEdit = () => {
    setEditing(null);
    setForm({
      name: "", label: "", concept: "character", description: "",
      retention: "fully_preserved", dtype: "f32",
      maxSeconds: "", frames: "", size: "", overwrite: false,
    });
    setRefs([]);
    setMask(null);
    setBakeJob(null);
  };

  const saveMetadata = async (event) => {
    event.preventDefault();
    if (!editing) return;
    setBaking(true);
    try {
      const payload = await postJson("/api/refmods/update", {
        file: editing.file,
        label: form.label.trim(),
        concept: form.concept.trim(),
        description: form.description.trim(),
        retention: form.retention,
      });
      setEditing({ ...editing, label: form.label.trim() });
      toast(`已保存「${payload.refmod?.label || editing.name}」的信息。`, "success", 5000);
      await refresh();
      onChanged?.();
    } catch (error) {
      toast(error.message, "error", 6000);
    } finally {
      setBaking(false);
    }
  };

  return (
    <>
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card refmod-manager-card" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">REFMOD MANAGER</span>
            <h2>RefMod 管理器</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">✕</button>
        </div>

        <div className="refmod-manager-body">
          <div className="model-manager-note">
            <strong>什么是 RefMod</strong>
            <span>
              把人物、服装或声音的 VAE latent 预先烘焙成一个小文件。渲染时用
              <code>--refmod name:强度:复制数</code> 引用，不再重复编码参考图。
            </span>
            <code>{data.directory || `${modelsDir || "模型目录"}/refmods`}</code>
          </div>

          <div className="refmod-manager-grid">
            <section className="refmod-library">
              <div className="download-history-head">
                <h3>已安装 RefMod</h3>
                <button type="button" className="mini-button" onClick={refresh} disabled={loading}>刷新</button>
              </div>
              <div className="refmod-list">
                {data.refmods?.length ? data.refmods.map((item) => (
                  <div className="refmod-row" key={item.file} data-valid={item.valid}>
                    {item.thumb ? (
                      <button
                        type="button"
                        className="refmod-row-thumb"
                        title="点击预览大图"
                        onClick={() => setThumbPreview({ url: item.thumb, label: item.label || item.name })}
                      >
                        <img src={item.thumb} alt={item.label || item.name} />
                      </button>
                    ) : (
                      <span className="refmod-row-thumb refmod-row-thumb-empty" title="该 RefMod 没有缩略图">◉</span>
                    )}
                    <div className="refmod-row-main">
                      <strong title={item.label || item.name}>{item.label || item.name}</strong>
                      <span>{item.name} · {refmodUsage(item)}</span>
                      {item.description ? <small>{item.description}</small> : null}
                      <div className="refmod-badges">
                        <span>
                          {item.kind === "bundle"
                            ? "Bundle v5"
                            : `Single v${item.format_version || 4}`}
                        </span>
                        {item.retention ? <span>retention {item.retention}</span> : null}
                        {!item.valid ? <span className="bad">无效</span> : null}
                      </div>
                    </div>
                    <div className="refmod-row-actions">
                      {item.valid ? (
                        <button
                          type="button"
                          className="mini-button accent-outline"
                          onClick={() => onUse?.(item.name)}
                        >
                          用于当前人物
                        </button>
                      ) : null}
                      {item.valid ? (
                        <button
                          type="button"
                          className={`mini-button${editing?.name === item.name ? " accent-button" : ""}`}
                          onClick={() => beginEdit(item)}
                        >
                          {editing?.name === item.name ? "编辑中" : "编辑"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={`mini-button${deleting === item.name ? " danger-button" : ""}`}
                        onClick={() => removeRefmod(item)}
                        onBlur={() => setDeleting("")}
                      >
                        {deleting === item.name ? "确认删除" : "删除"}
                      </button>
                    </div>
                  </div>
                )) : (
                  <div className="download-empty">
                    {loading ? "正在读取 RefMod…" : "还没有 RefMod。右侧可以用参考素材烘焙一个。"}
                  </div>
                )}
              </div>
            </section>

            <form className="refmod-bake-form" onSubmit={editing ? saveMetadata : startBake}>
              <div className="download-history-head">
                <h3>{editing ? `编辑「${editing.label}」` : "烘焙新 RefMod"}</h3>
                <span className="section-meta">
                  {editing ? "改信息用“保存修改”，换素材或烘焙参数用“重新烘焙覆盖”" : "1 个参考生成 v4，多个参考生成 v5 bundle"}
                </span>
              </div>

              {editing ? (
                <div className="refmod-edit-note">
                  <strong>正在编辑已有 RefMod</strong>
                  <span>
                    名称、标签、描述、概念与保留度属于文件信息，点“保存修改”立即生效，不改动角色本体。
                    若要换素材或改烘焙参数，请在下方重新添加参考素材后点“重新烘焙覆盖”；原文件会被同名覆盖。
                  </span>
                  <div className="refmod-edit-note-actions">
                    <button type="submit" className="mini-button accent-button" disabled={baking || activeJob}>
                      {baking ? "正在保存…" : "保存修改（改完点这里）"}
                    </button>
                    <button type="button" className="mini-button" onClick={cancelEdit}>取消编辑 / 新建</button>
                  </div>
                </div>
              ) : null}

              {editing ? (
                <label className="settings-field">
                  <span>文件名（引用 ID，编辑时不可改）</span>
                  <input value={editing.name} readOnly disabled spellCheck="false" />
                  <small>提示词里用 <code>{editing.name}:强度</code> 引用；想换文件名请新建一个。要改名请在下方“显示标签”里改。</small>
                </label>
              ) : null}

              <div
                className="drop-zone compact-drop"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  addRefs(event.dataTransfer.files || []);
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <strong>添加参考素材</strong>
                <span>图片、视频或音频；顺序会影响 bundle 内的 <code>Picture 1 / Video 1 / Audio 1</code></span>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/*,video/*,audio/*"
                  hidden
                  onChange={(event) => {
                    addRefs(event.target.files || []);
                    event.target.value = "";
                  }}
                />
              </div>
              <div className="asset-source-row compact">
                <span>已生成的人物图或视频也可以直接复用</span>
                <button
                  type="button"
                  className="mini-button accent-outline"
                  onClick={() => setLibraryPickerOpen(true)}
                >
                  从作品库选择
                </button>
              </div>

              {refs.length ? (
                <div className="refmod-ref-list">
                  {refs.map((item, index) => (
                    <div className="refmod-ref-row" key={`${item.path}-${index}`}>
                      <span className="refmod-ref-index">{index + 1}</span>
                      <div className="refmod-ref-preview">
                        {item.kind === "image" && item.url ? <img src={item.url} alt={item.name} /> : null}
                        {item.kind === "video" && item.url ? <video src={item.url} muted preload="metadata" /> : null}
                        {item.kind === "audio" ? <span>♪</span> : null}
                      </div>
                      <div className="refmod-ref-copy">
                        <strong title={item.name}>{item.name}</strong>
                        <span>{item.kind === "image" ? "Picture" : item.kind === "video" ? "Video" : "Audio"} {index + 1}</span>
                      </div>
                      {item.kind !== "audio" ? (
                        <Select
                          value={item.size}
                          onChange={(event) => updateRef(index, { size: event.target.value })}
                          title="烘焙时冻结的细节预算"
                        >
                          {SIZE_OPTIONS
                            .filter(([value]) => item.kind === "image" || !["match", "max"].includes(value))
                            .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </Select>
                      ) : (
                        <span className="refmod-audio-note">音频不加尺寸</span>
                      )}
                      <div className="refmod-ref-tools">
                        <button type="button" className="icon-button" disabled={index === 0}
                          onClick={() => moveRef(index, -1)} title="上移">↑</button>
                        <button type="button" className="icon-button" disabled={index === refs.length - 1}
                          onClick={() => moveRef(index, 1)} title="下移">↓</button>
                        <button type="button" className="icon-button danger-text"
                          onClick={() => setRefs((previous) => previous.filter((_, current) => current !== index))}
                          title="移除">✕</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="refmod-form-grid">
                {editing ? null : (
                  <label className="settings-field">
                    <span>名称（文件名）</span>
                    <input
                      value={form.name}
                      onChange={(event) => {
                        const value = event.target.value;
                        setForm((previous) => ({
                          ...previous,
                          name: value,
                          label: previous.label || value,
                        }));
                      }}
                      placeholder="hero"
                      spellCheck="false"
                    />
                    <small>只允许字母、数字、点、下划线、短横线。</small>
                  </label>
                )}
                <label className="settings-field">
                  <span>显示标签</span>
                  <input
                    value={form.label}
                    onChange={(event) => setForm((previous) => ({ ...previous, label: event.target.value }))}
                    placeholder="主角 · 红色外套"
                  />
                </label>
                <label className="settings-field">
                  <span>概念类型</span>
                  <input
                    value={form.concept}
                    onChange={(event) => setForm((previous) => ({ ...previous, concept: event.target.value }))}
                    placeholder="character"
                  />
                </label>
                <label className="settings-field">
                  <span>烘焙保留度 retention</span>
                  <Select
                    value={form.retention}
                    onChange={(event) => setForm((previous) => ({ ...previous, retention: event.target.value }))}
                  >
                    {form.retention && !RETENTION_OPTIONS.some(([value]) => value === form.retention)
                      ? <option value={form.retention}>{form.retention} · 自定义</option>
                      : null}
                    {RETENTION_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                  <small>这是烘焙强度；渲染时的 strength 会再乘一次。</small>
                </label>
                <label className="settings-field">
                  <span>dtype</span>
                  <Select
                    value={form.dtype}
                    onChange={(event) => setForm((previous) => ({ ...previous, dtype: event.target.value }))}
                  >
                    <option value="f32">f32 · 默认最稳</option>
                    <option value="f16">f16 · 体积更小</option>
                    <option value="bf16">bf16 · 兼容上游</option>
                  </Select>
                </label>
              </div>

              <label className="settings-field">
                <span>外观描述（换人时会写进提示词）</span>
                <textarea
                  rows="2"
                  value={form.description}
                  onChange={(event) => setForm((previous) => ({ ...previous, description: event.target.value }))}
                  placeholder="发色、发型、体型、服装、鞋与配饰…（留空时换人可能只换衣服不换脸）"
                />
              </label>

              <div className="refmod-mask-row">
                <div>
                  <strong>RefMod 遮罩（可选）</strong>
                  <small>白色 = 保留清晰前景，黑色 = 弱化背景；和局部重绘遮罩的语义相反。</small>
                </div>
                {mask ? (
                  <div className="refmod-mask-selected">
                    <span title={mask.name}>{mask.name}</span>
                    <button type="button" className="mini-button danger-button" onClick={() => setMask(null)}>移除</button>
                  </div>
                ) : (
                  <button type="button" className="mini-button" onClick={() => maskInputRef.current?.click()}>
                    选择遮罩
                  </button>
                )}
                <input
                  ref={maskInputRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(event) => {
                    addMask(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </div>

              <details className="refmod-advanced" open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)}>
                <summary>高级烘焙参数</summary>
                <div className="refmod-form-grid">
                  <label className="settings-field">
                    <span>音频最长秒数</span>
                    <input
                      type="number"
                      min="0.1"
                      max="600"
                      step="0.5"
                      value={form.maxSeconds}
                      onChange={(event) => setForm((previous) => ({ ...previous, maxSeconds: event.target.value }))}
                      placeholder="30"
                    />
                  </label>
                  <label className="settings-field">
                    <span>视频帧数上限</span>
                    <input
                      type="number"
                      min="1"
                      max="10000"
                      value={form.frames}
                      onChange={(event) => setForm((previous) => ({ ...previous, frames: event.target.value }))}
                      placeholder="自动"
                    />
                  </label>
                  <label className="settings-field">
                    <span>烘焙尺寸</span>
                    <input
                      value={form.size}
                      onChange={(event) => setForm((previous) => ({ ...previous, size: event.target.value }))}
                      placeholder="1.0mp / 1024x1024"
                    />
                  </label>
                </div>
              </details>

              <label className="switch-row inline refmod-overwrite-row">
                <span>
                  <strong>覆盖同名 RefMod</strong>
                  <small>关闭时会拒绝覆盖；开启后烘焙成功会替换旧文件。</small>
                </span>
                <input
                  type="checkbox"
                  checked={form.overwrite}
                  onChange={(event) => setForm((previous) => ({ ...previous, overwrite: event.target.checked }))}
                />
                <span className="switch-track" />
              </label>

              {bakeJob ? (
                <div className="refmod-job" data-status={bakeJob.status}>
                  <strong>{bakeJob.status === "completed" ? "烘焙完成" : bakeJob.status === "failed" ? "烘焙失败" : "正在烘焙…"}</strong>
                  <span>{bakeJob.error || bakeJob.params?.output_file || bakeJob.id}</span>
                  {bakeJob.command_display ? <code>{bakeJob.command_display}</code> : null}
                </div>
              ) : null}

              {editing ? (
                <div className="refmod-edit-actions">
                  <button type="submit" className="button model-path-button" disabled={baking || activeJob}>
                    {baking ? "正在保存…" : "保存修改（不改变角色本体）"}
                  </button>
                  <button
                    type="button"
                    className="button model-path-button"
                    disabled={baking || activeJob || !refs.length}
                    title={refs.length ? "用重新选择的素材覆盖烘焙" : "请先在上方添加参考素材"}
                    onClick={(event) => startBake(event)}
                  >
                    {activeJob ? "烘焙进行中…" : "重新烘焙覆盖"}
                  </button>
                </div>
              ) : (
                <button type="submit" className="button model-path-button" disabled={baking || activeJob}>
                  {baking ? "正在提交…" : activeJob ? "烘焙进行中…" : "开始烘焙 RefMod"}
                </button>
              )}
            </form>
          </div>
        </div>
      </div>
    </div>
    {thumbPreview ? (
      <div className="modal-backdrop ref-preview-modal-backdrop" onClick={() => setThumbPreview(null)}>
        <div className="ref-preview-modal" onClick={(event) => event.stopPropagation()}>
          <div className="modal-header">
            <div>
              <span className="eyebrow">角色缩略图</span>
              <h2 title={thumbPreview.label}>{thumbPreview.label}</h2>
            </div>
            <button type="button" className="icon-button" onClick={() => setThumbPreview(null)} aria-label="关闭预览">✕</button>
          </div>
          <div className="ref-preview-modal-body">
            <img src={thumbPreview.url} alt={thumbPreview.label} />
          </div>
          <div className="ref-preview-modal-foot">角色参考缩略图 · 烘焙时取自第一张参考素材</div>
        </div>
      </div>
    ) : null}
    <LibraryAssetPicker
      open={libraryPickerOpen}
      jobs={jobs}
      usedJobIds={refs.map((item) => item.source_job_id).filter(Boolean)}
      title="从作品库选择 RefMod 参考素材"
      onClose={() => setLibraryPickerOpen(false)}
      onAdopted={(items) => {
        setRefs((previous) => {
          const paths = new Set(previous.map((item) => item.path));
          return [
            ...previous,
            ...items
              .filter((item) => !paths.has(item.path))
              .map((item) => ({
                path: item.path,
                url: item.url,
                name: item.name,
                kind: item.kind,
                size: item.kind === "audio" ? "" : "1.0mp",
                source_job_id: item.source_job_id,
              })),
          ];
        });
      }}
    />
    </>
  );
}
