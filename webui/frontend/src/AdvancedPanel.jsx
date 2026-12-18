import React from "react";

function Field({ label, value, onChange, placeholder, hint, type = "text", step }) {
  return (
    <div className="form-field compact">
      <label>{label}</label>
      <input type={type} step={step} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <small>{hint}</small>}
    </div>
  );
}

function Choice({ label, value, onChange, options }) {
  return (
    <div className="form-field compact">
      <label>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">自动</option>
        {options.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
      </select>
    </div>
  );
}

export function AdvancedPanel({ creative, set }) {
  return (
    <details className="advanced-block" open>
      <summary><span>高级选项</span><small>关键帧、采样、引导与性能调优</small></summary>
      <div className="advanced-body">
        <label className="switch-row">
          <span><strong>Spark 稀疏注意力</strong><small>推荐开启。可加速长序列生成，但会占用更多初始化时间。</small></span>
          <input type="checkbox" checked={creative.spark} onChange={(e) => set({ spark: e.target.checked })} />
          <span className="switch-track" />
        </label>

        <div className="advanced-group">
          <h3>关键帧与采样</h3>
          <div className="advanced-grid">
            <Field label="关键帧固定 pins" value={creative.pins} onChange={(v) => set({ pins: v })} placeholder="f0,none" hint="固定起始帧。" />
            <Field label="关键帧延续" value={creative.keyframeUntil} onChange={(v) => set({ keyframeUntil: v })} type="number" step="0.05" hint="0–1 延续比例。" />
            <Field label="关键帧间隔 knots" value={creative.knots} onChange={(v) => set({ knots: v })} placeholder="0.3,0.6" hint="逗号分隔数值。" />
            <Choice label="偏移校正 shift" value={creative.shift} onChange={(v) => set({ shift: v })} options={[["vid", "vid"], ["aud", "aud"]]} />
          </div>
        </div>

        <div className="advanced-group">
          <h3>引导与扩散</h3>
          <div className="advanced-grid">
            <Field label="引导模式 guidance" value={creative.guidance} onChange={(v) => set({ guidance: v })} placeholder="apg:0.5" hint="off/linear/apg/tcfg/zero-star/norm=。" />
            <Field label="SLG 块" value={creative.slg} onChange={(v) => set({ slg: v })} placeholder="off" hint="off 或 blocks:scale=。" />
            <Field label="Spectral" value={creative.spectral} onChange={(v) => set({ spectral: v })} placeholder="on" hint="on / off / fixed:0.65@0,1.0@2。" />
            <Choice label="差分扩散" value={creative.diffDiffusion} onChange={(v) => set({ diffDiffusion: v })} options={[["on", "on"], ["off", "off"]]} />
            <Field label="方向调节 dial" value={creative.dials} onChange={(v) => set({ dials: v })} placeholder="name:1.0" hint="空格分隔多个。" />
            <Field label="参考修饰 refmod" value={creative.refmods} onChange={(v) => set({ refmods: v })} placeholder="name:1.0" hint="空格分隔多个。" />
          </div>
        </div>

        <div className="advanced-group">
          <h3>局部编辑</h3>
          <div className="advanced-grid">
            <Field label="画布素材" value={creative.canvas} onChange={(v) => set({ canvas: v })} hint="重绘/修复源画布。" />
            <Field label="遮罩" value={creative.mask} onChange={(v) => set({ mask: v })} placeholder="path:invert" hint=":invert / :grow= / :feather=。" />
            <Field label="重绘强度" value={creative.denoise} onChange={(v) => set({ denoise: v })} type="number" step="0.05" hint="0–1，越高越自由。" />
            <Field label="ControlNet" value={creative.controlnet} onChange={(v) => set({ controlnet: v })} placeholder="file:1.0" hint="模型路径。" />
            <Field label="控制素材" value={creative.control} onChange={(v) => set({ control: v })} hint="ControlNet 参考图/视频。" />
            <div className="form-field compact">
              <label>人脸修复</label>
              <label className="switch-row inline">
                <span><strong>facefix</strong><small>需画布与遮罩。</small></span>
                <input type="checkbox" checked={creative.facefix} onChange={(e) => set({ facefix: e.target.checked })} />
                <span className="switch-track" />
              </label>
            </div>
          </div>
        </div>

        <div className="advanced-group">
          <h3>量化与编码</h3>
          <div className="advanced-grid">
            <Field label="量化 quant" value={creative.quant} onChange={(v) => set({ quant: v })} placeholder="dit=int8" hint="空格分隔，如 dit=int8 attn=fp8。" />
            <Field label="CRF" value={creative.crf} onChange={(v) => set({ crf: v })} type="number" hint="0–51，越小越清晰。" />
            <Choice label="像素格式" value={creative.pixFmt} onChange={(v) => set({ pixFmt: v })} options={[["yuv420p", "yuv420p"], ["yuv444p", "yuv444p"]]} />
            <Choice label="元数据" value={creative.metadata} onChange={(v) => set({ metadata: v })} options={[["embed", "embed"], ["sidecar", "sidecar"], ["none", "none"]]} />
            <Field label="输出命名" value={creative.name} onChange={(v) => set({ name: v })} placeholder="job-{seed}" hint="文件名模板。" />
          </div>
        </div>

        <div className="advanced-group">
          <h3>参考编码</h3>
          <div className="advanced-grid">
            <Field label="参考编码" value={creative.refTokens} onChange={(v) => set({ refTokens: v })} placeholder="full" hint="full / codec:drop / pcrg。" />
            <Field label="参考遮罩" value={creative.refMask} onChange={(v) => set({ refMask: v })} hint="路径或 off。" />
            <Choice label="VLM 丢弃" value={creative.refVlmDrop} onChange={(v) => set({ refVlmDrop: v })} options={[["on", "on"], ["off", "off"]]} />
            <Field label="参考缓存" value={creative.refCache} onChange={(v) => set({ refCache: v })} placeholder="dna" hint="off / auto / dna。" />
          </div>
        </div>

        <div className="advanced-group">
          <h3>性能与显存调优</h3>
          <div className="advanced-grid">
            <Field label="窗口帧数" value={creative.windowFrames} onChange={(v) => set({ windowFrames: v })} hint="0 为自动。" />
            <Field label="窗口重叠" value={creative.windowOverlap} onChange={(v) => set({ windowOverlap: v })} hint="帧重叠数。" />
            <Choice label="窗口 RoPE" value={creative.windowRope} onChange={(v) => set({ windowRope: v })} options={[["local", "local"], ["global", "global"]]} />
            <Field label="窗口混合" value={creative.windowBlend} onChange={(v) => set({ windowBlend: v })} placeholder="average" hint="average/pin/warmup。" />
            <Choice label="CUDA Graph" value={creative.cudaGraph} onChange={(v) => set({ cudaGraph: v })} options={[["on", "on"], ["off", "off"]]} />
            <Choice label="SwiGLU 量化" value={creative.swiglu} onChange={(v) => set({ swiglu: v })} options={[["on", "on"], ["off", "off"]]} />
            <Choice label="Spark 重块复用" value={creative.sparkReblock} onChange={(v) => set({ sparkReblock: v })} options={[["on", "on"], ["off", "off"]]} />
            <Field label="显存占用上限" value={creative.gpuLimit} onChange={(v) => set({ gpuLimit: v })} placeholder="85" hint="10–100 或带 %。" />
            <Field label="QKV 分块" value={creative.qkvChunk} onChange={(v) => set({ qkvChunk: v })} hint="auto / off / N。" />
            <Choice label="预加载编解码" value={creative.preloadCodecs} onChange={(v) => set({ preloadCodecs: v })} options={[["on", "on"], ["off", "off"]]} />
            <Choice label="Refiner 驻留" value={creative.refinerResidency} onChange={(v) => set({ refinerResidency: v })} options={[["host", "host"]]} />
            <Field label="配音视频" value={creative.dub} onChange={(v) => set({ dub: v })} hint="可选配音源。" />
          </div>
        </div>

        <div className="advanced-group">
          <h3>高级模型接入</h3>
          <div className="advanced-grid">
            <Choice label="重建 remake" value={creative.remake} onChange={(v) => set({ remake: v })} options={[["on", "on"], ["off", "off"]]} />
            <Field label="Plato 密钥" value={creative.platoKey} onChange={(v) => set({ platoKey: v })} hint="可选密钥文件路径。" />
            <Field label="DWD 适配器" value={creative.dwdAdapter} onChange={(v) => set({ dwdAdapter: v })} hint="可选适配器路径。" />
          </div>
        </div>

        <div className="advanced-note">
          推理精度、显存预算与窗口模式由 Tela 根据模型和显卡自动选择；需要更细的手动参数时可使用命令行。
        </div>
      </div>
    </details>
  );
}
