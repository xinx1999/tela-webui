import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api, postJson, alignedResolution, align32,
  alignFramesUp, toast,
} from "./api.js";
import { previewText } from "./command.js";
import { Topbar } from "./Topbar.jsx";
import { ModelPanel } from "./ModelPanel.jsx";
import { CreatorPanel } from "./CreatorPanel.jsx";
import { OutputPanel } from "./OutputPanel.jsx";
import { SettingsModal } from "./SettingsModal.jsx";

const DEFAULTS = {
  mode: "ref2va",
  aspect: "9:16",
  megapixels: "2",
  frames: 362,
  sampler: "lcm",
  steps: 6,
  cfg: 1,
  seed: -1,
  audio: "generate",
  spark: true,
};

function useBootstrap() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async (force = false) => {
    try {
      const payload = await api(`/api/bootstrap${force ? "?refresh=1" : ""}`);
      setData(payload);
    } catch (error) {
      toast(error.message, "error", 6000);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { refresh(false); }, [refresh]);
  return { data, loading, refresh };
}

function Icon({ name, size = 14 }) {
  const paths = {
    folder: "M3.5 7.5h6l2-2h9v13h-17zM3.5 9.5h17",
    refresh: "M20 7v5h-5M18.4 16a8 8 0 1 1 .6-8.5L20 12",
    plus: "M12 5v14M5 12h14",
    upload: "M12 16V4m0 0L7 9m5-5 5 5M5 20h14",
    play: "m8 5 11 7-11 7z",
    stop: "M6 6h12v12H6z",
    download: "M12 4v12m0 0 5-5m-5 5-5-5M5 20h14",
    trash: "M5 7h14M9 7V4h6v3m2 0-1 13H8L7 7",
    close: "m6 6 12 12M18 6 6 18",
    copy: "M8 8h11v11H8zM16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3",
    image: "M3 4h18v16H3zM8.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM5 18l5-5 3 3 2-2 4 4",
    video: "M3 6h13v12H3zM16 10l5-3v10l-5-3z",
    audio: "M5 10v4M9 2v16M13 5v14M17 3v2M20 6v2",
    play2: "m8 5 11 7-11 7z",
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name] || ""} />
    </svg>
  );
}

export default function App() {
  const { data, loading, refresh } = useBootstrap();
  const settings = data?.settings || null;
  const system = data?.system || {};
  const models = useMemo(() => data?.models || { checkpoints: [], loras: [], text_encoders: [], vaes: [], upscalers: [] }, [data]);
  const presets = data?.presets || [];

  const [creative, setCreative] = useState({
    mode: DEFAULTS.mode, aspect: DEFAULTS.aspect, megapixels: DEFAULTS.megapixels,
    frames: DEFAULTS.frames, sampler: DEFAULTS.sampler, steps: DEFAULTS.steps,
    cfg: DEFAULTS.cfg, seed: DEFAULTS.seed, audio: DEFAULTS.audio, spark: DEFAULTS.spark,
    prompt: "", negativePrompt: "",
    checkpoint: "", preset: "", textEncoder: "", imageVae: "", upscaler: "",
    customRes: false, customWidth: 1056, customHeight: 1888,
    pins: "", keyframeUntil: "", knots: "", shift: "",
    canvas: "", mask: "", denoise: "", diffDiffusion: "", controlnet: "", control: "", facefix: false,
    guidance: "", slg: "", spectral: "", dials: "", refmods: "", quant: "",
    crf: "", pixFmt: "", metadata: "", name: "",
    refTokens: "", refMask: "", refVlmDrop: "", refCache: "",
    windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
    cudaGraph: "", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "", preloadCodecs: "",
    refinerResidency: "", dub: "", remake: "", platoKey: "", dwdAdapter: "",
  });
  const [loras, setLoras] = useState(new Map());
  const [refs, setRefs] = useState([]);
  const [firstFrame, setFirstFrame] = useState(null);
  const [lastFrame, setLastFrame] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [selectedJobId, setSelectedJobId] = useState(null);
  const [logs, setLogs] = useState({ text: "", jobId: "" });
  const [submitting, setSubmitting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const fileInputRef = useRef(null);
  const logRef = useRef(null);

  const set = (patch) => setCreative((prev) => ({ ...prev, ...patch }));

  useEffect(() => {
    if (models.checkpoints.length && !creative.checkpoint) {
      const defaultPreset = presets.find((p) => p.name === "default");
      const preferred = defaultPreset?.values?.checkpoint || "";
      const found = models.checkpoints.find((m) => basename(m.path) === preferred) || models.checkpoints[0];
      set({ checkpoint: found.path });
    }
  }, [models, presets]);

  useEffect(() => {
    const next = new Map();
    for (const item of models.loras) {
      const prev = loras.get(item.path);
      next.set(item.path, { checked: prev?.checked || false, strength: prev?.strength ?? 1.0, modifier: prev?.modifier || "" });
    }
    setLoras(next);
  }, [models]);

  const resolution = useMemo(() => {
    if (creative.customRes) {
      return {
        width: Math.min(16384, Math.max(64, align32(Math.round(Number(creative.customWidth) || 1056)))),
        height: Math.min(16384, Math.max(64, align32(Math.round(Number(creative.customHeight) || 1888)))),
      };
    }
    return alignedResolution(creative.aspect, creative.megapixels);
  }, [creative.customRes, creative.customWidth, creative.customHeight, creative.aspect, creative.megapixels]);

  const alignedFrames = useMemo(
    () => (creative.mode === "image" ? 1 : alignFramesUp(creative.frames)),
    [creative.mode, creative.frames]
  );

  const selectedLoras = useMemo(() => {
    const result = [];
    for (const [path, value] of loras.entries()) {
      if (value.checked) result.push({ path, strength: value.strength, modifier: value.modifier || "" });
    }
    return result;
  }, [loras]);

  const collectPayload = useCallback(() => {
    const mode = creative.mode;
    const payload = {
      mode,
      prompt: creative.prompt.trim(),
      negative_prompt: creative.negativePrompt.trim(),
      checkpoint: creative.checkpoint,
      preset: creative.preset,
      text_encoder: creative.textEncoder,
      image_vae: creative.imageVae,
      width: resolution.width,
      height: resolution.height,
      frames: mode === "image" ? 1 : alignedFrames,
      sampler: creative.sampler,
      steps: Math.round(Number(creative.steps) || 6),
      cfg: Number(creative.cfg) || 1,
      seed: Math.round(Number(creative.seed) || -1),
      spark: creative.spark,
      audio: creative.audio,
      refs: [], first_frame: "", last_frame: "",
      loras: selectedLoras,
      pins: creative.pins.trim(),
      keyframe_until: creative.keyframeUntil.trim(),
      knots: creative.knots.trim(),
      shift: creative.shift,
      upscaler: creative.upscaler,
      canvas: creative.canvas.trim(),
      mask: creative.mask.trim(),
      denoise: creative.denoise.trim(),
      diff_diffusion: creative.diffDiffusion,
      facefix: creative.facefix,
      controlnet: creative.controlnet.trim(),
      control: creative.control.trim(),
      guidance: creative.guidance.trim(),
      slg: creative.slg.trim(),
      spectral: creative.spectral.trim(),
      dials: creative.dials.split(/\s+/).filter(Boolean),
      refmods: creative.refmods.split(/\s+/).filter(Boolean),
      quant: creative.quant.split(/\s+/).filter(Boolean),
      crf: creative.crf.trim(),
      pix_fmt: creative.pixFmt,
      metadata: creative.metadata,
      name: creative.name.trim(),
      ref_tokens: creative.refTokens.trim(),
      ref_mask: creative.refMask.trim(),
      ref_vlm_drop: creative.refVlmDrop,
      ref_cache: creative.refCache.trim(),
      window_frames: creative.windowFrames.trim(),
      window_overlap: creative.windowOverlap.trim(),
      window_rope: creative.windowRope,
      window_blend: creative.windowBlend.trim(),
      cuda_graph: creative.cudaGraph,
      swiglu_quant: creative.swiglu,
      spark_reblock_reuse: creative.sparkReblock,
      gpu_limit: creative.gpuLimit.trim(),
      qkv_chunk: creative.qkvChunk.trim(),
      preload_codecs: creative.preloadCodecs,
      refiner_residency: creative.refinerResidency,
      dub: creative.dub.trim(),
      remake: creative.remake,
      plato_key: creative.platoKey.trim(),
      dwd_adapter: creative.dwdAdapter.trim(),
    };
    if (mode === "ref2va" || mode === "image") {
      payload.refs = refs.map((r) => ({ path: r.path, name: r.name, kind: r.kind }));
    }
    if (mode === "fl2va") {
      payload.first_frame = firstFrame?.path || "";
      payload.last_frame = lastFrame?.path || "";
    }
    return payload;
  }, [creative, resolution, alignedFrames, refs, firstFrame, lastFrame, selectedLoras]);

  const preview = useMemo(
    () => previewText(collectPayload(), settings || {}),
    [collectPayload, settings]
  );

  const validate = useCallback(() => {
    if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先在模型路径设置中检查。");
    if (!creative.prompt.trim()) throw new Error("请先填写正向提示词。");
    if (creative.mode === "ref2va" && !refs.length) throw new Error("Ref2VA 模式至少需要添加一个参考素材。");
    if (creative.mode === "fl2va" && !firstFrame && !lastFrame) throw new Error("FL2VA 模式至少需要首帧或尾帧图片。");
    if (!creative.checkpoint) throw new Error("还没有可用的主模型，请先配置模型路径并选择主模型。");
    const steps = Math.round(Number(creative.steps) || 6);
    const cfg = Number(creative.cfg) || 1;
    if (steps < 1 || steps > 200) throw new Error("采样步数应在 1 到 200 之间。");
    if (cfg < 0 || cfg > 20) throw new Error("CFG 应在 0 到 20 之间。");
    const denoise = Number(creative.denoise);
    if (Number.isFinite(denoise) && denoise !== 0 && denoise < 1 && !creative.canvas.trim()) {
      throw new Error("局部重绘需要在画布上进行，请先提供画布素材。");
    }
    if (creative.facefix && !(creative.canvas.trim() && creative.mask.trim())) {
      throw new Error("人脸修复需要同时提供画布与遮罩。");
    }
    if (creative.pins.trim()) {
      for (const token of creative.pins.split(",")) {
        const t = token.trim().toLowerCase();
        if (t && t !== "none" && !/^f\d+$/.test(t)) throw new Error("关键帧固定仅支持 f0、f1 等帧号或 none。");
      }
    }
  }, [settings, creative, refs, firstFrame, lastFrame]);

  const refreshJobs = useCallback(async () => {
    const payload = await api("/api/jobs");
    setJobs(payload.jobs || []);
  }, []);

  useEffect(() => { refreshJobs().catch(() => {}); }, [refreshJobs]);

  const pollTimer = useRef(null);
  useEffect(() => {
    pollTimer.current = window.setInterval(async () => {
      const running = jobs.some((j) => ["queued", "running"].includes(j.status));
      if (!running) return;
      await refreshJobs().catch(() => {});
      if (selectedJobId) await loadLogs(selectedJobId).catch(() => {});
    }, 2500);
    return () => window.clearInterval(pollTimer.current);
  }, [jobs, selectedJobId, refreshJobs]);

  const loadLogs = useCallback(async (jobId) => {
    const payload = await api(`/api/jobs/${encodeURIComponent(jobId)}/logs?tail=360`);
    setLogs({ text: payload.text, jobId });
  }, []);

  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [logs]);

  const onSubmit = async () => {
    if (submitting) return;
    try { validate(); } catch (error) { toast(error.message, "warning"); return; }
    const payload = collectPayload();
    setSubmitting(true);
    try {
      const job = await postJson("/api/jobs", payload);
      setSelectedJobId(job.id);
      await refreshJobs();
      await loadLogs(job.id);
      toast(`任务 ${job.id} 已加入队列。`, "success");
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setSubmitting(false);
    }
  };

  const onCancel = async (jobId) => {
    try { await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}); toast("已发送停止请求。", "warning"); await refreshJobs(); }
    catch (error) { toast(error.message, "error"); }
  };

  const selectedJob = jobs.find((j) => j.id === selectedJobId) || null;

  return (
    <div className="app-shell">
      <Topbar system={system} models={models} settings={settings} onRefresh={() => refresh(true)} onOpenSettings={() => setSettingsOpen(true)} />
      <div className="main-grid">
        <ModelPanel models={models} presets={presets} settings={settings} creative={creative} set={set} loras={loras} setLoras={setLoras} onOpenSettings={() => setSettingsOpen(true)} />
        <CreatorPanel creative={creative} set={set} resolution={resolution} alignedFrames={alignedFrames}
          models={models} loras={loras} setLoras={setLoras} refs={refs} setRefs={setRefs}
          firstFrame={firstFrame} setFirstFrame={setFirstFrame} lastFrame={lastFrame} setLastFrame={setLastFrame}
          fileInputRef={fileInputRef} preview={preview} onSubmit={onSubmit} submitting={submitting} jobs={jobs}
          onCancel={onCancel} />
        <OutputPanel jobs={jobs} selectedJobId={selectedJobId} setSelectedJobId={(id) => { setSelectedJobId(id); if (id) loadLogs(id).catch(() => {}); }}
          logs={logs} logRef={logRef} selectedJob={selectedJob} settings={settings} onCancel={onCancel} />
      </div>
      {settingsOpen && (
        <SettingsModal settings={settings} system={system} models={models}
          onClose={() => setSettingsOpen(false)}
          onSaved={(payload) => { refresh(true); setSettingsOpen(false); toast("配置已保存，模型扫描完成。"); }} />
      )}
      <div className="toast-stack" id="toastStack" aria-live="polite" />
    </div>
  );
}
