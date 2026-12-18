export function buildPreviewArguments(payload, settings) {
  const outputExtension = payload.mode === "image" ? ".png" : ".mp4";
  const outputDirectory = settings?.output_dir || "<输出目录>";
  const outputPath = `${outputDirectory.replace(/[\\/]$/, "")}/tela-webui-新任务${outputExtension}`;
  const args = [
    settings?.tela_path || "tela.exe",
    "render",
    "--models",
    settings?.models_dir || "<模型目录>",
    "--prompt",
    payload.prompt || "<请填写正向提示词>",
    "--size",
    `${payload.width}x${payload.height}`,
    "--frames",
    String(payload.frames),
    "--sampler",
    payload.sampler,
    "--steps",
    String(payload.steps),
    "--cfg",
    String(payload.cfg),
    "--seed",
    String(payload.seed),
    "--spark",
    payload.spark ? "on" : "off",
    "--preview",
    "off",
  ];
  const device = settings?.device;
  if (device && device !== "auto") args.push("--device", String(device));
  if (payload.preset) args.push("--preset", payload.preset);
  if (payload.checkpoint) args.push("--checkpoint", payload.checkpoint);
  if (payload.negative_prompt) args.push("--prompt-neg", payload.negative_prompt);
  if (payload.text_encoder) args.push("--text-encoder", payload.text_encoder);
  if (payload.mode === "image") args.push("--image-vae", payload.image_vae || "auto");
  if (payload.pins) args.push("--pins", payload.pins);
  if (payload.keyframe_until) args.push("--keyframe-until", payload.keyframe_until);
  if (payload.knots) args.push("--knots", payload.knots);
  if (payload.shift) args.push("--shift", payload.shift);
  if (payload.upscaler) args.push("--upscaler", payload.upscaler);
  if (payload.canvas) args.push("--canvas", payload.canvas);
  if (payload.mask) args.push("--mask", payload.mask);
  if (payload.denoise) args.push("--denoise", payload.denoise);
  if (payload.diff_diffusion) args.push("--diff-diffusion", payload.diff_diffusion);
  if (payload.facefix) args.push("--facefix");
  if (payload.controlnet) args.push("--controlnet", payload.controlnet);
  if (payload.control) args.push("--control", payload.control);
  for (const dial of payload.dials || []) args.push("--dial", dial);
  for (const refmod of payload.refmods || []) args.push("--refmod", refmod);
  for (const quant of payload.quant || []) args.push("--quant", quant);
  if (payload.guidance) args.push("--guidance", payload.guidance);
  if (payload.slg) args.push("--slg", payload.slg);
  if (payload.spectral) args.push("--spectral", payload.spectral);
  if (payload.ref_tokens) args.push("--ref-tokens", payload.ref_tokens);
  if (payload.ref_mask) args.push("--ref-mask", payload.ref_mask);
  if (payload.ref_vlm_drop) args.push("--ref-vlm-drop", payload.ref_vlm_drop);
  if (payload.ref_cache) args.push("--ref-cache", payload.ref_cache);
  if (payload.crf) args.push("--crf", payload.crf);
  if (payload.pix_fmt) args.push("--pix-fmt", payload.pix_fmt);
  if (payload.metadata) args.push("--metadata", payload.metadata);
  if (payload.name) args.push("--name", payload.name);
  if (payload.window_frames) args.push("--window-frames", payload.window_frames);
  if (payload.window_overlap) args.push("--window-overlap", payload.window_overlap);
  if (payload.window_rope) args.push("--window-rope", payload.window_rope);
  if (payload.window_blend) args.push("--window-blend", payload.window_blend);
  if (payload.cuda_graph) args.push("--cuda-graph", payload.cuda_graph);
  if (payload.swiglu_quant) args.push("--swiglu-quant", payload.swiglu_quant);
  if (payload.spark_reblock_reuse) args.push("--spark-reblock-reuse", payload.spark_reblock_reuse);
  if (payload.gpu_limit) args.push("--gpu-limit", payload.gpu_limit);
  if (payload.qkv_chunk) args.push("--qkv-chunk", payload.qkv_chunk);
  if (payload.preload_codecs) args.push("--preload-codecs", payload.preload_codecs);
  if (payload.refiner_residency) args.push("--refiner-residency", payload.refiner_residency);
  if (payload.dub) args.push("--dub", payload.dub);
  if (payload.remake) args.push("--remake", payload.remake);
  if (payload.plato_key) args.push("--plato-key", payload.plato_key);
  if (payload.dwd_adapter) args.push("--dwd-adapter", payload.dwd_adapter);
  for (const reference of payload.refs || []) args.push("--ref", reference.path);
  if (payload.first_frame) args.push("--first-frame", payload.first_frame);
  if (payload.last_frame) args.push("--last-frame", payload.last_frame);
  if (payload.mode !== "image") args.push("--audio", payload.audio);
  if (payload.loras.length) {
    for (const lora of payload.loras) {
      const suffix = lora.modifier
        ? `${Number(lora.strength.toFixed(6))}:${lora.modifier}`
        : Number(lora.strength.toFixed(6));
      args.push("--lora", `${lora.path}:${suffix}`);
    }
  } else {
    args.push("--lora", "none");
  }
  if (settings?.offline) args.push("--offline");
  args.push("-o", outputPath);
  return args;
}

export function previewText(payload, settings) {
  return buildPreviewArguments(payload, settings)
    .map((argument) => (/[\s"&|<>^]/.test(String(argument)) ? `"${argument}"` : String(argument)))
    .join(" ");
}
