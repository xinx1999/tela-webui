import React from "react";
import { SAMPLERS, ASPECTS, MEGAPIXELS, MODE_COPY, toast } from "./api.js";
import { AdvancedPanel } from "./AdvancedPanel.jsx";

function Select({ label, value, onChange, options, placeholder, small }) {
  return (
    <div className={`form-field${small ? " compact" : ""}`}>
      {label && <label>{label}</label>}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
      </select>
      {small}
    </div>
  );
}

function Field({ label, value, onChange, placeholder, hint, type = "text", step }) {
  return (
    <div className="form-field compact">
      <label>{label}</label>
      <input type={type} step={step} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function CreatorPanel({ creative, set, resolution, alignedFrames,
  loras, setLoras, refs, setRefs, firstFrame, setFirstFrame, lastFrame, setLastFrame,
  fileInputRef, preview, onSubmit, submitting, jobs, onCancel }) {
  const hasLive = jobs.some((j) => ["queued", "running"].includes(j.status));
  const modes = [
    ["t2va", "文本生视频"],
    ["fl2va", "首尾帧"],
    ["ref2va", "参考驱动"],
    ["image", "H3 生图"],
  ];

  const onFiles = async (fileList) => {
    const files = [...fileList];
    for (const file of files) {
      try {
        const response = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error || "上传失败");
        const ext = file.name.split(".").pop().toLowerCase();
        const kind = /^(mp4|mov|webm|mkv)$/.test(ext) ? "video"
          : /^(wav|mp3|flac|ogg|m4a)$/.test(ext) ? "audio" : "image";
        if (creative.mode === "fl2va" && kind === "image") {
          if (!firstFrame) setFirstFrame({ path: payload.url, name: file.name });
          else if (!lastFrame) setLastFrame({ path: payload.url, name: file.name });
        } else {
          setRefs((prev) => [...prev, { path: payload.url, name: file.name, kind }]);
        }
      } catch (error) { toast(error.message, "error"); }
    }
  };

  const resetAll = () => {
    set({
      mode: "ref2va", aspect: "9:16", megapixels: "2", frames: 362, sampler: "lcm",
      steps: 6, cfg: 1, seed: -1, audio: "generate", spark: true,
      prompt: "", negativePrompt: "", checkpoint: creative.checkpoint, preset: "", textEncoder: "",
      imageVae: "", upscaler: "", customRes: false, customWidth: 1056, customHeight: 1888,
      pins: "", keyframeUntil: "", knots: "", shift: "",
      canvas: "", mask: "", denoise: "", diffDiffusion: "", controlnet: "", control: "", facefix: false,
      guidance: "", slg: "", spectral: "", dials: "", refmods: "", quant: "",
      crf: "", pixFmt: "", metadata: "", name: "",
      refTokens: "", refMask: "", refVlmDrop: "", refCache: "",
      windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
      cudaGraph: "", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "", preloadCodecs: "",
      refinerResidency: "", dub: "", remake: "", platoKey: "", dwdAdapter: "",
    });
    setRefs([]);
    setFirstFrame(null);
    setLastFrame(null);
    const next = new Map(loras);
    for (const v of next.values()) v.checked = false;
    setLoras(next);
    toast("创作参数已重置。");
  };

  return (
    <section className="panel creator-panel">
      <div className="creator-heading">
        <div>
          <span className="eyebrow">CREATE</span>
          <h1>创作主控台</h1>
        </div>
        <button className="text-button" onClick={resetAll}>重置参数</button>
      </div>

      <div className="mode-tabs">
        {modes.map(([mode, label]) => (
          <button key={mode} className={`mode-tab${creative.mode === mode ? " active" : ""}`} onClick={() => set({ mode })}>
            {label}
          </button>
        ))}
      </div>
      <div className="mode-desc">{MODE_COPY[creative.mode]}</div>

      {(creative.mode === "ref2va" || creative.mode === "image") && (
        <div
          className="drop-zone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
          onClick={() => fileInputRef.current?.click()}
        >
          <strong>{creative.mode === "image" ? "添加参考图片" : "添加参考素材"}</strong>
          <span>拖拽到此处，或点击选择{creative.mode === "image" ? "图片" : "图片、视频和音频"}</span>
          <input ref={fileInputRef} type="file" multiple hidden
            accept={creative.mode === "image" ? "image/*" : "image/*,video/*,audio/*"}
            onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
        </div>
      )}

      {refs.length > 0 && (
        <div className="ref-list" style={{ marginBottom: 12 }}>
          {refs.map((ref, idx) => (
            <div key={idx} className="ref-item">
              <span className="ref-kind">{ref.kind}</span>
              <span className="ref-name">{ref.name}</span>
              <button className="mini-button" onClick={() => setRefs((prev) => prev.filter((_, i) => i !== idx))}>移除</button>
            </div>
          ))}
        </div>
      )}

      {creative.mode === "fl2va" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
          {[["首帧", firstFrame, setFirstFrame], ["尾帧", lastFrame, setLastFrame]].map(([label, current, setter]) => (
            <div key={label} className="drop-zone" style={{ marginBottom: 0 }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
              onClick={() => fileInputRef.current?.click()}>
              <strong>{label}</strong>
              <span>{current ? current.name : "拖拽或点击上传图片"}</span>
              {current && (
                <button className="mini-button" style={{ marginTop: 8 }} onClick={(e) => { e.stopPropagation(); setter(null); }}>移除</button>
              )}
            </div>
          ))}
          <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
        </div>
      )}

      <div className="section-card">
        <div className="section-title-row"><h2>提示词</h2></div>
        <div className="form-field">
          <label>正向提示词</label>
          <textarea rows="3" value={creative.prompt} onChange={(e) => set({ prompt: e.target.value })}
            placeholder="描述主体、动作、镜头、环境、光线与声音…" />
        </div>
        <div className="form-field">
          <label>负向提示词</label>
          <textarea rows="2" value={creative.negativePrompt} onChange={(e) => set({ negativePrompt: e.target.value })}
            placeholder="描述不希望出现的画面元素、文字或瑕疵…" />
        </div>
      </div>

      <div className="section-card">
        <div className="section-title-row">
          <h2>输出规格</h2>
          <span className="section-meta">{creative.mode === "image" ? "PNG · 1 FRAME" : "24 FPS"}</span>
        </div>
        <div className="output-grid">
          <Select label="画面比例" value={creative.aspect} onChange={(v) => set({ aspect: v })} options={ASPECTS} small />
          <Select label="输出像素" value={creative.megapixels} onChange={(v) => set({ megapixels: v })} options={MEGAPIXELS} small />
          <div className="resolution-display">
            <span>输出分辨率</span>
            <strong>{resolution.width} × {resolution.height}</strong>
            <small>32 px 对齐</small>
          </div>
        </div>

        <div className="custom-resolution-row">
          <label className="switch-row inline">
            <span><strong>自定义分辨率</strong><small>直接指定宽高，自动按 32 px 对齐。</small></span>
            <input type="checkbox" checked={creative.customRes} onChange={(e) => set({ customRes: e.target.checked })} />
            <span className="switch-track" />
          </label>
          {creative.customRes && (
            <div className="custom-resolution-inputs">
              <div className="form-field compact"><label>宽 (W)</label>
                <input type="number" min="64" step="32" value={creative.customWidth}
                  onChange={(e) => set({ customWidth: e.target.value })} /></div>
              <div className="form-field compact"><label>高 (H)</label>
                <input type="number" min="64" step="32" value={creative.customHeight}
                  onChange={(e) => set({ customHeight: e.target.value })} /></div>
            </div>
          )}
        </div>

        {creative.mode !== "image" && (
          <div className="frames-row">
            <div className="frame-length-control">
              <label>长度</label>
              <div className="stepper">
                <button onClick={() => set({ frames: Math.max(5, Number(creative.frames) - 17) })}>−</button>
                <input value={alignedFrames} onChange={(e) => set({ frames: e.target.value })} />
                <button onClick={() => set({ frames: Number(creative.frames) + 17 })}>＋</button>
              </div>
            </div>
            <div className="duration-box"><span>时长</span><strong>{(alignedFrames / 24).toFixed(2)} 秒</strong></div>
            <div className="frame-note">
              <span>{alignedFrames} 帧 · 17k + 5 对齐</span>
              <div>
                {[["73", "3 秒"], ["124", "5 秒"], ["209", "9 秒"], ["362", "15 秒"]].map(([frames, label]) => (
                  <button key={frames} className="chip-button" onClick={() => set({ frames })}>{label}</button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="section-card sampling-card">
        <div className="section-title-row"><h2>采样参数</h2><span className="section-meta">决定速度、稳定性与画面细节</span></div>
        <div className="sampling-grid">
          <Select label="采样器" value={creative.sampler} onChange={(v) => set({ sampler: v })} options={SAMPLERS} small />
          <div className="form-field compact"><label>步数</label>
            <input type="number" min="1" max="200" value={creative.steps} onChange={(e) => set({ steps: e.target.value })} /></div>
          <div className="form-field compact"><label>CFG</label>
            <input type="number" min="0" max="20" step="0.1" value={creative.cfg} onChange={(e) => set({ cfg: e.target.value })} /></div>
          <div className="form-field compact seed-field">
            <label>SEED</label>
            <div className="input-with-button">
              <input type="number" min="-1" value={creative.seed} onChange={(e) => set({ seed: e.target.value })} />
              <button className="inline-icon-button" onClick={() => set({ seed: -1 })} title="重新随机">↻</button>
            </div>
            <small>{Number(creative.seed) === -1 ? "−1 表示每次生成随机种子" : "固定种子，便于复现"}</small>
          </div>
          <div className="form-field compact" style={{ gridColumn: "span 2" }}>
            <label>音频模式</label>
            <select value={creative.audio} onChange={(e) => set({ audio: e.target.value })}
              style={{ display: creative.mode === "image" ? "none" : "block" }}>
              <option value="generate">自动生成音频</option>
              <option value="forced">沿用参考音频</option>
              <option value="none">不生成音频</option>
            </select>
          </div>
        </div>
      </div>

      <AdvancedPanel creative={creative} set={set} />

      <details className="command-block" open>
        <summary>
          <span>CLI 命令预览</span>
          <button className="mini-button copy-button" onClick={() => navigator.clipboard?.writeText(preview).then(() => toast("已复制到剪贴板"))}>复制</button>
        </summary>
        <pre>{preview}</pre>
      </details>

      <div className="generate-dock">
        <div className="queue-hint">任务会按顺序执行，避免多个渲染同时争抢显存。</div>
        <button className="generate-button" onClick={onSubmit} disabled={submitting}>
          {submitting ? "正在提交…" : hasLive ? "加入生成队列" : "开始生成"}
        </button>
      </div>
    </section>
  );
}
