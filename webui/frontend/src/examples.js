export const EXAMPLE_CATEGORIES = [
  { id: "all", label: "全部案例" },
  { id: "cinematic", label: "电影感镜头" },
  { id: "character", label: "人物一致性" },
  { id: "story", label: "剧情与续写" },
  { id: "image", label: "图片换装/换脸" },
  { id: "upscale", label: "画质增强" },
];

export const EXAMPLE_SOURCES = [
  {
    label: "Tela Showcase",
    url: "https://huggingface.co/datasets/sfumato-ai/tela-showcase",
  },
  {
    label: "Tela 任务示例",
    url: "https://github.com/sfumato-ai/tela/tree/main/skills/tela/tasks",
  },
  {
    label: "MiniMax-H3 基础提示词",
    url: "https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md",
  },
  {
    label: "MiniMax-H3 参考提示词",
    url: "https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md",
  },
];

const STORYBOARD_SHOTS = [
  {
    prompt: "Wide establishing shot at night. A young woman in a dark green raincoat pushes open the glass door of a small cafe. Warm tungsten light spills onto the wet pavement, rain streaks through the frame, and the camera slowly follows her from the street into the doorway. Natural rain, door hinge, and distant traffic sounds.",
    promptZh: "夜晚广角建立镜头。一位穿深绿色雨衣的年轻女人推开小咖啡馆的玻璃门。暖色钨丝灯光洒在湿漉漉的人行道上，雨丝划过画面，镜头从街道缓慢跟随她走到门口。自然雨声、门轴声和远处车流声。",
    seconds: 3,
    chain: false,
  },
  {
    prompt: "Continue from the previous shot as she steps inside and lowers her hood. Medium close handheld shot at eye level, keeping the same dark green raincoat and damp hair. She glances toward an empty corner table, exhales, and wipes a drop of rain from her cheek. Cafe room tone, soft footsteps, and rain muffled by the closing door.",
    promptZh: "承接上一镜，她走进室内并放下兜帽。中近景，眼平线的手持镜头，保持同一件深绿色雨衣和湿润的头发。她看了一眼空着的角落桌子，呼出一口气，擦掉脸颊上的一滴雨水。咖啡馆室内底噪、轻柔脚步，以及被关门声压低的雨声。",
    seconds: 5,
    chain: true,
  },
  {
    prompt: "Close shot from across the table as she sits down and wraps both hands around a warm ceramic cup. The camera makes a slow push-in; window rain bokeh remains visible behind her. She looks up toward someone off-screen and gives a small, tired smile. Quiet cafe ambience, ceramic clink, and rain against glass.",
    promptZh: "从桌子对面拍摄的近景，她坐下，双手捧住一只温热的陶瓷杯。镜头缓慢推近；窗上的雨水虚化仍留在她身后。她抬头看向画外的人，露出一个疲惫而克制的微笑。安静的咖啡馆环境声、陶瓷轻碰声和雨点敲玻璃声。",
    seconds: 4,
    chain: true,
  },
];

export const EXAMPLES = [
  {
    id: "neon-courier",
    index: "01",
    categories: ["cinematic"],
    workflow: "text",
    icon: "✦",
    tone: "teal",
    eyebrow: "文生视频",
    title: "雨夜霓虹快递员",
    summary: "一个 5 秒电影感开场：快递员穿过雨夜巷口，霓虹反光、蒸汽与脚步声一起成立。",
    tags: ["无素材", "环境声", "竖屏开场"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["INT4 / W4A8", "4–6 步加速预设", "CFG 1.0"],
    assets: ["无需上传素材"],
    params: [
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["声音", "自动生成"],
      ["参考", "无"],
    ],
    steps: [
      "选择「文生视频」，第 2 步沿用当前 INT4 的 4 步或 6 步加速模型。",
      "套用本示例后，画幅、124 帧和提示词会自动填好。",
      "先生成一次看动作方向；要更写实时，减少泛化形容词，增加镜头位置、雨量与反光细节。",
      "满意后可去作品库复用参数，再改成 16:9 或续写到 10 秒。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Live-action 35mm night shot on a narrow city alley after heavy rain. A young courier in a dark teal rain shell steps through shallow puddles while carrying a small insulated delivery bag. The camera tracks backward at walking pace from chest height, keeping the courier centered as neon shop signs and passing headlights slide across the wet asphalt. His shoulders are slightly raised against the rain; water drips from the bag strap, and steam rises from a vent behind him. Cool cyan and magenta reflections, honest wet fabric texture, natural handheld micro-shake, deep enough focus to keep the alley readable.

overall_soundscape: Steady rain hitting pavement and metal awnings, close footsteps splashing through water, faint delivery-bag zipper movement, distant traffic and a low electrical hum.

non_diegetic_music: N/A`,
    promptZh: `integrated_multimodal_description: [Shot 1] 实拍电影感 35mm 夜景，暴雨后的狭窄城市小巷。一位穿深青色防水外套的年轻快递员提着小号保温配送包，踩过浅浅的积水向前走。镜头以胸口高度、行走速度向后跟拍，让快递员保持在画面中心；霓虹店招和经过的车灯在湿沥青上滑动。他的肩膀因雨水微微耸起，水珠沿配送包肩带滴落，身后的通风口升起蒸汽。冷青色与洋红色反光，真实的湿衣材质，自然的手持微晃，景深足够让整条小巷保持清晰可读。

overall_soundscape: 持续的雨点打在路面和金属雨棚上，近距离的脚步踩水声，配送包拉链轻微晃动，远处车流和低沉的电流嗡鸣。

non_diegetic_music: N/A`,
    creative: {
      aspect: "9:16",
      megapixels: "1",
      customRes: true,
      customWidth: 736,
      customHeight: 1280,
      frames: "124",
      audio: "generate",
      cfg: "1",
    },
    note: "主题参考 Tela Showcase 的雨夜城市与霓虹镜头方向，提示词按基础视频格式改写。",
  },
  {
    id: "window-to-rain-street",
    index: "02",
    categories: ["character"],
    workflow: "frames",
    icon: "⇥",
    tone: "amber",
    eyebrow: "首尾帧",
    title: "窗边到雨街",
    summary: "同一角色从室内窗边起身走到黄昏街道，用首帧和尾帧锁定起点、终点与运动幅度。",
    tags: ["两张图", "转场", "人物连续性"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["首帧 + 尾帧", "124 帧", "单镜到底"],
    assets: ["首帧：人物在窗边", "尾帧：同一人物站在雨中街道"],
    params: [
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["关键帧", "首帧 + 尾帧"],
      ["声音", "自动生成"],
    ],
    steps: [
      "准备同一人物、同一服装的两张竖图，构图不要差太远。",
      "选择「首尾帧」，按顺序上传首帧和尾帧；套用示例只会填提示词与参数。",
      "提示词只写运动过程、镜头和环境声，不要写 <Picture 1>，首尾帧没有图片编号。",
      "如果人物服装或发型不一致，先统一参考图；关键帧本身的差异无法靠提示词完全修掉。",
    ],
    prompt: `Keyframe alignment: start exactly on the provided opening frame at 0.00 seconds and finish exactly on the provided closing frame at 5.17 seconds.

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. One continuous take from the window-side framing to the final rain-street framing. The woman pushes herself away from the windowsill, picks up a folded umbrella, crosses the room toward the door, and steps outside as the camera follows with a smooth handheld move. Keep her face, dark hair, clothing and body proportions identical throughout; rain, coat fabric and loose hair react naturally as she moves. The closing frame's position, posture and light direction resolve exactly at the end. One continuous take, no cut, no ghosting.

overall_soundscape: Ambient room tone transitions into steady rain and distant traffic.

non_diegetic_music: N/A`,
    promptZh: `关键帧对齐：第 0.00 秒精确使用提供的首帧，并在 5.17 秒精确结束于提供的尾帧。

integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。从开场窗边构图到结尾雨中街道构图的单镜连续拍摄。女人离开窗台，拿起一把折叠伞，穿过房间走向门口，并在镜头平稳的手持跟拍中走到室外。全程保持她的脸、深色头发、服装和身体比例完全一致；雨、外套面料和松散发丝随动作自然响应。结尾位置、姿态与光线方向精确落入尾帧。单镜连续拍摄，不剪切，不重影。

overall_soundscape: 室内环境声逐渐过渡为持续雨声和远处车流。

non_diegetic_music: N/A`,
    creative: {
      aspect: "9:16",
      megapixels: "1",
      customRes: true,
      customWidth: 736,
      customHeight: 1280,
      frames: "124",
      audio: "generate",
      cfg: "1",
    },
    note: "首尾帧适合“同一场景内完成一段运动”，不适合让角色瞬间换脸或换服装。",
  },
  {
    id: "short-drama-heroine-swap",
    index: "03",
    categories: ["character", "story"],
    workflow: "character",
    icon: "◉",
    tone: "rose",
    eyebrow: "视频换人",
    title: "短剧女主替换",
    summary: "保留参考视频的表演、机位、节奏和原声，把演员身份替换成你的人物参考。",
    tags: ["人物图", "参考视频", "原声保留"],
    difficulty: "推荐熟练后使用",
    vram: "8 GB 建议 INT4",
    duration: "跟随参考视频",
    ratio: "跟参考视频或 736×1280",
    recommended: ["Singularity Ref2VA INT8", "RefMod 1.0 完整换人", "音频沿用参考"],
    assets: ["人物正脸或半身照 1 张", "带表演与场景的参考视频 1 段", "可选：已烘焙角色 RefMod"],
    params: [
      ["工作流", "视频换人"],
      ["参考", "Picture 1 + Video 1"],
      ["音频", "沿用参考"],
      ["RefMod", "hero:1:1（可选）"],
    ],
    steps: [
      "先上传人物图，再上传表演参考视频；顺序决定 Picture 1、Video 1 和 Audio 1 的编号。",
      "想跨多个镜头保持同一角色，先在「角色一致性」里烘焙 RefMod；完整换人从 1.0 强度开始。",
      "套用示例后检查六段式提示词，把服装跟随原视频还是跟随人物图写清楚。",
      "参考视频有原声时保持「沿用参考」；若原视频无声，改为「自动生成」并补 <d>[Chinese] 台词</d>。",
    ],
    prompt: `subject_definitions:
<Video 1> is the source performance video for this editing task.
<Subject 1>: The young woman from <Picture 1>, keeping her exact face, eyes, eyebrows, nose, lips, skin tone, dark hair, body proportions, and clothing.

summary:
[video editing + reference generation + audio reuse] Replace the performer in <Video 1> with <Subject 1>, preserving the exact body choreography, facial timing, camera trajectory, environment, and lighting from <Video 1> while keeping the original soundtrack from <Audio 1>.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, identity, natural skin texture, hair, body proportions, and clothing fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): scene layout, lighting direction, camera movement, posture shifts, hand gestures, and lip-sync timing attribute_transfer from <Video 1>.
<Audio 1> (throughout [Shot 1]): original voice and ambient audio fully_preserved from <Audio 1>.

detailed_description:
[Shot 1] Live-action medium handheld shot matching the exact lens perspective, framing, and camera movement of <Video 1>. <Subject 1> stands in the same environment under the same practical lighting, performing the exact head turns, eye gaze shifts, shoulder motion, and hand gestures of the performer in <Video 1>. Her lips stay tightly synchronized with <Audio 1>, while her hair and clothing react naturally to each movement. Background surfaces, shadows, and depth remain consistent with <Video 1> throughout the shot.

overall_soundscape: Matches <Audio 1> verbatim with synchronized lip movement.

non_diegetic_music: N/A`,
    promptZh: `subject_definitions:
<Video 1> 是本次视频编辑的源表演视频。
<Subject 1>: 来自 <Picture 1> 的年轻女性，保持她准确的脸型、眼睛、眉毛、鼻子、嘴唇、肤色、深色头发、身体比例和服装。

summary:
[video editing + reference generation + audio reuse] 将 <Video 1> 中的表演者替换为 <Subject 1>，同时完整保留 <Video 1> 的身体动作编排、面部节奏、镜头轨迹、环境和光线，并沿用 <Audio 1> 的原始音轨。

retention_analysis:
<Subject 1> (throughout [Shot 1]): 脸、身份、自然皮肤纹理、头发、身体比例和服装 fully_preserved from <Picture 1>。
<Video 1> (throughout [Shot 1]): 场景布局、光线方向、镜头运动、姿态变化、手势和口型同步节奏 attribute_transfer from <Video 1>。
<Audio 1> (throughout [Shot 1]): 原始人声和环境声 fully_preserved from <Audio 1>。

detailed_description:
[Shot 1] 实拍中景手持镜头，匹配 <Video 1> 的镜头透视、构图和运镜。<Subject 1> 站在与原视频相同的环境中，处于同样的实用光线下，完成与 <Video 1> 表演者一致的头转动、视线变化、肩部动作和手势。她的嘴唇与 <Audio 1> 保持紧密同步，头发和衣物随每个动作自然反应。背景表面、阴影和空间深度始终与 <Video 1> 一致。

overall_soundscape: 与 <Audio 1> 完全一致，并对白口型同步。

non_diegetic_music: N/A`,
    creative: {
      aspect: "9:16",
      megapixels: "1",
      customRes: true,
      customWidth: 736,
      customHeight: 1280,
      frames: "124",
      audio: "forced",
      cfg: "1",
    },
    note: "参考视频不要有遮挡脸部的字幕条、贴纸或大面积运动模糊；会明显降低换人稳定性。",
  },
  {
    id: "dance-motion-reference",
    index: "04",
    categories: ["character"],
    workflow: "reference",
    icon: "▣",
    tone: "violet",
    eyebrow: "参考生视频",
    title: "动作、造型与声音参考",
    summary: "人物图提供造型，无声舞蹈视频提供动作与镜头，独立音频提供节奏和氛围。",
    tags: ["多参考", "动作迁移", "音频参考"],
    difficulty: "进阶",
    vram: "8 GB 建议短片段",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["3 个参考", "音频自动生成", "动作视频保持无声"],
    assets: ["人物造型图 1 张", "无原声动作视频 1 段", "音频参考 1 段"],
    params: [
      ["参考", "Picture 1 + Video 1 + Audio 1"],
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["音频", "自动生成"],
    ],
    steps: [
      "动作视频尽量裁短到 3–6 秒，并去掉原声，避免与独立音频的编号混淆。",
      "按人物图、动作视频、音频的顺序上传，对应 <Picture 1>、<Video 1>、<Audio 1>。",
      "提示词里分别写清人物、动作、镜头和音频各自参考什么，不要把“参考生视频”写成换人。",
      "如果成片只复制动作视频、不采用人物图，减少动作视频占比或换更清晰的人物正脸图。",
    ],
    prompt: `subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the same face, skin tone, hairstyle, outfit silhouette, fabric colors, and body proportions.
<Video 1>: Motion, choreography, framing and camera rhythm reference only.
<Audio 1>: Rhythm, energy and instrumentation reference only.
<Scene 1>: A clean industrial dance studio with pale grey walls and a polished concrete floor.

summary:
[reference generation + audio reference] A continuous 5-second dance performance of <Subject 1> in <Scene 1>, transferring the choreography, body rhythm, and camera energy from <Video 1> while using <Audio 1> as the rhythm and atmosphere reference.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hairstyle, outfit design, colors, and body proportions fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): choreography timing, weight shifts, hand accents, travel direction, and camera rhythm attribute_transfer from <Video 1>.
<Audio 1> (throughout [Shot 1]): tempo, instrumentation, and overall energy weak_reference from <Audio 1>.

detailed_description:
[Shot 1] Live-action vertical dance video with a 35mm lens at chest height. <Subject 1> starts with feet apart and shoulders relaxed, then hits the first sharp arm accent, shifts weight into a low side step, spins once, and settles into the final pose. Cloth and hair follow each turn with natural drag. The camera makes a small handheld orbit to the right, keeping the full body visible against the pale studio wall and polished floor. Neutral side light, honest fabric texture, no on-screen text.

overall_soundscape: A clean studio room tone, subtle shoe squeaks on concrete and cloth movement.

non_diegetic_music: Use the rhythm, instrumentation, and energy of <Audio 1> without copying any spoken words.`,
    promptZh: `subject_definitions:
<Subject 1>: 来自 <Picture 1> 的舞者，保持相同的脸、肤色、发型、服装轮廓、面料颜色和身体比例。
<Video 1>: 仅作为动作、编排、构图与镜头节奏参考。
<Audio 1>: 仅作为节奏、能量与器乐参考。
<Scene 1>: 干净的工业风舞蹈室，浅灰色墙面和抛光混凝土地面。

summary:
[reference generation + audio reference] <Subject 1> 在 <Scene 1> 中完成一段连续 5 秒的舞蹈表演，从 <Video 1> 迁移动作编排、身体节奏和镜头能量，并使用 <Audio 1> 作为节奏与氛围参考。

retention_analysis:
<Subject 1> (throughout [Shot 1]): 脸、发型、服装设计、颜色和身体比例 fully_preserved from <Picture 1>。
<Video 1> (throughout [Shot 1]): 动作编排时间点、重心转移、手部强调、移动方向和镜头节奏 attribute_transfer from <Video 1>。
<Audio 1> (throughout [Shot 1]): 速度、器乐和整体能量 weak_reference from <Audio 1>。

detailed_description:
[Shot 1] 实拍竖版舞蹈视频，35mm 镜头位于胸口高度。<Subject 1> 双脚分开、肩膀放松开始，随后完成第一次利落的手臂强调，重心切到低侧步，旋转一圈，最后落到结束姿态。衣物和头发在每次转身时自然拖曳。镜头向右做小幅手持环绕，保持全身可见，背景是浅色舞蹈室墙面和抛光地面。中性侧光，真实面料质感，画面无文字。

overall_soundscape: 干净的舞蹈室底噪、鞋底与混凝土的轻微摩擦声，以及衣物摆动。

non_diegetic_music: 使用 <Audio 1> 的节奏、器乐和能量，但不复制任何人声台词。`,
    creative: {
      aspect: "9:16",
      megapixels: "1",
      customRes: true,
      customWidth: 736,
      customHeight: 1280,
      frames: "124",
      audio: "generate",
      cfg: "1",
    },
    note: "如果动作视频自带原声，它会先占用 <Audio 1>；再上传独立音频时编号会顺延。最稳妥是使用无声动作视频。",
  },
  {
    id: "rain-cafe-storyboard",
    index: "05",
    categories: ["cinematic", "story"],
    workflow: "storyboard",
    icon: "▤",
    tone: "blue",
    eyebrow: "短剧分镜",
    title: "雨夜咖啡馆 · 三镜短剧",
    summary: "3 秒建立环境、5 秒人物入座、4 秒情绪收尾，每镜单独提示词与时长。",
    tags: ["三镜", "角色一致", "约 12.7 秒"],
    difficulty: "进阶",
    vram: "8 GB 可分段跑",
    duration: "约 12.7 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["分镜逐镜渲染", "同一 RefMod", "不要一次生成 30 秒"],
    assets: ["可选：同一角色的 RefMod", "无需上传素材也可先生成"],
    params: [
      ["镜头", "3 镜"],
      ["时长", "3 + 5 + 4 秒"],
      ["总帧数", "304"],
      ["承接", "后两镜链式衔接"],
    ],
    steps: [
      "套用示例后进入第 3 步，可直接看到三镜文字、时长与承接开关。",
      "要做连续角色短剧，先在「角色一致性」烘焙一个 RefMod，再给三镜填同一个名称。",
      "逐镜检查动作是否能在规定时长内完成；对白镜头按每秒 2–3 个词控制台词长度。",
      "先跑低分辨率看剪辑节奏，再统一放大；不要把 30 秒剧情塞进一个单镜提示词。",
    ],
    prompt: "Live-action short drama, consistent character identity, cool rainy-night palette, warm tungsten cafe practicals, restrained handheld camera, natural skin and fabric texture.",
    promptZh: "实拍短剧，角色身份一致，冷色雨夜色调，温暖的钨丝咖啡馆实用光，克制的手持镜头，自然的皮肤与布料质感。",
    storyboard: STORYBOARD_SHOTS,
    creative: {
      aspect: "16:9",
      megapixels: "1",
      customRes: true,
      customWidth: 1280,
      customHeight: 736,
      frames: "124",
      audio: "generate",
      cfg: "1",
      storyboardEnabled: true,
      storyboard: STORYBOARD_SHOTS,
    },
    note: "故事板会把每镜作为独立任务连续渲染，镜头之间是硬切；需要无缝连续时用「视频续写」。",
  },
  {
    id: "clip-continuation",
    index: "06",
    categories: ["story"],
    workflow: "extend",
    icon: "↠",
    tone: "lime",
    eyebrow: "视频续写",
    title: "转身之后 · 无缝续写",
    summary: "从已有视频最后一帧继续人物转身与雨停后的动作，同时保持服装、空间和音轨连续。",
    tags: ["已有视频", "无缝衔接", "10 秒+ 拆分"],
    difficulty: "进阶",
    vram: "8 GB 建议 124 帧一段",
    duration: "新增 5.2 秒",
    ratio: "跟源视频或 1280×736",
    recommended: ["锚定 39 帧", "输出 124 帧", "自动音频"],
    assets: ["前续视频 1 段（MP4 / MOV / WEBM / MKV）"],
    params: [
      ["新增帧数", "124"],
      ["锚定长度", "39 帧"],
      ["音频", "自动生成"],
      ["软引导", "默认关闭"],
    ],
    steps: [
      "选择「视频续写」，上传要承接的 MP4；套用示例只预填参数，不会伪造源文件。",
      "默认锚定 39 帧、新增 124 帧；源视频太长时只取结尾一段更稳。",
      "提示词从上一段结束时的动作继续写，不要重新交代已经发生的剧情。",
      "需要搭配局部重绘时开启「软引导」；故事板与续写不能同时使用。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Continue seamlessly from the final frame of the source clip. The same young woman in the dark green raincoat turns away from the cafe window, lifts her umbrella, and steps from the covered doorway into the light rain. Keep her face, damp hair, clothing, body proportions, the street layout, and the existing light direction unchanged. The camera follows her turn with a small handheld move, then settles as she walks a few steps along the wet pavement. Rain has eased but water still drips from the awning; reflections move naturally under her feet.

overall_soundscape: Continue the existing rain ambience without a reset, add close footsteps in shallow water, a soft umbrella opening click, and distant traffic.

non_diegetic_music: N/A`,
    promptZh: `integrated_multimodal_description: [Shot 1] 从源视频最后一帧无缝继续。穿深绿色雨衣的同一名年轻女性转身离开咖啡馆橱窗，撑起雨伞，从有顶棚的门口走进小雨中。保持她的脸、湿润的头发、服装、身体比例、街道布局和现有光线方向不变。镜头以小幅手持运动跟随她转身，随后在她沿湿漉漉的人行道走出几步时稳定下来。雨势已减弱，但雨棚仍有水滴落下；她脚下的倒影自然移动。

overall_soundscape: 无重置地延续现有雨声，加入浅水中的近距离脚步、雨伞撑开的轻响和远处车流。

non_diegetic_music: N/A`,
    creative: {
      aspect: "16:9",
      megapixels: "1",
      customRes: true,
      customWidth: 1280,
      customHeight: 736,
      frames: "124",
      audio: "generate",
      cfg: "1",
      extendFrames: "39",
      extendAt: "",
      extendNoAudio: false,
      extendSoft: false,
    },
    note: "续写适合同一场景内延续动作。若要换场景或换机位，改用新的文生视频或短剧分镜。",
  },
  {
    id: "portrait-outfit-swap",
    index: "07",
    categories: ["character", "image"],
    workflow: "image",
    icon: "▧",
    tone: "cyan",
    eyebrow: "图片创作 · 换装",
    title: "人物图 + 服装图试衣",
    summary: "第 1 张图锁定人物身份，第 2 张图提供上衣、下装、鞋和配饰，生成新的整套造型。",
    tags: ["两张图", "换装", "2 MP 起步"],
    difficulty: "入门",
    vram: "8 GB 用 INT4",
    duration: "单张 PNG",
    ratio: "3:4 · 2.0 MP",
    recommended: ["H3-Image INT4", "2 MP 日常", "INT8 成稿"],
    assets: ["人物正脸或半身照 1 张", "服装参考图 1 张"],
    params: [
      ["参考", "Picture 1 + Picture 2"],
      ["尺寸", "3:4 · 2 MP"],
      ["步数", "默认 6 步 PDD（可调）"],
      ["输出", "PNG"],
    ],
    steps: [
      "选择「图片创作」，按顺序上传人物图和服装图。",
      "先用 2 MP 试脸和服装结构；确认后再切 4 MP、6 MP 或 8 MP，8 GB 不建议直接 16 MP。",
      "提示词只描述最终画面，不要写“把原图改成”；要让 <Picture 2> 明确负责服装。",
      "当前是参考图整体重生成，不是像素级锁脸；换装后必须检查脸型、手指、衣领与鞋。",
    ],
    prompt: "Editorial full-body photograph of the person from <Picture 1> wearing the complete outfit from <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone, hairstyle, and natural body proportions from <Picture 1>. Transfer the exact top, bottom, shoes, color palette, fabric texture, layering, and visible accessories from <Picture 2>. Neutral standing pose with relaxed shoulders, photographed against a clean light grey seamless studio backdrop. Soft neutral window light from the front left, 50mm lens at eye level, honest skin texture and fabric weave, full body visible head to toe, no watermark or extra people.",
    promptZh: "编辑风格全身照片：人物来自 <Picture 1>，穿着 <Picture 2> 中的完整服装。保持 <Picture 1> 的精确面部结构、眼睛、眉毛、鼻子、嘴唇、肤色、发型和自然身体比例。转移 <Picture 2> 中的上衣、下装、鞋、配色、面料质感、层次和可见配饰。人物以放松的站姿站在干净的浅灰色无缝影棚背景前，由左前方柔和的中性窗光照明，使用 50mm 镜头、平视机位。全身从头到脚完整可见，真实的织物纹理与皮肤质感，无水印或多余人物。",
    creative: {
      aspect: "3:4",
      megapixels: "2",
      customRes: false,
      frames: "124",
      audio: "none",
      cfg: "1",
    },
    note: "参考图整体重生成，不保证每一颗痣或每根头发完全一致；重要商业稿请多出几张再挑。",
  },
  {
    id: "portrait-scene-swap",
    index: "08",
    categories: ["character", "image"],
    workflow: "image",
    icon: "◎",
    tone: "indigo",
    eyebrow: "图片创作 · 换脸海报",
    title: "人物 + 场景电影海报",
    summary: "人物图提供身份，场景图提供构图、服装气质与光线，重建成一张电影感人物海报。",
    tags: ["两张图", "氛围重建", "海报"],
    difficulty: "进阶",
    vram: "8 GB 用 INT4",
    duration: "单张 PNG",
    ratio: "2:3 · 2.0 MP",
    recommended: ["人物图清晰", "场景图低干扰", "先 2 MP 再放大"],
    assets: ["人物正脸图 1 张", "无文字的场景/构图参考图 1 张"],
    params: [
      ["参考", "Picture 1 + Picture 2"],
      ["尺寸", "2:3 · 2 MP"],
      ["模型", "H3-Image INT4"],
      ["输出", "PNG"],
    ],
    steps: [
      "人物图尽量只保留一个人，避免多人合照；场景图不要带字幕、水印或复杂文字。",
      "上传顺序固定为人物图、场景图，提示词中分别引用 <Picture 1> 和 <Picture 2>。",
      "提示词要说明哪些来自人物图、哪些来自场景图；不写清时模型容易把两张图平均混合。",
      "这张是“参考重建式换脸”，不是像素级 FaceFusion；发型、脸型和表情会受场景视角影响。",
    ],
    prompt: "Cinematic vertical poster photograph of the person from <Picture 1>, naturally integrated into the environment, camera angle, pose, outfit direction, and practical lighting of <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone, and hairstyle of <Picture 1>; let <Picture 2> define the location, atmosphere, color palette, framing, and mood. Candid half-body composition, slight natural handheld feel, flat practical light with honest shadows, 35mm lens, visible natural skin pores and real fabric texture, restrained film grain, no typography, no watermark, no extra people.",
    promptZh: "电影感竖版海报摄影：人物来自 <Picture 1>，自然融入 <Picture 2> 的环境、机位、姿态方向、服装气质和实用光线。保持 <Picture 1> 的精确面部结构、眼睛、眉毛、鼻子、嘴唇、肤色和发型；让 <Picture 2> 定义地点、氛围、配色、构图和情绪。抓拍式半身构图，轻微自然手持感，平实光线与真实阴影，35mm 镜头，可见自然皮肤毛孔和真实面料纹理，克制的胶片颗粒，无排版文字、无水印、无多余人物。",
    creative: {
      aspect: "2:3",
      megapixels: "2",
      customRes: false,
      frames: "124",
      audio: "none",
      cfg: "1",
    },
    note: "想保留原照片背景和像素时，应该使用带画布与遮罩的兼容局部重绘流程；当前主入口是整图参考重建。",
  },
  {
    id: "finish-upscale",
    index: "09",
    categories: ["upscale"],
    workflow: "upscale",
    icon: "⤢",
    tone: "slate",
    eyebrow: "独立超分",
    title: "成片 2× 放大",
    summary: "不加载主模型，直接把已生成的图片或视频放大；视频保留原 FPS 和音轨。",
    tags: ["RelayVSR", "SeedVR2 3B", "保留音轨"],
    difficulty: "入门",
    vram: "8 GB 首选 RelayVSR",
    duration: "跟随源文件",
    ratio: "原画幅 ×2",
    recommended: ["RelayVSR x2", "SeedVR2 3B 短片段", "不要选 7B"],
    assets: ["已有图片：PNG / JPG / WEBP / BMP", "或视频：MP4 / MOV / WEBM / MKV"],
    params: [
      ["模型", "RelayVSR x2"],
      ["量化", "auto"],
      ["输出", "视频 MP4 · 图片原格式"],
      ["音轨 / FPS", "保留"],
    ],
    steps: [
      "选择「独立超分」，上传作品库下载的成片或自己的本地素材。",
      "8 GB 显卡先用 RelayVSR x2；想加强皮肤和织物纹理时，图片或短片再试 SeedVR2 3B。",
      "视频先放大 3–5 秒片段检查运动和面纹，再跑整段；不要直接在 8 GB 上选 SeedVR2 7B。",
      "输出会保留原 FPS 与音轨；如果源文件已经很模糊，超分只能补纹理，不能恢复不存在的细节。",
    ],
    prompt: "",
    creative: {
      upscaler: "relayvsr",
      upscaleScale: "2",
      upscaleQuant: "auto",
      upscaleSeed: "123",
      upscaleDetail: "1",
      upscaleInterval: "15",
    },
    note: "图片或短片想更强调细节可选 SeedVR2 3B；长视频和 8 GB 显卡优先 RelayVSR。",
  },
];

export function examplePromptForCopy(example, language = "en") {
  if (!example) return "";
  const mode = ["zh", "en", "both"].includes(language) ? language : "en";
  const variant = (english, chinese) => {
    const en = String(english || "").trim();
    const zh = String(chinese || "").trim();
    if (mode === "zh") return zh || en;
    if (mode === "en") return en || zh;
    if (en && zh && en !== zh) {
      return `【中文版】\n${zh}\n\n【English】\n${en}`;
    }
    return en || zh;
  };
  if (Array.isArray(example.storyboard) && example.storyboard.length) {
    return example.storyboard
      .map((shot, index) => (
        `[镜头 ${index + 1} · ${shot.seconds} 秒]\n${variant(shot.prompt, shot.promptZh)}`
      ))
      .join("\n\n");
  }
  return variant(example.prompt, example.promptZh);
}
