// English translations for dynamic (interpolated) status/precheck messages that
// arrive as already-formatted strings from backend or client-side preflight.
// Rules run only in English UI mode and fall back to the original Chinese text.

const PATCH_TERM_EN = {
  组合引导: "Guidance",
  SLG: "SLG",
  Spectral: "Spectral",
  分窗: "windowing",
  "分窗（长视频分窗 / --window-frames）": "windowing",
};

const ROLE_LABEL_EN = {
  文本生视频: "Text-to-Video",
  首尾帧: "First-Last Frame",
  参考驱动: "Reference-to-Video",
  混合视频: "Hybrid Video",
  其他: "Other",
  未知: "Unknown",
  文本编码器: "Text Encoder",
  图像VAE: "Image VAE",
  "图像 VAE": "Image VAE",
  视频VAE: "Video VAE",
  "视频 VAE": "Video VAE",
  音频VAE: "Audio VAE",
  "音频 VAE": "Audio VAE",
  超分模型: "Upscaler",
  潜空间超分: "Latent Upscaler",
};

// Labels used in parser errors and `清除${label}` fix buttons. Keeping an explicit
// map prevents producing half-Chinese/half-English sentences for unknown labels.
const LABEL_TERM_EN = {
  关键帧固定: "Pinned frames",
  关键帧间隔: "Keyframe intervals",
  偏移校正: "Shift",
  视频编码预设: "Video codec preset",
  采样预览: "Sampling preview",
  "Spark tau": "Spark tau",
  "Spark topk": "Spark topk",
  "Spark 预热比例": "Spark warmup ratio",
  "Spark 最小稀疏行数": "Spark min sparse rows",
  色彩匹配: "Color match",
  自定义音频: "Custom audio",
  潜变量解码开关: "Latent decode switch",
  潜变量保存精度: "Latent save dtype",
  早停步数: "Stop-after step",
  续跑步数: "Resume step",
  "Step Cache 阈值": "Step Cache threshold",
  "Step Cache 外推系数": "Step Cache alpha",
  前缀噪声增强: "Prefix noise augmentation",
  "KV 复用调度": "KV reuse schedule",
  文本编码器: "Text encoder",
  "图像 VAE": "Image VAE",
  主模型: "Checkpoint",
  模型: "Model",
  LoRA: "LoRA",
  "LoRA 强度": "LoRA strength",
  "附加 LoRA": "Extra LoRA",
  "附加 LoRA 强度": "Extra LoRA strength",
  重绘强度: "Denoise strength",
  画布: "Canvas",
  遮罩: "Mask",
  "ControlNet 强度": "ControlNet strength",
  文件名: "Filename",
  路径: "Path",
  预算: "Budget",
  显存预算: "VRAM budget",
  内存预算: "RAM budget",
  名称: "Name",
};

function hasCJK(text) {
  return /[\u4e00-\u9fff]/.test(text);
}

function labelTerm(raw) {
  const key = String(raw || "").trim();
  if (Object.prototype.hasOwnProperty.call(LABEL_TERM_EN, key)) return LABEL_TERM_EN[key];
  return hasCJK(key) ? null : key;
}

// --- memory_guard.py summary / warning helpers -------------------------------

function memoryFactsEn(facts) {
  let m = String(facts).match(
    /^提交余量 ([\d.]+ GiB) \/ 上限 ([\d.]+ GiB)，当前内存余量 ([\d.]+ GiB)，安全线 ([\d.]+ GiB)，解码需要 ([\d.]+ (?:MiB|GiB))$/,
  );
  if (m) {
    return `commit headroom ${m[1]} / limit ${m[2]}, current memory headroom ${m[3]}, safety line ${m[4]}, decode needs ${m[5]}`;
  }
  m = String(facts).match(/^提交余量 ([\d.]+ GiB) \/ 上限 ([\d.]+ GiB)$/);
  return m ? `commit headroom ${m[1]} / limit ${m[2]}` : null;
}

// Returns an English clause WITHOUT trailing period, or null if unrecognized.
function memoryReasonEn(text) {
  const s = String(text || "").trim().replace(/。$/, "");
  let m;
  if (s === "当前内存余量低于本次解码安全线") {
    return "current memory headroom is below this decode safety line";
  }
  if (s === "内存余量仅略高于解码安全线") {
    return "memory headroom is only slightly above the decode safety line";
  }
  if ((m = s.match(/^提交内存余量仅 ([\d.]+ GiB)（上限 ([\d.]+ GiB)）。建议把 Windows 虚拟内存（页面文件）调到 45–65 GB 并放到 SSD 上；渲染解码需要一次性留出数百 MB 至 1 GB 以上的主机内存$/))) {
    return `commit memory headroom is only ${m[1]} (limit ${m[2]}). Set Windows virtual memory (page file) to 45–65 GB on an SSD; decoding needs several hundred MB to over 1 GB of host RAM at once`;
  }
  if ((m = s.match(/^提交内存余量仅 ([\d.]+ GiB)（上限 ([\d.]+ GiB)）。建议增大 swap 或在渲染前释放内存；渲染解码需要一次性留出数百 MB 至 1 GB 以上的主机内存$/))) {
    return `commit memory headroom is only ${m[1]} (limit ${m[2]}). Increase swap or free memory before rendering; decoding needs several hundred MB to over 1 GB of host RAM at once`;
  }
  if ((m = s.match(/^提交内存余量很低（([\d.]+ GiB)）。页面文件已配置为可增长（系统管理或上限 ≥45 GB），Windows 会按需扩展；渲染前仍建议关闭浏览器、本地 LLM 等占内存程序$/))) {
    return `commit memory headroom is very low (${m[1]}). The page file is allowed to grow (system-managed or max ≥45 GB) and Windows expands it on demand; still close browsers and local LLMs before rendering`;
  }
  if ((m = s.match(/^Windows 页面文件上限约 (\d+) GB 偏小；物理内存不超过 32 GB 的机器建议设为 45–65 GB 并放在 SSD 上（改完需重启）$/))) {
    return `the Windows page file limit is only ~${m[1]} GB. On machines with 32 GB RAM or less, set it to 45–65 GB on an SSD (restart required after changing)`;
  }
  if ((m = s.match(/^可用内存余量偏紧（([\d.]+ GiB)），渲染前建议关闭浏览器、本地 LLM 等占内存程序$/))) {
    return `available memory headroom is tight (${m[1]}). Close browsers and local LLMs before rendering`;
  }
  return null;
}

function memoryDetailBlockEn(detail) {
  let rest = String(detail || "");
  const parts = [];
  const thinPrefix = "内存余量仅略高于解码安全线；";
  if (rest.startsWith(thinPrefix)) {
    parts.push("memory headroom is only slightly above the decode safety line");
    rest = rest.slice(thinPrefix.length);
  } else if (rest === "内存余量仅略高于解码安全线") {
    return "Memory headroom is only slightly above the decode safety line";
  }
  const warn = memoryReasonEn(rest);
  if (!warn) return null;
  parts.push(warn);
  const joined = parts.join("; ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

const DYNAMIC_RULES = [
  // --- memory_guard traffic-light summaries & warnings ---
  {
    re: /^绿灯：提交内存充足。提交余量 ([\d.]+ GiB \/ 上限 [\d.]+ GiB[^；]*)；可以直接开始生成。$/,
    to: (m) => {
      const facts = memoryFactsEn(`提交余量 ${m[1]}`);
      return facts ? `Green light: commit memory is sufficient. ${facts}; you can start generation now.` : null;
    },
  },
  {
    re: /^红灯：提交内存不足。提交余量 ([\d.]+ GiB \/ 上限 [\d.]+ GiB[^。]+)。直接渲染很可能在 VAE 解码阶段失败；请先关闭浏览器、本地 LLM 等占内存程序，或把 Windows 虚拟内存调到 45–65 GB（SSD）。$/,
    to: (m) => {
      const facts = memoryFactsEn(`提交余量 ${m[1]}`);
      return facts
        ? `Red light: insufficient commit memory. ${facts}. Rendering directly will likely fail at VAE decode; close browsers, local LLMs, and other memory-heavy apps first, or increase the Windows page file to 45–65 GB (SSD).`
        : null;
    },
  },
  {
    re: /^红灯：提交内存不足。直接渲染很可能在 VAE 解码阶段失败。?$/,
    to: "Red light: insufficient commit memory. Rendering directly will likely fail at VAE decode.",
  },
  {
    re: /^黄灯：提交内存偏紧。(提交余量 [^。]+)。(.+)。仍可渲染：启动前若低于安全线会自动等待，并可按设置自动清理；建议先关闭浏览器、本地 LLM 等占内存程序。$/,
    to: (m) => {
      const facts = memoryFactsEn(m[1]);
      const detail = memoryDetailBlockEn(m[2]);
      if (!facts || !detail) return null;
      return `Yellow light: commit memory is tight. ${facts}. ${detail}. Still renderable: before starting, the guard waits automatically if headroom is below the safety line and can auto-clean per settings. Closing browsers and local LLMs beforehand is recommended.`;
    },
  },
  {
    re: /^提交内存余量仅 ([\d.]+ GiB)（上限 ([\d.]+ GiB)）。/,
    to: (m, text) => {
      const clause = memoryReasonEn(text);
      return clause ? clause.charAt(0).toUpperCase() + clause.slice(1) + "." : null;
    },
  },
  {
    re: /^提交内存余量很低（/,
    to: (m, text) => {
      const clause = memoryReasonEn(text);
      return clause ? clause.charAt(0).toUpperCase() + clause.slice(1) + "." : null;
    },
  },
  {
    re: /^Windows 页面文件上限约 /,
    to: (m, text) => {
      const clause = memoryReasonEn(text);
      return clause ? clause.charAt(0).toUpperCase() + clause.slice(1) + "." : null;
    },
  },
  {
    re: /^可用内存余量偏紧（/,
    to: (m, text) => {
      const clause = memoryReasonEn(text);
      return clause ? clause.charAt(0).toUpperCase() + clause.slice(1) + "." : null;
    },
  },

  // --- Model role labels inside readiness / compatibility messages ---
  {
    re: /^当前主模型「(.+)」属于 (.+)，不适用于当前模式。$/,
    to: (m) => {
      const role = ROLE_LABEL_EN[m[2]] || m[2];
      return `The selected checkpoint "${m[1]}" is a ${role} model and does not fit the current mode.`;
    },
  },
  {
    re: /^模型「(.+)」的角色是 (.+)，不适用于当前 (\w+) 模式。$/,
    to: (m) => {
      const role = ROLE_LABEL_EN[m[2]] || m[2];
      return `Checkpoint "${m[1]}" is a ${role} model and does not fit ${m[3]} mode.`;
    },
  },
  {
    re: /^模型「(.+)」未识别出明确角色，已按通用视频模型处理。$/,
    to: "Checkpoint \"$1\" has an unrecognized role and was treated as a general video model.",
  },

  // --- Backend precheck dynamic messages ---
  {
    re: /^--guidance 的引导阶段（zero-star \/ apg \/ tcfg \/ norm）要求 CFG > 1\.0（当前 CFG=([\d.]+)）。$/,
    to: (m) => `--guidance stages (zero-star / apg / tcfg / norm) require CFG > 1.0 (current CFG=${m[1]}).`,
  },
  {
    re: /^关闭分窗不支持的(.+)$/,
    to: (m) => {
      const parts = m[1].split("、").map((s) => s.trim()).filter(Boolean);
      const mapped = parts.map((part) => PATCH_TERM_EN[part] || part);
      return `Disable ${mapped.join(" and ")}`;
    },
  },
  {
    re: /^步数设为 (\d+)$/,
    to: (m) => `Set steps to ${m[1]}`,
  },
  {
    re: /^设为 (\d+) 步切分$/,
    to: (m) => `Set ${m[1]}-step split`,
  },
  {
    re: /^视频约 ([\d.]+) 秒，超过约 22 秒单次稳定上限；请在正向提示词中用 \|\| 拆成至少 2 段（建议约 (\d+) 段）。$/,
    to: (m) => `The video is about ${m[1]}s long, above the ~22s single-pass limit. Split the prompt into at least 2 beats with || (about ${m[2]} recommended).`,
  },
  {
    re: /^单个窗口不能超过约 22 秒（(\d+) 帧）。$/,
    to: (m) => `A single window cannot exceed ~22 seconds (${m[1]} frames).`,
  },
  {
    re: /^批量出片数量应在 (\d+) 到 (\d+) 之间。$/,
    to: (m) => `Batch count must be between ${m[1]} and ${m[2]}.`,
  },
  {
    re: /^成片约 ([\d.]+) 秒，RelayVSR 会自动按 ([\d.]+) 秒分块超分后无损拼接，并保留原音轨。$/,
    to: (m) => `The output is about ${m[1]}s long; RelayVSR will split it into lossless ${m[2]}s chunks, upscale them, and join them back with the original audio.`,
  },
  {
    re: /^成片约 ([\d.]+) 秒且已关闭自动分块；长视频直接超分可能显存不足。$/,
    to: (m) => `The output is about ${m[1]}s long and auto-chunking is off; upscaling long videos directly may run out of VRAM.`,
  },
  {
    re: /^RelayVSR 长视频（超过 ([\d.]+) 秒）会自动按 ([\d.]+) 秒无损分块超分后拼接，并保留原音轨。$/,
    to: (m) => `RelayVSR will automatically split videos longer than ${m[1]}s into lossless ${m[2]}s chunks, upscale them, and join them back with the original audio.`,
  },
  {
    re: /^当前 Tela 不支持 (.+?)，无法应用所选功能；请升级 Tela 或关闭该选项。$/,
    to: "Current Tela does not support $1 and cannot apply the selected feature. Upgrade Tela or turn off this option.",
  },
  {
    re: /^当前 Tela 不支持 (.+?)，无法启用同分辨率双采接力（请升级 Tela 或关闭双采）。$/,
    to: "Current Tela does not support $1 required for same-resolution dual-pass handoff. Upgrade Tela or turn off dual-pass.",
  },
  {
    re: /^当前 Tela 不支持 (.+?)，该参数已忽略。$/,
    to: "Current Tela does not support $1; this parameter was ignored.",
  },
  {
    re: /^双采切分步数 \((.+?)\) 无效：需满足 1 ≤ 切分步数 < 总步数 \((.+?)\)。$/,
    to: "Invalid dual-pass split step ($1): must satisfy 1 ≤ split step < total steps ($2).",
  },
  {
    re: /^同分辨率双采接力仅支持单次直出（不超过约 (\d+) 帧 \/ 约 22 秒）；当前 (\d+) 帧，请缩短时长或关闭双采。$/,
    to: "Same-resolution dual-pass handoff is single-pass only (up to ~$1 frames / ~22s); currently $2 frames. Shorten duration or turn off dual-pass.",
  },
  {
    re: /^二采采样器 (.+?) 无效，仅支持：(.+)。$/,
    to: (m) => `Stage-2 sampler ${m[1]} is invalid. Supported: ${m[2].replace(/、/g, ", ")}.`,
  },
  {
    re: /^潜空间超分 split 需要 (\d+) 步（(\d+)\+(\d+)），请把步数设为 (\d+)。$/,
    to: "Latent upscaler split requires $1 steps ($2+$3). Set steps to $4.",
  },
  {
    re: /^潜空间超分 split 需要 (\d+) 步（(\d+)\+(\d+)），当前 knots 为 (\d+) 步。$/,
    to: "Latent upscaler split requires $1 steps ($2+$3), but current knots resolve to $4 steps.",
  },
  {
    re: /^潜空间超分目标分辨率 (.+?) 无效：宽高必须为正整数且均为 32 的倍数（示例 1920x1088）。$/,
    to: "Invalid latent upscaler target size \"$1\": width and height must be positive integers and multiples of 32 (e.g. 1920x1088).",
  },
  {
    re: /^当前 (\d+) 段 \|\| 会让单个窗口达到 ([\d.]+) 秒，超过约 22 秒上限；建议至少拆为 (\d+) 段。$/,
    to: (m) => `${m[1]} || beats currently make each window ~${Number(m[2]).toFixed(1)}s long, above the ~22s limit; split into at least ${m[3]} beats.`,
  },
  {
    re: /^当前提示词过长（(\d+) 字符），请控制在 (\d+) 字符以内。$/,
    to: "Prompt is too long ($1 characters); keep it within $2 characters.",
  },
  {
    re: /^视频时长 ([\d.]+) 秒，超过 Tela 约 22 秒的单次稳定上限。请在正向提示词中用 \|\| 拆成多个连续镜头段，当前时长建议至少 (\d+) 段。$/,
    to: "Video length is $1s, above Tela's ~22s stable single-pass limit. Split the prompt into sequential shots with || (at least $2 beats recommended for this length).",
  },
  {
    re: /^提示词有 (\d+) 段 \|\|，但当前分窗会生成 (\d+) 个窗口；请调整提示词分段或窗口参数。$/,
    to: "Prompt has $1 || beats, but current window settings produce $2 windows. Adjust prompt beats or window parameters.",
  },
  {
    re: /^第 (\d+) 个参考素材不是图片，不能使用 :(.+)。$/,
    to: "Reference #$1 is not an image and cannot use the :$2 size modifier.",
  },
  {
    re: /^第 (\d+) 个参考素材是音频，不能带尺寸修饰。$/,
    to: "Reference #$1 is audio and cannot take a size modifier.",
  },
  {
    re: /^第 (\d+) 个参考素材尺寸格式无效。$/,
    to: "Reference #$1 has an invalid size format.",
  },
  {
    re: /^第 (\d+) 个参考素材尺寸超出范围。$/,
    to: "Reference #$1 size is out of range.",
  },
  {
    re: /^第 (\d+) 个参考素材缺少路径。$/,
    to: "Reference #$1 is missing a path.",
  },
  {
    re: /^第 (\d+) 个 RefMod 参考素材缺少路径。$/,
    to: "RefMod reference #$1 is missing a path.",
  },
  {
    re: /^取值无效，仅支持：(.+)。$/,
    to: (m) => `Invalid value. Supported values: ${m[1].replace(/、/g, ", ")}.`,
  },

  // --- Shot-index validation messages (storyboard jobs submitted from Studio) ---
  ...[
    ["CFG 大于 1\\.0 时必须填写该镜负向提示词（Tela 要求）。", "negative prompt is required for this shot when CFG > 1.0 (Tela requirement)"],
    ["CFG 应在 0 到 20 之间。", "CFG must be between 0 and 20"],
    ["CFG 无效。", "invalid CFG"],
    ["RefMod 格式无效。", "invalid RefMod format"],
    ["RefMod 过长。", "RefMod value is too long"],
    ["不是可拼接的视频文件。", "not a valid video file for concatenation"],
    ["帧数不能小于 5。", "frames cannot be less than 5"],
    ["帧数无效。", "invalid frame count"],
    ["提示词过长。", "prompt is too long"],
    ["时长应在 0 到 120 秒之间。", "duration must be between 0 and 120 seconds"],
    ["时长无效。", "invalid duration"],
    ["格式无效。", "invalid shot format"],
    ["步数不能超过 200。", "steps cannot exceed 200"],
    ["步数必须大于 0。", "steps must be greater than 0"],
    ["种子应为 -1 或 0 到 4294967295。", "seed must be -1 or between 0 and 4294967295"],
    ["缺少提示词。", "prompt is missing"],
    ["负向提示词过长。", "negative prompt is too long"],
  ].map(([pattern, message]) => ({
    re: new RegExp(`^第 (\\d+) 镜 ${pattern}$`),
    to: `Shot $1: ${message}.`,
  })),

  // --- Model readiness reasons (model_files.py / commands.py) ---
  {
    re: /^找不到主模型文件：(.+)$/,
    to: (m) => `Checkpoint file not found: ${m[1]}`,
  },
  {
    re: /^找不到超分源文件：(.+)$/,
    to: (m) => `Upscale source file not found: ${m[1]}`,
  },
  {
    re: /^未发现适用于 (\w+) 模式的有效主模型。$/,
    to: (m) => `No valid checkpoint found for ${m[1]} mode.`,
  },
  {
    re: /^未发现适用于 (\w+) 模式的有效文本编码器。$/,
    to: (m) => `No valid text encoder found for ${m[1]} mode.`,
  },
  ...[
    ["找不到文本编码器：", "Text encoder not found: "],
    ["找不到图像 VAE：", "Image VAE not found: "],
    ["找不到模型文件：", "Model file not found: "],
    ["找不到潜空间超分模型：", "Latent upscaler model not found: "],
    ["找不到超分模型：", "Upscaler model not found: "],
    ["找不到 ControlNet 模型：", "ControlNet model not found: "],
    ["找不到 LoRA 文件：", "LoRA file not found: "],
    ["找不到参考遮罩：", "Reference mask not found: "],
    ["找不到遮罩图片：", "Mask image not found: "],
    ["找不到关键帧图片：", "Keyframe image not found: "],
    ["找不到前续视频：", "Previous clip not found: "],
    ["找不到自定义音频文件：", "Custom audio file not found: "],
    ["找不到 RefMod 参考素材：", "RefMod reference asset not found: "],
    ["参考素材不存在：", "Reference asset does not exist: "],
    ["路径不存在：", "Path does not exist: "],
    ["不是有效目录：", "Not a valid directory: "],
  ].map(([prefix, enPrefix]) => ({
    re: new RegExp(`^${prefix}(.+)$`),
    to: `${enPrefix}$1`,
  })),

  // --- LoRA usage hints with optional step list (ModelPanel.jsx) ---
  {
    re: /^(Ref2VA|文生视频 \/ 首尾帧)(?: ([\d、]+) 步)?(官方配方（AnyFlow2）|自动配方)。$/,
    to: (m) => {
      const mode = m[1] === "Ref2VA" ? "Ref2VA" : "Text-to-video / first-last frame";
      const steps = m[2] ? ` (${m[2].replace(/、/g, "/")} steps)` : "";
      const kind = m[3].startsWith("官方") ? "official recipe (AnyFlow2)" : "auto recipe";
      return `${mode}${steps} ${kind}.`;
    },
  },

  // --- Client-side PreflightPanel dynamic messages ---
  {
    re: /^当前显卡（(.+?)）不受当前 Tela 包支持；请确认显卡架构与安装包匹配。$/,
    to: (m) => `This GPU (${m[1]}) is not supported by the current Tela build. Check that the GPU architecture matches the package.`,
  },
  {
    re: /^当前 Tela 包缺少该显卡架构的内核镜像（(.+?)）；请安装与显卡匹配的安装包。$/,
    to: (m) => `This Tela build is missing a kernel image for this GPU (${m[1]}). Install a build matching your GPU.`,
  },
  {
    re: /^当前显卡（未知(?: · sm_\d+)?）不受当前 Tela 包支持；请确认显卡架构与安装包匹配。$/,
    to: (m) => `This GPU (${m[0].includes("sm_") ? m[0].match(/sm_\d+/)[0] : "unknown"}) is not supported by the current Tela build. Check that the GPU architecture matches the package.`,
  },
  {
    re: /^当前 Tela 包缺少该显卡架构的内核镜像（sm_\d+）；请安装与显卡匹配的安装包。$/,
    to: (m) => `This Tela build is missing a kernel image for this GPU (${m[0].match(/sm_\d+/)[0]}). Install a build matching your GPU.`,
  },
  {
    re: /^CUDA 初始化失败：(.+?)；请检查显卡驱动。$/,
    to: (m) => `CUDA initialization failed: ${m[1]}. Check your GPU driver.`,
  },
  {
    re: /^模型目录中有 (\d+) 个文件损坏或未下载完整，已自动排除。([\s\S]+)$/,
    to: (m) => {
      const details = m[2]
        .replace("；其余请在模型目录中检查", " (check the remaining files in the model folder)")
        .replace(/：/g, ": ")
        .replace(/；/g, "; ");
      return `${m[1]} file(s) in the model folder are corrupt or incomplete and were excluded: ${details}`;
    },
  },
  {
    re: /^参考素材共 (\d+) 个，后端最多使用前 16 个。$/,
    to: (m) => `${m[1]} reference assets attached; the backend uses at most the first 16.`,
  },
  {
    re: /^参考视频是 (\d+×\d+)，输出却是 (\d+×\d+)；画幅差异过大会裁切人物，建议重新上传视频让系统自动匹配。$/,
    to: (m) => `Reference video is ${m[1]} while output is ${m[2]}; a large aspect mismatch can crop the subject. Re-upload to auto-match.`,
  },
  {
    re: /^关键帧固定仅支持 f0、f1 等帧号或 none（无效：(.+)）。$/,
    to: (m) => `Pinned frames only accept frame indices like f0, f1 or none (invalid: ${m[1].replace(/、/g, ", ")}).`,
  },
  {
    re: /^显存预算 (.+) 高于所选显卡的 (\d+) GB 显存，可能触发换出或 OOM。$/,
    to: (m) => `VRAM budget ${m[1]} exceeds the selected GPU's ${m[2]} GB VRAM, which may cause spill or OOM.`,
  },
  {
    re: /^检测到 (\d+) GB 显存，建议在设置中设置显存预算，避免长视频或高分辨率时显存不足。$/,
    to: (m) => `${m[1]} GB VRAM detected. Setting a VRAM budget in Settings helps avoid OOM on long videos or high resolutions.`,
  },
  {
    re: /^当前 (\d+×\d+) \/ (\d+) 帧(单镜)?在 (\d+) GB 显存下负担较高，可降低像素或帧数。$/,
    to: (m) => `${m[1]} / ${m[2]} frames${m[3] ? " per shot" : ""} is a heavy load for ${m[4]} GB VRAM; consider lowering resolution or frames.`,
  },
  {
    re: /^视频约 ([\d.]+) 秒，超过 Tela 约 22 秒的单次稳定上限。请在正向提示词中用 \|\| 拆成连续镜头段，当前时长建议约 (\d+) 段。$/,
    to: (m) => `The video is about ${m[1]}s long, above Tela's ~22s stable single-pass limit. Split the prompt into sequential shots with || (about ${m[2]} beats recommended for this length).`,
  },
  {
    re: /^已检测到 (\d+) 段 \|\|，建议扩展到约 (\d+) 段（每段 8–10 秒），可降低长视频重复和显存压力。$/,
    to: (m) => `Detected ${m[1]} || beats; expanding to about ${m[2]} beats (8–10s each) reduces repetition and VRAM pressure on long videos.`,
  },
  {
    re: /^预计单窗显存约 ([\d.]+) GB，高于当前显卡 (\d+) GB；建议提高显存预算、开启换出或降低分辨率\/时长。$/,
    to: (m) => `Estimated VRAM per window is ~${m[1]} GB, above the ${m[2]} GB on this GPU. Raise VRAM budget, enable spill, or lower resolution/duration.`,
  },
  {
    re: /^预计单窗显存约 ([\d.]+) GB，已接近 (\d+) GB 显卡上限，建议关注实时日志。$/,
    to: (m) => `Estimated VRAM per window is ~${m[1]} GB, close to the ${m[2]} GB card limit. Watch the live log.`,
  },

  // --- Generic parameter label rules (LAST: only when label is mapped) ---
  {
    re: /^找不到(.+?)：(.+)（请填写 loras 目录中的文件名或完整路径）。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} not found: ${m[2]} (enter a filename in the loras folder or a full path).` : null;
    },
  },
  {
    re: /^找不到(.+?)文件：(.+)$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} file not found: ${m[2]}` : null;
    },
  },
  {
    re: /^ControlNet (.+?)应在 ([\d.]+) 到 ([\d.]+) 之间。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `ControlNet ${label} must be between ${m[2]} and ${m[3]}.` : null;
    },
  },
  {
    re: /^ControlNet (.+?)无效。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `Invalid ControlNet ${label}.` : null;
    },
  },
  {
    re: /^(.+?)不能为负数。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} cannot be negative.` : null;
    },
  },
  {
    re: /^(.+?)不能大于 (.+)。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} cannot exceed ${m[2]}.` : null;
    },
  },
  {
    re: /^(.+?)不能小于 (.+)。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} cannot be less than ${m[2]}.` : null;
    },
  },
  {
    re: /^(.+?)必须大于 (.+)。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} must be greater than ${m[2]}.` : null;
    },
  },
  {
    re: /^(.+?)应在 (\d+(?:\.\d+)?) 到 (\d+(?:\.\d+)?) 之间。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} must be between ${m[2]} and ${m[3]}.` : null;
    },
  },
  {
    re: /^(.+?)(?:必须为整数|必须是整数)。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} must be an integer.` : null;
    },
  },
  {
    re: /^(.+?)(?:必须为数值|必须是数字)。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} must be a number.` : null;
    },
  },
  {
    re: /^(.+?)不能为空。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `${label} cannot be empty.` : null;
    },
  },
  {
    re: /^(.+?)格式无效。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `Invalid format for ${label}.` : null;
    },
  },
  {
    re: /^(.+?)无效。$/,
    to: (m) => {
      const label = labelTerm(m[1]);
      return label ? `Invalid ${label}.` : null;
    },
  },
];

export function translateDynamicMessage(text) {
  const source = String(text);
  for (const rule of DYNAMIC_RULES) {
    const m = source.match(rule.re);
    if (m) {
      const out = typeof rule.to === "function"
        ? rule.to(m, source)
        : source.replace(rule.re, rule.to);
      if (out) return out;
    }
  }
  return null;
}

export function translateDynamicLabel(text) {
  const source = String(text || "");
  const direct = translateDynamicMessage(source);
  if (direct) return direct;
  const m = source.match(/^关闭(.+)$/);
  if (m) {
    const parts = m[1].split("、").map((s) => s.trim()).filter(Boolean);
    if (parts.length && parts.every((part) => PATCH_TERM_EN[part])) {
      return `Disable ${parts.map((part) => PATCH_TERM_EN[part]).join(" and ")}`;
    }
  }
  const clear = source.match(/^清除(.+)$/);
  if (clear) {
    const label = labelTerm(clear[1]);
    if (label) return `Clear ${label}`;
  }
  return null;
}
