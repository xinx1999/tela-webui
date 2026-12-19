import {
  alignFramesUp,
  H3_FPS,
  H3_MAX_SINGLE_PASS_FRAMES,
  recommendedLongVideoBeats,
} from "./api.js";

export const STORYBOARD_TEMPLATES = [
  {
    id: "cinematic",
    label: "电影叙事",
    workflows: ["text", "reference", "character", "storyboard"],
    recommended: { frames: 209, aspect: "16:9", audio: "generate", cfg: 1 },
    global: "电影感叙事，统一角色与色调，自然运镜，真实光影，环境声与轻柔配乐。",
    beats: [
      "建立镜头：交代环境与人物位置，镜头缓慢推进。",
      "人物动作：角色完成主要动作，表情与手部细节清晰。",
      "中近景：切到人物面部与情绪反应，浅景深。",
      "细节特写：强调关键道具或动作细节，光影层次丰富。",
      "环境反应：周围环境与光线随动作变化。",
      "收束镜头：镜头拉远或转向，留下余韵。",
    ],
  },
  {
    id: "product",
    label: "产品广告",
    workflows: ["text", "reference", "storyboard"],
    recommended: { frames: 124, aspect: "1:1", audio: "generate", cfg: 1 },
    global: "高端产品广告，干净背景，柔和棚拍光，材质细节清晰，节奏利落，轻快氛围音乐。",
    beats: [
      "产品全景：主体置于画面中心，背景简洁。",
      "环绕展示：镜头沿产品缓慢环绕，突出轮廓。",
      "材质特写：微距展示表面纹理与工艺细节。",
      "使用场景：产品与手部或环境自然互动。",
      "品牌收尾：产品定格，留出品牌信息空间。",
    ],
  },
  {
    id: "portrait",
    label: "人物情绪",
    workflows: ["text", "reference", "character", "storyboard"],
    recommended: { frames: 124, aspect: "9:16", audio: "generate", cfg: 1 },
    global: "写实人物短片，自然肤色，柔和侧光，细腻表演，安静氛围，轻微环境声。",
    beats: [
      "人物中景：角色安静站立，眼神看向镜头外。",
      "情绪变化：表情从平静转为犹豫或微笑。",
      "手部动作：手指轻触桌面、衣角或身边物件。",
      "近景反应：眼神与呼吸变化，背景轻微虚化。",
      "留白收束：人物转向光线方向，画面渐静。",
    ],
  },
  {
    id: "travel",
    label: "风景旅拍",
    workflows: ["text", "reference", "character", "storyboard"],
    recommended: { frames: 209, aspect: "16:9", audio: "generate", cfg: 1 },
    global: "电影旅拍，广阔自然景观，真实日照与空气感，稳定运镜，环境声与氛围音乐。",
    beats: [
      "大远景：展示地形、天空与光线方向。",
      "推进镜头：沿道路或水面向前移动。",
      "人物入画：旅人进入画面，尺度对比明显。",
      "细节空镜：拍摄植被、水纹或岩石纹理。",
      "日落收束：镜头转向远方，色彩渐变。",
    ],
  },
  {
    id: "dialogue",
    label: "双人对话",
    workflows: ["text", "reference", "character", "storyboard"],
    recommended: { frames: 209, aspect: "16:9", audio: "generate", cfg: 1 },
    global: "写实双人对话场景，连续空间关系，自然表演，柔和室内光，环境声与轻配乐。",
    beats: [
      "双人全景：交代两人位置与空间关系。",
      "过肩镜头：从一人肩后拍另一人，说话者 <Subject 1> (S1) 开口：<d>[Chinese] 请替换为第一句逐字台词。</d>",
      "近景切换：捕捉说话者的表情与手势，并保持同一稳定说话人 ID。",
      "倾听反应：<Subject 2> (S2) 回应：<d>[Chinese] 请替换为第二句逐字台词。</d>",
      "关系收束：两人同时入画，动作落定。",
    ],
  },
];

const CONTINUATION_BEATS = [
  "延续动作：承接上一镜的主体、服装、场景与光线，继续主要动作并补写新的动作阶段。",
  "反应镜头：切到更近的景别，交代人物反应、手部动作或关键道具细节。",
  "空间变化：保持空间关系连续，用新的机位或运动方向展示环境与动作变化。",
  "收束镜头：动作落定，镜头减速或停稳，给环境声与画面变化留出收尾时间。",
];

export function templatesForWorkflow(workflowId) {
  return STORYBOARD_TEMPLATES.filter((template) => (
    Array.isArray(template.workflows) && template.workflows.includes(workflowId)
  ));
}

export function templatePresetSummary(templateId, { includeFrames = true } = {}) {
  const preset = templateByID(templateId).recommended || {};
  const parts = [];
  if (includeFrames && preset.frames) {
    const seconds = Number(preset.frames) / H3_FPS;
    parts.push(`${seconds.toFixed(1).replace(/\.0$/, "")} 秒`);
  }
  if (preset.aspect) parts.push(preset.aspect);
  if (preset.audio === "generate") parts.push("自动音频");
  if (preset.audio === "none") parts.push("无音频");
  if (preset.cfg !== undefined) parts.push(`CFG ${preset.cfg}`);
  return parts.join(" · ");
}

export function templateParameterPatch(templateId, { includeFrames = true } = {}) {
  const preset = templateByID(templateId).recommended || {};
  return {
    ...(includeFrames && preset.frames ? { frames: String(preset.frames) } : {}),
    ...(preset.aspect ? { aspect: preset.aspect, customRes: false } : {}),
    ...(preset.audio ? { audio: preset.audio } : {}),
    ...(preset.cfg !== undefined ? { cfg: String(preset.cfg) } : {}),
    windowFrames: "",
    windowOverlap: "",
  };
}

function normalizeBasePrompt(basePrompt = "") {
  let text = String(basePrompt || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  for (const template of STORYBOARD_TEMPLATES) {
    const style = template.global.replace(/\s+/g, " ").trim();
    if (text === style) return "";
    if (text.startsWith(`${style} `)) {
      text = text.slice(style.length).trim();
      break;
    }
  }
  return text;
}

function joinPromptParts(parts) {
  const seen = new Set();
  return parts
    .map((part) => String(part || "").replace(/\s+/g, " ").trim())
    .filter((part) => {
      if (!part || seen.has(part)) return false;
      seen.add(part);
      return true;
    })
    .join(" ");
}

function templateBeatAt(template, index) {
  if (index < template.beats.length) return template.beats[index];
  return CONTINUATION_BEATS[(index - template.beats.length) % CONTINUATION_BEATS.length];
}

function insertBeforeAudioSections(prompt, addition) {
  const text = String(prompt || "").trim();
  const audioSection = text.search(/(?:^|\n)\s*overall_soundscape\s*:/i);
  if (audioSection >= 0) {
    const prefix = text.slice(0, audioSection).trimEnd();
    const suffix = text.slice(audioSection).trimStart();
    return `${prefix}\n${addition}\n\n${suffix}`;
  }
  return `${text}\n${addition}`;
}

export function storyboardSeconds(shots) {
  return storyboardFrameCount(shots) / H3_FPS;
}

export function storyboardFrameCount(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((total, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return total + Math.round(frames);
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return total + alignFramesUp(Math.round(seconds * H3_FPS));
  }, 0);
}

export function storyboardMaxShotFrames(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((largest, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return Math.max(largest, Math.round(frames));
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return Math.max(largest, alignFramesUp(Math.round(seconds * H3_FPS)));
  }, 0);
}

export function templateByID(id) {
  return STORYBOARD_TEMPLATES.find((item) => item.id === id) || STORYBOARD_TEMPLATES[0];
}

export function buildStoryboardFromTemplate({
  templateId = "cinematic",
  totalSeconds = 30,
  basePrompt = "",
  shotCount = 0,
} = {}) {
  const template = templateByID(templateId);
  const count = Math.max(
    1,
    Math.min(12, Number(shotCount) || Math.max(2, Math.ceil(Number(totalSeconds || 30) / 8)))
  );
  const seconds = Math.max(1, Number(totalSeconds || 30) / count);
  const base = normalizeBasePrompt(basePrompt).replace(/\s*\|\|\s*/g, "；");
  const shots = Array.from({ length: count }, (_, index) => {
    const beat = templateBeatAt(template, index);
    return {
      prompt: joinPromptParts([template.global, base, beat]),
      seconds: Number(seconds.toFixed(2)),
      chain: index > 0,
    };
  });
  return {
    prompt: template.global,
    shots,
    template,
  };
}

export function splitStoryboardFromPrompt(prompt, totalSeconds) {
  const beats = String(prompt || "")
    .split("||")
    .map((part) => part.trim())
    .filter(Boolean);
  const total = Math.max(1, Number(totalSeconds) || 30);
  const count = Math.max(1, Math.min(12, Math.ceil(total / 8)));
  const seconds = Number((total / count).toFixed(2));
  const context = String(beats[0] || "").replace(/\s+/g, " ").slice(0, 180);
  return Array.from({ length: count }, (_, index) => {
    let shotPrompt = beats[index];
    if (!shotPrompt) {
      const reference = context ? `参考前一段：${context}。` : "";
      shotPrompt = `镜头 ${index + 1}：承接上一镜的主体、服装、场景与光线。${reference}补写本镜新的动作阶段、景别、镜头运动与同步环境声。`;
    }
    return {
      prompt: shotPrompt,
      seconds,
      chain: index > 0,
    };
  });
}

export function promptFromTemplate(templateId, basePrompt = "", options = {}) {
  const template = templateByID(templateId);
  const base = normalizeBasePrompt(basePrompt);
  const baseSegments = base.split("||").map((part) => part.trim()).filter(Boolean);
  const frames = Number(options.frames)
    || Math.round((Number(options.seconds) || 0) * H3_FPS);
  const beatCount = frames > H3_MAX_SINGLE_PASS_FRAMES
    ? recommendedLongVideoBeats(frames)
    : 1;

  if (beatCount <= 1) {
    if (!base) return joinPromptParts([template.global, ...template.beats]);
    if (baseSegments.length > 1) {
      return baseSegments
        .map((part, index) => joinPromptParts([index === 0 ? template.global : "", part]))
        .join(" || ");
    }
    return joinPromptParts([template.global, base]);
  }

  const compactBase = baseSegments.join("；");
  return Array.from({ length: beatCount }, (_, index) => {
    const hasSegment = baseSegments.length > 1 && Boolean(baseSegments[index]);
    const direction = hasSegment ? baseSegments[index] : compactBase;
    const beat = hasSegment ? "" : templateBeatAt(template, index);
    return joinPromptParts([template.global, direction, beat]);
  }).join(" || ");
}

export function buildRefmodPromptTemplate({
  hasPicture = false,
  hasVideo = false,
  audioMode = "generate",
} = {}) {
  const identitySource = hasPicture
    ? "<Picture 1>"
    : hasVideo
      ? "<Video 1>"
      : "the selected character RefMod";
  const subjectDefinition = hasPicture
    ? `<Subject 1>: The person from <Picture 1>, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hair, build and signature outfit. Describe gender, approximate age and one or two unmistakable details.`
    : hasVideo
      ? `<Subject 1>: The person from <Video 1>, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hair, build and signature outfit. Describe gender, approximate age and one or two unmistakable details.`
    : `<Subject 1>: The person defined by the selected character RefMod. Describe gender, approximate age, face shape, hair, skin tone, build, signature outfit and one or two unmistakable details.`;
  const taskPrefix = hasVideo
    ? (audioMode === "forced"
      ? "[video editing + reference generation + audio reuse]"
      : "[video editing + reference generation]")
    : "[reference generation]";
  const videoRetention = hasVideo
    ? `\n<Video 1> (throughout [Shot 1]): body motion, posture, head turns, facial timing, camera framing and lighting attribute_transfer from <Video 1>.`
    : "";
  const audioRetention = hasVideo && audioMode === "forced"
    ? `\n<Audio 1> (throughout [Shot 1]): original voice and ambient audio fully_copy from <Audio 1>.`
    : "";
  const videoDirection = hasVideo
    ? " Match the body choreography, framing and camera movement of <Video 1>."
    : "";
  const lipSyncDirection = hasVideo && audioMode === "forced"
    ? " <Subject 1> lip-syncs the original performance from <Audio 1>; do not add (S1) or <d> tags."
    : "";
  const transferDirection = hasVideo
    ? "attribute_transfer: body motion, posture, head movement and camera timing follow <Video 1>; do not invent large pose or framing changes outside the requested edit."
    : "attribute_transfer: allow pose, expression, hand gestures, camera angle, background, weather and lighting to change naturally for this shot.";
  const backgroundDirection = hasVideo
    ? "Preserve the background layout and camera framing from <Video 1> unless the direction below explicitly changes them."
    : hasPicture
      ? "Do not copy the background from <Picture 1> unless it is explicitly described below."
      : "Do not preserve an unrelated background baked into the selected character RefMod.";

  return `subject_definitions:
${subjectDefinition}

summary:
${taskPrefix} One continuous cinematic shot of <Subject 1> performing a clear action in a specific location, with camera angle, lens, movement, time of day and lighting.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face geometry, hairstyle, eye color, skin tone, body proportions and signature outfit details fully_preserved from ${identitySource}.${videoRetention}${audioRetention}
${transferDirection}
${backgroundDirection}

detailed_description:
[Shot 1] Describe the action from start to finish, subject position, clothing behaviour, secondary characters, foreground/background, camera movement and the final frame.${videoDirection}${lipSyncDirection} Keep one coherent performance and avoid cutting away.

overall_soundscape:
${hasVideo && audioMode === "forced"
    ? "Match <Audio 1> verbatim: original voice, room tone and synchronized sound effects."
    : "Describe diegetic sound only: footsteps, fabric, breathing, room tone, wind, water, traffic, props and off-screen ambience that match the visible action."}

non_diegetic_music:
N/A`;
}

export const REFMOD_PROMPT_TEMPLATE = buildRefmodPromptTemplate();

export function refmodPromptFromTemplate(basePrompt = "", options = {}) {
  const base = String(basePrompt || "").trim();
  const template = buildRefmodPromptTemplate(options);
  if (!base) return template;
  return insertBeforeAudioSections(
    template,
    `Story direction to incorporate within the same continuous shot:\n${base}`
  );
}

export const SPEECH_PROMPT_EXAMPLE =
  "<Subject 1> (S1), speaking in a quiet natural voice, says: <d>[English] Replace this with the exact spoken line.</d>";

export function hasDialogueSyntax(prompt = "") {
  return /<d>\s*\[[^\]]+\][\s\S]*?<\/d>/i.test(String(prompt || ""));
}

export function speechPromptFromTemplate(basePrompt = "") {
  const base = String(basePrompt || "").trim();
  if (!base) return SPEECH_PROMPT_EXAMPLE;
  if (hasDialogueSyntax(base)) return base;
  const shotNumbers = [...base.matchAll(/\[Shot\s+(\d+)\]/gi)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value));
  const shotNumber = shotNumbers.length ? Math.max(...shotNumbers) : 1;
  return insertBeforeAudioSections(base, `[Shot ${shotNumber}] ${SPEECH_PROMPT_EXAMPLE}`);
}
