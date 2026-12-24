import { H3_FPS } from "../shared/api.js";

export const BASE_TOKEN = "{{BASE}}";

export function joinPromptParts(parts) {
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

export function frameSecondsLabel(frames) {
  return (Math.max(0, Number(frames) || 0) / H3_FPS).toFixed(2);
}

export function frameAlignmentInstruction({ hasFirstFrame, hasLastFrame, frames, language = "en" }) {
  const seconds = frameSecondsLabel(frames);
  if (language === "zh") {
    if (hasFirstFrame && hasLastFrame) {
      return `关键帧对齐：第 0.00 秒必须精确使用提供的首帧，并在 ${seconds} 秒精确结束于提供的尾帧。`;
    }
    if (hasFirstFrame) {
      return "关键帧对齐：提供的首帧就是第 0.00 秒的精确第一帧。";
    }
    if (hasLastFrame) {
      return `关键帧对齐：提供的尾帧就是第 ${seconds} 秒的精确最后一帧。`;
    }
    return "关键帧对齐：使用提供的首帧作为起点、尾帧作为终点。";
  }
  if (hasFirstFrame && hasLastFrame) {
    return `Keyframe alignment: start exactly on the provided opening frame at 0.00 seconds and finish exactly on the provided closing frame at ${seconds} seconds.`;
  }
  if (hasFirstFrame) {
    return "Keyframe alignment: the provided opening frame is the exact first frame at 0.00 seconds.";
  }
  if (hasLastFrame) {
    return `Keyframe alignment: the provided closing frame is the exact final frame at ${seconds} seconds.`;
  }
  return "Keyframe alignment: use the provided opening keyframe at the start and the provided closing keyframe at the end.";
}

export function containsFullReferencePrompt(text) {
  return /subject_definitions\s*:/i.test(text) && /detailed_description\s*:/i.test(text);
}

export function sentence(text, language = "en") {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.includes(BASE_TOKEN)) return value;
  if (/[。！？.!?]$/.test(value)) return value;
  return language === "zh" ? `${value}。` : `${value}.`;
}

export function clause(text) {
  return String(text || "").trim().replace(/[。！？.!?；;，,]+$/, "");
}

export function buildTextPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "An adult person with a distinctive appearance and clothing performs a clear main action, moving from a clear starting state to a clear ending state with readable facial expression and hand detail";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content)}
The shot is one continuous take in 【地点与时间】. Begin with 【主体起始姿态与画面构图】, then show a causal action chain: 【动作 1】 → 【动作 2】 → 【接触/反应/落定状态】. Camera: 【景别与机位】, 【固定/推近/拉远/跟随/环绕】 at 【速度与幅度】. Lighting: 【光源方向、色温、明暗反差】. Keep 【服装、道具、空间关系】 consistent, with honest skin, fabric and surface texture.

overall_soundscape: 【环境底噪】 + 【与动作同步的脚步、衣物、道具、呼吸或交通声】

non_diegetic_music: N/A`;
}

export function buildTextDialoguePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "A main character speaks to the camera with a clear emotion and intention, breathing naturally, blinking and using small hand gestures";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content)}
Use a smartphone or 35mm camera at eye level for a 【近景/半身】 composition, with 【固定/轻微手持】, flat or practical 【光线】, and deep enough focus to keep the room readable. The main character (S1), speaking in a 【语气、语速、音量】 voice close to the microphone, says: <d>[English] 【逐字台词，控制在每秒 2–3 个词】</d>. After speaking, hold a short natural pause and blink once.

overall_soundscape: 【室内底噪】, soft breathing, subtle clothing movement, close microphone proximity.

non_diegetic_music: N/A`;
}

export function buildTextProductPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "A featured product sits on a clean tabletop setting while the camera reveals its key material and functional details";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content)}
This is a clean product commercial shot in one continuous take. The product starts at 【起始构图】, then the camera performs a 【缓慢推近/横移/俯拍/环绕】 to reveal 【材质、结构、按键、纹理或使用方式】. Use a 【35mm/50mm/90mm macro】 lens, controlled 【柔光/硬光/窗光】 from 【方向】, crisp reflections, honest material texture, and a restrained 【配色】 background. Keep the product shape, logo placement and proportions consistent; no on-screen text.

overall_soundscape: 【产品放置声、开合声、液体声、布料声】 with a quiet studio room tone.

non_diegetic_music: 【可选：低音量、节奏克制的氛围音乐；不需要写 N/A】`;
}

export function buildFramesPrompt({ base = "", beat = "", frames, hasFirstFrame, hasLastFrame } = {}) {
  const content = joinPromptParts([base, beat]);
  const instruction = frameAlignmentInstruction({ hasFirstFrame, hasLastFrame, frames });
  let body;
  if (hasLastFrame && !hasFirstFrame) {
    body = `integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state: ${sentence(content || "【主体、场景与起始动作】")} The subject then follows a clear path toward the provided closing frame, with the composition, pose and light gradually resolving into that final state. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut, no visual jump or ghosting.`;
  } else if (hasFirstFrame && !hasLastFrame) {
    body = `integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content || "【首帧中的主体、构图与起始动作】")} Then the subject moves through 【动作/位移/表情变化】 while keeping the opening frame's 【外观、服装、空间关系与光线】. Camera: 【固定/轻微推进/跟随】. One continuous take.`;
  } else {
    body = `integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content || "【首帧状态与起始动作】")} The subject moves through 【动作/位移/形变】, with 【中间过程与环境变化】, then the motion resolves precisely into the provided closing frame's 【姿态、构图与光线】. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut, no ghosting.`;
  }
  return `${instruction}

${body}

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`;
}

export function buildFirstFramePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "The main subject performs a clear main action with natural body movement";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: false, frames })}

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content)}
Keep the same face, hair, wardrobe, props, spatial layout and light direction as the opening frame. Show a continuous causal motion with natural cloth, hair and weight follow-through. Camera: 【固定/轻微推进/跟随】 at 【高度与距离】. No cut, no jump, no new subject.

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`;
}

export function buildLastFramePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "The main subject performs a clear main action and arrives precisely at the closing frame";
  return `${frameAlignmentInstruction({ hasFirstFrame: false, hasLastFrame: true, frames })}

integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state and move continuously toward the provided closing frame. ${sentence(content)}
The final posture, framing, object placement and light must resolve exactly into the closing frame. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut or ghosting.

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`;
}

export function buildTransitionPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "The main subject moves from the opening state through intermediate action and environmental change to the closing frame";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: true, frames })}

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content)}
Describe one continuous motion path from the opening pose to the closing pose. Keep face, wardrobe, props and scene identity coherent; let cloth, hair, rain, smoke or light change naturally as the subject moves. The last frame must match the closing frame exactly. Camera: 【固定/推进/拉远/跟随】, no cut.

overall_soundscape: 【连贯的环境底噪与动作音效】

non_diegetic_music: N/A`;
}

export function buildLoopPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Subtle repeating motion such as rain, flame, breathing, fabric movement or ambient motion";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: true, frames })}

integrated_multimodal_description: [Shot 1] A seamless visual loop using the same image as the opening and closing frame. ${sentence(content)}
Use a locked camera and a repeating ambient motion. Keep the composition, exposure and light source fixed; the final frame must return cleanly to the opening state. Avoid cuts, camera moves that reset abruptly, or new objects entering frame.

overall_soundscape: 【可无缝循环的环境底噪与轻微动作声】

non_diegetic_music: N/A`;
}

export function characterIdentitySource(hasPicture = false, hasRefmod = false, language = "en") {
  if (language === "zh") {
    if (hasPicture && hasRefmod) return "<Picture 1> 与所选角色 RefMod";
    if (hasPicture) return "<Picture 1>";
    if (hasRefmod) return "所选角色 RefMod";
    return "当前选择的角色身份素材";
  }
  if (hasPicture && hasRefmod) return "<Picture 1> and the selected character RefMod";
  if (hasPicture) return "<Picture 1>";
  if (hasRefmod) return "the selected character RefMod";
  return "the selected character identity source";
}

export function normalizeCharacterDirection(text, hasPicture = false, hasRefmod = false, language = "en") {
  const chinese = language === "zh";
  const picture = "<Picture 1>";
  const refmod = chinese ? "所选角色 RefMod" : "the selected character RefMod";
  const fallback = chinese ? "当前角色身份素材" : "the selected character identity source";
  let value = String(text || "");
  const mixed = /<Picture\s*1>\s*(?:或|or|与|and)\s*(?:the selected character RefMod|所选角色\s*RefMod)/gi;
  const replacement = hasPicture && hasRefmod
    ? (chinese ? "<Picture 1> 与所选角色 RefMod" : "<Picture 1> and the selected character RefMod")
    : hasPicture
      ? picture
      : hasRefmod
        ? refmod
        : fallback;
  value = value.replace(mixed, replacement);
  if (!hasPicture) value = value.replace(/<Picture\s*1>/gi, hasRefmod ? refmod : fallback);
  if (!hasRefmod) {
    value = value.replace(
      /(?:the selected character RefMod|所选角色\s*RefMod)/gi,
      hasPicture ? picture : fallback
    );
  }
  return value;
}

export function refmodAppearance(description = "") {
  return String(description || "").trim().replace(/\s+/g, " ").replace(/[。.;；,，\s]+$/u, "");
}

export function buildCharacterSwapPrompt({
  base = "",
  beat = "",
  hasPicture = false,
  hasRefmod = false,
  refmodDescription = "",
  audioMode = "forced",
} = {}) {
  const content = joinPromptParts([
    normalizeCharacterDirection(base, hasPicture, hasRefmod, "en"),
    beat,
  ]);
  const extraDirection = content ? ` ${sentence(content)}` : "";
  const reference = characterIdentitySource(hasPicture, hasRefmod, "en");
  const appearance = hasRefmod ? refmodAppearance(refmodDescription) : "";
  const referenceSentence = `${reference.charAt(0).toUpperCase()}${reference.slice(1)}`;
  const subjectDefinition = appearance
    ? `<Subject 1>: the person supplied by ${reference}: ${appearance}. ${referenceSentence} is the only identity reference for <Subject 1>; do not invent appearance details beyond it. The final video shows <Subject 1> in place of the performer in <Video 1>.`
    : `<Subject 1>: the person supplied by ${reference}. This is the only identity reference for <Subject 1>; do not describe or invent any appearance detail in words. The final video shows <Subject 1> in place of the performer in <Video 1>.`;
  const appearanceNote = appearance ? ` (${appearance})` : "";
  const reuseAudio = audioMode === "forced";
  const silent = audioMode === "none";
  const audioRetention = reuseAudio
    ? "\n<Audio 1> (throughout [Shot 1]): original voice, room tone and synchronized action sounds fully_preserved from <Audio 1>."
    : "";
  const soundscape = reuseAudio
    ? "Match <Audio 1>: original voice, room tone and synchronized action sounds."
    : silent
      ? "N/A"
      : "New diegetic sound only: footsteps, fabric, breathing, room tone and props synchronized with the visible action.";
  const audioDirection = reuseAudio
    ? " Lips stay synchronized with <Audio 1>; do not use speaker or dialogue markup when reusing the original audio."
    : silent
      ? ""
      : " Do not copy the source performer's voice.";
  return `subject_definitions:
<Video 1> is the source performance video for this editing task.
${subjectDefinition}

summary:
[video editing + reference generation${reuseAudio ? " + audio reuse" : ""}] Completely replace the performer in <Video 1> with <Subject 1>. Every visible trait of <Subject 1> comes from ${reference} only. Keep only the body motion, gestures, camera path, scene, background and lighting${reuseAudio ? ", plus the original audio" : ""} from <Video 1>; the source performer's identity and clothing are removed entirely.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity and all visible traits fully_preserved from ${reference}.
<Video 1> (throughout [Shot 1]): body motion, posture, head turns, gestures, framing, camera movement, scene layout, background, shadows, depth and lighting attribute_transfer from <Video 1>.${audioRetention}

detailed_description:
[Shot 1]${extraDirection} Live-action video in the same shot, framing, room, background and lighting as <Video 1>. <Subject 1> is the performer and matches ${reference}${appearanceNote} exactly, with the face clearly readable. The source performer's identity and clothing are completely gone and must not reappear. <Subject 1> performs the same body motion as <Video 1> while hair and fabric react naturally. Walls, floor, furniture, shadows, depth of field and light direction stay exactly as in <Video 1>; do not change location.${audioDirection}

overall_soundscape: ${soundscape}

non_diegetic_music: N/A`;
}

export function buildCharacterSpeechPrompt({
  base = "",
  beat = "",
  hasPicture = false,
  hasRefmod = false,
  refmodDescription = "",
} = {}) {
  const content = joinPromptParts([
    normalizeCharacterDirection(base, hasPicture, hasRefmod, "en"),
    beat,
  ]);
  const extraDirection = content ? `${sentence(content)} ` : "";
  const identitySource = characterIdentitySource(hasPicture, hasRefmod, "en");
  const appearance = hasRefmod ? refmodAppearance(refmodDescription) : "";
  const appearanceNote = appearance ? ` (${appearance})` : "";
  const bodyAndOutfit = "body build, gender presentation, shoulder width, chest, waist, hips, limb proportions, complete outfit with every visible layer (top, jacket or outerwear, bottom, shoes, belt if present, accessories)";
  const targetDefinition = hasPicture
    ? `<Picture 1> is the target character: the person whose face, eyes, eyebrows, nose, lips, skin tone, hairstyle, ${bodyAndOutfit} are visible in <Picture 1>.`
    : `<Subject 1> is the target character defined by ${identitySource}${appearanceNote}: the person whose face, eyes, eyebrows, nose, lips, skin tone, hairstyle, ${bodyAndOutfit} are visible in that reference.`;
  return `subject_definitions:
<Video 1> is the source performance video for the editing task.
${targetDefinition}
<Subject 1> is the person from ${identitySource}${appearanceNote}. The final video shows <Subject 1> in place of the performer from <Video 1>.

summary:
[video editing + reference generation] The final video completely replaces the source performer with <Subject 1>: the target person's face, hair, body and complete outfit replace the source performer's face, hair, body and clothing. <Subject 1> follows the body motion, framing and camera rhythm of <Video 1> while speaking a new synchronized line in the same scene.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, facial identity, skin texture, hairstyle, body build, gender presentation, shoulder width, chest, waist, hips, limb proportions, complete outfit and accessories fully_preserved from ${identitySource}. The visible body is the target person's body.
<Video 1> (throughout [Shot 1]): posture, head movement, hand gestures, camera framing, camera movement, scene layout, background and lighting attribute_transfer from <Video 1>.
The new spoken voice is newly generated for this shot and must remain stable throughout the shot.

detailed_description:
[Shot 1] ${extraDirection}A live-action shot with the same framing and camera movement as <Video 1>. <Subject 1> has the same face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body build, gender presentation, shoulder width, chest, waist, hips, limb proportions, complete outfit (top, jacket or outerwear, bottom, shoes, belt if present, accessories) as ${identitySource}${appearanceNote}; the face is clearly readable whenever it is visible. The target person's body and complete outfit replace the source performer's body and clothing completely; only the body motion, pose, gestures and camera path come from <Video 1>. <Subject 1> (S1), speaking in a 【语气、语速、年龄感】 voice close to the microphone, says: <d>[English] 【逐字台词，按每秒 2–3 个词控制】</d>. Lip movement, breathing and small facial reactions follow the new line. The scene, background, shadows and lighting match <Video 1>.

overall_soundscape: 【场景底噪】 plus natural breathing, cloth movement and synchronized action sounds.

non_diegetic_music: N/A`;
}

export function buildCharacterStillPrompt({
  base = "",
  beat = "",
  hasPicture = false,
  hasRefmod = false,
} = {}) {
  const content = joinPromptParts([
    normalizeCharacterDirection(base, hasPicture, hasRefmod, "en"),
    beat,
  ])
    || "The subject performs 【主要动作】 with clear camera direction and environment sound.";
  const identitySource = characterIdentitySource(hasPicture, hasRefmod, "en");
  return `subject_definitions:
<Subject 1>: The person defined by ${identitySource}, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body proportions and signature outfit.

summary:
[reference generation] One continuous cinematic shot of <Subject 1> performing a clear action in 【地点】, with a defined lens, camera move and light source.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face geometry, hairstyle, skin tone, body proportions and signature clothing fully_preserved from ${identitySource}.
Pose, expression, hand gestures, camera angle, background, weather and lighting may change naturally for this shot.

detailed_description:
[Shot 1] ${sentence(content)}
Describe the starting pose, causal action chain, camera movement, environment, light direction and final frame. Do not copy the character-reference background unless explicitly requested. Keep one coherent performance and keep the identity from ${identitySource} consistent.

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`;
}

export function buildTwoSpeakerPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "Two people have a short natural exchange in the same room.";
  return `subject_definitions:
<Subject 1>: The first person from <Picture 1>, with the face, hairstyle and wardrobe defined by <Picture 1> and the voice referenced from <Audio 1>.
<Subject 2>: The second person from <Picture 2>, with the face, hairstyle and wardrobe defined by <Picture 2> and the voice referenced from <Audio 2>.

summary:
[reference generation + audio reference] A single continuous two-person dialogue inside 【地点】.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 1>; voice timbre weak_reference from <Audio 1>.
<Subject 2> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 2>; voice timbre weak_reference from <Audio 2>.
Keep eyelines, screen direction and distance between the two people consistent.

detailed_description:
[Shot 1] ${sentence(content)}
<Subject 1> (S1), speaking in a 【语气】 voice, says: <d>[English] 【第一句台词】</d>. <Subject 2> (S2) reacts, then replies in a 【语气】 voice: <d>[English] 【第二句台词】</d>. Keep the exchange within the shot duration and preserve natural pauses, breathing and hand gestures.

overall_soundscape: 【室内底噪、衣物摩擦、杯子/桌面等轻微道具声】

non_diegetic_music: N/A`;
}

export function buildReferenceImagePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Place the subject in a new scene and perform 【主要动作】.";
  return `subject_definitions:
<Subject 1>: 【主体 / 场景 / 风格】 shown in <Picture 1>, keeping 【需要保留的外观、材质、配色或风格特征】.

summary:
[reference generation] A ${frameSecondsLabel(frames)}-second cinematic shot of <Subject 1> in 【新场景】, using <Picture 1> only for 【角色外观 / 场景 / 风格 / 构图】.

retention_analysis:
<Subject 1> (throughout [Shot 1]): partially_preserved from <Picture 1>; keep 【需要保留的特征】, while expression, pose, background and lighting may change naturally.

detailed_description:
[Shot 1] ${sentence(content)}
Define subject position, action chain, camera movement, environment, light source and final frame. Do not copy the source background unless it is explicitly described.

overall_soundscape: 【与画面同步的环境声与动作音效】

non_diegetic_music: N/A`;
}

export function buildReferenceMotionPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Transfer the choreography, camera rhythm and pacing from the video to the new subject.";
  return `subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the exact face, hairstyle, skin tone, outfit silhouette, colors and body proportions.
<Video 1>: Motion, choreography, framing and camera rhythm reference only.
<Scene 1>: 【新的场景、空间与光线】.

summary:
[reference generation] A ${frameSecondsLabel(frames)}-second shot of <Subject 1> performing in <Scene 1>, transferring motion and camera rhythm from <Video 1>.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, hairstyle, outfit design and body proportions fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): choreography timing, weight shifts, hand accents, travel direction, framing and camera rhythm attribute_transfer from <Video 1>.
The new scene <Scene 1> is generated from the written description.

detailed_description:
[Shot 1] ${sentence(content)}
Start from the same body orientation as <Video 1>, then follow its main motion beats without copying the original background. Keep the full body readable and let cloth, hair and props react naturally. Camera follows the reference rhythm but remains physically plausible in <Scene 1>.

overall_soundscape: 【新场景的环境底噪与动作声】

non_diegetic_music: N/A`;
}

export function buildReferenceVoicePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "The subject speaks directly to the camera with the voice reference's timbre and rhythm.";
  return `subject_definitions:
<Subject 1>: The person from <Picture 1>, keeping the exact face, hairstyle, skin tone, wardrobe and body proportions.
<Audio 1>: Voice timbre, rhythm and delivery reference only.

summary:
[reference generation + audio reference] A ${frameSecondsLabel(frames)}-second single-shot performance of <Subject 1> speaking in 【地点】, using <Audio 1> only as the voice reference.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions fully_preserved from <Picture 1>.
<Audio 1> (throughout [Shot 1]): vocal timbre, rhythm and speaking energy weak_reference from <Audio 1>; do not copy background noise.

detailed_description:
[Shot 1] ${sentence(content)}
<Subject 1> (S1), speaking in a voice matching <Audio 1>, says: <d>[English] 【逐字台词】</d>. Use a 【近景/半身】 framing, natural blinking and small hand gestures. Lip movement, breathing and pauses must match the spoken line.

overall_soundscape: 【场景底噪与轻微动作声】

non_diegetic_music: N/A`;
}

export function buildReferenceFusionPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Combine the subject, motion, camera and sound references into one new shot.";
  return `subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the exact face, hairstyle, outfit design, colors and body proportions.
<Video 1>: Motion, choreography, framing and camera rhythm reference only.
<Audio 1>: Rhythm, energy or voice reference only.
<Scene 1>: 【新场景与光线】.

summary:
[reference generation + audio reference] A ${frameSecondsLabel(frames)}-second continuous shot of <Subject 1> in <Scene 1>, using <Picture 1> for identity, <Video 1> for motion and camera rhythm, and <Audio 1> for energy or voice reference.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face, hairstyle, outfit and body proportions fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): choreography, camera direction, timing and movement amplitude attribute_transfer from <Video 1>.
<Audio 1> (throughout [Shot 1]): rhythm, energy or vocal timbre weak_reference from <Audio 1>.

detailed_description:
[Shot 1] ${sentence(content)}
Follow the main motion and camera beats from <Video 1>, but place the action in the newly described scene. Keep the subject identity and outfit clear throughout. No cuts or reference overlays.

overall_soundscape: 【新场景底噪与动作声，并与 <Audio 1> 的能量或节奏一致】

non_diegetic_music: N/A`;
}

export function buildExtendPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "The subject continues from the previous clip's final action: the next action, expression change and interaction";
  return `integrated_multimodal_description: [Shot 1] Continue from the final frame of the previous clip, keeping the existing subject appearance, clothing, setting, lighting and composition. ${sentence(content)} Keep motion continuous; do not reset spatial relationships or the visual style. End in a stable settling state for this segment.

overall_soundscape: Continue the previous ambience and add new synchronized action sounds.

non_diegetic_music: N/A`;
}

export function buildExtendDialoguePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "The main character continues speaking from the previous clip's final frame, keeping action, eyeline and breathing continuous";
  return `integrated_multimodal_description: [Shot 1] Continue directly from the final frame of the source clip. ${sentence(content)}
Keep the subject's face, wardrobe, scene layout, camera angle and light direction unchanged. The main character (S1), speaking in a 【语气与语速】 voice, says: <d>[English] 【逐字台词】</d>. Match lip movement, breathing and hand gestures to the new line, then settle into a stable final pose.

overall_soundscape: Continue the existing room tone without a reset, plus close breathing, cloth movement and synchronized action sounds.

non_diegetic_music: N/A`;
}

export function buildExtendAmbientPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "Rain, wind, smoke, lights, traffic or a crowd continues to change subtly";
  return `integrated_multimodal_description: [Shot 1] Continue seamlessly from the source clip's final frame. ${sentence(content)}
Keep the camera framing, light direction and scene geometry unchanged. Do not introduce a new subject or cut to another location. Let the existing environment move continuously and finish on a stable frame suitable for another continuation.

overall_soundscape: Continue the existing ambience without a reset and add only sounds caused by the visible environmental change.

non_diegetic_music: N/A`;
}

export function buildDubPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "An adult speaker (S1) with a clear voice, tone and speaking pace says: <d>[English] Replace this with the exact spoken line</d>, then closes their mouth";
  return `integrated_multimodal_description: [Shot 1] Keep the original video picture unchanged and regenerate only the audio. ${sentence(content)} Action sounds and ambience stay synchronized with the picture.

overall_soundscape: Indoor room tone, footsteps, fabric movement and breathing.

non_diegetic_music: N/A`;
}

export function buildEditPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "the intended new appearance, material, color, action and lighting";
  return `integrated_multimodal_description: [Shot 1] Keep the protected areas, subject, background and composition in the canvas unchanged. Only change the selected object inside the mask from its current state to the intended final state: ${sentence(content)} Blend the edited area naturally into the surrounding scene with clean edges. Do not change the camera, depth of field or overall lighting, and avoid seams, ghosting, flicker or extra objects.

overall_soundscape: Preserve the original ambience, or describe new sounds caused by the edited action.

non_diegetic_music: N/A`;
}

export function buildImagePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体：年龄、性别、外观、服装与姿态】";
  const lead = clause(content);
  const capitalized = `${lead.charAt(0).toUpperCase()}${lead.slice(1)}`;
  return `${capitalized}. 【景别与构图】, inside 【场景与环境】, lit by 【光源方向、色温与明暗反差】. Use a 【28mm/35mm/50mm/90mm】 lens at 【机位与距离】, with 【景深】, honest skin and material texture, natural color and restrained grain. The subject is complete and cleanly framed; no text, watermark, extra limbs or distortion.`;
}

export function buildImageOutfitPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Editorial full-body photograph of the person from <Picture 1> wearing the complete outfit from <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone, hairstyle and natural body proportions from <Picture 1>. Transfer the exact top, bottom, shoes, color palette, fabric texture, layering and visible accessories from <Picture 2>. Photograph the subject in a relaxed standing pose against 【场景与背景】, lit by 【光线方向与色调】 from a 【35mm/50mm/90mm】 lens at 【机位】. Full body visible head to toe, honest fabric weave and skin texture, no watermark or extra people.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

export function buildImageFacePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Candid 【近景/半身】 photograph of the person from <Picture 1>, naturally integrated into the environment, camera angle, pose direction and practical lighting of <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone and hairstyle of <Picture 1>; let <Picture 2> define the location, atmosphere, color palette, framing and mood. Use a 【28mm/35mm/50mm】 lens, flat or overcast practical light, natural skin pores, realistic fabric texture and restrained grain. No typography, watermark, extra people or duplicated facial features.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

export function buildImageFaceSwapPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Photorealistic face swap portrait. Use <Picture 2> as the unchanging base photograph: preserve its exact body, pose, hand positions, hairstyle, outfit, background, camera angle, framing, lighting direction, color grading and depth of field. Replace only the face with the identity of the person from <Picture 1>: keep the exact facial structure, eyes, eyebrows, nose, lips, jawline, skin tone, age appearance and natural expression from <Picture 1>, adapted to the head angle and light of <Picture 2>. Match skin texture, pores, shadows and grain to the target photo; seamless jawline and hairline with no seams, no double face, no duplicated features, and no change to the body or background. Use a 50mm or 85mm lens under soft natural light or available light. No text, watermark or extra people.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

export function buildImageEditPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "Change 【需要修改的对象】 into 【目标外观、材质或颜色】";
  return `Use <Picture 1> as the source photograph. ${sentence(content)}
Keep the person's exact face, hair, body pose, camera angle, framing, background layout and light direction unchanged. Describe only the final visible result of the edit, not the removed or old object. Match the replacement's perspective, scale, shadows and reflections to the original scene. Natural edges, realistic material texture, no seams, no duplicated objects, no text or watermark.`;
}

export function buildImageProductPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Studio product photograph of the product from <Picture 1> placed in the scene or on the surface from <Picture 2>. Keep the product's exact shape, proportions, logo placement, material, color and label typography from <Picture 1>. Let <Picture 2> provide the surface, background palette and lighting direction. Use a 【50mm/90mm macro】 lens at 【机位】, controlled 【key light and fill】, crisp reflections and honest material texture. Product complete and centered, no extra objects, watermark or distorted text.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

export function buildTextPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "一位【年龄/性别】，【角色外观与服装】，正在完成【主要动作】，从【起始状态】到【结束状态】，表情与手部细节清晰";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content, "zh")}
这是一个连续长镜头，发生在【地点与时间】。以【主体起始姿态与画面构图】开始，随后呈现清晰的因果动作链：【动作 1】→【动作 2】→【接触/反应/落定状态】。镜头：【景别与机位】，【固定/推近/拉远/跟随/环绕】，速度与幅度保持【速度与幅度】。光线：【光源方向、色温与明暗反差】。保持【服装、道具、空间关系】连贯，皮肤、织物与表面质感真实。

overall_soundscape: 【环境底噪】，以及【与动作同步的脚步、衣物、道具、呼吸或交通声】

non_diegetic_music: N/A`;
}

export function buildTextDialoguePromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【角色】面对镜头说出【情绪与目的】，同时保持自然呼吸、眨眼和轻微手势";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content, "zh")}
使用手机或 35mm 镜头、平视机位拍摄【近景/半身】构图，【固定/轻微手持】，采用平实或实际的【光线】，景深足以保留环境可读性。主要人物（S1）以【语气、语速、音量】靠近麦克风说：<d>[Chinese]【逐字台词，控制在每秒 2–3 个词】</d>。说完后自然停顿片刻并眨眼一次。

overall_soundscape: 【室内底噪】，轻柔呼吸、细微衣物摩擦，近场麦克风质感。

non_diegetic_music: N/A`;
}

export function buildTextProductPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【产品名称与外观】放在【台面/场景】中，镜头展示【关键材质与功能细节】";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content, "zh")}
这是一条干净的产品广告单镜长镜头。产品从【起始构图】开始，镜头以【缓慢推近/横移/俯拍/环绕】展示【材质、结构、按键、纹理或使用方式】。使用【35mm/50mm/90mm macro】镜头，来自【方向】的【柔光/硬光/窗光】，反射清晰，材质真实，背景使用克制的【配色】，产品形状、logo 位置与比例保持一致，画面无文字。

overall_soundscape: 轻微的【产品放置声、开合声、液体声、布料声】，以及安静的棚拍室内底噪。

non_diegetic_music: 【可选：低音量、节奏克制的氛围音乐；不需要写 N/A】`;
}

export function buildFramesPromptZh({ base = "", beat = "", frames, hasFirstFrame, hasLastFrame } = {}) {
  const content = joinPromptParts([base, beat]);
  const instruction = frameAlignmentInstruction({
    hasFirstFrame,
    hasLastFrame,
    frames,
    language: "zh",
  });
  let body;
  if (hasLastFrame && !hasFirstFrame) {
    body = `integrated_multimodal_description: [Shot 1] 从一个合理的前序状态开始：${sentence(content || "【主体、场景与起始动作】", "zh")}主体随后沿清晰路径运动，构图、姿态与光线逐渐收束到提供的尾帧状态。镜头：【固定/轻微推进/拉远】。单镜连续拍摄，不剪切，不跳帧，不重影。`;
  } else if (hasFirstFrame && !hasLastFrame) {
    body = `integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${sentence(content || "【首帧中的主体、构图与起始动作】", "zh")}随后主体完成【动作/位移/表情变化】，并保持首帧的【外观、服装、空间关系与光线】。镜头：【固定/轻微推进/跟随】。单镜连续拍摄。`;
  } else {
    body = `integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${sentence(content || "【首帧状态与起始动作】", "zh")}主体先呈现【动作/位移/形变】，并经历【中间过程与环境变化】，最终精确落入提供尾帧的【姿态、构图与光线】。镜头：【固定/轻微推进/拉远】。单镜连续拍摄，不剪切，不重影。`;
  }
  return `${instruction}

${body}

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`;
}

export function buildFirstFramePromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】完成【动作】，身体动作自然连贯";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: false, frames, language: "zh" })}

integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${sentence(content, "zh")}
保持首帧中的面部、发型、服装、道具、空间布局与光线方向。呈现连续、有因果关系的动作，让衣物、头发与重量自然跟随。镜头：【固定/轻微推进/跟随】，【高度与距离】。不剪切，不跳帧，不出现新主体。

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`;
}

export function buildLastFramePromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】完成【动作】，最终精确抵达尾帧";
  return `${frameAlignmentInstruction({ hasFirstFrame: false, hasLastFrame: true, frames, language: "zh" })}

integrated_multimodal_description: [Shot 1] 从一个合理的前序状态开始，连续运动并逐渐靠近提供的尾帧。${sentence(content, "zh")}
最终姿态、构图、物体位置与光线必须精确落入尾帧。镜头：【固定/轻微推进/拉远】。单镜连续拍摄，不剪切，不重影。

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`;
}

export function buildTransitionPromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】从首帧状态经过【中间动作与环境变化】抵达尾帧";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: true, frames, language: "zh" })}

integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${sentence(content, "zh")}
描述一条从开场姿态到结尾姿态的连续运动路径。保持面部、服装、道具与场景身份连贯，让衣物、头发、雨、烟雾或光线随主体运动自然变化。最后一帧必须与尾帧完全一致。镜头：【固定/推进/拉远/跟随】，不剪切。

overall_soundscape: 【连贯的环境底噪与动作音效】

non_diegetic_music: N/A`;
}

export function buildLoopPromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【循环动作：雨滴、火焰、呼吸、布料摆动或轻微环境运动】";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: true, frames, language: "zh" })}

integrated_multimodal_description: [Shot 1] 使用同一张图作为首帧与尾帧，生成无缝视觉循环。${sentence(content, "zh")}
使用锁定机位与重复的环境运动。构图、曝光与光源保持固定；最后一帧必须干净地回到开场状态。避免剪切、突然重置的运镜，或新物体进入画面。

overall_soundscape: 【可无缝循环的环境底噪与轻微动作声】

non_diegetic_music: N/A`;
}

export function buildCharacterSwapPromptZh({
  base = "",
  beat = "",
  hasPicture = false,
  hasRefmod = false,
  refmodDescription = "",
  audioMode = "forced",
} = {}) {
  const content = joinPromptParts([
    normalizeCharacterDirection(base, hasPicture, hasRefmod, "zh"),
    beat,
  ]);
  const extraDirection = content ? ` ${sentence(content, "zh")}` : "";
  const reference = characterIdentitySource(hasPicture, hasRefmod, "zh");
  const appearance = hasRefmod ? refmodAppearance(refmodDescription) : "";
  const subjectDefinition = appearance
    ? `<Subject 1>: ${reference} 中的人物：${appearance}。${reference} 是 <Subject 1> 的唯一身份参考，不要臆造超出该描述的外观细节。成片中以 <Subject 1> 替换 <Video 1> 中的表演者。`
    : `<Subject 1>: ${reference} 中的人物。${reference} 是 <Subject 1> 的唯一身份参考，此处不用文字描述也不臆造任何外观细节。成片中以 <Subject 1> 替换 <Video 1> 中的表演者。`;
  const appearanceNote = appearance ? `（${appearance}）` : "";
  const reuseAudio = audioMode === "forced";
  const silent = audioMode === "none";
  const audioRetention = reuseAudio
    ? "\n<Audio 1>（贯穿 [Shot 1]）：原始人声、环境声与同步动作声 fully_preserved from <Audio 1>。"
    : "";
  const soundscape = reuseAudio
    ? "完整匹配 <Audio 1> 的原始人声、环境声与同步动作声，并与口型同步。"
    : silent
      ? "N/A"
      : "只生成与画面动作同步的环境声、脚步、衣物、呼吸和道具声，不复制原视频人声。";
  const audioDirection = reuseAudio
    ? "嘴唇与 <Audio 1> 保持同步；沿用原声时不要写说话人或对白标记。"
    : silent
      ? ""
      : "不要复制原视频表演者的声音。";
  return `subject_definitions:
<Video 1> 是本次视频编辑的源表演视频。
${subjectDefinition}

summary:
[video editing + reference generation${reuseAudio ? " + audio reuse" : ""}] 用 <Subject 1> 完整替换 <Video 1> 中的表演者。<Subject 1> 的所有可见特征都只来自 ${reference}。只保留 <Video 1> 的动作、姿态、镜头、场景、背景、光线${reuseAudio ? "和原声" : ""}；原表演者的身份和衣服全部去除。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份与全部可见特征 fully_preserved from ${reference}。
<Video 1>（贯穿 [Shot 1]）：动作、姿态、转头、手势、构图、镜头运动、场景布局、背景、阴影、景深和光线 attribute_transfer from <Video 1>。${audioRetention}

detailed_description:
[Shot 1]${extraDirection} 与 <Video 1> 同一镜头、同一构图、同一房间、同一背景和同一光线的实拍视频。表演者是 <Subject 1>，与 ${reference}${appearanceNote} 完全一致，脸部清晰可见；原表演者的身份和衣服完全消失，不得再次出现。<Subject 1> 完成与 <Video 1> 相同的动作，头发和衣物自然摆动。墙面、地面、家具、阴影、景深和光线保持 <Video 1> 原样，不换场景。${audioDirection}

overall_soundscape: ${soundscape}

non_diegetic_music: N/A`;
}

export function buildCharacterSpeechPromptZh({
  base = "",
  beat = "",
  hasPicture = false,
  hasRefmod = false,
  refmodDescription = "",
} = {}) {
  const content = joinPromptParts([
    normalizeCharacterDirection(base, hasPicture, hasRefmod, "zh"),
    beat,
  ]);
  const extraDirection = content ? `${sentence(content, "zh")} ` : "";
  const identitySource = characterIdentitySource(hasPicture, hasRefmod, "zh");
  const appearance = hasRefmod ? refmodAppearance(refmodDescription) : "";
  const appearanceNote = appearance ? `（${appearance}）` : "";
  const bodyAndOutfit = "体型、性别呈现、肩宽、胸廓、腰胯、四肢比例，以及包含上装、外套、下装、鞋、腰带（如有）与配饰在内的完整服装层级";
  const targetDefinition = hasPicture
    ? `<Picture 1> 是目标角色：即 <Picture 1> 中可见的那个人，具有该参考中的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、${bodyAndOutfit}。`
    : `<Subject 1> 是由${identitySource}定义的目标角色${appearanceNote}，具有该参考中的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、${bodyAndOutfit}。`;
  return `subject_definitions:
<Video 1> 是本次视频编辑的源表演视频。
${targetDefinition}
<Subject 1> 是来自 ${identitySource}${appearanceNote} 的人物。成片中以 <Subject 1> 作为画面里的表演者。

summary:
[video editing + reference generation] 成片用 <Subject 1> 完整替换 <Video 1> 中的表演者：目标人物的面部、头发、身体与整套服装替换原表演者的面部、头发、身体与服装。<Subject 1> 在 <Video 1> 相同的场景里，保持其身体动作、构图与镜头节奏，并说出新的同步人声台词。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、面部身份、皮肤质感、眼睛、眉毛、鼻子、嘴唇、肤色、发型、体型、性别呈现、肩宽、胸廓、腰胯、四肢比例、完整服装与配饰 fully_preserved from ${identitySource}。画面中可见的身体是目标人物的身体。
<Video 1>（贯穿 [Shot 1]）：姿态、头部运动、手势、镜头构图、镜头运动、场景布局、背景与光线 attribute_transfer from <Video 1>。
新说出的人声为新生成内容，并在本镜内保持稳定。

detailed_description:
[Shot 1] ${extraDirection}与 <Video 1> 使用相同构图和摄影机运动的实拍画面。<Subject 1> 的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、体型、性别呈现、肩宽、胸廓、腰胯、四肢比例，以及包含上装、外套、下装、鞋、腰带（如有）与配饰的完整服装都与 ${identitySource}${appearanceNote} 一致，脸部可见时始终清晰可辨。目标人物的身体与整套服装完整替换原表演者的身体与服装；只有身体动作、姿态、手势与镜头轨迹来自 <Video 1>。<Subject 1>（S1）以【语气、语速、年龄感】靠近麦克风说：<d>[Chinese]【逐字台词，按每秒 2–3 个词控制】</d>。口型、呼吸与细微面部反应贴合新台词。场景、背景、阴影与光线均与 <Video 1> 一致。

overall_soundscape: 【场景底噪】，以及自然呼吸、衣物摩擦与同步动作声。

non_diegetic_music: N/A`;
}

export function buildCharacterStillPromptZh({
  base = "",
  beat = "",
  hasPicture = false,
  hasRefmod = false,
} = {}) {
  const content = joinPromptParts([
    normalizeCharacterDirection(base, hasPicture, hasRefmod, "zh"),
    beat,
  ])
    || "主体完成【主要动作】，镜头方向清晰，环境声自然。";
  const identitySource = characterIdentitySource(hasPicture, hasRefmod, "zh");
  return `subject_definitions:
<Subject 1>: 以${identitySource} 为角色身份来源，完整保留面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、身体比例与标志性服装。

summary:
[reference generation] <Subject 1> 在【地点】完成一个清晰动作的单镜电影感镜头，镜头、机位与光源明确。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、面部结构、发型、肤色、身体比例与标志性服装 fully_preserved from ${identitySource}。
姿态、表情、手势、镜头角度、背景、天气与光线可以为本镜自然变化。

detailed_description:
[Shot 1] ${sentence(content, "zh")}
描述起始姿态、因果动作链、镜头运动、环境、光线方向与最终画面。除非明确要求，不要复制角色参考素材的背景。保持表演连贯，并始终保持${identitySource} 定义的人物身份。

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`;
}

export function buildTwoSpeakerPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "两个人在同一空间里进行一段简短自然的对话。";
  return `subject_definitions:
<Subject 1>: 来自 <Picture 1> 的第一位人物，面部、发型与服装以 <Picture 1> 为准，声音参考 <Audio 1>。
<Subject 2>: 来自 <Picture 2> 的第二位人物，面部、发型与服装以 <Picture 2> 为准，声音参考 <Audio 2>。

summary:
[reference generation + audio reference] 在【地点】内完成一段单镜连续的双人对话。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 partially_preserved from <Picture 1>；音色 weak_reference from <Audio 1>。
<Subject 2>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 partially_preserved from <Picture 2>；音色 weak_reference from <Audio 2>。
两人之间的视线、画面方向与距离保持连贯。

detailed_description:
[Shot 1] ${sentence(content, "zh")}
<Subject 1>（S1）以【语气】的嗓音说：<d>[Chinese]【第一句台词】</d>。<Subject 2>（S2）先做出反应，再以【语气】的嗓音回答：<d>[Chinese]【第二句台词】</d>。对话控制在本镜时长内，保留自然停顿、呼吸与手势。

overall_soundscape: 【室内底噪、衣物摩擦、杯子/桌面等轻微道具声】

non_diegetic_music: N/A`;
}

export function buildReferenceImagePromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "把主体放进新场景，并完成【主要动作】。";
  return `subject_definitions:
<Subject 1>: <Picture 1> 中呈现的【主体 / 场景 / 风格】，保留【需要保留的外观、材质、配色或风格特征】。

summary:
[reference generation] <Subject 1> 在【新场景】中的 ${frameSecondsLabel(frames)} 秒电影感镜头，只把 <Picture 1> 用作【角色外观 / 场景 / 风格 / 构图】参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：partially_preserved from <Picture 1>；保持【需要保留的特征】，表情、姿态、背景与光线可以自然变化。

detailed_description:
[Shot 1] ${sentence(content, "zh")}
明确主体位置、动作链、镜头运动、环境、光源与最终画面。除非明确描述，否则不要复制参考图背景。

overall_soundscape: 【与画面同步的环境声与动作音效】

non_diegetic_music: N/A`;
}

export function buildReferenceMotionPromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "把参考视频的舞蹈、镜头节奏与运动速度迁移到新主体上。";
  return `subject_definitions:
<Subject 1>: 来自 <Picture 1> 的表演者，完整保留面部、发型、肤色、服装轮廓、颜色与身体比例。
<Video 1>: 仅作为动作、编排、构图与镜头节奏参考。
<Scene 1>: 【新的场景、空间与光线】。

summary:
[reference generation] <Subject 1> 在 <Scene 1> 中表演的 ${frameSecondsLabel(frames)} 秒镜头，从 <Video 1> 迁移动作与镜头节奏。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、发型、服装设计与身体比例 fully_preserved from <Picture 1>。
<Video 1>（贯穿 [Shot 1]）：动作节奏、重心变化、手势强调、移动方向、构图与镜头节奏 attribute_transfer from <Video 1>。
<Scene 1> 根据文字描述新生成。

detailed_description:
[Shot 1] ${sentence(content, "zh")}
从与 <Video 1> 相同的身体朝向开始，然后跟随其主要动作节拍，但不要复制原背景。保持全身清晰可读，让衣物、头发与道具自然反应。镜头跟随参考节奏，同时在 <Scene 1> 中保持物理合理。

overall_soundscape: 【新场景的环境底噪与动作声】

non_diegetic_music: N/A`;
}

export function buildReferenceVoicePromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "主体面对镜头说话，声音参考 <Audio 1> 的音色与说话节奏。";
  return `subject_definitions:
<Subject 1>: 来自 <Picture 1> 的人物，保留面部、发型、肤色、服装与身体比例。
<Audio 1>: 只作为音色、节奏与表达方式的参考。

summary:
[reference generation + audio reference] <Subject 1> 在【地点】说话的 ${frameSecondsLabel(frames)} 秒单镜表演，只把 <Audio 1> 作为声音参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 fully_preserved from <Picture 1>。
<Audio 1>（贯穿 [Shot 1]）：音色、节奏与说话能量 weak_reference from <Audio 1>，不复制背景噪声。

detailed_description:
[Shot 1] ${sentence(content, "zh")}
<Subject 1>（S1）以接近 <Audio 1> 的嗓音说：<d>[Chinese]【逐字台词】</d>。使用【近景/半身】构图、自然眨眼与小幅手势。口型、呼吸与停顿必须贴合台词。

overall_soundscape: 【场景底噪与轻微动作声】

non_diegetic_music: N/A`;
}

export function buildReferenceFusionPromptZh({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "把人物、动作、镜头与声音参考融合成一个新镜头。";
  return `subject_definitions:
<Subject 1>: 来自 <Picture 1> 的表演者，保留面部、发型、服装设计、颜色与身体比例。
<Video 1>: 仅作为动作、编排、构图与镜头节奏参考。
<Audio 1>: 仅作为节奏、能量或声音参考。
<Scene 1>: 【新场景与光线】。

summary:
[reference generation + audio reference] <Subject 1> 在 <Scene 1> 中的 ${frameSecondsLabel(frames)} 秒连续镜头，使用 <Picture 1> 定义身份、<Video 1> 定义动作与镜头节奏、<Audio 1> 定义能量或声音参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、面部、发型、服装与身体比例 fully_preserved from <Picture 1>。
<Video 1>（贯穿 [Shot 1]）：动作编排、镜头方向、时间与动作幅度 attribute_transfer from <Video 1>。
<Audio 1>（贯穿 [Shot 1]）：节奏、能量或音色 weak_reference from <Audio 1>。

detailed_description:
[Shot 1] ${sentence(content, "zh")}
跟随 <Video 1> 的主要动作与镜头节拍，但把动作放进新描述的场景中。全程保持主体身份与服装清晰。不剪切，不叠加参考画面。

overall_soundscape: 【新场景底噪与动作声，并与 <Audio 1> 的能量或节奏一致】

non_diegetic_music: N/A`;
}

export function buildExtendPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】从上一段结束时的动作继续：接下来的新动作、表情变化与互动";
  return `integrated_multimodal_description: [Shot 1] 承接上一段视频结尾的【主体外观、服装、场景、光线与构图】。${sentence(content, "zh")}动作保持连贯，空间关系与画面风格不重置，最后抵达【本段收束状态】。

overall_soundscape: 【延续上一段的环境底噪，并补充新的动作音效】

non_diegetic_music: N/A`;
}

export function buildExtendDialoguePromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【角色】从上一段结尾继续开口说话，动作、视线与呼吸保持连续";
  return `integrated_multimodal_description: [Shot 1] 直接从源视频最后一帧继续。${sentence(content, "zh")}
主体面部、服装、场景布局、镜头角度与光线方向保持不变。主要人物（S1）以【语气与语速】的嗓音说：<d>[Chinese]【逐字台词】</d>。口型、呼吸与手势贴合新台词，随后落定到稳定姿态。

overall_soundscape: 延续已有室内底噪，不重置；加入近场呼吸、衣物摩擦与同步动作声。

non_diegetic_music: N/A`;
}

export function buildExtendAmbientPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【环境继续变化：雨势、风、烟雾、灯光、交通或人群】";
  return `integrated_multimodal_description: [Shot 1] 从源视频最后一帧无缝继续。${sentence(content, "zh")}
保持镜头构图、光线方向与场景几何不变。不要引入新主体，也不要切到其他地点。让已有环境持续运动，并在稳定的画面上结束，便于继续续写。

overall_soundscape: 延续已有环境声，不重置；只加入画面中可见环境变化产生的声音。

non_diegetic_music: N/A`;
}

export function buildDubPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【角色】（S1）用【语气与语速】的嗓音说：<d>[Chinese]【逐字台词】</d>，说完后闭口";
  return `integrated_multimodal_description: [Shot 1] 画面保持原视频不变，只重制声音。${sentence(content, "zh")}【动作音效与环境声】保持与画面同步。

overall_soundscape: 【环境底噪与动作音效：室内底噪、脚步、衣物摩擦、呼吸等】

non_diegetic_music: 【配乐：乐器、速度与强弱变化；没有配乐写 N/A】`;
}

export function buildEditPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【新外观、材质、颜色、动作与光影描述】";
  return `integrated_multimodal_description: [Shot 1] 保持画布中【需要保留的区域、人物、背景与构图】完全不变，只将遮罩区域内的【对象】从【原状态】改为【目标状态】：${sentence(content, "zh")}修改区域与周围环境自然融合，边缘干净，不改变镜头、景深与整体光线，不出现接缝、重影、闪烁或多余物体。

overall_soundscape: 【保持原环境声，或描述局部动作产生的新音效】

non_diegetic_music: N/A`;
}

export function buildImagePromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体：年龄、性别、外观、服装与姿态】";
  return `${clause(content)}。【景别与构图】，位于【场景与环境】中。光线：【光源方向、色温与明暗反差】。使用【28mm/35mm/50mm/90mm】镜头，【机位与距离】，【景深】，皮肤与材质质感真实，色彩自然，颗粒克制。主体完整、构图干净，无文字、水印、多余肢体或畸变。`;
}

export function buildImageOutfitPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `编辑风格全身人像，<Picture 1> 中的人物穿着 <Picture 2> 中的完整服装。保留 <Picture 1> 的面部结构、眼睛、眉毛、鼻子、嘴唇、肤色、发型与自然身体比例。迁移 <Picture 2> 的上衣、下装、鞋、配色、面料质感、层次与可见配饰。人物以放松站姿位于【场景与背景】中，由【光线方向与色调】照明，使用【35mm/50mm/90mm】镜头，【机位】。全身从头到脚完整可见，面料织纹与皮肤质感真实，无水印或多余人物。${content ? ` 补充方向：${sentence(content, "zh")}` : ""}`;
}

export function buildImageFacePromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `自然抓拍的【近景/半身】人像，<Picture 1> 中的人物自然融入 <Picture 2> 的环境、机位、姿态方向与实际光线。保留 <Picture 1> 的面部结构、眼睛、眉毛、鼻子、嘴唇、肤色与发型；由 <Picture 2> 决定地点、氛围、配色、构图与情绪。使用【28mm/35mm/50mm】镜头，柔和阴天或实际光线，皮肤毛孔与织物纹理真实，颗粒克制。无文字、水印、多余人物或重复面部特征。${content ? ` 补充方向：${sentence(content, "zh")}` : ""}`;
}

export function buildImageFaceSwapPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `写实换脸人像：以 <Picture 2> 为完全保留的底图，保持其身体、姿态、手部位置、发型、服装、背景、机位、构图、光线方向、色调与景深不变。只把面部替换为 <Picture 1> 中人物的身份：保留 <Picture 1> 的面部结构、眼睛、眉毛、鼻子、嘴唇、下颌线、肤色、年龄感与自然表情，并自然贴合 <Picture 2> 的头部角度和光线。皮肤纹理、毛孔、阴影与颗粒与目标照片一致，下颌与发际线衔接无痕，无双重面孔、无重复五官，身体与背景不得改变。使用【50mm/85mm】镜头，【柔和自然光/现场光】。无文字、水印或多余人物。${content ? ` 补充方向：${sentence(content, "zh")}` : ""}`;
}

export function buildImageEditPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "把【需要修改的对象】改成【目标外观、材质或颜色】";
  return `以 <Picture 1> 作为原图。${sentence(content, "zh")}
保持人物面部、头发、身体姿态、镜头角度、构图、背景布局与光线方向不变。只描述编辑的最终可见结果，不要描述被移除的旧物体。让替换物的透视、比例、阴影与反射匹配原场景。边缘自然，材质真实，无接缝、无重复物体、无文字或水印。`;
}

export function buildImageProductPromptZh({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `<Picture 1> 中的产品放置在 <Picture 2> 的场景或台面上的影棚产品摄影。保留 <Picture 1> 中产品的准确形状、比例、logo 位置、材质、颜色与标签字体。由 <Picture 2> 提供台面、背景配色与光线方向。使用【50mm/90mm macro】镜头，【机位】，受控的【key light and fill】，反射清晰，材质真实。产品完整居中，无多余物体、水印或文字变形。${content ? ` 补充方向：${sentence(content, "zh")}` : ""}`;
}

