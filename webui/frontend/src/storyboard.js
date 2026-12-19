import {
  alignFramesUp,
  H3_FPS,
  H3_MAX_SINGLE_PASS_FRAMES,
  recommendedLongVideoBeats,
} from "./api.js";

const BASE_TOKEN = "{{BASE}}";

const TEXT_BEATS = [
  "镜头继续推进：补写主体动作的下一阶段、表情变化与空间关系。",
  "切到更近景别：交代手部动作、关键道具与情绪反应。",
  "环境与光线随动作变化：补充新的画面层次与声音细节。",
  "动作落定：镜头减速或停稳，给环境声与画面留出收尾。",
];

const LONG_TEXT_BEATS = [
  "[Segment 1] Establish the location, subject, starting pose, lens and light. Begin one continuous action without cutting.",
  "[Segment 2] Continue the same action into its next physical beat; keep wardrobe, props, background and light direction continuous.",
  "[Segment 3] Move the camera closer or change the angle smoothly. Show a reaction, hand detail or new spatial relationship.",
  "[Segment 4] Let the environment respond, then settle the action. End on a stable frame that can continue into another shot.",
];

const EXTEND_BEATS = [
  "承接上一段结尾：补写紧接着发生的动作、对白或环境变化。",
  "镜头跟随主体移动：保持服装、场景与光线连续。",
  "补写新的动作阶段或互动，避免重复上一段内容。",
  "本段落定：镜头减速或停稳，为下一段留下衔接点。",
];

const DUB_BEATS = [
  "对白进入下一句：保持同一说话人的音色、语速与情绪。",
  "补写新的动作音效与环境声，并与画面同步。",
  "环境声或配乐随画面推进变化。",
  "声音收尾：对白结束，环境声延续到画面结尾。",
];

function frameSecondsLabel(frames) {
  return (Math.max(0, Number(frames) || 0) / H3_FPS).toFixed(2);
}

function frameAlignmentInstruction({ hasFirstFrame, hasLastFrame, frames }) {
  const seconds = frameSecondsLabel(frames);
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

function containsFullReferencePrompt(text) {
  return /subject_definitions\s*:/i.test(text) && /detailed_description\s*:/i.test(text);
}

function sentence(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.includes(BASE_TOKEN)) return value;
  if (/[。！？.!?]$/.test(value)) return value;
  return /[\u4e00-\u9fff]/.test(value) ? `${value}。` : `${value}.`;
}

function clause(text) {
  return String(text || "").trim().replace(/[。！？.!?；;，,]+$/, "");
}

function buildTextPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "一位【年龄/性别】的【角色外观与服装】正在【主要动作】，从【起始状态】到【结束状态】，表情与手部细节清晰";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content)}
The shot is one continuous take in 【地点与时间】. Begin with 【主体起始姿态与画面构图】, then show a causal action chain: 【动作 1】 → 【动作 2】 → 【接触/反应/落定状态】. Camera: 【景别与机位】, 【固定/推近/拉远/跟随/环绕】 at 【速度与幅度】. Lighting: 【光源方向、色温、明暗反差】. Keep 【服装、道具、空间关系】 consistent, with honest skin, fabric and surface texture.

overall_soundscape: 【环境底噪】 + 【与动作同步的脚步、衣物、道具、呼吸或交通声】

non_diegetic_music: N/A`;
}

function buildTextDialoguePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【角色】面对镜头说出【情绪与目的】，同时保持自然呼吸、眨眼和轻微手势";
  return `subject_definitions:
<Subject 1>: 【年龄/性别/外观/发型/服装】, with a stable face, voice and speaking rhythm.

summary:
[reference generation] A single continuous talking-head shot of <Subject 1> in 【地点】, delivering one short spoken line to the camera with natural body language.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, hairstyle, skin tone, wardrobe and body proportions newly_generated but kept consistent across the shot.

detailed_description:
[Shot 1] ${sentence(content)}
Use a 【近景/半身】 smartphone or 35mm framing at eye level, 【固定/轻微手持】 camera, flat or practical 【光线】, and deep enough focus to keep the room readable. <Subject 1> (S1), speaking in a 【语气、语速、音量】 close to the microphone, says: <d>[Chinese] 【逐字台词，控制在每秒 2–3 个词】</d>. After speaking, hold a short natural pause and blink once.

overall_soundscape: 【室内底噪】, soft breathing, subtle clothing movement, close microphone proximity.

non_diegetic_music: N/A`;
}

function buildTextProductPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【产品名称与外观】放在【台面/场景】中，镜头展示【关键材质与功能细节】";
  return `integrated_multimodal_description: [Shot 1] ${sentence(content)}
This is a clean product commercial shot in one continuous take. The product starts at 【起始构图】, then the camera performs a 【缓慢推近/横移/俯拍/环绕】 to reveal 【材质、结构、按键、纹理或使用方式】. Use a 【35mm/50mm/90mm macro】 lens, controlled 【柔光/硬光/窗光】 from 【方向】, crisp reflections, honest material texture, and a restrained 【配色】 background. Keep the product shape, logo placement and proportions consistent; no on-screen text.

overall_soundscape: Subtle 【产品放置声、开合声、液体声、布料声】 with a quiet studio room tone.

non_diegetic_music: 【可选：低音量、节奏克制的氛围音乐；不需要写 N/A】`;
}

function buildFramesPrompt({ base = "", beat = "", frames, hasFirstFrame, hasLastFrame } = {}) {
  const content = joinPromptParts([base, beat]);
  const instruction = frameAlignmentInstruction({ hasFirstFrame, hasLastFrame, frames });
  let body;
  if (hasLastFrame && !hasFirstFrame) {
    body = `integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state: ${sentence(content || "【主体、场景与起始动作】")} The subject then follows a clear path toward the provided closing frame, with the composition, pose and light gradually resolving into that final state. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut, no visual jump or ghosting.`;
  } else if (hasFirstFrame && !hasLastFrame) {
    body = `integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content || "【首帧中的主体、构图与起始动作】")} Then the subject moves through 【动作/位移/表情变化】 while keeping the opening frame's 【外观、服装、空间关系与光线】. Camera: 【固定/轻微推进/跟随】. One continuous take.`;
  } else {
    body = `integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content || "【首帧状态与起始动作】")} The subject moves through 【动作/位移/形变】 and 【中间过程与环境变化】, then the motion resolves precisely into the provided closing frame's 【姿态、构图与光线】. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut, no ghosting.`;
  }
  return `${instruction}

${body}

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`;
}

function buildFirstFramePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】从首帧姿态开始完成【动作】，镜头【固定/轻微推进/跟随】";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: false, frames })}

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content)}
Keep the same face, hair, wardrobe, props, spatial layout and light direction as the opening frame. Show a continuous causal motion with natural cloth, hair and weight follow-through. Camera: 【固定/轻微推进/跟随】 at 【高度与距离】. No cut, no jump, no new subject.

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`;
}

function buildLastFramePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】从合理的先前状态进入画面，完成【动作】，最终精确抵达尾帧";
  return `${frameAlignmentInstruction({ hasFirstFrame: false, hasLastFrame: true, frames })}

integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state and move continuously toward the provided closing frame. ${sentence(content)}
The final posture, framing, object placement and light must resolve exactly into the closing frame. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut or ghosting.

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`;
}

function buildTransitionPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】从首帧状态经过【中间动作与环境变化】抵达尾帧";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: true, frames })}

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${sentence(content)}
Describe one continuous motion path from the opening pose to the closing pose. Keep face, wardrobe, props and scene identity coherent; let cloth, hair, rain, smoke or light change naturally as the subject moves. The last frame must match the closing frame exactly. Camera: 【固定/推进/拉远/跟随】, no cut.

overall_soundscape: 【连贯的环境底噪与动作音效】

non_diegetic_music: N/A`;
}

function buildLoopPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "【循环动作：雨滴、火焰、呼吸、布料摆动或轻微环境运动】";
  return `${frameAlignmentInstruction({ hasFirstFrame: true, hasLastFrame: true, frames })}

integrated_multimodal_description: [Shot 1] A seamless visual loop using the same image as the opening and closing frame. ${sentence(content)}
Use a locked camera and a repeating ambient motion. Keep the composition, exposure and light source fixed; the final frame must return cleanly to the opening state. Avoid cuts, camera moves that reset abruptly, or new objects entering frame.

overall_soundscape: 【可无缝循环的环境底噪与轻微动作声】

non_diegetic_music: N/A`;
}

function buildCharacterSwapPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "Match the exact performance, framing and camera movement of the guide video.";
  return `subject_definitions:
<Subject 1>: The person from <Picture 1>, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body proportions and signature outfit.

summary:
[video editing + reference generation + audio reuse] Replace the performer in <Video 1> with <Subject 1>, preserving the exact body choreography, facial timing, camera trajectory, environment and lighting from <Video 1> while keeping the original soundtrack from <Audio 1>.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, identity, natural skin texture, hair, body proportions and clothing fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): scene layout, lighting direction, camera movement, posture shifts, hand gestures and lip-sync timing attribute_transfer from <Video 1>.
<Audio 1> (throughout [Shot 1]): original voice and ambient audio fully_copy from <Audio 1>.

detailed_description:
[Shot 1] Live-action shot matching the lens perspective, framing and camera movement of <Video 1>. ${sentence(content)} <Subject 1> performs the exact head turns, eye gaze shifts, shoulder motion and hand gestures of the original performer, while hair and clothing react naturally. Lips stay synchronized with <Audio 1>. Background surfaces, shadows and depth remain consistent with <Video 1>. Do not add (S1) or <d> tags when reusing the original audio.

overall_soundscape: Match <Audio 1> verbatim with synchronized lip movement.

non_diegetic_music: N/A`;
}

function buildCharacterSpeechPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "The subject follows the guide video's timing, then delivers a new spoken line to the camera.";
  return `subject_definitions:
<Subject 1>: The person from <Picture 1>, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body proportions and clothing.

summary:
[video editing + reference generation] Replace the performer in <Video 1> with <Subject 1>, preserving body motion, framing and camera rhythm while generating a new synchronized voice performance.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, identity, skin texture, hair, body proportions and clothing fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): posture, head movement, hand gestures, camera framing and lighting attribute_transfer from <Video 1>.
The new spoken voice is newly_generated and must remain stable throughout the shot.

detailed_description:
[Shot 1] ${sentence(content)}
<Subject 1> (S1), speaking in a 【语气、语速、年龄感】 voice close to the microphone, says: <d>[Chinese] 【逐字台词，按每秒 2–3 个词控制】</d>. Match lip movement, breathing and small facial reactions to the new line. Preserve the guide video's scene layout and camera movement.

overall_soundscape: 【场景底噪】 plus natural breathing, cloth movement and synchronized action sounds.

non_diegetic_music: N/A`;
}

function buildCharacterStillPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "The subject performs 【主要动作】 with clear camera direction and environment sound.";
  return `subject_definitions:
<Subject 1>: The person defined by <Picture 1> or the selected character RefMod, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body proportions and signature outfit.

summary:
[reference generation] One continuous cinematic shot of <Subject 1> performing a clear action in 【地点】, with a defined lens, camera move and light source.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face geometry, hairstyle, skin tone, body proportions and signature clothing fully_preserved.
Pose, expression, hand gestures, camera angle, background, weather and lighting may change naturally for this shot.

detailed_description:
[Shot 1] ${sentence(content)}
Describe the starting pose, causal action chain, camera movement, environment, light direction and final frame. Do not copy the reference photo's background unless explicitly requested. Keep one coherent performance.

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`;
}

function buildTwoSpeakerPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "Two people have a short natural exchange in the same room.";
  return `subject_definitions:
<Subject 1>: The first person from <Picture 1>, with a stable face, hairstyle, wardrobe and voice from <Audio 1>.
<Subject 2>: The second person from <Picture 2>, with a stable face, hairstyle, wardrobe and voice from <Audio 2>.

summary:
[reference generation + audio reference] A single continuous two-person dialogue inside 【地点】. ${sentence(content)}

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 1>; voice timbre reference from <Audio 1>.
<Subject 2> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 2>; voice timbre reference from <Audio 2>.
Keep eyelines, screen direction and distance between the two people consistent.

detailed_description:
[Shot 1] ${sentence(content)}
<Subject 1> (S1), speaking in a 【语气】 voice, says: <d>[Chinese] 【第一句台词】</d>. <Subject 2> (S2) reacts, then replies in a 【语气】 voice: <d>[Chinese] 【第二句台词】</d>. Keep the exchange within the shot duration and preserve natural pauses, breathing and hand gestures.

overall_soundscape: 【室内底噪、衣物摩擦、杯子/桌面等轻微道具声】

non_diegetic_music: N/A`;
}

function buildReferenceImagePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Place the subject in a new scene and perform 【主要动作】.";
  return `subject_definitions:
<Subject 1>: The 【主体 / 场景 / 风格】 shown in <Picture 1>, keeping 【需要保留的外观、材质、配色或风格特征】.

summary:
[reference generation] A ${frameSecondsLabel(frames)}-second cinematic shot of <Subject 1> in 【新场景】, using <Picture 1> only for 【角色外观 / 场景 / 风格 / 构图】.

retention_analysis:
<Subject 1> (throughout [Shot 1]): partially_preserved from <Picture 1>; keep 【需要保留的特征】, while expression, pose, background and lighting may change naturally.

detailed_description:
[Shot 1] ${sentence(content)}
Define subject position, action chain, camera movement, environment, light source and final frame. Do not copy the source background unless it is explicitly described.

overall_soundscape:
【与画面同步的环境声与动作音效】

non_diegetic_music:
N/A`;
}

function buildReferenceMotionPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Transfer the choreography, camera rhythm and pacing from the video to the new subject.";
  return `subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the exact face, hairstyle, skin tone, outfit silhouette, colors and body proportions.
<Scene 1>: 【新的场景、空间与光线】.

summary:
[reference generation] A ${frameSecondsLabel(frames)}-second shot of <Subject 1> performing in <Scene 1>, transferring motion and camera rhythm from <Video 1>.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, hairstyle, outfit design and body proportions fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): choreography timing, weight shifts, hand accents, travel direction, framing and camera rhythm attribute_transfer from <Video 1>.
<Scene 1> is newly_generated from the written description.

detailed_description:
[Shot 1] ${sentence(content)}
Start from the same body orientation as <Video 1>, then follow its main motion beats without copying the original background. Keep the full body readable and let cloth, hair and props react naturally. Camera follows the reference rhythm but remains physically plausible in <Scene 1>.

overall_soundscape: 【新场景的环境底噪与动作声】

non_diegetic_music: N/A`;
}

function buildReferenceVoicePrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "The subject speaks directly to the camera with the voice reference's timbre and rhythm.";
  return `subject_definitions:
<Subject 1>: The person from <Picture 1>, keeping the exact face, hairstyle, skin tone, wardrobe and body proportions.
<Audio 1>: Voice timbre, rhythm and delivery reference only.

summary:
[reference generation + audio reference] A ${frameSecondsLabel(frames)}-second single-shot performance of <Subject 1> speaking in 【地点】, using <Audio 1> only as the voice reference.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions fully_preserved from <Picture 1>.
<Audio 1> (throughout [Shot 1]): vocal timbre, rhythm and speaking energy reference from <Audio 1>; do not copy background noise.

detailed_description:
[Shot 1] ${sentence(content)}
<Subject 1> (S1), speaking in a voice matching <Audio 1>, says: <d>[Chinese] 【逐字台词】</d>. Use a 【近景/半身】 framing, natural blinking and small hand gestures. Lip movement, breathing and pauses must match the spoken line.

overall_soundscape: 【场景底噪与轻微动作声】

non_diegetic_music: N/A`;
}

function buildReferenceFusionPrompt({ base = "", beat = "", frames } = {}) {
  const content = joinPromptParts([base, beat])
    || "Combine the subject, motion, camera and sound references into one new shot.";
  return `subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the exact face, hairstyle, outfit design, colors and body proportions.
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

function buildExtendPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体】从上一段结束时的动作继续：接下来的新动作、表情变化与互动";
  return `integrated_multimodal_description: [Shot 1] 承接上一段视频结尾的【主体外观、服装、场景、光线与构图】。${sentence(content)}动作保持连贯，空间关系与画面风格不重置，最后【本段收束状态】。

overall_soundscape: 【延续上一段的环境底噪，并补充新的动作音效】

non_diegetic_music: N/A`;
}

function buildExtendDialoguePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【角色】从上一段结尾继续开口说话，动作、视线与呼吸保持连续";
  return `integrated_multimodal_description: [Shot 1] Continue directly from the final frame of the source clip. ${sentence(content)}
Keep the subject's face, wardrobe, scene layout, camera angle and light direction unchanged. <Subject 1> (S1), speaking in a 【语气与语速】 voice, says: <d>[Chinese] 【逐字台词】</d>. Match lip movement, breathing and hand gestures to the new line, then settle into a stable final pose.

overall_soundscape: Continue the existing room tone without a reset, plus close breathing, cloth movement and synchronized action sounds.

non_diegetic_music: N/A`;
}

function buildExtendAmbientPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【环境继续变化：雨势、风、烟雾、灯光、交通或人群】";
  return `integrated_multimodal_description: [Shot 1] Continue seamlessly from the source clip's final frame. ${sentence(content)}
Keep the camera framing, light direction and scene geometry unchanged. Do not introduce a new subject or cut to another location. Let the existing environment move continuously and finish on a stable frame suitable for another continuation.

overall_soundscape: Continue the existing ambience without a reset and add only sounds caused by the visible environmental change.

non_diegetic_music: N/A`;
}

function buildDubPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【角色】以【年龄/性别/音色/语气/语速】说：<d>[Chinese] 【逐字台词】</d>，说完后闭口";
  return `integrated_multimodal_description: [Shot 1] 画面保持原视频不变，只重制声音。${sentence(content)}【动作音效与环境声】与画面同步。

overall_soundscape: 【环境底噪与动作音效：室内底噪、脚步、衣物摩擦、呼吸等】

non_diegetic_music: 【配乐：乐器、速度与强弱变化；没有配乐写 N/A】`;
}

function buildEditPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【新外观、材质、颜色、动作与光影描述】";
  return `integrated_multimodal_description: [Shot 1] 保持画布中【需要保留的区域、人物、背景与构图】完全不变，只将遮罩区域内的【对象】从【原状态】改为【目标状态】：${sentence(content)}修改区域与周围环境自然融合，边缘干净，不改变镜头、景深与整体光线，不出现接缝、重影、闪烁或多余物体。

overall_soundscape: 【保持原环境声，或描述局部动作产生的新音效】

non_diegetic_music: N/A`;
}

function buildImagePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "【主体：年龄、性别、外观、服装与姿态】";
  return `${clause(content)}. 【景别与构图】, inside 【场景与环境】, lit by 【光源方向、色温与明暗反差】. Use a 【28mm/35mm/50mm/90mm】 lens at 【机位与距离】, with 【景深】, honest skin and material texture, natural color and restrained grain. The subject is complete and cleanly framed; no text, watermark, extra limbs or distortion.`;
}

function buildImageOutfitPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Editorial full-body photograph of the person from <Picture 1> wearing the complete outfit from <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone, hairstyle and natural body proportions from <Picture 1>. Transfer the exact top, bottom, shoes, color palette, fabric texture, layering and visible accessories from <Picture 2>. Photograph the subject in a relaxed standing pose against 【场景与背景】, lit by 【光线方向与色调】 from a 【35mm/50mm/90mm】 lens at 【机位】. Full body visible head to toe, honest fabric weave and skin texture, no watermark or extra people.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

function buildImageFacePrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Candid 【近景/半身】 photograph of the person from <Picture 1>, naturally integrated into the environment, camera angle, pose direction and practical lighting of <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone and hairstyle of <Picture 1>; let <Picture 2> define the location, atmosphere, color palette, framing and mood. Use a 【28mm/35mm/50mm】 lens, flat or overcast practical light, natural skin pores, realistic fabric texture and restrained grain. No typography, watermark, extra people or duplicated facial features.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

function buildImageEditPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat])
    || "Change 【需要修改的对象】 into 【目标外观、材质或颜色】";
  return `Use <Picture 1> as the source photograph. ${sentence(content)}
Keep the person's exact face, hair, body pose, camera angle, framing, background layout and light direction unchanged. Describe only the final visible result of the edit, not the removed or old object. Match the replacement's perspective, scale, shadows and reflections to the original scene. Natural edges, realistic material texture, no seams, no duplicated objects, no text or watermark.`;
}

function buildImageProductPrompt({ base = "", beat = "" } = {}) {
  const content = joinPromptParts([base, beat]);
  return `Studio product photograph of the product from <Picture 1> placed in the scene or on the surface from <Picture 2>. Keep the product's exact shape, proportions, logo placement, material, color and label typography from <Picture 1>. Let <Picture 2> provide the surface, background palette and lighting direction. Use a 【50mm/90mm macro】 lens at 【机位】, controlled 【key light and fill】, crisp reflections and honest material texture. Product complete and centered, no extra objects, watermark or distorted text.${content ? ` Additional direction: ${sentence(content)}` : ""}`;
}

const STORYBOARD_DRAMA_BEATS = [
  "Shot 1 — Establish: define the location, time, weather, subject position and overall light. Start with a wide or medium-wide framing and one clear visual hook.",
  "Shot 2 — Action: cut closer as the main action begins. Show cause, movement direction, speed and physical contact; keep wardrobe and props continuous.",
  "Shot 3 — Reaction: move to a medium close-up on the face or hands. Show the emotional response, a decision or an important detail.",
  "Shot 4 — Payoff: let the action settle, reveal the consequence, and end on a stable frame that suggests what happens next.",
  "Shot 5 — Insert: close-up of a key prop, texture, screen, document or environmental detail that carries the story.",
  "Shot 6 — Ending: pull back or hold the final composition; leave a clean cut point and a lingering environmental sound.",
];

const STORYBOARD_DIALOGUE_BEATS = [
  "Shot 1 — Two-shot: establish both characters, their distance, eyelines and the room layout. Keep speaker positions consistent.",
  "Shot 2 — Speaker A: medium close-up on the first character. Use a stable angle, natural breathing and one short spoken line with (S1) and <d>[Chinese]...</d>.",
  "Shot 3 — Listener reaction: show the second character listening, reacting and preparing to answer; no rushed cutaway.",
  "Shot 4 — Speaker B: reverse angle on the second character with a matched lens and light direction. Use (S2) and a short spoken reply.",
  "Shot 5 — Shared reaction: return to a two-shot or over-the-shoulder framing as the emotional consequence lands.",
  "Shot 6 — Hold: let the silence and room tone settle before the cut.",
];

const STORYBOARD_PRODUCT_BEATS = [
  "Shot 1 — Hook: show the product in use or in a striking environment; define the target mood and main color palette.",
  "Shot 2 — Hero: clean hero shot with the full product shape, logo placement and primary material visible.",
  "Shot 3 — Detail: macro insert on texture, surface, mechanism, button, fabric or a key functional detail.",
  "Shot 4 — Interaction: a hand enters frame and demonstrates scale, weight or how the product is used.",
  "Shot 5 — Benefit: visual payoff showing the result of using the product, without on-screen text.",
  "Shot 6 — End card: return to a clean product composition with stable light and a final reflective highlight.",
];

const STORYBOARD_ACTION_BEATS = [
  "Shot 1 — Wide: establish the full body, travel direction, obstacles and the movement path.",
  "Shot 2 — Track: follow the subject from the side or behind, keeping speed and screen direction continuous.",
  "Shot 3 — Impact: move closer for the decisive action, contact or change of direction.",
  "Shot 4 — Detail: hand, foot, prop or fabric insert that emphasizes force and texture.",
  "Shot 5 — Reaction: show the physical and emotional consequence on the subject's face or body.",
  "Shot 6 — Recovery: let the subject slow down or land, with a clean final pose and settling camera.",
];

export const WORKFLOW_PROMPT_TEMPLATES = [
  {
    id: "text",
    workflow: "text",
    label: "单镜叙事",
    hint: "主体、因果动作链、镜头运动、光线和环境声，适合普通叙事镜头。",
    assetHint: "无素材",
    split: true,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildTextPrompt,
    beats: TEXT_BEATS,
  },
  {
    id: "text-dialogue",
    workflow: "text",
    label: "对白口播",
    hint: "六段式结构，包含说话人 (S1)、语气、逐字台词和近景手机口播画面。",
    assetHint: "无素材",
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildTextDialoguePrompt,
  },
  {
    id: "text-product",
    workflow: "text",
    label: "产品广告",
    hint: "强调产品外观、材质、功能细节、商业镜头和克制的棚拍声音。",
    assetHint: "无素材",
    split: false,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildTextProductPrompt,
  },
  {
    id: "text-long",
    workflow: "text",
    label: "长视频分段",
    hint: "10 秒以上使用，按 || 自动拆分连续动作阶段，避免一个镜头塞满剧情。",
    assetHint: "无素材",
    split: true,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildTextPrompt,
    beats: LONG_TEXT_BEATS,
  },
  {
    id: "frames",
    workflow: "frames",
    label: "自动匹配关键帧",
    hint: "根据你已经上传的首帧或尾帧，自动生成对应的单帧或首尾转场提示词。",
    assetHint: "先传图片",
    requires: ["anyFrame"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildFramesPrompt,
  },
  {
    id: "frames-first",
    workflow: "frames",
    label: "首帧动画",
    hint: "只锁定开头画面，适合人物从静止姿态开始走路、转身或做动作。",
    assetHint: "需首帧",
    requires: ["firstFrame"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildFirstFramePrompt,
  },
  {
    id: "frames-last",
    workflow: "frames",
    label: "尾帧抵达",
    hint: "只锁定最终画面，适合让人物或物体从合理前态进入指定结束姿态。",
    assetHint: "需尾帧",
    requires: ["lastFrame"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildLastFramePrompt,
  },
  {
    id: "frames-transition",
    workflow: "frames",
    label: "首尾转场",
    hint: "同时锁定起点与终点，重点描述中间运动路径、镜头和环境变化。",
    assetHint: "需首帧 + 尾帧",
    requires: ["firstFrame", "lastFrame"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildTransitionPrompt,
  },
  {
    id: "frames-loop",
    workflow: "frames",
    label: "无缝循环",
    hint: "同一张图作为首尾帧，适合雨滴、火焰、呼吸、布料或环境微动。",
    assetHint: "同一张图传两次",
    requires: ["firstFrame", "lastFrame"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildLoopPrompt,
  },
  {
    id: "character",
    workflow: "character",
    label: "原声换人",
    hint: "人物图 + 表演视频 + 原声，保留动作、机位和声音，替换演员身份。",
    assetHint: "人物图 + 有原声视频",
    requires: ["picture", "video"],
    split: false,
    recommended: { aspect: "9:16", audio: "forced", cfg: 1 },
    build: buildCharacterSwapPrompt,
  },
  {
    id: "character-speech",
    workflow: "character",
    label: "换人并生成台词",
    hint: "保留参考视频动作与镜头，生成新的声音和同步口型台词。",
    assetHint: "人物图 + 参考视频",
    requires: ["picture", "video"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildCharacterSpeechPrompt,
  },
  {
    id: "character-still",
    workflow: "character",
    label: "人物一致性镜头",
    hint: "只用人物图或 RefMod 生成新动作，背景和机位允许重新设计。",
    assetHint: "人物图或 RefMod",
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildCharacterStillPrompt,
  },
  {
    id: "character-dialogue",
    workflow: "character",
    label: "双人对白",
    hint: "两张人物图 + 两段音色参考，按 S1/S2 生成连续双人对话。",
    assetHint: "2 人物图 + 2 音频",
    requires: ["picture2", "audio2"],
    split: false,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildTwoSpeakerPrompt,
  },
  {
    id: "reference",
    workflow: "reference",
    label: "主体/风格参考",
    hint: "只用一张图片固定人物、产品或风格，再生成全新的场景与动作。",
    assetHint: "图片参考",
    requires: ["picture"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildReferenceImagePrompt,
  },
  {
    id: "reference-motion",
    workflow: "reference",
    label: "动作迁移",
    hint: "图片负责人物造型，静音视频负责舞蹈、动作节奏和镜头运动。",
    assetHint: "人物图 + 动作视频",
    requires: ["picture", "video"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildReferenceMotionPrompt,
  },
  {
    id: "reference-voice",
    workflow: "reference",
    label: "声音/对白参考",
    hint: "图片负责身份，音频只提供音色、语速和说话节奏，生成新的台词。",
    assetHint: "人物图 + 音频",
    requires: ["picture", "audio"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildReferenceVoicePrompt,
  },
  {
    id: "reference-fusion",
    workflow: "reference",
    label: "多素材融合",
    hint: "人物图 + 动作视频 + 音频，同时控制身份、动作和声音或节奏。",
    assetHint: "图片 + 视频 + 音频",
    requires: ["picture", "video", "audio"],
    split: false,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    build: buildReferenceFusionPrompt,
  },
  {
    id: "storyboard",
    workflow: "storyboard",
    label: "剧情短剧",
    hint: "建立 → 动作 → 反应 → 收束的四段式剧情节奏，适合 15–30 秒短剧。",
    assetHint: "可选角色 RefMod",
    split: false,
    shotCount: 4,
    recommended: { aspect: "9:16", audio: "generate", cfg: 1 },
    global: "Live-action short drama with a consistent lead character, restrained handheld camera, practical motivated lighting, honest skin and fabric texture, natural environmental sound.",
    beats: STORYBOARD_DRAMA_BEATS,
    build: ({ base = "" } = {}) => String(base || "").trim()
      || "Live-action short drama with a consistent lead character, restrained handheld camera, practical motivated lighting, natural environmental sound.",
  },
  {
    id: "storyboard-dialogue",
    workflow: "storyboard",
    label: "双人对白",
    hint: "双人建立、正反打、倾听反应和共同收束，包含 (S1)/(S2) 对白节奏。",
    assetHint: "2 个人物 RefMod",
    split: false,
    shotCount: 6,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    global: "Continuity-focused dialogue scene, matched lens and eyelines, stable screen direction, warm practical light, natural room tone, restrained performances.",
    beats: STORYBOARD_DIALOGUE_BEATS,
    build: ({ base = "" } = {}) => String(base || "").trim()
      || "Continuity-focused dialogue scene, matched lens and eyelines, stable screen direction, natural room tone.",
  },
  {
    id: "storyboard-product",
    workflow: "storyboard",
    label: "产品广告",
    hint: "Hook、产品英雄镜头、材质特写、使用动作、利益点和干净收尾。",
    assetHint: "产品参考图",
    split: false,
    shotCount: 6,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    global: "Premium product commercial, controlled studio or practical light, crisp material texture, clean composition, consistent product geometry and logo placement.",
    beats: STORYBOARD_PRODUCT_BEATS,
    build: ({ base = "" } = {}) => String(base || "").trim()
      || "Premium product commercial, controlled light, crisp material texture, consistent product geometry.",
  },
  {
    id: "storyboard-action",
    workflow: "storyboard",
    label: "动作段落",
    hint: "全景、跟拍、冲击、细节、反应和落地，适合跑动、打斗或运动短片。",
    assetHint: "可选角色 RefMod",
    split: false,
    shotCount: 6,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    global: "Live-action action sequence, clear screen direction and movement path, physical weight, short shutter feel, practical light, natural impacts and environmental sound.",
    beats: STORYBOARD_ACTION_BEATS,
    build: ({ base = "" } = {}) => String(base || "").trim()
      || "Live-action action sequence, clear screen direction, physical weight, practical light and natural impacts.",
  },
  {
    id: "extend",
    workflow: "extend",
    label: "动作续写",
    hint: "从上一段结尾继续主体动作，保持服装、空间、光线和镜头方向。",
    assetHint: "前续视频",
    requires: ["extendClip"],
    split: true,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildExtendPrompt,
    beats: EXTEND_BEATS,
  },
  {
    id: "extend-dialogue",
    workflow: "extend",
    label: "对白续写",
    hint: "从上一段结尾继续说话，带 (S1) 与 <d>[Chinese] 台词</d>，注意口型和停顿。",
    assetHint: "前续视频",
    requires: ["extendClip"],
    split: false,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildExtendDialoguePrompt,
  },
  {
    id: "extend-ambient",
    workflow: "extend",
    label: "环境/空镜续写",
    hint: "人物不动时继续雨势、风、烟雾、灯光、交通或人群变化。",
    assetHint: "前续视频",
    requires: ["extendClip"],
    split: false,
    recommended: { aspect: "16:9", audio: "generate", cfg: 1 },
    build: buildExtendAmbientPrompt,
  },
  {
    id: "dub",
    workflow: "dub",
    label: "配音重制",
    hint: "画面保持不变；请写新的对白、音色、环境声与配乐。",
    split: true,
    build: buildDubPrompt,
    beats: DUB_BEATS,
  },
  {
    id: "edit",
    workflow: "edit",
    label: "局部重绘",
    hint: "配合画布与遮罩，描述遮罩内要替换成什么。",
    split: false,
    build: buildEditPrompt,
  },
  {
    id: "image",
    workflow: "image",
    label: "H3 文生图",
    hint: "2–3 句写清主体、景别、场景、光线、镜头与材质，不需要上传参考图。",
    assetHint: "无素材",
    split: false,
    recommended: { aspect: "1:1", megapixels: "2", audio: "none", cfg: 1 },
    build: buildImagePrompt,
  },
  {
    id: "image-outfit",
    workflow: "image",
    label: "人物换装",
    hint: "<Picture 1> 锁定人物，<Picture 2> 提供上衣、下装、鞋、配饰与材质。",
    assetHint: "人物图 + 服装图",
    requires: ["picture2"],
    split: false,
    recommended: { aspect: "3:4", megapixels: "1", audio: "none", cfg: 1 },
    build: buildImageOutfitPrompt,
  },
  {
    id: "image-face",
    workflow: "image",
    label: "人物换脸海报",
    hint: "<Picture 1> 提供身份，<Picture 2> 提供场景、构图、服装方向与光线。",
    assetHint: "人物图 + 场景图",
    requires: ["picture2"],
    split: false,
    recommended: { aspect: "2:3", megapixels: "1", audio: "none", cfg: 1 },
    build: buildImageFacePrompt,
  },
  {
    id: "image-edit",
    workflow: "image",
    label: "图片编辑/精修",
    hint: "以 <Picture 1> 为原图，明确最终要改什么，并写清哪些身份、构图和背景保持不变。",
    assetHint: "原图 1 张",
    requires: ["picture"],
    split: false,
    recommended: { aspect: "3:4", megapixels: "1", audio: "none", cfg: 1 },
    build: buildImageEditPrompt,
  },
  {
    id: "image-product",
    workflow: "image",
    label: "产品多参考",
    hint: "<Picture 1> 锁定产品外形与文字，<Picture 2> 提供台面、背景和光线。",
    assetHint: "产品图 + 场景图",
    requires: ["picture2"],
    split: false,
    recommended: { aspect: "1:1", megapixels: "2", audio: "none", cfg: 1 },
    build: buildImageProductPrompt,
  },
];

const CONTINUATION_BEATS = [
  "延续动作：承接上一镜的主体、服装、场景与光线，继续主要动作并补写新的动作阶段。",
  "反应镜头：切到更近的景别，交代人物反应、手部动作或关键道具细节。",
  "空间变化：保持空间关系连续，用新的机位或运动方向展示环境与动作变化。",
  "收束镜头：动作落定，镜头减速或停稳，给环境声与画面变化留出收尾时间。",
];

export function templatesForWorkflow(workflowId) {
  return WORKFLOW_PROMPT_TEMPLATES.filter((template) => template.workflow === workflowId);
}

export function templatePresetSummary(templateId, { includeFrames = true } = {}) {
  const preset = templateByID(templateId).recommended || {};
  const parts = [];
  if (includeFrames && preset.frames) {
    const seconds = Number(preset.frames) / H3_FPS;
    parts.push(`${seconds.toFixed(1).replace(/\.0$/, "")} 秒`);
  }
  if (preset.aspect) parts.push(preset.aspect);
  if (preset.megapixels) parts.push(`${preset.megapixels} MP`);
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
    ...(preset.megapixels ? { megapixels: String(preset.megapixels) } : {}),
    ...(preset.audio ? { audio: preset.audio } : {}),
    ...(preset.cfg !== undefined ? { cfg: String(preset.cfg) } : {}),
    windowFrames: "",
    windowOverlap: "",
  };
}

function normalizeBasePrompt(basePrompt = "") {
  let text = String(basePrompt || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  for (const template of WORKFLOW_PROMPT_TEMPLATES) {
    if (!template.global) continue;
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
  const beats = Array.isArray(template.beats) && template.beats.length
    ? template.beats
    : CONTINUATION_BEATS;
  if (index < beats.length) return beats[index];
  return CONTINUATION_BEATS[(index - beats.length) % CONTINUATION_BEATS.length];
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
  return WORKFLOW_PROMPT_TEMPLATES.find((item) => item.id === id) || WORKFLOW_PROMPT_TEMPLATES[0];
}

export function buildStoryboardFromTemplate({
  templateId = "storyboard",
  totalSeconds = 30,
  basePrompt = "",
  shotCount = 0,
} = {}) {
  const template = templateByID(templateId);
  const style = String(template.global || "").trim();
  const requestedShots = Number(shotCount) || Number(template.shotCount) || 0;
  const count = Math.max(
    1,
    Math.min(12, requestedShots || Math.max(2, Math.ceil(Number(totalSeconds || 30) / 8)))
  );
  const seconds = Math.max(1, Number(totalSeconds || 30) / count);
  const base = normalizeBasePrompt(basePrompt).replace(/\s*\|\|\s*/g, "；");
  const shots = Array.from({ length: count }, (_, index) => {
    const beat = templateBeatAt(template, index);
    return {
      prompt: joinPromptParts([style, base, beat]),
      seconds: Number(seconds.toFixed(2)),
      chain: index > 0,
    };
  });
  return {
    prompt: style,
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

function extractReferenceBody(text) {
  const match = String(text || "").match(
    /detailed_description\s*:\s*([\s\S]*?)(?=\n\s*(?:overall_soundscape|non_diegetic_music)\s*:|$)/i
  );
  let body = String(match ? match[1] : text).trim();
  const shotIndex = body.search(/\[Shot\s+\d+\]/i);
  if (shotIndex >= 0) body = body.slice(shotIndex);
  return body.replace(/^\[Shot\s+\d+\]\s*/i, "").trim();
}

function extractBasePrompt(template, prompt, options = {}) {
  const text = String(prompt || "").trim();
  if (!text) return "";
  if (containsFullReferencePrompt(text)) return extractReferenceBody(text);
  const candidates = WORKFLOW_PROMPT_TEMPLATES.filter((candidate) => (
    candidate.workflow === template.workflow
    && typeof candidate.build === "function"
  ));
  for (const candidate of candidates) {
    const built = candidate.build({ ...options, base: BASE_TOKEN, beat: "" });
    const marker = built.indexOf(BASE_TOKEN);
    if (marker < 0) continue;
    const prefix = built.slice(0, marker);
    const suffix = built.slice(marker + BASE_TOKEN.length);
    if ((prefix || suffix) && text.startsWith(prefix) && text.endsWith(suffix)) {
      return text.slice(prefix.length, text.length - suffix.length).trim();
    }
  }
  return text;
}

export function promptFromTemplate(templateId, basePrompt = "", options = {}) {
  const template = templateByID(templateId);
  const base = extractBasePrompt(template, basePrompt, options);
  const frames = Number(options.frames)
    || Math.round((Number(options.seconds) || 0) * H3_FPS);
  const beatCount = template.split === false || frames <= H3_MAX_SINGLE_PASS_FRAMES
    ? 1
    : recommendedLongVideoBeats(frames);

  if (beatCount <= 1) {
    return template.build({ ...options, base, frames, beat: "" });
  }
  return Array.from({ length: beatCount }, (_, index) => template.build({
    ...options,
    base,
    frames,
    beat: templateBeatAt(template, index),
    segmentIndex: index,
  })).join(" || ");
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
  if (containsFullReferencePrompt(base)) return base;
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
