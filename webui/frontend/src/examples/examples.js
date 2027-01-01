export const EXAMPLE_CATEGORIES = [
  { id: "all", label: "全部案例" },
  { id: "cinematic", label: "电影感镜头" },
  { id: "character", label: "人物一致性" },
  { id: "story", label: "剧情与续写" },
  { id: "image", label: "图片创作" },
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

const PRODUCT_STORYBOARD_SHOTS = [
  {
    prompt: "Wide establishing shot on a dark slate studio set. A matte black rectangular perfume bottle stands centered on a wet stone slab, cool cyan rim light from behind and a soft warm key from camera left. Slow push-in starts from the wide framing. Expose the bottle as the clear hero with clean negative space.",
    promptZh: "暗色石台棚拍全景建立镜头。一只哑光黑色方形香水瓶立在湿润石板中央，后方冷青轮廓光与左前方柔和暖主光。从全景开始缓慢推近，产品作为明确主体，画面留白干净。",
    seconds: 3,
    chain: false,
  },
  {
    prompt: "Medium hero shot with a slow orbit to the right. The bottle stays centered while reflections slide across the wet stone, water beads glint along the edges and a thin ribbon of mist drifts behind. Keep product geometry, label area and logo placement identical to the previous shot.",
    promptZh: "中景英雄镜头，镜头向右缓慢环绕。香水瓶保持居中，倒影在湿石上滑动，边缘水珠闪光，一缕薄雾在后方飘过。保持产品几何、标签区域与 logo 位置和上一镜一致。",
    seconds: 5,
    chain: true,
  },
  {
    prompt: "Macro close-up on the bottle shoulder and cap. Crisp edge highlights, fine glass thickness and etched texture are readable in shallow depth of field. Camera drifts slightly up and settles; lighting direction and cool rim light stay unchanged.",
    promptZh: "瓶肩与瓶盖的微距特写。浅景深下清晰呈现边缘高光、玻璃厚度与蚀刻纹理。镜头轻微上移后停稳，光线方向与冷色轮廓光保持不变。",
    seconds: 3,
    chain: true,
  },
  {
    prompt: "Pull back to a lifestyle tabletop: the same bottle stands beside a folded linen cloth on the wet stone, morning window light mixing with the cool rim. The camera slowly retreats and stops on a balanced final composition suitable for a clean cut.",
    promptZh: "拉远到生活方式桌面：同一只香水瓶立在湿石台上，旁边放着折叠亚麻布，清晨窗光与冷色轮廓光交汇。镜头缓慢后拉，停在构图的稳定收尾画面。",
    seconds: 4,
    chain: true,
  },
];

const DIALOGUE_STORYBOARD_SHOTS = [
  {
    prompt: "Two-shot establishing a warm cafe table by a rain-streaked window. The woman sits on the left and the man on the right, at a natural distance with clear eyelines; keep their left/right screen positions consistent. Soft tungsten practical light, shallow depth of field, calm room tone.",
    promptZh: "双人镜头建立雨窗边温暖的咖啡馆桌面。女人坐在左侧，男人坐在右侧，两人距离自然、视线清晰；保持左右画面位置一致。柔和钨丝灯光，浅景深，安静室内底噪。",
    seconds: 3,
    chain: false,
  },
  {
    prompt: "Medium close-up on the woman on the left. She exhales, looks up at the man across the table and (S1) says in a tired, relieved voice: <d>[English] You finally came. I waited so long.</d> Keep the camera steady, focus on her eyes and let lip movement match the line.",
    promptZh: "左侧女人的中近景。她呼出一口气，抬头看向桌子对面的男人，（S1）用疲惫又释然的语气说：<d>[Chinese]你终于来了，我等了你很久。</d> 镜头保持稳定，焦点落在她的眼睛上，口型贴合台词。",
    seconds: 3,
    chain: true,
  },
  {
    prompt: "Listener reaction shot on the man across the table. He listens without interrupting, gives a small nod, lowers his gaze for a beat and breathes out as he prepares to answer. Same lens character, warm practical light and rain window background.",
    promptZh: "倾听反应镜头，对准桌子对面的男人。他没有打断，安静听完，轻轻点头，垂眼停顿一拍后呼气，准备回答。保持相同镜头质感、暖色实用光和雨窗背景。",
    seconds: 2,
    chain: true,
  },
  {
    prompt: "Reverse-angle medium close-up on the man on the right with matched lens and light direction. He looks across the table and (S2) says in a quiet, steady voice: <d>[English] I know. Let's fix it together.</d> Natural breathing and a small hand gesture on the table; screen direction stays matched.",
    promptZh: "反打中近景，对准右侧男人，镜头焦段与光线方向与前一镜匹配。他看向桌子对面，（S2）用平静而坚定的声音说：<d>[Chinese]我知道。我们一起把它解决。</d> 自然呼吸，桌面上一个简短手势，画面方向保持一致。",
    seconds: 3,
    chain: true,
  },
  {
    prompt: "Return to a two-shot over-the-shoulder framing as both characters share a small relieved smile. The woman rests her hands around her cup; the man leans back slightly. Keep eyelines, positions and warm window light continuous; no new characters enter.",
    promptZh: "回到双人过肩构图，两人都露出轻微的释然笑意。女人双手拢着杯子，男人略微靠回椅背。保持视线、位置与温暖窗光连续，不出现新人物。",
    seconds: 2,
    chain: true,
  },
  {
    prompt: "Hold on the quiet two-shot. Rain trails down the window, cups settle on the table and room tone lingers for a beat before the cut. Camera stops moving; exposure, eyelines and character positions remain unchanged.",
    promptZh: "停留在安静的双人构图上。雨水沿窗玻璃滑落，杯子在桌面上静止，室内底噪停留一拍再切出。镜头停止运动，曝光、视线与人物位置保持不变。",
    seconds: 2,
    chain: true,
  },
];

const ACTION_STORYBOARD_SHOTS = [
  {
    prompt: "Wide establishing shot at the mouth of a rain-slick alley at night. The runner crouches at the left side of frame with clear space to move left-to-right; neon signage and wet pavement establish the path and practical lighting. Hold the wide framing for one beat.",
    promptZh: "雨夜湿滑巷口的全景建立镜头。奔跑者在画面左侧压低重心，给出清晰的从左到右移动空间；霓虹招牌与湿路面交代路线和实际光源。全景停留一拍。",
    seconds: 2,
    chain: false,
  },
  {
    prompt: "Side tracking shot following the runner at speed. Keep subject size steady, screen direction strictly left-to-right and motion path continuous; neon reflections slide across wet walls, rain streaks cut through backlight.",
    promptZh: "侧面跟拍镜头，以相近速度跟随奔跑者。保持人物大小稳定，画面方向严格从左到右，运动路径连续；霓虹倒影在湿墙面上滑动，雨丝穿过逆光。",
    seconds: 2,
    chain: true,
  },
  {
    prompt: "Closer impact shot as the runner plants a foot and pushes off through a shallow puddle beside a metal stall. Show force, weight transfer and water displacement; camera moves in with a short handheld push, no cut or teleport.",
    promptZh: "更近的冲击镜头：奔跑者踩实一脚，从金属摊位旁的浅水洼蹬地发力。呈现力量、重心转移与积水飞溅；镜头手持短促推近，不剪切、不跳变。",
    seconds: 2,
    chain: true,
  },
  {
    prompt: "Low detail insert on the shoe striking the puddle: water arcs outward, droplets catch neon light, asphalt texture and soaked fabric hem are sharp and readable. Shallow depth of field, short shutter feel.",
    promptZh: "低机位细节特写：鞋底踏进浅水洼，水花向外弧线飞溅，水滴被霓虹照亮，沥青纹理与湿透的衣角清晰可辨。浅景深，短快门观感。",
    seconds: 2,
    chain: true,
  },
  {
    prompt: "Medium close-up reaction on the runner's face while still moving: breath quickens, rain beads on skin, eyes fixed on the alley exit ahead. Keep forward momentum and frame-to-frame lighting continuous.",
    promptZh: "奔跑中的人物面部中近景反应镜头：呼吸变急，雨珠挂在皮肤上，目光锁定前方巷口出口。保持前进惯性与帧间光线连续。",
    seconds: 2,
    chain: true,
  },
  {
    prompt: "Recovery shot at the end of the alley: the runner slows, lands the final step and settles into a stable crouched-ready pose. Camera decelerates and stops; clean final composition with room for a continuation cut.",
    promptZh: "巷尾收束镜头：奔跑者减速、落脚并稳定在蓄势姿态。镜头减速停稳，最终构图干净，为下一段留出衔接空间。",
    seconds: 2,
    chain: true,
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
    cover: "/static/example-covers/neon-courier.webp",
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
    cover: "/static/example-covers/window-to-rain-street.webp",
    index: "02",
    categories: ["character"],
    workflow: "frames",
    icon: "⇥",
    tone: "amber",
    eyebrow: "首尾帧",
    title: "窗边到雨街",
    summary: "同一角色从室内窗边起身走到雨中街道，用首帧和尾帧锁定起点、终点与运动幅度。",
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
    cover: "/static/example-covers/short-drama-heroine-swap.webp",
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
    cover: "/static/example-covers/dance-motion-reference.webp",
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
    cover: "/static/example-covers/rain-cafe-storyboard.webp",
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
    cover: "/static/example-covers/clip-continuation.webp",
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
    cover: "/static/example-covers/portrait-outfit-swap.webp",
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
    cover: "/static/example-covers/portrait-scene-swap.webp",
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
    cover: "/static/example-covers/finish-upscale.webp",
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
  {
    id: "voiceover-convenience-store",
    cover: "/static/example-covers/voiceover-convenience-store.webp",
    index: "10",
    categories: ["cinematic", "story"],
    workflow: "text",
    icon: "✦",
    tone: "teal",
    eyebrow: "文生视频 · 对白口播",
    title: "便利店雨夜口播",
    summary: "9:16 近景口播镜头：主角对着镜头说一句台词，带 (S1) 标记、逐字台词和自然环境声。",
    tags: ["无素材", "对白口播", "9:16"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["单镜口播", "(S1) + <d> 台词", "CFG 1.0"],
    assets: ["无需上传素材"],
    params: [
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["声音", "自动生成"],
      ["台词", "(S1) + <d>[Chinese]</d>"],
    ],
    steps: [
      "选择「文生视频」，直接套用本示例即可得到口播提示词与竖屏参数。",
      "把 <d>[Chinese] 后面那句台词换成你想说的话，每秒控制在 2–3 个字。",
      "口播镜头用近景或半身，机位稳定在眼平线；句尾留半拍停顿更像真实说话。",
      "台词过长会挤掉停顿，必要时拆成两段或改用短剧分镜。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Live-action 9:16 vertical close-up talking-head shot outside a convenience store on a rainy night. A young woman in a damp dark hoodie stands under the store awning, cool white light from the glass door behind her and warm street reflections on the wet pavement. The camera is a smartphone or 35mm lens at eye level in a half-body composition with a subtle handheld breath, focus locked on her eyes. She looks into the lens, exhales, and (S1) says in a tired, relieved voice: <d>[English] You finally came. I waited so long.</d> After the line she holds a short pause and blinks once.
overall_soundscape: Steady rain on the awning, a low refrigerator hum from inside the store, soft breathing and clothing rustle, and a close microphone presence.
non_diegetic_music: N/A`,
    promptZh: `integrated_multimodal_description: [Shot 1] 实拍 9:16 竖屏近景口播，雨夜便利店门口。一位年轻女孩穿着被雨打湿的深色卫衣站在屋檐下，身后便利店玻璃门透出冷白灯光，湿路面映出暖色街灯。手机或 35mm 镜头位于眼平线，半身构图，轻微手持呼吸感，焦点锁在她的眼睛上。她看向镜头，轻轻呼出一口气，（S1）用疲惫又释然的语气说：<d>[Chinese]你终于来了，我等了你很久。</d> 说完后停顿片刻并眨眼一次。
overall_soundscape: 雨点打在雨棚上的持续声，店内冰柜的低频嗡鸣，轻微的呼吸与衣物摩擦声，人声靠前清晰。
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
    note: "写“说话”时必须带 (S1) 与 <d>[语种]台词</d>；只写台词不加标签容易得到乱码音频。",
  },
  {
    id: "perfume-studio-ad",
    cover: "/static/example-covers/perfume-studio-ad.webp",
    index: "11",
    categories: ["cinematic"],
    workflow: "text",
    icon: "✦",
    tone: "amber",
    eyebrow: "文生视频 · 产品广告",
    title: "黑香水棚拍广告",
    summary: "黑色香水瓶在湿润石台上缓慢旋转，冷色轮廓光与克制配乐，稳定输出可用的商业镜头。",
    tags: ["无素材", "产品广告", "16:9"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["缓慢环绕", "冷色轮廓光", "CFG 1.0"],
    assets: ["无需上传素材"],
    params: [
      ["画幅", "1280×736"],
      ["帧数", "124"],
      ["声音", "自动生成"],
      ["镜头", "缓慢环绕推近"],
    ],
    steps: [
      "选择「文生视频」，套用后得到 16:9 产品广告提示词与参数。",
      "把主体从香水瓶换成自己的产品，并保留材质、结构、logo 位置和光线描述。",
      "产品广告不要写画面文字，避免模型生成乱码；文案留到后期叠加。",
      "先低分辨率确认旋转方向与高光，再提高像素或切 INT8 出成稿。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Premium product commercial, one continuous take in a dark stone studio. A matte black rectangular perfume bottle stands on a wet slate slab, water beads catching a cool cyan rim light from behind and a soft warm key from camera left. The bottle begins facing the lens, then the camera performs a slow, smooth orbit to the right and a slight push-in, revealing the sharp edges, etched logo area, glass shoulder and reflections sliding across the wet stone. A thin ribbon of mist drifts behind the bottle. 90mm macro lens, shallow depth of field, crisp material texture, clean dark background, restrained composition, no on-screen text, no extra objects.
overall_soundscape: A quiet studio room tone with a soft glass settle and a single low airy swell as the camera pushes in.
non_diegetic_music: A restrained low synth pulse with sparse soft clicks, staying under the ambience.`,
    promptZh: `integrated_multimodal_description: [Shot 1] 高端产品广告，暗色石台棚拍单镜连续拍摄。一只哑光黑色方形香水瓶立在湿润的石板上，水珠反射来自后方的冷青色轮廓光和左前方的柔和暖主光。香水瓶初始正对镜头，随后镜头向右缓慢平稳环绕并轻微推近，依次呈现锋利边缘、蚀刻 logo 区域、玻璃肩线与在湿石上滑动的倒影。瓶后方飘过一缕薄雾。90mm 微距镜头，浅景深，材质纹理清晰，干净的深色背景，构图克制，画面无文字，无多余物体。
overall_soundscape: 安静的棚拍环境底噪，瓶身轻放声，以及推近时一声低柔的空气感起伏。
non_diegetic_music: 低音量的合成器脉冲与稀疏轻点，始终压在环境声之下。`,
    creative: {
      aspect: "16:9",
      megapixels: "1",
      customRes: true,
      customWidth: 1280,
      customHeight: 736,
      frames: "124",
      audio: "generate",
      cfg: "1",
    },
    note: "商业产品镜头优先保证产品几何、高光和材质稳定；镜面高光应随运动自然移动，不要瞬移或闪烁。",
  },
  {
    id: "window-first-frame",
    cover: "/static/example-covers/window-first-frame.webp",
    index: "12",
    categories: ["cinematic", "character"],
    workflow: "frames",
    icon: "⇥",
    tone: "amber",
    eyebrow: "首尾帧 · 首帧动画",
    title: "窗边起身（仅首帧）",
    summary: "只锁定开头画面，让人物从窗边静止姿态自然启动、转身走向房门。",
    tags: ["一张图", "首帧", "动作启动"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["仅首帧", "124 帧", "单镜到底"],
    assets: ["首帧：人物站在窗边"],
    params: [
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["关键帧", "仅首帧"],
      ["声音", "自动生成"],
    ],
    steps: [
      "选择「首尾帧」，只上传一张首帧图，不需要尾帧。",
      "提示词只写从首帧开始的运动和镜头，不要写 <Picture 1>，首尾帧没有图片编号。",
      "首帧决定了人物外观和房间布局，不要在提示词里额外改服装或换场景。",
      "需要指定最终画面时，改用「首尾转场」并补上尾帧图。",
    ],
    prompt: `Keyframe alignment: the provided opening frame is the exact first frame at 0.00 seconds.

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. A young woman stands by a wooden-framed window in soft morning light, one hand resting on the sill. She takes a small breath, pushes away from the sill, turns toward the right side of the room and walks steadily to the door. The camera slowly pushes in and arcs gently to her side, keeping her face, hairstyle, knit cardigan, trousers and the room layout identical to the opening frame. Her hair and cardigan hem move naturally with each step; the window light stays in the same direction. One continuous take, no cut, no subject change.
overall_soundscape: Quiet morning room tone with distant birds, soft barefoot or sock footsteps on the wooden floor, light fabric rustle and one quiet exhale.
non_diegetic_music: N/A`,
    promptZh: `关键帧对齐：提供的首帧就是第 0.00 秒的精确第一帧。

integrated_multimodal_description: [Shot 1] 在提供的首帧上精确开始。清晨柔光里，一位年轻女性站在木框窗边，一只手搭在窗台上。她轻轻吸了一口气，离开窗台，转向画面右侧的房门并稳步走去。镜头缓慢推近并轻微弧形绕到她的侧前方，保持她的脸、发型、针织开衫、长裤和房间布局与首帧完全一致。头发和开衫下摆随步伐自然摆动，窗光方向保持不变。单镜连续拍摄，不剪切、不更换主体。
overall_soundscape: 安静的清晨室内底噪与远处鸟鸣，木地板上轻柔的脚步声，轻微衣物摩擦与一次轻缓呼气。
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
    note: "只传首帧时，模型会从首帧状态开始自由延展结尾；动作要能在 5 秒内完成，不要安排太长的位移。",
  },
  {
    id: "seamless-rain-loop",
    cover: "/static/example-covers/seamless-rain-loop.webp",
    index: "13",
    categories: ["cinematic"],
    workflow: "frames",
    icon: "⇥",
    tone: "amber",
    eyebrow: "首尾帧 · 无缝循环",
    title: "雨夜霓虹无缝循环",
    summary: "同一张图同时作为首帧和尾帧，让雨滴、积水反光和霓虹光晕循环流动，适合做循环背景。",
    tags: ["同一张图", "循环", "环境微动"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["同图首尾帧", "固定机位", "124 帧"],
    assets: ["同一张雨夜街景图上传首帧和尾帧", "画面内没有必须完成动作的人物"],
    params: [
      ["画幅", "1280×736"],
      ["帧数", "124"],
      ["关键帧", "同一张图作首帧 + 尾帧"],
      ["声音", "自动生成"],
    ],
    steps: [
      "选择「首尾帧」，把同一张图分别上传到首帧和尾帧。",
      "构图与曝光会被首尾帧锁死，提示词只描述雨、光、水面和空气的循环变化。",
      "不要写人物走路、镜头推进或新增物体，循环结尾才容易回到起点。",
      "如果首尾仍有轻微跳变，优先缩短提示词里的动作幅度，而不是加更多细节。",
    ],
    prompt: `Keyframe alignment: start exactly on the provided opening frame at 0.00 seconds and finish exactly on the provided closing frame at 5.17 seconds.

integrated_multimodal_description: [Shot 1] A seamless visual loop using the same provided image as opening and closing frame. A locked-off 16:9 shot of a rain-soaked city street at night: neon signs reflect in shallow puddles while fine rain streaks fall through magenta and cyan light. Keep the camera completely fixed and the buildings, signs and composition identical to the frame. Let raindrops ripple the puddles in repeating waves, the neon glow breathe subtly and a thin steam drift slowly across the road, then return cleanly to the opening state in the final frames. No cuts, no new objects, no people entering frame.
overall_soundscape: A seamless loop of steady rain on pavement and metal awnings with soft water ripple sounds and a faint low electrical hum.
non_diegetic_music: N/A`,
    promptZh: `关键帧对齐：第 0.00 秒必须精确使用提供的首帧，并在 5.17 秒精确结束于提供的尾帧。

integrated_multimodal_description: [Shot 1] 使用同一张提供的图像作为首帧和尾帧的无缝视觉循环。16:9 固定机位拍摄雨夜城市街道：霓虹招牌倒映在浅水洼中，细密雨丝穿过洋红与青色灯光落下。镜头完全固定，建筑、招牌与构图与画面完全一致。雨滴让水洼泛起一圈圈重复的涟漪，霓虹光晕轻微呼吸式明暗变化，一缕薄雾缓慢掠过路面，最后几帧干净回到开场状态。不剪切，不新增物体，不让人物入画。
overall_soundscape: 无缝循环的雨点打路面与金属雨棚声，伴随轻柔水波声和微弱的电流嗡鸣。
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
    },
    note: "无缝循环依赖首尾帧完全一致；同一张图传两次，不要用两张相似但不同的图。",
  },
  {
    id: "swap-new-line",
    cover: "/static/example-covers/swap-new-line.webp",
    index: "14",
    categories: ["character", "story"],
    workflow: "character",
    icon: "◉",
    tone: "rose",
    eyebrow: "视频换人 · 生成新台词",
    title: "换人并生成一句急促台词",
    summary: "用人物图替换参考视频里的表演者，保留动作和镜头，同时生成新对白与同步口型。",
    tags: ["人物图", "参考视频", "新台词"],
    difficulty: "进阶",
    vram: "8 GB 建议 INT4",
    duration: "跟随参考视频片段",
    ratio: "跟参考视频或 736×1280",
    recommended: ["换人并生成台词", "自动生成声音", "0.85–1.0 强度"],
    assets: ["人物正脸或半身照 1 张", "带表演的参考视频 1 段"],
    params: [
      ["工作流", "视频换人"],
      ["参考", "Picture 1 + Video 1"],
      ["音频", "自动生成"],
      ["模板", "换人并生成台词"],
    ],
    steps: [
      "先上传人物图，再上传参考视频，分别对应 <Picture 1> 和 <Video 1>。",
      "把提示词里的中文台词换成你想说的逐字台词，并按每秒 2–3 个字控制长度。",
      "「自动生成」模式会重新配音，需要 (S1) 与 <d>[Chinese] 台词</d> 标签，不要删除。",
      "如果只想沿用原视频原声，改选「沿用参考」并删掉对白标记。",
    ],
    prompt: `subject_definitions:
<Video 1> is the source performance video for the editing task.
<Picture 1> is the target character: the person whose face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body build and complete outfit are visible in <Picture 1>.
<Subject 1> is the person from <Picture 1>. The final video shows <Subject 1> in place of the performer in <Video 1>.

summary:
[video editing + reference generation] The final video replaces the source performer with <Subject 1>: face, hair, body and complete outfit from <Picture 1> replace the performer in <Video 1>, while keeping the same body motion, framing, camera rhythm and scene. <Subject 1> also speaks one newly generated urgent line with synchronized lip movement.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, identity, skin texture, hairstyle, body build, proportions and complete outfit fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): posture, head movement, hand gestures, camera framing, camera movement, scene layout, background and lighting attribute_transfer from <Video 1>.
The new spoken line is newly generated for this shot and stays stable throughout the shot.

detailed_description:
[Shot 1] A live-action vertical shot with the same framing and camera movement as <Video 1>. <Subject 1> matches <Picture 1> exactly, with the face clearly readable whenever visible. <Subject 1> follows the body motion and timing of <Video 1>; only motion, posture and camera path come from <Video 1>. <Subject 1> (S1), speaking in an urgent low voice close to the microphone, says: <d>[English] Don't look back, run.</d> Lip movement, breathing and small facial reactions follow the new line. The scene, background, shadows and lighting match <Video 1>.
overall_soundscape: Natural scene ambience plus the new spoken line, close breathing, cloth movement and synchronized action sounds.
non_diegetic_music: N/A`,
    promptZh: `subject_definitions:
<Video 1> 是本次视频换人编辑的源表演视频。
<Picture 1> 是目标角色：即 <Picture 1> 中可见的那个人，具有该参考中的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、体型与整套服装。
<Subject 1> 是来自 <Picture 1> 的人物。成片中以 <Subject 1> 替换 <Video 1> 中的表演者。

summary:
[video editing + reference generation] 成片用 <Subject 1> 完整替换 <Video 1> 中的表演者：面部、头发、身体与整套服装来自 <Picture 1>，同时保留 <Video 1> 的身体动作、构图、镜头节奏与场景。<Subject 1> 还会说出一句新生成的急促台词，口型与台词同步。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、身份、皮肤质感、发型、体型、身体比例与整套服装 fully_preserved from <Picture 1>。
<Video 1>（贯穿 [Shot 1]）：姿态、头部运动、手势、镜头构图、镜头运动、场景布局、背景与光线 attribute_transfer from <Video 1>。
新说出的台词为本镜新生成内容，并在本镜内保持音色稳定。

detailed_description:
[Shot 1] 与 <Video 1> 使用相同构图与摄影机运动的竖屏实拍画面。<Subject 1> 与 <Picture 1> 完全一致，脸部可见时始终清晰可辨。她跟随 <Video 1> 的身体动作与时间节奏；只有动作、姿态与镜头轨迹来自 <Video 1>。<Subject 1>（S1）以压低而急促、靠近麦克风的语气说：<d>[Chinese]别回头，快走。</d> 口型、呼吸与细微面部反应贴合新台词。场景、背景、阴影与光线与 <Video 1> 一致。
overall_soundscape: 自然场景底噪，加上新说出的台词、近距离呼吸、衣物摆动与同步动作声。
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
    note: "自动生成声音时才会使用 (S1) 与 <d> 台词；沿用参考原声时不要保留这些标记。",
  },
  {
    id: "voice-reference-monologue",
    cover: "/static/example-covers/voice-reference-monologue.webp",
    index: "15",
    categories: ["character", "story"],
    workflow: "reference",
    icon: "▣",
    tone: "violet",
    eyebrow: "参考生视频 · 声音参考",
    title: "声音参考口播",
    summary: "人物图只负责身份和造型，音频参考只提供音色、语速与节奏，生成一段全新的口播台词。",
    tags: ["人物图 + 音频", "声音参考", "新台词"],
    difficulty: "进阶",
    vram: "8 GB 建议 INT4",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["参考人物图", "音频只作音色参考", "新写逐字台词"],
    assets: ["人物正脸或半身照 1 张", "音色参考音频 1 段"],
    params: [
      ["参考", "Picture 1 + Audio 1"],
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["音频", "自动生成"],
    ],
    steps: [
      "选择「参考生视频」，先上传人物图，再上传音色参考音频，对应 <Picture 1>、<Audio 1>。",
      "提示词里写清 <Audio 1> 只参考音色和节奏，不复制参考音频里的原话与背景噪声。",
      "把 <d>[Chinese] 后面的台词换成新内容，保持句长在 5 秒内。",
      "如果参考音频内容也被复述出来，强调“新写台词”并更换更干净的参考音频。",
    ],
    prompt: `subject_definitions:
<Picture 1> is the person reference, defining the exact face, hairstyle, skin tone, wardrobe and body proportions of <Subject 1>.
<Audio 1> is a voice reference only: timbre, speaking pace and delivery energy.
<Subject 1>: the person from <Picture 1>, standing in a quiet room with soft window light.

summary:
[reference generation + audio reference] A 5-second single-shot direct-to-camera monologue by <Subject 1> in a calm room, using <Audio 1> only as a voice reference for timbre and rhythm.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hairstyle, skin tone, wardrobe and body proportions fully_preserved from <Picture 1>.
<Audio 1> (throughout [Shot 1]): vocal timbre, rhythm and speaking energy weak_reference from <Audio 1>; do not copy its words or background noise.

detailed_description:
[Shot 1] Live-action vertical medium close-up, eye-level camera, soft window light from camera left, clean lived-in room softly out of focus behind her. <Subject 1> looks into the lens, breathes naturally and speaks with a timbre and pace close to <Audio 1>. <Subject 1> (S1), speaking in a warm, measured voice, says: <d>[English] Welcome back. Take a breath; you are exactly where you need to be.</d> Small hand gesture, natural blinks and lip movement match the line; hold a short pause after the final word.
overall_soundscape: Quiet room tone with soft breathing, slight clothing rustle and close spoken voice.
non_diegetic_music: N/A`,
    promptZh: `subject_definitions:
<Picture 1> 是人物参考图，用于确定 <Subject 1> 的准确面部、发型、肤色、服装与身体比例。
<Audio 1> 仅作为音色、语速与表达节奏参考。
<Subject 1>：来自 <Picture 1> 的人物，站在安静房间里，柔和窗光照射。

summary:
[reference generation + audio reference] <Subject 1> 在安静房间中完成一段 5 秒单镜面对镜头独白，只把 <Audio 1> 作为音色与节奏参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、发型、肤色、服装与身体比例 fully_preserved from <Picture 1>。
<Audio 1>（贯穿 [Shot 1]）：音色、语速节奏与说话能量 weak_reference from <Audio 1>；不复制参考音频的原话与背景噪声。

detailed_description:
[Shot 1] 竖屏实拍中近景，平视机位，柔和窗光来自画面左侧，身后是浅景深的生活化房间。<Subject 1> 看向镜头，自然呼吸，用接近 <Audio 1> 的音色与语速说话。<Subject 1>（S1）以温暖、平稳的语气说：<d>[Chinese]欢迎回来。深呼吸，你现在正站在该在的地方。</d> 说话时配有轻微手势、自然眨眼与口型动作，说完后短暂停顿。
overall_soundscape: 安静的室内底噪，轻微呼吸、衣物摩擦与靠前的清晰人声。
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
    note: "音频参考只负责音色与节奏，不保证口型与参考音频同步；镜头是重新生成的，不是对嘴替换。",
  },
  {
    id: "product-storyboard",
    cover: "/static/example-covers/product-storyboard.webp",
    index: "16",
    categories: ["cinematic", "story"],
    workflow: "storyboard",
    icon: "▤",
    tone: "blue",
    eyebrow: "短剧分镜 · 产品广告",
    title: "香水产品广告 · 四镜分镜",
    summary: "四镜完成产品短片：开场氛围、产品英雄镜头、材质特写、使用场景收尾，逐镜可调时长与承接。",
    tags: ["四镜", "产品一致", "约 15.7 秒"],
    difficulty: "进阶",
    vram: "8 GB 可分段跑",
    duration: "约 15.7 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["分镜逐镜渲染", "固定产品参考", "先 2 MP 试构图"],
    assets: ["可选：产品参考图 1 张", "无需上传素材也可先生成"],
    params: [
      ["镜头", "4 镜"],
      ["时长", "3 + 5 + 3 + 4 秒"],
      ["总帧数", "377"],
      ["承接", "后三镜链式衔接"],
    ],
    steps: [
      "套用示例后进入第 3 步，可看到四镜文字、时长与承接开关。",
      "产品参考图固定外形与 logo 位置；每镜提示词只写镜头运动、光线和材质细节。",
      "产品广告不需要对白；保留环境声与克制配乐，避免画面文字。",
      "先低分辨率逐镜确认产品几何与高光，再统一放大成片。",
    ],
    prompt: "Premium product commercial, controlled studio and practical light, crisp material texture, clean composition, consistent product geometry and logo placement, no on-screen text.",
    promptZh: "高端产品广告，受控的棚拍与实际光线，材质纹理清晰，构图干净，产品几何与 logo 位置一致，画面无文字。",
    storyboard: PRODUCT_STORYBOARD_SHOTS,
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
      storyboard: PRODUCT_STORYBOARD_SHOTS,
    },
    note: "故事板每镜独立渲染并按硬切衔接；产品广告优先保持外形与 logo 一致，不要让各镜各自发明产品细节。",
  },
  {
    id: "after-the-line-extend",
    cover: "/static/example-covers/after-the-line-extend.webp",
    index: "17",
    categories: ["story"],
    workflow: "extend",
    icon: "↠",
    tone: "lime",
    eyebrow: "视频续写 · 对白续写",
    title: "说完第一句之后",
    summary: "承接前续视频的最后一帧，让主角在相同场景和机位里继续说下一句台词，动作与声音连续。",
    tags: ["已有视频", "对白续写", "39 帧锚定"],
    difficulty: "进阶",
    vram: "8 GB 建议 124 帧一段",
    duration: "新增约 5.2 秒",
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
      "选择「视频续写」，上传要承接的视频；套用示例只预填参数，不会伪造源文件。",
      "提示词只写承接后的下一句台词与新动作，不要重复前段已经说过的内容。",
      "对白写成 (S1) 与 <d>[Chinese] 台词</d>，台词长度控制在 5 秒内。",
      "需要同时做画布局部重绘时再开启「软引导」。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Continue directly from the final frame of the source clip. Keep the subject's face, hairstyle, wardrobe, scene layout, camera angle and light direction unchanged. The main character (S1), speaking in an urgent, breathless voice close to the microphone, says: <d>[English] Don't look back. Run now.</d> Match lip movement, breathing and a small hand gesture to the new line, then settle into a stable final pose.
overall_soundscape: Continue the existing room tone without a reset, plus close breathing, cloth movement and synchronized action sounds.
non_diegetic_music: N/A`,
    promptZh: `integrated_multimodal_description: [Shot 1] 直接从源视频最后一帧继续。保持主体的脸、发型、服装、场景布局、镜头角度与光线方向不变。主要人物（S1）以急促、带喘息的语气靠近麦克风说：<d>[Chinese]别回头，快跑。</d> 口型、呼吸与一个简短手势贴合新台词，随后落定到稳定姿态。
overall_soundscape: 不重置地延续现有室内底噪，加入近距离呼吸、衣物摩擦与同步动作声。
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
    note: "续写对白必须带 (S1) 与 <d> 标签；如果原片是沿用原声而不是生成新台词，改用动作续写模板。",
  },
  {
    id: "ceramic-mug-t2i",
    cover: "/static/example-covers/ceramic-mug-t2i.webp",
    index: "18",
    categories: ["image", "cinematic"],
    workflow: "image",
    icon: "▧",
    tone: "cyan",
    eyebrow: "图片创作 · H3 文生图",
    title: "晨光陶瓷杯静物",
    summary: "不需要参考图，用纯文字生成一张有真实材质与自然光的静物摄影图，适合快速出主视觉。",
    tags: ["无素材", "文生图", "1:1"],
    difficulty: "入门",
    vram: "8 GB 用 INT4",
    duration: "单张 PNG",
    ratio: "1:1 · 2.0 MP",
    recommended: ["H3-Image INT4", "2 MP 日常", "INT8 成稿"],
    assets: ["无需上传素材"],
    params: [
      ["尺寸", "1:1 · 2 MP"],
      ["模型", "H3-Image INT4"],
      ["步数", "默认 6 步 PDD（可调）"],
      ["输出", "PNG"],
    ],
    steps: [
      "选择「图片创作」，直接套用示例即可填入图片提示词与 1:1 参数。",
      "图片提示词只描述最终画面，不要写“静音”“配乐”或视频字段。",
      "先用 2 MP 确认构图和光线，再切 4 MP 或更高做正式图。",
      "需要固定人物或产品外形时，改用换装、换脸或产品多参考模板并上传参考图。",
    ],
    prompt: "Editorial still-life photograph of a handmade ceramic mug on a pale oak table beside a window, morning steam rising from the tea and catching soft backlight. The mug has a warm off-white glaze with subtle speckles and a visible clay foot ring. A folded linen napkin and a small ceramic spoon rest nearby. Soft directional window light from camera left, gentle shadow falloff, 50mm lens at slightly above eye level, shallow depth of field, honest ceramic and wood texture, natural muted color, restrained film grain, no text, no watermark, no people.",
    promptZh: "编辑风格静物摄影：一只手工陶瓷杯放在窗边浅色橡木桌上，茶水的蒸汽在柔和逆光中缓缓升起。杯身为暖米白釉面，带细微斑点与可见的陶土圈足。旁边放着折叠亚麻餐巾和一把小陶瓷勺。柔和窗光从左前方照来，阴影过渡自然，50mm 镜头略高于视平线，浅景深，真实呈现陶瓷与木材质感，色调自然克制，轻微胶片颗粒，无文字、无水印、无人物。",
    creative: {
      aspect: "1:1",
      megapixels: "2",
      customRes: false,
      frames: "124",
      audio: "none",
      cfg: "1",
    },
    note: "纯文生图没有参考图可锁身份或产品；需要精确外观时请上传参考图并使用对应模板。",
  },
  {
    id: "face-swap-portrait",
    cover: "/static/example-covers/face-swap-portrait.webp",
    index: "19",
    categories: ["character", "image"],
    workflow: "image",
    icon: "◎",
    tone: "indigo",
    eyebrow: "图片创作 · 人物换脸",
    title: "只换脸的人像融合",
    summary: "第 1 张脸图只提供五官身份，第 2 张目标人像保留身体、姿态、服装、背景和光线，只替换脸部。",
    tags: ["两张图", "只换脸", "1:1"],
    difficulty: "进阶",
    vram: "8 GB 用 INT4",
    duration: "单张 PNG",
    ratio: "1:1 · 2.0 MP",
    recommended: ["脸图清晰无遮挡", "目标人像光线自然", "先 2 MP 再放大"],
    assets: ["清晰正脸图 1 张", "目标人像图 1 张"],
    params: [
      ["参考", "Picture 1 + Picture 2"],
      ["尺寸", "1:1 · 2 MP"],
      ["模型", "H3-Image INT4"],
      ["输出", "PNG"],
    ],
    steps: [
      "选择「图片创作」，按顺序上传脸图和目标人像，对应 <Picture 1> 和 <Picture 2>。",
      "提示词强调只换脸，身体、姿态、服装、背景、构图和光线都保持 <Picture 2>。",
      "脸图避免大角度侧脸、墨镜或刘海遮挡；目标人像避免夸张表情和强逆光。",
      "这是参考重建式换脸，不是像素级 FaceFusion；出图后检查发际线、下颌线与耳部。",
    ],
    prompt: "Photographic face swap. Use <Picture 1> only for facial identity: exact face shape, eyes, eyebrows, nose, lips, skin tone and natural skin texture. Keep everything else from <Picture 2> unchanged: body, pose, shoulder line, hairstyle silhouette, clothing, background, framing, depth of field, light direction and color grade. Replace only the face in <Picture 2> with the face from <Picture 1>, blending the forehead, temples, cheeks and jawline naturally into the existing neck and hair. Keep the same expression intensity and gaze direction as <Picture 2>. Real skin pores, consistent lighting on the face, no beauty-filter smoothing, no text, no watermark.",
    promptZh: "照片级换脸。只使用 <Picture 1> 的面部身份：准确的脸型、眼睛、眉毛、鼻子、嘴唇、肤色与自然皮肤纹理。保持 <Picture 2> 的其余一切不变：身体、姿态、肩线、发型轮廓、服装、背景、构图、景深、光线方向与色调。只把 <Picture 2> 中的脸替换为 <Picture 1> 的脸，让额头、太阳穴、脸颊与下颌线自然融入原有的脖子和头发。保留与 <Picture 2> 一致的表情强度与视线方向。真实皮肤毛孔，面部受光一致，不做磨皮美颜，无文字、无水印。",
    creative: {
      aspect: "1:1",
      megapixels: "2",
      customRes: false,
      frames: "124",
      audio: "none",
      cfg: "1",
    },
    note: "只换脸时不要上传服装或场景参考；多传参考图反而会改变目标人像的身体和背景。",
  },
  {
    id: "retouch-overcast-to-dusk",
    cover: "/static/example-covers/retouch-overcast-to-dusk.webp",
    index: "20",
    categories: ["image"],
    workflow: "image",
    icon: "▧",
    tone: "cyan",
    eyebrow: "图片创作 · 图片编辑/精修",
    title: "阴天街景改黄昏光线",
    summary: "以原图为唯一参考，只把光线与氛围从阴天改成暖色黄昏，人物、构图和建筑保持不变。",
    tags: ["原图 1 张", "光线精修", "3:4"],
    difficulty: "入门",
    vram: "8 GB 用 INT4",
    duration: "单张 PNG",
    ratio: "3:4 · 2.0 MP",
    recommended: ["原图 1 张", "只改光线氛围", "保留原始结构"],
    assets: ["需要精修的原图 1 张"],
    params: [
      ["参考", "Picture 1"],
      ["尺寸", "3:4 · 2 MP"],
      ["模板", "图片编辑/精修"],
      ["输出", "PNG"],
    ],
    steps: [
      "选择「图片创作」，只上传一张原图，对应 <Picture 1>。",
      "提示词先写“保持什么不变”，再写“只改变什么”，避免模型重画整张图。",
      "这张是整图参考重生成，不是像素级无损修图；细节会重新绘制，重要稿件多出几张。",
      "需要精确遮罩只改局部时，改用带画布与遮罩的兼容局部重绘流程。",
    ],
    prompt: "Refine the provided photograph <Picture 1> into warm golden-hour dusk lighting. Keep the exact camera angle, framing, buildings, street layout, people, their poses, clothing and relative positions unchanged. Replace the flat overcast sky with a soft amber-to-blue dusk gradient and let low warm sunlight enter from the left, raking across the walls and casting long soft shadows on the pavement. Add a gentle warm rim light on the subjects, slightly cooler shadows, realistic window reflections and a mild filmic color grade. Keep textures photographic and natural, no added objects, no text, no watermark, no composition change.",
    promptZh: "把提供的照片 <Picture 1> 精修为温暖的黄昏金色光线。保持准确的机位、构图、建筑、街道布局、人物姿态、服装与相对位置不变。把平淡的阴天天空替换为柔和的琥珀到蓝色黄昏渐变，让低角度暖阳从左侧照入，斜扫墙面并在路面投下柔和长影。给主体加入自然的暖色轮廓光，阴影略微偏冷，补上真实的窗面反射与轻电影感调色。保持照片质感与自然纹理，不新增物体，无文字、无水印、不改变构图。",
    creative: {
      aspect: "3:4",
      megapixels: "2",
      customRes: false,
      frames: "124",
      audio: "none",
      cfg: "1",
    },
    note: "整图编辑会被重新生成；如果原图有重要文字或精确 logo，优先用画布局部重绘或后期合成。",
  },
  {
    id: "product-multi-reference",
    cover: "/static/example-covers/product-multi-reference.webp",
    index: "21",
    categories: ["image"],
    workflow: "image",
    icon: "▧",
    tone: "cyan",
    eyebrow: "图片创作 · 产品多参考",
    title: "产品图 + 场景图合成",
    summary: "第 1 张锁定产品外形与包装文字，第 2 张提供台面、背景和光线，生成可直接投放的产品图。",
    tags: ["两张图", "产品多参考", "1:1"],
    difficulty: "进阶",
    vram: "8 GB 用 INT4",
    duration: "单张 PNG",
    ratio: "1:1 · 2.0 MP",
    recommended: ["产品图清晰", "场景图无杂物", "先 2 MP 再放大"],
    assets: ["产品图 1 张（外形与文字清晰）", "场景/台面参考图 1 张"],
    params: [
      ["参考", "Picture 1 + Picture 2"],
      ["尺寸", "1:1 · 2 MP"],
      ["模型", "H3-Image INT4"],
      ["输出", "PNG"],
    ],
    steps: [
      "选择「图片创作」，按顺序上传产品图和场景图，对应 <Picture 1> 和 <Picture 2>。",
      "提示词写清 <Picture 1> 只负责产品外形、颜色、文字和材质，<Picture 2> 负责台面、背景、构图与光线。",
      "产品 logo 与包装文字容易变形，出图后放大检查；文字复杂时可先 4 MP 再精修。",
      "产品图避免反光或透视过强；场景图避免已有其他产品抢镜。",
    ],
    prompt: "Commercial product photograph placing the exact product from <Picture 1> into the tabletop scene, background and lighting of <Picture 2>. Preserve the product shape, proportions, material, color, label layout, typography and logo placement from <Picture 1> precisely; do not redesign or misspell the packaging. From <Picture 2>, keep the surface material, background atmosphere, camera angle, composition, depth of field and light direction. Match shadows, contact points and reflections between the product and the surface so it sits naturally in the scene. 50mm lens, clean sharp product focus, realistic material texture, no extra products, no watermark.",
    promptZh: "商业产品摄影：把 <Picture 1> 中的准确产品放入 <Picture 2> 的台面场景、背景与光线中。精确保持 <Picture 1> 的产品外形、比例、材质、颜色、标签排版、包装文字与 logo 位置，不重新设计或拼错包装文字。<Picture 2> 负责台面材质、背景氛围、机位、构图、景深与光线方向。匹配产品与台面之间的阴影、接触点和倒影，让产品自然融入场景。50mm 镜头，产品焦点清晰锐利，材质纹理真实，不出现其他产品，无水印。",
    creative: {
      aspect: "1:1",
      megapixels: "2",
      customRes: false,
      frames: "124",
      audio: "none",
      cfg: "1",
    },
    note: "包装文字和 logo 需要出图后人工核对；模型可能重绘细小文字，正式投放前建议放大检查或局部重绘。",
  },
  {
    id: "seedvr2-detail-upscale",
    cover: "/static/example-covers/seedvr2-detail-upscale.webp",
    index: "22",
    categories: ["upscale"],
    workflow: "upscale",
    icon: "⤢",
    tone: "slate",
    eyebrow: "独立超分 · 细节增强",
    title: "SeedVR2 3B 细节放大",
    summary: "用 SeedVR2 3B 对图片或短片做 2× 放大，强化皮肤、织物与材质纹理，适合 3–5 秒短片段。",
    tags: ["SeedVR2 3B", "细节增强", "保留音轨"],
    difficulty: "进阶",
    vram: "8 GB 建议短片",
    duration: "跟随源文件",
    ratio: "原画幅 ×2",
    recommended: ["SeedVR2 3B", "3–5 秒短片", "不要选 7B"],
    assets: ["已有图片：PNG / JPG / WEBP / BMP", "或视频：MP4 / MOV / WEBM / MKV"],
    params: [
      ["模型", "SeedVR2 3B"],
      ["倍数 / 量化", "x2 · auto"],
      ["输出", "视频 MP4 · 图片原格式"],
      ["音轨 / FPS", "保留"],
    ],
    steps: [
      "选择「独立超分」，上传作品库下载的成片或本地素材。",
      "8 GB 显卡先用 RelayVSR 跑通流程；想加强皮肤、织物和材质纹理时再换 SeedVR2 3B。",
      "视频先放大 3–5 秒片段检查运动和面部稳定性，再决定是否放大整段。",
      "不要直接在 8 GB 显卡上选 SeedVR2 7B；源文件太模糊时超分只能补纹理，不能恢复不存在的细节。",
    ],
    prompt: "",
    creative: {
      upscaler: "seedvr2",
      upscaleScale: "2",
      upscaleQuant: "auto",
      upscaleSeed: "123",
      upscaleDetail: "1",
      upscaleInterval: "15",
    },
    note: "SeedVR2 3B 对纹理提升明显但更吃显存；长视频和批量任务优先 RelayVSR，8 GB 显卡不要选 SeedVR2 7B。",
  },
  {
    id: "four-beat-rain-story",
    cover: "/static/example-covers/four-beat-rain-story.webp",
    index: "23",
    categories: ["cinematic", "story"],
    workflow: "text",
    icon: "✦",
    tone: "teal",
    eyebrow: "文生视频 · 长视频分段",
    title: "四段雨夜长镜头",
    summary: "约 23 秒长视频用 || 分成 4 段，每段写全基础三段式；Tela 自动分窗并保持雨夜动作与光线连续。",
    tags: ["无素材", "4 段 ||", "约 23.2 秒"],
    difficulty: "进阶",
    vram: "8 GB 可自动分窗",
    duration: "约 23.2 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["4 段 ||", "557 帧", "窗口自动 175/39", "CFG 1.0"],
    assets: ["无需上传素材"],
    params: [
      ["画幅", "1280×736"],
      ["帧数", "557"],
      ["分段", "4 段，用 || 分隔"],
      ["分窗", "自动 175 帧/窗 · 重叠 39"],
    ],
    steps: [
      "选择「文生视频」，套用后得到 16:9、557 帧和 4 段 || 长视频提示词。",
      "超过约 22 秒必须用 || 分段，每段都保留完整三段式字段，不要只写一个字段。",
      "把每段 [Shot 1] 保持独立，段内不要出现裸 || 或第二个 [Shot N]。",
      "长视频分窗要求 CFG 1.0；先确认 4 段节奏和衔接，再按需要调整每段内容。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Live-action 35mm night shot at the mouth of a rain-soaked alley. A courier in a dark teal rain shell steps out from a lit doorway carrying a small insulated delivery bag, pauses at the threshold and scans the street. The camera waits at chest height, then begins a slow backward track as neon signs and headlights reflect in shallow puddles.
overall_soundscape: Steady rain on pavement and metal awnings, a door hinge closing behind him, water dripping from the bag strap and distant traffic.
non_diegetic_music: N/A || integrated_multimodal_description: [Shot 1] The camera continues tracking backward at walking pace while the courier moves toward screen right along the wet alley. Keep his teal rain shell, delivery bag, hairstyle and the neon shop signs continuous; headlights sweep across wet brick walls as he steps around a puddle without breaking stride.
overall_soundscape: Close footsteps splashing through shallow water, rain pattering on awnings, the soft swing of the bag and a low electrical hum from the signs.
non_diegetic_music: N/A || integrated_multimodal_description: [Shot 1] Cut to a closer side-angle follow as the courier slows at a street crossing and looks up at a glowing billboard. Rain catches the light above his shoulders, the bag strap slips slightly and he steadies it with one hand. Keep light direction, wet coat texture and screen direction consistent with the previous shot.
overall_soundscape: Rain easing slightly, passing tires hissing on wet asphalt, a distant crossing signal beep and the rustle of his rain shell.
non_diegetic_music: N/A || integrated_multimodal_description: [Shot 1] The courier turns into a narrow stairwell beside the billboard; the camera follows to the doorway and decelerates as he starts up the steps. Warm stairwell light mixes with cool neon from outside, shadows stretch across wet concrete and the final frame settles on a stable composition ready for another continuation.
overall_soundscape: Footsteps on metal stairs, rain muffled behind the doorway, a quiet stairwell echo and fading street traffic.
non_diegetic_music: N/A`,
    promptZh: `integrated_multimodal_description: [Shot 1] 实拍 35mm 雨夜镜头，湿滑小巷入口。一位穿深青色防水外套的快递员提着小型保温配送包从亮灯门口走出，在门槛处停顿并扫视街道。镜头以胸口高度等待，随后开始缓慢向后跟拍，霓虹招牌与车灯在浅水洼中反射。
overall_soundscape: 雨点持续打在路面与金属雨棚上，身后门轴合拢声，配送包肩带滴水声与远处车流。
non_diegetic_music: N/A || integrated_multimodal_description: [Shot 1] 镜头以步行速度继续向后跟拍，快递员沿湿滑小巷向画面右侧移动。保持他的深青色防水外套、配送包、发型与霓虹店招连续；车灯扫过湿砖墙，他绕开水洼时不打乱步伐。
overall_soundscape: 近距离脚步踩水声，雨点打在雨棚上，配送包轻微晃动与招牌电流低鸣。
non_diegetic_music: N/A || integrated_multimodal_description: [Shot 1] 切到更近的侧向跟拍，快递员在路口放慢脚步，抬头看向发光广告牌。雨丝在肩头逆光中清晰可见，包带微微滑落，他用一只手扶稳。保持与上一段一致的光线方向、湿外套质感与画面方向。
overall_soundscape: 雨势略缓，经过的轮胎碾过湿沥青发出嘶声，远处人行信号滴答声与防水外套摩擦声。
non_diegetic_music: N/A || integrated_multimodal_description: [Shot 1] 快递员拐进广告牌旁的狭窄楼梯间，镜头跟到门口并减速，他迈上台阶。楼梯间暖光与门外冷色霓虹混合，阴影拉长在湿混凝土上，最后一帧停在稳定构图上，便于继续下一段。
overall_soundscape: 金属楼梯脚步声，门后变闷的雨声，楼梯间轻微回响与渐远的街道车流。
non_diegetic_music: N/A`,
    creative: {
      aspect: "16:9",
      megapixels: "1",
      customRes: true,
      customWidth: 1280,
      customHeight: 736,
      frames: "557",
      audio: "generate",
      cfg: "1",
    },
    note: "超过约 22 秒（532 帧）时必须用 || 拆段，并保持 CFG 1.0；4 段 557 帧会自动按 175 帧/窗、重叠 39 帧分窗。",
  },
  {
    id: "arrive-at-last-frame",
    cover: "/static/example-covers/arrive-at-last-frame.webp",
    index: "24",
    categories: ["cinematic", "character"],
    workflow: "frames",
    icon: "⇥",
    tone: "amber",
    eyebrow: "首尾帧 · 尾帧抵达",
    title: "推门抵达尾帧",
    summary: "只锁定最终画面：人物从合理前态走向房门，在 5.17 秒精准停在尾帧的姿态、构图与光线。",
    tags: ["一张图", "尾帧", "精准抵达"],
    difficulty: "入门",
    vram: "8 GB 可跑",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["仅尾帧", "124 帧", "5.17 秒抵达"],
    assets: ["尾帧：人物站在门内或走廊尽头"],
    params: [
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["关键帧", "仅尾帧"],
      ["声音", "自动生成"],
    ],
    steps: [
      "选择「首尾帧」，只上传一张尾帧图，不需要首帧。",
      "提示词从合理前态写起，重点描述人物如何走进画面并停到尾帧姿态。",
      "不要写 <Picture 1> 或 <Subject 1>，首尾帧没有图片编号。",
      "如果起始状态也需要固定，改用「首尾转场」并补上首帧图。",
    ],
    prompt: `Keyframe alignment: the provided closing frame is the exact final frame at 5.17 seconds.

integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state before the provided closing frame: a young woman in a light knit cardigan walks into the dim hallway from the left, right hand reaching for the wooden doorframe. She slows gradually, shifts her weight onto the front foot and settles into the exact posture, framing and lighting of the provided closing frame at the end. The camera makes a slow, steady push-in and stops as she stops. Keep her face, hairstyle, cardigan, trousers and the hallway layout consistent; no cut, no ghosting.
overall_soundscape: Quiet hallway room tone, soft footsteps on the floor slowing to a stop, light clothing rustle and one calm exhale.
non_diegetic_music: N/A`,
    promptZh: `关键帧对齐：提供的尾帧就是第 5.17 秒的精确最后一帧。

integrated_multimodal_description: [Shot 1] 从提供的尾帧之前的合理前态开始：一位穿浅色针织开衫的年轻女性从画面左侧走进昏暗走廊，右手伸向木门框。她逐渐减速，重心移到前脚，最终停在提供尾帧的准确姿态、构图与光线上。镜头缓慢平稳推近，并在她停稳时停下。保持她的脸、发型、开衫、长裤与走廊布局一致；不剪切、不重影。
overall_soundscape: 安静的走廊室内底噪，木地板上逐渐放慢到停下的脚步声，轻微衣物摩擦与一次平静呼气。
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
    note: "只传尾帧时，开场状态由模型合理补全；前态不要设计得太夸张，否则 5 秒内很难自然抵达尾帧。",
  },
  {
    id: "two-person-cafe-dialogue",
    cover: "/static/example-covers/two-person-cafe-dialogue.webp",
    index: "25",
    categories: ["character", "story"],
    workflow: "reference",
    icon: "▣",
    tone: "violet",
    eyebrow: "参考生视频 · 双人对白",
    title: "咖啡馆双人对话",
    summary: "两张人物图锁定两人的脸和服装，两段音色参考锁定声音，按 S1/S2 生成一段连续双人对白。",
    tags: ["2 人物图", "2 音频", "S1/S2 对白"],
    difficulty: "进阶",
    vram: "8 GB 建议 INT4",
    duration: "5.2 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["两张人物图", "两段音色参考", "S1/S2 台词"],
    assets: ["人物图 A 1 张", "人物图 B 1 张", "音色参考 A 1 段", "音色参考 B 1 段"],
    params: [
      ["参考", "Picture 1 + Picture 2 + Audio 1 + Audio 2"],
      ["画幅", "1280×736"],
      ["帧数", "124"],
      ["音频", "自动生成"],
    ],
    steps: [
      "选择「参考生视频」，按顺序上传人物图 A、人物图 B、音色参考 A、音色参考 B。",
      "提示词里分别写清 <Subject 1>（S1）与 <Subject 2>（S2）各说什么台词。",
      "两句台词都控制在 5 秒内，中间留一次自然停顿；不要只给一个角色写台词。",
      "如果画面里两人的脸互相串了，检查 <Picture 1> 和 <Picture 2> 的上传顺序是否颠倒。",
    ],
    prompt: `subject_definitions:
<Subject 1>: the first person from <Picture 1>, with face, hairstyle and wardrobe defined by <Picture 1> and the voice referenced from <Audio 1>.
<Subject 2>: the second person from <Picture 2>, with face, hairstyle and wardrobe defined by <Picture 2> and the voice referenced from <Audio 2>.

summary:
[reference generation + audio reference] A single continuous two-person dialogue inside a warm cafe, with <Subject 1> on screen left and <Subject 2> on screen right.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 1>; voice timbre weak_reference from <Audio 1>.
<Subject 2> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 2>; voice timbre weak_reference from <Audio 2>.
Keep eyelines, screen direction and distance between the two people consistent.

detailed_description:
[Shot 1] Live-action 16:9 two-shot at a cafe table by a rain-streaked window, warm tungsten practical light, shallow depth of field. <Subject 1> (S1), speaking in a tired but relieved voice, says: <d>[English] You finally came. I waited so long.</d> <Subject 2> (S2) listens, nods subtly, then replies in a quiet steady voice: <d>[English] I know. Let's fix it together.</d> Keep the exchange within the shot, with natural pauses, breathing and small hand gestures.

overall_soundscape: Warm room tone, light cup and saucer clinks, clothing rustle, rain softly tapping the window and both close voices.
non_diegetic_music: N/A`,
    promptZh: `subject_definitions:
<Subject 1>: 来自 <Picture 1> 的第一位人物，面部、发型与服装以 <Picture 1> 为准，对白音色参考 <Audio 1>。
<Subject 2>: 来自 <Picture 2> 的第二位人物，面部、发型与服装以 <Picture 2> 为准，对白音色参考 <Audio 2>。

summary:
[reference generation + audio reference] 温暖咖啡馆室内的一段连续双人对话，<Subject 1> 位于画面左侧，<Subject 2> 位于画面右侧。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 partially_preserved from <Picture 1>；音色 weak_reference from <Audio 1>。
<Subject 2>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 partially_preserved from <Picture 2>；音色 weak_reference from <Audio 2>。
两人的视线方向、画面左右关系与距离全程保持连贯。

detailed_description:
[Shot 1] 实拍 16:9 双人镜头，咖啡馆雨窗边的桌子，温暖钨丝实用光，浅景深。<Subject 1>（S1）用疲惫又释然的语气说：<d>[Chinese]你终于来了，我等了你很久。</d> <Subject 2>（S2）安静倾听、轻轻点头，随后用平静的声音回答：<d>[Chinese]我知道。我们一起把它解决。</d> 对白控制在本镜时长内，保留自然停顿、呼吸与小幅手势。

overall_soundscape: 温暖的室内底噪，杯子与碟子的轻碰声，衣物摩擦，雨点轻敲玻璃与两人的近场人声。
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
    },
    note: "双人对白需要 2 张人物图 + 2 段音频；只上传一组时，模板会提示缺少至少 2 张图片或 2 段音频。",
  },
  {
    id: "character-consistency-shot",
    cover: "/static/example-covers/character-consistency-shot.webp",
    index: "26",
    categories: ["character"],
    workflow: "reference",
    icon: "▣",
    tone: "violet",
    eyebrow: "参考生视频 · 人物一致性镜头",
    title: "单人物图的霓虹雨街镜头",
    summary: "只用一张人物图锁定身份和服装，场景、动作、机位和光线全部重新设计，不复制原图背景。",
    tags: ["单人物图", "新场景", "身份一致"],
    difficulty: "进阶",
    vram: "8 GB 建议 INT4",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["单张人物图", "不复制背景", "新场景新动作"],
    assets: ["人物正脸或半身照 1 张（也可用已烘焙 RefMod）"],
    params: [
      ["参考", "Picture 1"],
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["音频", "自动生成"],
    ],
    steps: [
      "选择「参考生视频」，只上传一张人物图，对应 <Picture 1>。",
      "提示词写清只保留脸、发型和服装，背景、姿态与光线重新设计。",
      "不要照搬人物图的背景；新场景要主动描述环境、光源与镜头运动。",
      "如果只想更稳地保持身份，可同时在角色一致性里使用同一角色的 RefMod。",
    ],
    prompt: `subject_definitions:
<Subject 1>: the person defined by <Picture 1>, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body proportions and signature outfit.

summary:
[reference generation] One continuous cinematic vertical shot of <Subject 1> walking under a transparent umbrella through a neon-lit rainy street at night, with a newly designed background, camera move and light source.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face geometry, hairstyle, skin tone, body proportions and signature clothing fully_preserved from <Picture 1>.
Pose, expression, hand gestures, camera angle, background, weather and lighting may change naturally for this shot.

detailed_description:
[Shot 1] Live-action 9:16 night shot, medium framing at chest height. <Subject 1> walks toward camera along a rain-soaked city street, holding a transparent umbrella with one hand; neon signs in magenta and cyan reflect in puddles and wet asphalt. The camera slowly tracks backward and drifts slightly to the right, keeping <Subject 1> centered. Raindrops bead on the umbrella canopy and her shoulders; a warm street lamp rims her cheek. Do not copy the background of <Picture 1>. Start from a calm walking pose and settle on a steady final step.

overall_soundscape: Steady rain on the umbrella and pavement, close footsteps in shallow water, distant traffic and a faint shop sign hum.
non_diegetic_music: N/A`,
    promptZh: `subject_definitions:
<Subject 1>: <Picture 1> 中定义的人物，保持准确的脸、眼睛、眉毛、鼻子、嘴唇、肤色、发型、身体比例与标志性服装。

summary:
[reference generation] <Subject 1> 在霓虹雨夜街道撑透明雨伞行走的一段竖屏电影感连续镜头，背景、镜头运动与光源全部重新设计。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、面部结构、发型、肤色、身体比例与标志性服装 fully_preserved from <Picture 1>。
姿态、表情、手势、机位、背景、天气与光线可为本镜自然变化。

detailed_description:
[Shot 1] 实拍 9:16 夜景镜头，胸口高度中景。<Subject 1> 撑着一把透明雨伞沿雨夜城市街道朝镜头走来；洋红与青色霓虹倒映在水洼和湿沥青上。镜头缓慢向后跟拍并轻微向右偏移，让 <Subject 1> 保持在画面中央。雨珠挂在伞面和肩头，暖色路灯勾亮她的侧脸。不要复制 <Picture 1> 的背景。从平静行走姿态开始，最后一步稳定收束。

overall_soundscape: 雨点持续打在雨伞与路面上，浅水中近距离脚步声，远处车流与微弱招牌电流声。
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
    note: "人物一致性镜头只保身份与服装；场景和背景是重新生成的，不会沿用人物参考图的背景。",
  },
  {
    id: "dialogue-storyboard",
    cover: "/static/example-covers/dialogue-storyboard.webp",
    index: "27",
    categories: ["cinematic", "story"],
    workflow: "storyboard",
    icon: "▤",
    tone: "blue",
    eyebrow: "短剧分镜 · 双人对白",
    title: "咖啡馆双人对话 · 六镜",
    summary: "双人建立、正反打、倾听反应和共同收束六镜，镜头 2 与镜头 4 分别用 (S1)/(S2) 与 <d> 台词。",
    tags: ["六镜", "S1/S2 对白", "正反打"],
    difficulty: "进阶",
    vram: "8 GB 可分段跑",
    duration: "约 16.1 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["分镜逐镜渲染", "两个角色 RefMod", "轴线稳定"],
    assets: ["可选：两个角色的 RefMod", "可选：咖啡馆场景参考"],
    params: [
      ["镜头", "6 镜"],
      ["时长", "3 + 3 + 2 + 3 + 2 + 2 秒"],
      ["总帧数", "387"],
      ["承接", "后五镜链式衔接"],
    ],
    steps: [
      "套用示例后进入第 3 步，可看到六镜文字、时长与承接开关。",
      "给两位说话人分别填上角色 RefMod，保持左右站位和视线轴稳定。",
      "第 2 镜 (S1) 和第 4 镜 (S2) 的 <d> 台词按每秒 2–3 个字修改，其他镜不要加对白标签。",
      "先用低分辨率看正反打是否跳轴，再统一放大成片。",
    ],
    prompt: "Continuity-focused dialogue scene, matched lens and eyelines, stable screen direction, warm practical light, natural room tone, restrained performances.",
    promptZh: "注重连贯性的对话场景，镜头与视线匹配，画面方向稳定，温暖的实际光源，自然室内底噪，表演克制。",
    storyboard: DIALOGUE_STORYBOARD_SHOTS,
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
      storyboard: DIALOGUE_STORYBOARD_SHOTS,
    },
    note: "双人对白分镜只有说话镜头需要 (S1)/(S2) + <d> 标签；倾听镜头不要带对白标签。",
  },
  {
    id: "action-storyboard",
    cover: "/static/example-covers/action-storyboard.webp",
    index: "28",
    categories: ["cinematic", "story"],
    workflow: "storyboard",
    icon: "▤",
    tone: "blue",
    eyebrow: "短剧分镜 · 动作段落",
    title: "雨夜巷口追逐 · 六镜",
    summary: "全景、跟拍、冲击、细节、反应、收束六镜拆解跑动动作，画面方向与运动路径始终保持一致。",
    tags: ["六镜", "动作段落", "方向一致"],
    difficulty: "进阶",
    vram: "8 GB 可分段跑",
    duration: "约 14.0 秒",
    ratio: "1280×736 · 16:9",
    recommended: ["分镜逐镜渲染", "固定角色 RefMod", "方向清晰"],
    assets: ["可选：角色 RefMod", "可选：巷口场景参考"],
    params: [
      ["镜头", "6 镜"],
      ["时长", "6 × 2 秒"],
      ["总帧数", "336"],
      ["承接", "后五镜链式衔接"],
    ],
    steps: [
      "套用示例后进入第 3 步，可看到六镜动作拆解与时长。",
      "给主角填同一个 RefMod，保证六镜里脸、发型和服装连续。",
      "每镜只安排一个动作阶段：建立、跟拍、冲击、细节、反应、收束。",
      "不要中途改变奔跑方向；需要折返时另开一组镜头。",
    ],
    prompt: "Live-action action sequence, clear screen direction and movement path, physical weight, short shutter feel, practical light, natural impacts and environmental sound.",
    promptZh: "写实动作段落，画面方向与运动路径清晰，有真实重量感，短快门观感，实际光线，自然的冲击与环境声。",
    storyboard: ACTION_STORYBOARD_SHOTS,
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
      storyboard: ACTION_STORYBOARD_SHOTS,
    },
    note: "动作段落最怕方向乱跳；让奔跑者始终从左向右，冲击与细节镜也沿用同一方向。",
  },
  {
    id: "ambient-rain-extend",
    cover: "/static/example-covers/ambient-rain-extend.webp",
    index: "29",
    categories: ["cinematic", "story"],
    workflow: "extend",
    icon: "↠",
    tone: "lime",
    eyebrow: "视频续写 · 环境空镜续写",
    title: "雨停前的空镜续写",
    summary: "人物不动或已出画时，承接上一段潮湿街景，让雨势、霓虹、积水和风继续变化。",
    tags: ["已有视频", "环境续写", "空镜"],
    difficulty: "入门",
    vram: "8 GB 建议 124 帧一段",
    duration: "新增约 5.2 秒",
    ratio: "跟源视频或 1280×736",
    recommended: ["锚定 39 帧", "输出 124 帧", "固定机位"],
    assets: ["前续视频 1 段（MP4 / MOV / WEBM / MKV）"],
    params: [
      ["新增帧数", "124"],
      ["锚定长度", "39 帧"],
      ["音频", "自动生成"],
      ["软引导", "默认关闭"],
    ],
    steps: [
      "选择「视频续写」，上传要承接的视频；套用示例只预填参数，不会伪造源文件。",
      "提示词只延续环境变化，不要写新人物入画或切到别的地点。",
      "想保留原来的环境声，保持默认自动音频即可；需要静音可勾选「不沿用音频」。",
      "结尾停在稳定画面上，方便再续写下一段。",
    ],
    prompt: `integrated_multimodal_description: [Shot 1] Continue seamlessly from the final frame of the source clip. Keep the camera framing, light direction and scene geometry unchanged. The rain eases into a fine drizzle while water keeps dripping from the awning; puddles ripple in slow rings, neon reflections shiver across the wet pavement and a thin breath of steam drifts past the storefront. Do not introduce a new subject, an extra vehicle or a cut to another location. Finish on a stable frame suitable for another continuation.
overall_soundscape: Continue the existing rain ambience without a reset, gradually softening from steady rain to lighter drizzle, with occasional droplets from the awning and distant traffic.
non_diegetic_music: N/A`,
    promptZh: `integrated_multimodal_description: [Shot 1] 从源视频最后一帧无缝继续。保持镜头构图、光线方向与场景几何不变。雨势从持续降雨转为细密小雨，但雨棚仍不断滴水；水洼泛起缓慢的同心涟漪，霓虹倒影在湿路面上轻轻晃动，一缕薄蒸汽飘过店面。不引入新人物、额外车辆，也不切到其他地点。结尾停在稳定画面，便于继续下一段。
overall_soundscape: 不重置地延续原有雨声，从密集雨势逐渐过渡为细雨，伴随雨棚偶尔滴水与远处车流。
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
    note: "环境续写适合人物静止或已出画的镜头；有新动作或新台词时改用动作续写或对白续写模板。",
  },
  {
    id: "subject-style-reference",
    cover: "/static/example-covers/subject-style-reference.webp",
    index: "30",
    categories: ["cinematic", "character"],
    workflow: "reference",
    icon: "▣",
    tone: "violet",
    eyebrow: "参考生视频 · 主体/风格参考",
    title: "单图主体风格参考",
    summary: "只上传一张参考图固定主体外观或整体风格，生成全新的场景、动作和镜头，不照抄原图背景。",
    tags: ["单图参考", "新场景", "风格锁定"],
    difficulty: "入门",
    vram: "8 GB 建议 INT4",
    duration: "5.2 秒",
    ratio: "736×1280 · 9:16",
    recommended: ["单图参考", "重新设计场景", "保留外观特征"],
    assets: ["主体或风格参考图 1 张"],
    params: [
      ["参考", "Picture 1"],
      ["画幅", "736×1280"],
      ["帧数", "124"],
      ["音频", "自动生成"],
    ],
    steps: [
      "选择「参考生视频」，上传一张人物、产品或风格参考图，对应 <Picture 1>。",
      "提示词写清保留哪些特征（外观、材质、配色或风格），以及新场景和动作。",
      "不要复制原图背景；需要新背景时主动描述地点、天气和光源。",
      "要同时迁移动作或音色，改用动作迁移、声音参考或多素材融合模板。",
    ],
    prompt: `subject_definitions:
<Subject 1>: the main subject and visual style shown in <Picture 1>, keeping the defining appearance, material, color palette and style features.

summary:
[reference generation] A 5-second cinematic vertical shot of <Subject 1> placed in a newly designed quiet bookshop at late afternoon, using <Picture 1> only as subject and style reference, not as background.

retention_analysis:
<Subject 1> (throughout [Shot 1]): partially_preserved from <Picture 1>; keep the defining appearance, material and style features, while pose, background and lighting may change naturally.

detailed_description:
[Shot 1] Live-action 9:16 shot, medium framing at eye level. <Subject 1> sits on a wooden stool beside a tall window in a quiet old bookshop, afternoon sunlight falling through dusty glass and lighting the paper and fabric textures. The subject turns the head slowly toward the window, then lifts a hand to touch the shelf edge. The camera slowly pushes in from a slight side angle, keeping <Subject 1> centered with shallow depth of field. Do not copy the background of <Picture 1>.

overall_soundscape: Quiet bookshop room tone, faint street sound through the window, soft cloth movement and page rustle.
non_diegetic_music: N/A`,
    promptZh: `subject_definitions:
<Subject 1>: <Picture 1> 中呈现的主体与视觉风格，保留其可辨识的外观、材质、配色与风格特征。

summary:
[reference generation] <Subject 1> 被放入一间全新设计的安静旧书店中的 5 秒电影感竖屏镜头；<Picture 1> 仅作为主体与风格参考，不作为背景。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：partially_preserved from <Picture 1>；保留标志性外观、材质与风格特征，姿态、背景与光线可自然变化。

detailed_description:
[Shot 1] 实拍 9:16 镜头，平视中景。<Subject 1> 坐在安静旧书店高窗旁的木凳上，午后阳光穿过带尘玻璃，照亮纸张与织物质感。主体缓慢转头看向窗外，随后抬手轻触书架边缘。镜头从略偏侧的角度缓慢推近，让 <Subject 1> 保持居中，浅景深。不要复制 <Picture 1> 的背景。

overall_soundscape: 安静的旧书店底噪，窗外隐约街道声，轻微衣物摩擦与纸页翻动声。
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
    note: "只上传一张参考图时容易直接复制原图构图；提示词要明确写出新场景、新动作和镜头运动。",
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
