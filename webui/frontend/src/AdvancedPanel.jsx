import React from "react";
import { toast } from "./api.js";
import { Select } from "./Select.jsx";
import { ComboField } from "./ComboField.jsx";
import { DEFAULT_CHAINED_UPSCALE } from "./UpscalePanel.jsx";

function Field({ label, value, onChange, placeholder, hint, type = "text", step, disabled = false, list }) {
  return (
    <div className="form-field compact">
      <label>{label}</label>
      <input type={type} step={step} value={value} placeholder={placeholder} disabled={disabled} list={list}
        onChange={(e) => onChange(e.target.value)} />
      {hint && <small>{disabled ? "当前 Tela 不支持此参数。" : hint}</small>}
    </div>
  );
}

function Choice({ label, value, onChange, options, disabled = false }) {
  return (
    <div className="form-field compact">
      <label>{label}</label>
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">自动</option>
        {options.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
      </Select>
    </div>
  );
}

export function AdvancedPanel({ creative, set, system, workflow, models, loras = new Map(), setLoras }) {
  const capabilities = system?.capabilities;
  const flags = new Set(capabilities?.probed ? capabilities.flags || [] : []);
  const supports = (flag) => !capabilities?.probed || flags.has(flag);
  const flow = workflow || { id: "text", title: "文生视频" };
  const chained = { ...DEFAULT_CHAINED_UPSCALE, ...(creative.chainedUpscale || {}) };
  const setChained = (patch) => set({ chainedUpscale: { ...chained, ...patch } });
  const chainedUpscaler = String(chained.upscaler || "").toLowerCase();
  const chainedRelay = chainedUpscaler.includes("relayvsr");
  const chainedSeed = chainedUpscaler.includes("seedvr2");
  const isDub = flow.id === "dub";
  const isVideo = flow.id !== "image" && !isDub;
  const isStoryboard = flow.id === "storyboard";
  const isCharacter = flow.id === "character";
  const isReference = flow.id === "reference" || isCharacter;
  const isLocalEdit = flow.id === "edit";
  const showKeyframes = flow.id === "text" || flow.id === "frames";
  const showWindows = isVideo && !isStoryboard;
  const showModelIntegration = ["text", "reference", "character"].includes(flow.id);

  const loraEntries = [...loras.entries()];
  const codecEntry = loraEntries.find(([path]) => /codecopsd/i.test(path));
  const dwdEntry = loraEntries.find(([path]) => /pi_h3.*dwd_adapter/i.test(path));
  const codecOn = Boolean(codecEntry?.[1]?.checked) || /codec/i.test(String(creative.refTokens || ""));
  const dwdOn = Boolean(String(creative.dwdAdapter || "").trim());
  const updateLora = (path, patch) => {
    if (typeof setLoras !== "function") return;
    const next = new Map(loras);
    const entry = next.get(path) || { checked: false, strength: 1, modifier: "" };
    next.set(path, { ...entry, ...patch });
    setLoras(next);
  };
  const toggleCodec = (checked) => {
    const refTokens = String(creative.refTokens || "");
    set({
      refTokens: checked ? "codec" : (/codec/i.test(refTokens) ? "" : refTokens),
    });
    if (codecEntry) {
      updateLora(codecEntry[0], { checked, modifier: checked ? "ref" : "" });
    } else if (checked) {
      toast("已开启 codec 参考编码，但未找到 CodecOPSD LoRA。", "warning", 4800);
    }
  };
  const toggleDwd = (checked) => {
    if (checked && !dwdEntry) return;
    set(checked
      ? {
          sampler: "piflow",
          steps: 4,
          shift: "12/3",
          cfg: 1,
          dwdAdapter: dwdEntry[0],
        }
      : { dwdAdapter: "" });
    if (checked && dwdEntry?.[1]?.checked) {
      updateLora(dwdEntry[0], { checked: false });
    }
  };

  const Group = ({ title, children }) => (
    <div className="advanced-group">
      <h3>{title}</h3>
      <div className="advanced-grid">{children}</div>
    </div>
  );

  return (
    <details className="advanced-block">
      <summary>
        <span>{flow.title} · 高级选项</span>
        <small>只显示当前工作流相关的参数</small>
      </summary>
      <div className="advanced-body">
        {showKeyframes && (
          <Group title="关键帧与采样">
            <label className="switch-row inline advanced-switch">
              <span>
                <strong>pi-H3 DWD 适配器</strong>
                <small>自动设置 piflow / 4 步 / shift 12/3 / CFG 1.0，并填入 DWD 适配器路径。</small>
              </span>
              <input type="checkbox" checked={dwdOn} disabled={!supports("--dwd-adapter") || !dwdEntry}
                onChange={(event) => toggleDwd(event.target.checked)} />
              <span className="switch-track" />
            </label>
            <Field label="关键帧固定 pins" value={creative.pins} onChange={(v) => set({ pins: v })} placeholder="f0,none" hint="固定起始帧。" disabled={!supports("--pins")} />
            <Field label="关键帧延续" value={creative.keyframeUntil} onChange={(v) => set({ keyframeUntil: v })} type="number" step="0.05" hint="0–1 延续比例。" disabled={!supports("--keyframe-until")} />
            <Field label="关键帧间隔 knots" value={creative.knots} onChange={(v) => set({ knots: v })} placeholder="0.3,0.6" hint="逗号分隔数值。" disabled={!supports("--knots")} />
            <Choice label="偏移校正 shift" value={creative.shift} onChange={(v) => set({ shift: v })} options={[["", "跟随配方"], ["12/3", "12/3（默认）"], ["6/3", "6/3（8步加速）"], ["3/3", "3/3（静帧）"]]} disabled={!supports("--shift")} />
          </Group>
        )}

        {isVideo && (
          <Group title="引导与扩散">
            <Field label="引导模式 guidance" value={creative.guidance} onChange={(v) => set({ guidance: v })} placeholder="apg:0.5" hint="off/linear/apg/tcfg/zero-star/norm=。" disabled={!supports("--guidance")} />
            <Field label="SLG 块" value={creative.slg} onChange={(v) => set({ slg: v })} placeholder="off" hint="off 或 blocks:scale=。" disabled={!supports("--slg")} />
            <Field label="Spectral" value={creative.spectral} onChange={(v) => set({ spectral: v })} placeholder="on" hint="on / speed / off / fixed:0.65@0,1.0@2；speed 粗到细加速，会缩小密集参考。" disabled={!supports("--spectral")} />
            <Choice label="差分扩散" value={creative.diffDiffusion} onChange={(v) => set({ diffDiffusion: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--diff-diffusion")} />
            <Field label="方向调节 dial" value={creative.dials} onChange={(v) => set({ dials: v })} placeholder="name:1.0" hint="空格分隔多个。" disabled={!supports("--dial")} />
          </Group>
        )}

        {isVideo && (
          <Group title="潜空间超分">
            <ComboField
              label="latent-upscaler"
              value={creative.latentUpscaler || ""}
              onChange={(v) => set({ latentUpscaler: v })}
              placeholder="模型名:6+2:size=1920x1088"
              options={(models?.latent_upscalers || []).map((item) => ({
                value: item.name,
                label: item.name,
                title: item.path,
              }))}
              hint="渲染内两阶段潜空间超分（:6+2 / :denoise= / :x2）。与像素超分、换人、Spectral、配音互斥；续写需开启 :soft；split 模式不能分窗。"
              disabled={!supports("--latent-upscaler")}
            />
          </Group>
        )}

        {isLocalEdit && (
          <Group title={isCharacter ? "替换范围（可选，局部换人/换装）" : "局部编辑"}>
            <Field label="画布素材" value={creative.canvas} onChange={(v) => set({ canvas: v })} hint="重绘/修复源画布。" disabled={!supports("--canvas")} />
            <Field label="遮罩" value={creative.mask} onChange={(v) => set({ mask: v })} placeholder="path:invert" hint=":invert / :grow= / :feather=。" disabled={!supports("--mask")} />
            <Field label="重绘强度" value={creative.denoise} onChange={(v) => set({ denoise: v })} type="number" step="0.05" hint="0–1，越高越自由。" disabled={!supports("--denoise")} />
            <ComboField
              label="ControlNet"
              value={creative.controlnet || ""}
              onChange={(v) => set({ controlnet: v })}
              placeholder="file:1.0:0:1"
              options={(models?.controlnet || []).map((item) => ({ value: item.path, label: item.name, title: item.path }))}
              hint={models?.controlnet?.length ? "选模型或手动写 文件:强度:起始:结束；点 ⤢ 弹框编辑。" : "未发现 model_patches 模型；可手填路径，或先安装 ControlNet Union。"}
              disabled={!supports("--controlnet")}
            />
            <Field label="控制素材" value={creative.control} onChange={(v) => set({ control: v })} hint="ControlNet 参考图/视频。" disabled={!supports("--control")} />
            <div className="form-field compact">
              <label>人脸修复</label>
              <label className="switch-row inline">
                <span><strong>facefix</strong><small>需画布与遮罩。</small></span>
                <input type="checkbox" checked={creative.facefix} disabled={!supports("--facefix")}
                  onChange={(e) => set({ facefix: e.target.checked })} />
                <span className="switch-track" />
              </label>
            </div>
          </Group>
        )}

        {isReference && (
          <Group title="参考编码">
            <label className="switch-row inline advanced-switch">
              <span>
                <strong>CodecOPSD 参考编码</strong>
                <small>自动设置参考编码为 codec，并把 CodecOPSD LoRA 修饰符设为 ref。</small>
              </span>
              <input type="checkbox" checked={codecOn} disabled={!supports("--ref-tokens")}
                onChange={(event) => toggleCodec(event.target.checked)} />
              <span className="switch-track" />
            </label>
            <Field label="参考编码" value={creative.refTokens} onChange={(v) => set({ refTokens: v })} placeholder="full" hint="full / codec:drop / pcrg。" disabled={!supports("--ref-tokens")} />
            <Field label="参考遮罩" value={creative.refMask} onChange={(v) => set({ refMask: v })} hint="路径或 off。" disabled={!supports("--ref-mask")} />
            <Choice label="VLM 丢弃" value={creative.refVlmDrop} onChange={(v) => set({ refVlmDrop: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--ref-vlm-drop")} />
            <Field label="参考缓存" value={creative.refCache} onChange={(v) => set({ refCache: v })} placeholder="dna" hint="off / auto / dna。" disabled={!supports("--ref-cache")} />
          </Group>
        )}

        <Group title="量化与编码">
            <Field label="量化 quant" value={creative.quant} onChange={(v) => set({ quant: v })} placeholder="dit=int8" hint="空格分隔，如 dit=int8 attn=fp8 vae-video-dec=int8:bf16 text=int4。" disabled={!supports("--quant")} />
            <Field label="CRF" value={creative.crf} onChange={(v) => set({ crf: v })} type="number" hint="0–51，越小越清晰。" disabled={!supports("--crf")} />
            <Choice label="像素格式" value={creative.pixFmt} onChange={(v) => set({ pixFmt: v })} options={[["yuv420p", "yuv420p"], ["yuv444p", "yuv444p"]]} disabled={!supports("--pix-fmt")} />
            <Choice label="视频编码器" value={creative.videoCodec} onChange={(v) => set({ videoCodec: v })} options={[["auto", "auto（默认）"], ["libx264", "libx264（CPU）"], ["h264_nvenc", "h264_nvenc（显卡）"]]} disabled={!supports("--video-codec")} />
            <Choice label="编码预设" value={creative.videoPreset || ""} onChange={(v) => set({ videoPreset: v })} options={
              creative.videoCodec === "h264_nvenc"
                ? [["p1", "p1（最快）"], ["p2", "p2"], ["p3", "p3"], ["p4", "p4（推荐）"], ["p5", "p5"], ["p6", "p6"], ["p7", "p7（最慢）"]]
                : [["ultrafast", "ultrafast"], ["superfast", "superfast"], ["veryfast", "veryfast"], ["faster", "faster"], ["fast", "fast"], ["medium", "medium（默认）"], ["slow", "slow"], ["slower", "slower"], ["veryslow", "veryslow"], ["placebo", "placebo"]]
            } disabled={!supports("--video-preset")} />
            <Choice label="采样预览" value={creative.previewMode || ""} onChange={(v) => set({ previewMode: v })} options={[["on", "on（实时 HUD，默认）"], ["off", "off（关闭预览）"], ["auto", "auto"], ["taeh3_12", "taeh3_12"], ["taeh3_24", "taeh3_24"], ["linear", "linear"]]} disabled={!supports("--preview")} />
            <ComboField label="视频 VAE" value={creative.videoVae || ""} onChange={(v) => set({ videoVae: v })} placeholder="自动" options={(models?.vaes || []).filter((item) => item.kind === "video" || item.kind === "unknown").map((item) => ({ value: item.path, label: item.name, title: item.path }))} hint="留空自动；显式路径会排在 --quant vae-video-dec 之前。" disabled={!supports("--video-vae")} />
            <ComboField label="视频解码 VAE" value={creative.videoVaeDecode || ""} onChange={(v) => set({ videoVaeDecode: v })} placeholder="自动" options={(models?.vaes || []).filter((item) => item.kind === "video" || item.kind === "unknown").map((item) => ({ value: item.path, label: item.name, title: item.path }))} hint="fp16 解码需对应权重；留空跟随 --quant vae-video-dec。" disabled={!supports("--video-vae-decode")} />
            <ComboField label="音频 VAE" value={creative.audioVae || ""} onChange={(v) => set({ audioVae: v })} placeholder="自动" options={(models?.vaes || []).filter((item) => item.kind === "audio" || item.kind === "unknown").map((item) => ({ value: item.path, label: item.name, title: item.path }))} hint="留空自动。" disabled={!supports("--audio-vae")} />
            <Choice label="元数据" value={creative.metadata} onChange={(v) => set({ metadata: v })} options={[["embed", "embed"], ["sidecar", "sidecar"], ["none", "none"]]} disabled={!supports("--metadata")} />
            <Field label="输出命名" value={creative.name} onChange={(v) => set({ name: v })} placeholder="job-{seed}" hint="文件名模板。" disabled={!supports("--name")} />
        </Group>

        {showWindows && !isStoryboard && (
          <Group title="长视频分窗">
            <Field label="窗口帧数" value={creative.windowFrames} onChange={(v) => set({ windowFrames: v })} hint="0/留空自动；长视频按 || 段数计算。" disabled={!supports("--window-frames")} />
            <Field label="窗口重叠" value={creative.windowOverlap} onChange={(v) => set({ windowOverlap: v })} hint="0/留空自动；也可与窗口帧数同时手填。" disabled={!supports("--window-overlap")} />
            <Choice label="窗口 RoPE" value={creative.windowRope} onChange={(v) => set({ windowRope: v })} options={[["local", "local"], ["global", "global"]]} disabled={!supports("--window-rope")} />
            <Field label="窗口混合" value={creative.windowBlend} onChange={(v) => set({ windowBlend: v })} placeholder="average" hint="average/pin/warmup。" disabled={!supports("--window-blend")} />
          </Group>
        )}

        <Group title="性能与显存调优">
            <label className="switch-row inline">
              <span><strong>Spark 稀疏注意力</strong><small>推荐开启。可加速长序列生成，但会增加初始化时间。</small></span>
              <input type="checkbox" checked={creative.spark} disabled={!supports("--spark")}
                onChange={(e) => set({ spark: e.target.checked })} />
              <span className="switch-track" />
            </label>
            <Choice label="CUDA Graph" value={creative.cudaGraph} onChange={(v) => set({ cudaGraph: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--cuda-graph")} />
            <Choice label="Step Cache" value={creative.stepCache} onChange={(v) => set({ stepCache: v })} options={[["auto", "auto（默认关）"], ["reuse", "reuse"], ["tea", "tea"], ["taylor", "taylor"], ["reuse+tea", "reuse+tea"], ["reuse+taylor", "reuse+taylor"], ["liteca", "liteca（≥10 步 euler）"]]} disabled={!supports("--step-cache")} />
            <Choice label="SwiGLU 量化" value={creative.swiglu} onChange={(v) => set({ swiglu: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--swiglu-quant")} />
            <Choice label="Spark 重块复用" value={creative.sparkReblock} onChange={(v) => set({ sparkReblock: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--spark-reblock-reuse")} />
            <Field label="显存占用上限" value={creative.gpuLimit} onChange={(v) => set({ gpuLimit: v })} placeholder="85" hint="10–100 或带 %。" disabled={!supports("--gpu-limit")} />
            <Field label="QKV 分块" value={creative.qkvChunk} onChange={(v) => set({ qkvChunk: v })} hint="auto / off / N。" disabled={!supports("--qkv-chunk")} />
            <Choice label="预加载编解码" value={creative.preloadCodecs} onChange={(v) => set({ preloadCodecs: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--preload-codecs")} />
            <Choice label="Refiner 驻留" value={creative.refinerResidency} onChange={(v) => set({ refinerResidency: v })} options={[["host", "host"]]} disabled={!supports("--refiner-residency")} />
        </Group>

        {isCharacter && (
          <Group title="Viggle Remake">
            <label className="switch-row inline advanced-switch">
              <span>
                <strong>Remake 模式（--remake on）</strong>
                <small>Viggle Remake 6 步换人/编辑管线；配合关键帧固定 pins 与 keyframe-until 使用。</small>
              </span>
              <input type="checkbox" checked={creative.remake === "on"} disabled={!supports("--remake")}
                onChange={(event) => set({ remake: event.target.checked ? "on" : "" })} />
              <span className="switch-track" />
            </label>
          </Group>
        )}

        {flow.id !== "upscale" && (
          <Group title="两阶段超分（生成后自动超分）">
            <label className="switch-row inline advanced-switch">
              <span>
                <strong>启用第二阶段超分</strong>
                <small>阶段 1 正常生成；完成后自动用 --upscaler 对成片或图片做 AI 超分并输出最终结果。阶段 2 失败时会保留第一阶段成片（*_stage1_saved）。</small>
              </span>
              <input type="checkbox" checked={Boolean(chained.enabled)} disabled={!supports("--upscaler")}
                onChange={(event) => setChained({ enabled: event.target.checked })} />
              <span className="switch-track" />
            </label>
            {chained.enabled ? (
              <>
                <ComboField
                  label="第二阶段超分模型"
                  value={chained.upscaler || ""}
                  onChange={(v) => setChained({ upscaler: v })}
                  placeholder="relayvsr / seedvr2 / seedvr2-7b"
                  options={[
                    { value: "relayvsr", label: "RelayVSR（快速、低显存）" },
                    { value: "seedvr2", label: "SeedVR2 3B" },
                    { value: "seedvr2-7b", label: "SeedVR2 7B" },
                    ...(models?.upscalers || []).map((item) => ({ value: item.path, label: item.name, title: item.path })),
                  ]}
                  hint="选择模型别名或本地超分文件。"
                  disabled={!supports("--upscaler")}
                />
                <Choice label="超分倍数" value={String(chained.scale || "2")} onChange={(v) => setChained({ scale: v || "2" })} options={[["1", "x1"], ["2", "x2"], ["4", "x4"]]} disabled={!supports("--upscaler")} />
                <Choice label="超分量化" value={chained.upscaler_quant || "auto"} onChange={(v) => setChained({ upscaler_quant: v })} options={[["auto", "auto"], ["int8", "int8"], ["bf16", "bf16"]]} disabled={!supports("--upscaler")} />
                <Field label="超分种子" value={chained.upscaler_seed ?? "-1"} onChange={(v) => setChained({ upscaler_seed: v })} hint="−1 表示随机。" />
                {chainedRelay ? (
                  <>
                    <Field label="细节强度 detail" value={chained.upscaler_detail ?? "1"} onChange={(v) => setChained({ upscaler_detail: v })} hint="0–1，RelayVSR 专用。" />
                    <Field label="关键帧间隔 interval" value={chained.upscaler_interval ?? "15"} onChange={(v) => setChained({ upscaler_interval: v })} hint="1–1000，RelayVSR 专用。" />
                  </>
                ) : null}
                {chainedSeed ? (
                  <>
                    <Choice label="校色 color-fix" value={chained.upscaler_color_fix || "lab"} onChange={(v) => setChained({ upscaler_color_fix: v || "lab" })} options={[["lab", "lab"], ["wavelet", "wavelet"], ["adain", "adain"], ["off", "off"]]} />
                    <Field label="空间分块 tile" value={chained.upscaler_tile ?? "0"} onChange={(v) => setChained({ upscaler_tile: v })} hint="0 自动；显存不足时尝试 512/768。" />
                    <Field label="分块重叠 tile-overlap" value={chained.upscaler_tile_overlap ?? "64"} onChange={(v) => setChained({ upscaler_tile_overlap: v })} hint="默认 64。" />
                  </>
                ) : null}
                {chainedRelay && isVideo ? (
                  <>
                    <label className="switch-row inline advanced-switch">
                      <span>
                        <strong>长视频自动分块</strong>
                        <small>超过阈值时按分块时长无损拆分，逐段超分后无损拼接并保留原音轨。</small>
                      </span>
                      <input type="checkbox" checked={chained.chunk_enabled !== false}
                        onChange={(event) => setChained({ chunk_enabled: event.target.checked })} />
                      <span className="switch-track" />
                    </label>
                    <Field label="分块时长（秒）" value={chained.chunk_seconds ?? "30"} onChange={(v) => setChained({ chunk_seconds: v })} hint="5–600 秒，默认 30。" disabled={chained.chunk_enabled === false} />
                    <Field label="分块阈值（秒）" value={chained.chunk_threshold ?? "45"} onChange={(v) => setChained({ chunk_threshold: v })} hint="超过该时长才分块，默认 45。" disabled={chained.chunk_enabled === false} />
                  </>
                ) : null}
              </>
            ) : null}
          </Group>
        )}

        <Group title="可复现与潜变量交接">
            <Field label="从输出复现 --from" value={creative.fromPath || ""} onChange={(v) => set({ fromPath: v })} placeholder="hero.png 或 hero.json" hint="从嵌入的 tela 元数据 1:1 复现；显式参数会覆盖保存的字段。" disabled={!supports("--from")} />
            <Field label="编码请求 --request" value={creative.requestPath || ""} onChange={(v) => set({ requestPath: v })} placeholder="request.safetensors" hint="重放已保存的文本编码请求，跳过 Qwen3-VL；与 --from 互斥。" disabled={!supports("--request")} />
            <Field label="保存请求 --save-request" value={creative.saveRequest || ""} onChange={(v) => set({ saveRequest: v })} placeholder="request.safetensors" hint="把 prompt/参考编码保存为可复用的请求文件。" disabled={!supports("--save-request")} />
            <Choice label="潜变量解码 --decode" value={creative.decode || ""} onChange={(v) => set({ decode: v })} options={[["on", "on（解码为媒体）"], ["off", "off（输出原始潜变量）"]]} disabled={!supports("--decode")} />
            <Choice label="潜变量精度 --save-dtype" value={creative.saveDtype || ""} onChange={(v) => set({ saveDtype: v })} options={[["f32", "f32"], ["f16", "f16"], ["bf16", "bf16"]]} disabled={!supports("--save-dtype")} />
            <Field label="早停步数 --stop-after-step" value={creative.stopAfterStep || ""} onChange={(v) => set({ stopAfterStep: v })} type="number" hint="在指定步早停并转储潜变量（须小于总步数）。" disabled={!supports("--stop-after-step")} />
            <Field label="早停预览 --stop-preview" value={creative.stopPreview || ""} onChange={(v) => set({ stopPreview: v })} placeholder="preview.mp4" hint="早停同时解码一份确认预览；需配合早停步数。" disabled={!supports("--stop-preview")} />
            <Field label="续跑步数 --resume-step" value={creative.resumeStep || ""} onChange={(v) => set({ resumeStep: v })} type="number" hint="从早停潜变量继续；需要潜变量画布，且步数一致。" disabled={!supports("--resume-step")} />
        </Group>

        <Group title="精细采样与缓存">
            <Field label="Step Cache 阈值" value={creative.stepCacheThresh || ""} onChange={(v) => set({ stepCacheThresh: v })} placeholder="0.30" hint="TEA/taylor 相邻步相对 L1 复用阈值。" disabled={!supports("--step-cache-thresh")} />
            <Field label="Step Cache 外推系数" value={creative.stepCacheAlpha || ""} onChange={(v) => set({ stepCacheAlpha: v })} placeholder="-0.15" hint="taylor 外推系数，范围 -1 到 2。" disabled={!supports("--step-cache-alpha")} />
            <Choice label="块级 KV 复用 --reuse" value={creative.reuse || ""} onChange={(v) => set({ reuse: v })} options={[["on", "on"], ["off", "off"]]} disabled={!supports("--reuse")} />
            <Field label="复用块数 --reuse-blocks" value={creative.reuseBlocks || ""} onChange={(v) => set({ reuseBlocks: v })} placeholder="0" hint="0 关闭；与 ControlNet 冲突。" disabled={!supports("--reuse-blocks")} />
            <Field label="复用起始步 --reuse-anchor" value={creative.reuseAnchor || ""} onChange={(v) => set({ reuseAnchor: v })} placeholder="0" hint="此步之前不做块级复用。" disabled={!supports("--reuse-anchor")} />
            <Choice label="复用调度 --reuse-schedule" value={creative.reuseSchedule || ""} onChange={(v) => set({ reuseSchedule: v })} options={[["adaptive", "adaptive"], ["flat", "flat"]]} disabled={!supports("--reuse-schedule")} />
            <Field label="前缀噪声增强" value={creative.prefixNoiseAug || ""} onChange={(v) => set({ prefixNoiseAug: v })} placeholder="0.05" hint="固定视频前缀的噪声增强，范围 0 到 0.5；与画布/遮罩冲突。" disabled={!supports("--prefix-noise-aug")} />
            <Choice label="严格快速路径" value={creative.strictFastpath || ""} onChange={(v) => set({ strictFastpath: v })} options={[["on", "on（无法激活则报错）"], ["off", "off"]]} disabled={!supports("--strict-fastpath")} />
            <Field label="批量提示词 --guides" value={creative.guides || ""} onChange={(v) => set({ guides: v })} placeholder="guides.txt" hint="每行一条提示词，逐条渲染；不支持参考视频与分镜。" disabled={!supports("--guides")} />
        </Group>

        <Group title="额外参数（高级）">
            <Field label="extra_args" value={creative.extraArgs || ""} onChange={(v) => set({ extraArgs: v })} placeholder="--video-preset p4" hint="原样追加到 tela render 末尾；--models/--checkpoint/-o/--device/--prompt 等核心参数不可覆盖，--steps 与 --knots 互斥。" />
        </Group>

        {showModelIntegration && (
          <Group title="高级模型接入">
            <Field label="Plato 密钥" value={creative.platoKey} onChange={(v) => set({ platoKey: v })} hint="可选密钥文件路径。" disabled={!supports("--plato-key")} />
            <Field label="DWD 适配器" value={creative.dwdAdapter} onChange={(v) => set({ dwdAdapter: v })} hint="可选适配器路径。" disabled={!supports("--dwd-adapter")} />
          </Group>
        )}

        <div className="advanced-note">
          {capabilities?.probed
            ? `已按当前 Tela ${capabilities.version || ""} 的实际参数表启用高级选项；当前页只显示 ${flow.title} 相关字段，不支持的字段会自动禁用。`
            : "暂未取得 Tela 参数表，高级选项保持完整兼容模式；运行前检查会提示探测失败原因。"}
        </div>
      </div>
    </details>
  );
}
