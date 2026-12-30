import{H as e,P as t,n}from"./app.js";var r=`{{BASE}}`;function i(e){let t=new Set;return e.map(e=>String(e||``).replace(/\s+/g,` `).trim()).filter(e=>!e||t.has(e)?!1:(t.add(e),!0)).join(` `)}function a(e){return(Math.max(0,Number(e)||0)/24).toFixed(2)}function o({hasFirstFrame:e,hasLastFrame:t,frames:n,language:r=`en`}){let i=a(n);return r===`zh`?e&&t?`关键帧对齐：第 0.00 秒必须精确使用提供的首帧，并在 ${i} 秒精确结束于提供的尾帧。`:e?`关键帧对齐：提供的首帧就是第 0.00 秒的精确第一帧。`:t?`关键帧对齐：提供的尾帧就是第 ${i} 秒的精确最后一帧。`:`关键帧对齐：使用提供的首帧作为起点、尾帧作为终点。`:e&&t?`Keyframe alignment: start exactly on the provided opening frame at 0.00 seconds and finish exactly on the provided closing frame at ${i} seconds.`:e?`Keyframe alignment: the provided opening frame is the exact first frame at 0.00 seconds.`:t?`Keyframe alignment: the provided closing frame is the exact final frame at ${i} seconds.`:`Keyframe alignment: use the provided opening keyframe at the start and the provided closing keyframe at the end.`}function s(e,t=`en`){let n=String(e||``).trim();return n?n.includes(`{{BASE}}`)||/[。！？.!?]$/.test(n)?n:t===`zh`?`${n}。`:`${n}.`:``}function c(e){return String(e||``).trim().replace(/[。！？.!?；;，,]+$/,``)}function l({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] ${s(i([e,t])||`An adult person with a distinctive appearance and clothing performs a clear main action, moving from a clear starting state to a clear ending state with readable facial expression and hand detail`)}
The shot is one continuous take in 【地点与时间】. Begin with 【主体起始姿态与画面构图】, then show a causal action chain: 【动作 1】 → 【动作 2】 → 【接触/反应/落定状态】. Camera: 【景别与机位】, 【固定/推近/拉远/跟随/环绕】 at 【速度与幅度】. Lighting: 【光源方向、色温、明暗反差】. Keep 【服装、道具、空间关系】 consistent, with honest skin, fabric and surface texture.

overall_soundscape: 【环境底噪】 + 【与动作同步的脚步、衣物、道具、呼吸或交通声】

non_diegetic_music: N/A`}function u(e=!1,t=!1,n=`en`){return n===`zh`?e&&t?`<Picture 1> 与所选角色 RefMod`:e?`<Picture 1>`:t?`所选角色 RefMod`:`当前选择的角色身份素材`:e&&t?`<Picture 1> and the selected character RefMod`:e?`<Picture 1>`:t?`the selected character RefMod`:`the selected character identity source`}function d(e,t=!1,n=!1,r=`en`){let i=r===`zh`,a=`<Picture 1>`,o=i?`所选角色 RefMod`:`the selected character RefMod`,s=i?`当前角色身份素材`:`the selected character identity source`,c=String(e||``),l=/<Picture\s*1>\s*(?:或|or|与|and)\s*(?:the selected character RefMod|所选角色\s*RefMod)/gi,u=t&&n?i?`<Picture 1> 与所选角色 RefMod`:`<Picture 1> and the selected character RefMod`:t?a:n?o:s;return c=c.replace(l,u),t||(c=c.replace(/<Picture\s*1>/gi,n?o:s)),n||(c=c.replace(/(?:the selected character RefMod|所选角色\s*RefMod)/gi,t?a:s)),c}function f(e=``){return String(e||``).trim().replace(/\s+/g,` `).replace(/[。.;；,，\s]+$/u,``)}function p({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] ${s(i([e,t])||`一位【年龄/性别】，【角色外观与服装】，正在完成【主要动作】，从【起始状态】到【结束状态】，表情与手部细节清晰`,`zh`)}
这是一个连续长镜头，发生在【地点与时间】。以【主体起始姿态与画面构图】开始，随后呈现清晰的因果动作链：【动作 1】→【动作 2】→【接触/反应/落定状态】。镜头：【景别与机位】，【固定/推近/拉远/跟随/环绕】，速度与幅度保持【速度与幅度】。光线：【光源方向、色温与明暗反差】。保持【服装、道具、空间关系】连贯，皮肤、织物与表面质感真实。

overall_soundscape: 【环境底噪】，以及【与动作同步的脚步、衣物、道具、呼吸或交通声】

non_diegetic_music: N/A`}var m=[{id:`text`,workflow:`text`,label:`单镜叙事`,labelEn:`Single-shot narrative`,hint:`主体、因果动作链、镜头运动、光线和环境声，适合普通叙事镜头。`,hintEn:`Subject, causal action chain, camera movement, lighting and ambience for a standard narrative shot.`,assetHint:`无素材`,assetHintEn:`No assets`,split:!0,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:l,buildZh:p,beats:[`镜头继续推进：补写主体动作的下一阶段、表情变化与空间关系。`,`切到更近景别：交代手部动作、关键道具与情绪反应。`,`环境与光线随动作变化：补充新的画面层次与声音细节。`,`动作落定：镜头减速或停稳，给环境声与画面留出收尾。`],beatsEn:[`Push the camera in: develop the next action beat, expression change and spatial relationship.`,`Cut to a closer framing: show hand action, a key prop and the emotional reaction.`,`Let the environment and light respond to the action; add new visual layers and sound details.`,`Land the action: slow or settle the camera and leave room for ambience and a clean ending.`]},{id:`text-dialogue`,workflow:`text`,label:`对白口播`,labelEn:`Direct-to-camera dialogue`,hint:`基础三段式结构，包含说话人 (S1)、语气、逐字台词和近景手机口播画面。`,hintEn:`Three-part structure with speaker (S1), delivery, verbatim line and a close-up phone-style talking-head shot.`,assetHint:`无素材`,assetHintEn:`No assets`,split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] ${s(i([e,t])||`A main character speaks to the camera with a clear emotion and intention, breathing naturally, blinking and using small hand gestures`)}
Use a smartphone or 35mm camera at eye level for a 【近景/半身】 composition, with 【固定/轻微手持】, flat or practical 【光线】, and deep enough focus to keep the room readable. The main character (S1), speaking in a 【语气、语速、音量】 voice close to the microphone, says: <d>[English] 【逐字台词，控制在每秒 2–3 个词】</d>. After speaking, hold a short natural pause and blink once.

overall_soundscape: 【室内底噪】, soft breathing, subtle clothing movement, close microphone proximity.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] ${s(i([e,t])||`【角色】面对镜头说出【情绪与目的】，同时保持自然呼吸、眨眼和轻微手势`,`zh`)}
使用手机或 35mm 镜头、平视机位拍摄【近景/半身】构图，【固定/轻微手持】，采用平实或实际的【光线】，景深足以保留环境可读性。主要人物（S1）以【语气、语速、音量】靠近麦克风说：<d>[Chinese]【逐字台词，控制在每秒 2–3 个词】</d>。说完后自然停顿片刻并眨眼一次。

overall_soundscape: 【室内底噪】，轻柔呼吸、细微衣物摩擦，近场麦克风质感。

non_diegetic_music: N/A`}},{id:`text-product`,workflow:`text`,label:`产品广告`,labelEn:`Product commercial`,hint:`强调产品外观、材质、功能细节、商业镜头和克制的棚拍声音。`,hintEn:`Emphasizes product appearance, material, functional details, commercial camera work and restrained studio sound.`,assetHint:`无素材`,assetHintEn:`No assets`,split:!1,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] ${s(i([e,t])||`A featured product sits on a clean tabletop setting while the camera reveals its key material and functional details`)}
This is a clean product commercial shot in one continuous take. The product starts at 【起始构图】, then the camera performs a 【缓慢推近/横移/俯拍/环绕】 to reveal 【材质、结构、按键、纹理或使用方式】. Use a 【35mm/50mm/90mm macro】 lens, controlled 【柔光/硬光/窗光】 from 【方向】, crisp reflections, honest material texture, and a restrained 【配色】 background. Keep the product shape, logo placement and proportions consistent; no on-screen text.

overall_soundscape: 【产品放置声、开合声、液体声、布料声】 with a quiet studio room tone.

non_diegetic_music: 【可选：低音量、节奏克制的氛围音乐；不需要写 N/A】`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] ${s(i([e,t])||`【产品名称与外观】放在【台面/场景】中，镜头展示【关键材质与功能细节】`,`zh`)}
这是一条干净的产品广告单镜长镜头。产品从【起始构图】开始，镜头以【缓慢推近/横移/俯拍/环绕】展示【材质、结构、按键、纹理或使用方式】。使用【35mm/50mm/90mm macro】镜头，来自【方向】的【柔光/硬光/窗光】，反射清晰，材质真实，背景使用克制的【配色】，产品形状、logo 位置与比例保持一致，画面无文字。

overall_soundscape: 轻微的【产品放置声、开合声、液体声、布料声】，以及安静的棚拍室内底噪。

non_diegetic_music: 【可选：低音量、节奏克制的氛围音乐；不需要写 N/A】`}},{id:`text-long`,workflow:`text`,label:`长视频分段`,labelEn:`Long video segments`,hint:`适合 10 秒以上的长镜头；超过约 22 秒（532 帧）会自动按 || 拆分连续动作阶段，避免一个镜头塞满剧情。`,hintEn:`For long shots over 10 seconds; above ~22 seconds (532 frames) it auto-splits continuous action beats with || so one shot does not carry the whole story.`,assetHint:`无素材`,assetHintEn:`No assets`,split:!0,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:l,buildZh:p,beats:[`建立地点、主体、起始姿态、镜头与光线。开始一段不剪切的连续动作。`,`延续同一动作的下一阶段，保持服装、道具、背景与光线方向连贯。`,`平稳推近或改变机位，交代反应、手部细节或新的空间关系。`,`让环境随动作变化，动作落定，结束在可继续衔接下一镜的稳定画面。`],beatsEn:[`Establish the location, subject, starting pose, lens and light. Begin one continuous action without cutting.`,`Continue the same action into its next physical beat; keep wardrobe, props, background and light direction continuous.`,`Move the camera closer or change the angle smoothly. Show a reaction, hand detail or new spatial relationship.`,`Let the environment respond, then settle the action. End on a stable frame that can continue into another shot.`]},{id:`frames`,workflow:`frames`,label:`自动匹配关键帧`,labelEn:`Auto match keyframes`,hint:`根据你已经上传的首帧或尾帧，自动生成对应的单帧或首尾转场提示词。`,hintEn:`Generates opening-frame, closing-frame or transition prompts based on the frames you uploaded.`,assetHint:`先传图片`,assetHintEn:`Upload image first`,requires:[`anyFrame`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n,hasFirstFrame:r,hasLastFrame:a}={}){let c=i([e,t]),l=o({hasFirstFrame:r,hasLastFrame:a,frames:n}),u;return u=a&&!r?`integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state: ${s(c||`【主体、场景与起始动作】`)} The subject then follows a clear path toward the provided closing frame, with the composition, pose and light gradually resolving into that final state. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut, no visual jump or ghosting.`:r&&!a?`integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${s(c||`【首帧中的主体、构图与起始动作】`)} Then the subject moves through 【动作/位移/表情变化】 while keeping the opening frame's 【外观、服装、空间关系与光线】. Camera: 【固定/轻微推进/跟随】. One continuous take.`:`integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${s(c||`【首帧状态与起始动作】`)} The subject moves through 【动作/位移/形变】, with 【中间过程与环境变化】, then the motion resolves precisely into the provided closing frame's 【姿态、构图与光线】. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut, no ghosting.`,`${l}

${u}

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n,hasFirstFrame:r,hasLastFrame:a}={}){let c=i([e,t]),l=o({hasFirstFrame:r,hasLastFrame:a,frames:n,language:`zh`}),u;return u=a&&!r?`integrated_multimodal_description: [Shot 1] 从一个合理的前序状态开始：${s(c||`【主体、场景与起始动作】`,`zh`)}主体随后沿清晰路径运动，构图、姿态与光线逐渐收束到提供的尾帧状态。镜头：【固定/轻微推进/拉远】。单镜连续拍摄，不剪切，不跳帧，不重影。`:r&&!a?`integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${s(c||`【首帧中的主体、构图与起始动作】`,`zh`)}随后主体完成【动作/位移/表情变化】，并保持首帧的【外观、服装、空间关系与光线】。镜头：【固定/轻微推进/跟随】。单镜连续拍摄。`:`integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${s(c||`【首帧状态与起始动作】`,`zh`)}主体先呈现【动作/位移/形变】，并经历【中间过程与环境变化】，最终精确落入提供尾帧的【姿态、构图与光线】。镜头：【固定/轻微推进/拉远】。单镜连续拍摄，不剪切，不重影。`,`${l}

${u}

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`}},{id:`frames-first`,workflow:`frames`,label:`首帧动画`,labelEn:`First-frame animation`,hint:`只锁定开头画面，适合人物从静止姿态开始走路、转身或做动作。`,hintEn:`Locks only the opening image; good for a character starting to walk, turn or act from a still pose.`,assetHint:`需首帧`,assetHintEn:`Needs first frame`,requires:[`firstFrame`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`The main subject performs a clear main action with natural body movement`;return`${o({hasFirstFrame:!0,hasLastFrame:!1,frames:n})}

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${s(r)}
Keep the same face, hair, wardrobe, props, spatial layout and light direction as the opening frame. Show a continuous causal motion with natural cloth, hair and weight follow-through. Camera: 【固定/轻微推进/跟随】 at 【高度与距离】. No cut, no jump, no new subject.

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`【主体】完成【动作】，身体动作自然连贯`;return`${o({hasFirstFrame:!0,hasLastFrame:!1,frames:n,language:`zh`})}

integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${s(r,`zh`)}
保持首帧中的面部、发型、服装、道具、空间布局与光线方向。呈现连续、有因果关系的动作，让衣物、头发与重量自然跟随。镜头：【固定/轻微推进/跟随】，【高度与距离】。不剪切，不跳帧，不出现新主体。

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`}},{id:`frames-last`,workflow:`frames`,label:`尾帧抵达`,labelEn:`Arrive at last frame`,hint:`只锁定最终画面，适合让人物或物体从合理前态进入指定结束姿态。`,hintEn:`Locks only the final image; lets a subject or object move from a plausible earlier state into the specified end pose.`,assetHint:`需尾帧`,assetHintEn:`Needs last frame`,requires:[`lastFrame`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`The main subject performs a clear main action and arrives precisely at the closing frame`;return`${o({hasFirstFrame:!1,hasLastFrame:!0,frames:n})}

integrated_multimodal_description: [Shot 1] Begin from a plausible earlier state and move continuously toward the provided closing frame. ${s(r)}
The final posture, framing, object placement and light must resolve exactly into the closing frame. Camera: 【固定/轻微推进/拉远】. One continuous take, no cut or ghosting.

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`【主体】完成【动作】，最终精确抵达尾帧`;return`${o({hasFirstFrame:!1,hasLastFrame:!0,frames:n,language:`zh`})}

integrated_multimodal_description: [Shot 1] 从一个合理的前序状态开始，连续运动并逐渐靠近提供的尾帧。${s(r,`zh`)}
最终姿态、构图、物体位置与光线必须精确落入尾帧。镜头：【固定/轻微推进/拉远】。单镜连续拍摄，不剪切，不重影。

overall_soundscape: 【与动作同步的环境声与音效】

non_diegetic_music: N/A`}},{id:`frames-transition`,workflow:`frames`,label:`首尾转场`,labelEn:`First-to-last transition`,hint:`同时锁定起点与终点，重点描述中间运动路径、镜头和环境变化。`,hintEn:`Locks both start and end, focusing on the motion path, camera and environmental changes in between.`,assetHint:`需首帧 + 尾帧`,assetHintEn:`Needs first + last frame`,requires:[`firstFrame`,`lastFrame`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`The main subject moves from the opening state through intermediate action and environmental change to the closing frame`;return`${o({hasFirstFrame:!0,hasLastFrame:!0,frames:n})}

integrated_multimodal_description: [Shot 1] Start exactly on the provided opening frame. ${s(r)}
Describe one continuous motion path from the opening pose to the closing pose. Keep face, wardrobe, props and scene identity coherent; let cloth, hair, rain, smoke or light change naturally as the subject moves. The last frame must match the closing frame exactly. Camera: 【固定/推进/拉远/跟随】, no cut.

overall_soundscape: 【连贯的环境底噪与动作音效】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`【主体】从首帧状态经过【中间动作与环境变化】抵达尾帧`;return`${o({hasFirstFrame:!0,hasLastFrame:!0,frames:n,language:`zh`})}

integrated_multimodal_description: [Shot 1] 从提供的首帧精确开始。${s(r,`zh`)}
描述一条从开场姿态到结尾姿态的连续运动路径。保持面部、服装、道具与场景身份连贯，让衣物、头发、雨、烟雾或光线随主体运动自然变化。最后一帧必须与尾帧完全一致。镜头：【固定/推进/拉远/跟随】，不剪切。

overall_soundscape: 【连贯的环境底噪与动作音效】

non_diegetic_music: N/A`}},{id:`frames-loop`,workflow:`frames`,label:`无缝循环`,labelEn:`Seamless loop`,hint:`同一张图作为首尾帧，适合雨滴、火焰、呼吸、布料或环境微动。`,hintEn:`Uses the same image as opening and closing frame for rain, fire, breathing, fabric or subtle ambient motion.`,assetHint:`同一张图传两次`,assetHintEn:`Same image twice`,requires:[`firstFrame`,`lastFrame`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`Subtle repeating motion such as rain, flame, breathing, fabric movement or ambient motion`;return`${o({hasFirstFrame:!0,hasLastFrame:!0,frames:n})}

integrated_multimodal_description: [Shot 1] A seamless visual loop using the same image as the opening and closing frame. ${s(r)}
Use a locked camera and a repeating ambient motion. Keep the composition, exposure and light source fixed; the final frame must return cleanly to the opening state. Avoid cuts, camera moves that reset abruptly, or new objects entering frame.

overall_soundscape: 【可无缝循环的环境底噪与轻微动作声】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`【循环动作：雨滴、火焰、呼吸、布料摆动或轻微环境运动】`;return`${o({hasFirstFrame:!0,hasLastFrame:!0,frames:n,language:`zh`})}

integrated_multimodal_description: [Shot 1] 使用同一张图作为首帧与尾帧，生成无缝视觉循环。${s(r,`zh`)}
使用锁定机位与重复的环境运动。构图、曝光与光源保持固定；最后一帧必须干净地回到开场状态。避免剪切、突然重置的运镜，或新物体进入画面。

overall_soundscape: 【可无缝循环的环境底噪与轻微动作声】

non_diegetic_music: N/A`}},{id:`character`,workflow:`character`,label:`视频换人`,labelEn:`Character swap`,hint:`人物图或 RefMod + 表演视频，完整替换脸、发型、身材和整套服装，保留动作、机位和场景。原声、静音或自动生成由参数决定。`,hintEn:`Character image or RefMod plus a performance video; fully replaces face, hair, body and outfit while keeping motion, camera and scene. Audio mode follows the parameter.`,assetHint:`人物图/RefMod + 表演视频`,assetHintEn:`Character image/RefMod + performance video`,requires:[`identity`,`video`],split:!1,recommended:{aspect:`9:16`,cfg:1},build:function({base:e=``,beat:t=``,hasPicture:n=!1,hasRefmod:r=!1,refmodDescription:a=``,audioMode:o=`forced`}={}){let c=i([d(e,n,r,`en`),t]),l=c?` ${s(c)}`:``,p=u(n,r,`en`),m=r?f(a):``,h=`${p.charAt(0).toUpperCase()}${p.slice(1)}`,g=m?`<Subject 1>: the person supplied by ${p}: ${m}. ${h} is the only identity reference for <Subject 1>; do not invent appearance details beyond it. The final video shows <Subject 1> in place of the performer in <Video 1>.`:`<Subject 1>: the person supplied by ${p}. This is the only identity reference for <Subject 1>; do not describe or invent any appearance detail in words. The final video shows <Subject 1> in place of the performer in <Video 1>.`,_=m?` (${m})`:``,v=o===`forced`,y=o===`none`;return`subject_definitions:
<Video 1> is the source performance video for this editing task.
${g}

summary:
[video editing + reference generation${v?` + audio reuse`:``}] Completely replace the performer in <Video 1> with <Subject 1>. Every visible trait of <Subject 1> comes from ${p} only. Keep only the body motion, gestures, camera path, scene, background and lighting${v?`, plus the original audio`:``} from <Video 1>; the source performer's identity and clothing are removed entirely.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity and all visible traits fully_preserved from ${p}.
<Video 1> (throughout [Shot 1]): body motion, posture, head turns, gestures, framing, camera movement, scene layout, background, shadows, depth and lighting attribute_transfer from <Video 1>.${v?`
<Audio 1> (throughout [Shot 1]): original voice, room tone and synchronized action sounds fully_preserved from <Audio 1>.`:``}

detailed_description:
[Shot 1]${l} Live-action video in the same shot, framing, room, background and lighting as <Video 1>. <Subject 1> is the performer and matches ${p}${_} exactly, with the face clearly readable. The source performer's identity and clothing are completely gone and must not reappear. <Subject 1> performs the same body motion as <Video 1> while hair and fabric react naturally. Walls, floor, furniture, shadows, depth of field and light direction stay exactly as in <Video 1>; do not change location.${v?` Lips stay synchronized with <Audio 1>; do not use speaker or dialogue markup when reusing the original audio.`:y?``:` Do not copy the source performer's voice.`}

overall_soundscape: ${v?`Match <Audio 1>: original voice, room tone and synchronized action sounds.`:y?`N/A`:`New diegetic sound only: footsteps, fabric, breathing, room tone and props synchronized with the visible action.`}

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,hasPicture:n=!1,hasRefmod:r=!1,refmodDescription:a=``,audioMode:o=`forced`}={}){let c=i([d(e,n,r,`zh`),t]),l=c?` ${s(c,`zh`)}`:``,p=u(n,r,`zh`),m=r?f(a):``,h=m?`<Subject 1>: ${p} 中的人物：${m}。${p} 是 <Subject 1> 的唯一身份参考，不要臆造超出该描述的外观细节。成片中以 <Subject 1> 替换 <Video 1> 中的表演者。`:`<Subject 1>: ${p} 中的人物。${p} 是 <Subject 1> 的唯一身份参考，此处不用文字描述也不臆造任何外观细节。成片中以 <Subject 1> 替换 <Video 1> 中的表演者。`,g=m?`（${m}）`:``,_=o===`forced`,v=o===`none`;return`subject_definitions:
<Video 1> 是本次视频编辑的源表演视频。
${h}

summary:
[video editing + reference generation${_?` + audio reuse`:``}] 用 <Subject 1> 完整替换 <Video 1> 中的表演者。<Subject 1> 的所有可见特征都只来自 ${p}。只保留 <Video 1> 的动作、姿态、镜头、场景、背景、光线${_?`和原声`:``}；原表演者的身份和衣服全部去除。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份与全部可见特征 fully_preserved from ${p}。
<Video 1>（贯穿 [Shot 1]）：动作、姿态、转头、手势、构图、镜头运动、场景布局、背景、阴影、景深和光线 attribute_transfer from <Video 1>。${_?`
<Audio 1>（贯穿 [Shot 1]）：原始人声、环境声与同步动作声 fully_preserved from <Audio 1>。`:``}

detailed_description:
[Shot 1]${l} 与 <Video 1> 同一镜头、同一构图、同一房间、同一背景和同一光线的实拍视频。表演者是 <Subject 1>，与 ${p}${g} 完全一致，脸部清晰可见；原表演者的身份和衣服完全消失，不得再次出现。<Subject 1> 完成与 <Video 1> 相同的动作，头发和衣物自然摆动。墙面、地面、家具、阴影、景深和光线保持 <Video 1> 原样，不换场景。${_?`嘴唇与 <Audio 1> 保持同步；沿用原声时不要写说话人或对白标记。`:v?``:`不要复制原视频表演者的声音。`}

overall_soundscape: ${_?`完整匹配 <Audio 1> 的原始人声、环境声与同步动作声，并与口型同步。`:v?`N/A`:`只生成与画面动作同步的环境声、脚步、衣物、呼吸和道具声，不复制原视频人声。`}

non_diegetic_music: N/A`}},{id:`character-speech`,workflow:`character`,label:`换人并生成台词`,labelEn:`Swap character and generate dialogue`,hint:`使用人物图或 RefMod，保留参考视频动作与镜头，生成新的声音和同步口型台词。`,hintEn:`Uses a character image or RefMod to keep reference motion and camera while generating a new voice and synchronized lip-sync dialogue.`,assetHint:`人物图/RefMod + 参考视频`,assetHintEn:`Character image/RefMod + reference video`,requires:[`identity`,`video`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,hasPicture:n=!1,hasRefmod:r=!1,refmodDescription:a=``}={}){let o=i([d(e,n,r,`en`),t]),c=o?`${s(o)} `:``,l=u(n,r,`en`),p=r?f(a):``,m=p?` (${p})`:``,h=`body build, gender presentation, shoulder width, chest, waist, hips, limb proportions, complete outfit with every visible layer (top, jacket or outerwear, bottom, shoes, belt if present, accessories)`;return`subject_definitions:
<Video 1> is the source performance video for the editing task.
${n?`<Picture 1> is the target character: the person whose face, eyes, eyebrows, nose, lips, skin tone, hairstyle, ${h} are visible in <Picture 1>.`:`<Subject 1> is the target character defined by ${l}${m}: the person whose face, eyes, eyebrows, nose, lips, skin tone, hairstyle, ${h} are visible in that reference.`}
<Subject 1> is the person from ${l}${m}. The final video shows <Subject 1> in place of the performer from <Video 1>.

summary:
[video editing + reference generation] The final video completely replaces the source performer with <Subject 1>: the target person's face, hair, body and complete outfit replace the source performer's face, hair, body and clothing. <Subject 1> follows the body motion, framing and camera rhythm of <Video 1> while speaking a new synchronized line in the same scene.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, facial identity, skin texture, hairstyle, body build, gender presentation, shoulder width, chest, waist, hips, limb proportions, complete outfit and accessories fully_preserved from ${l}. The visible body is the target person's body.
<Video 1> (throughout [Shot 1]): posture, head movement, hand gestures, camera framing, camera movement, scene layout, background and lighting attribute_transfer from <Video 1>.
The new spoken voice is newly generated for this shot and must remain stable throughout the shot.

detailed_description:
[Shot 1] ${c}A live-action shot with the same framing and camera movement as <Video 1>. <Subject 1> has the same face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body build, gender presentation, shoulder width, chest, waist, hips, limb proportions, complete outfit (top, jacket or outerwear, bottom, shoes, belt if present, accessories) as ${l}${m}; the face is clearly readable whenever it is visible. The target person's body and complete outfit replace the source performer's body and clothing completely; only the body motion, pose, gestures and camera path come from <Video 1>. <Subject 1> (S1), speaking in a 【语气、语速、年龄感】 voice close to the microphone, says: <d>[English] 【逐字台词，按每秒 2–3 个词控制】</d>. Lip movement, breathing and small facial reactions follow the new line. The scene, background, shadows and lighting match <Video 1>.

overall_soundscape: 【场景底噪】 plus natural breathing, cloth movement and synchronized action sounds.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,hasPicture:n=!1,hasRefmod:r=!1,refmodDescription:a=``}={}){let o=i([d(e,n,r,`zh`),t]),c=o?`${s(o,`zh`)} `:``,l=u(n,r,`zh`),p=r?f(a):``,m=p?`（${p}）`:``,h=`体型、性别呈现、肩宽、胸廓、腰胯、四肢比例，以及包含上装、外套、下装、鞋、腰带（如有）与配饰在内的完整服装层级`;return`subject_definitions:
<Video 1> 是本次视频编辑的源表演视频。
${n?`<Picture 1> 是目标角色：即 <Picture 1> 中可见的那个人，具有该参考中的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、${h}。`:`<Subject 1> 是由${l}定义的目标角色${m}，具有该参考中的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、${h}。`}
<Subject 1> 是来自 ${l}${m} 的人物。成片中以 <Subject 1> 作为画面里的表演者。

summary:
[video editing + reference generation] 成片用 <Subject 1> 完整替换 <Video 1> 中的表演者：目标人物的面部、头发、身体与整套服装替换原表演者的面部、头发、身体与服装。<Subject 1> 在 <Video 1> 相同的场景里，保持其身体动作、构图与镜头节奏，并说出新的同步人声台词。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、面部身份、皮肤质感、眼睛、眉毛、鼻子、嘴唇、肤色、发型、体型、性别呈现、肩宽、胸廓、腰胯、四肢比例、完整服装与配饰 fully_preserved from ${l}。画面中可见的身体是目标人物的身体。
<Video 1>（贯穿 [Shot 1]）：姿态、头部运动、手势、镜头构图、镜头运动、场景布局、背景与光线 attribute_transfer from <Video 1>。
新说出的人声为新生成内容，并在本镜内保持稳定。

detailed_description:
[Shot 1] ${c}与 <Video 1> 使用相同构图和摄影机运动的实拍画面。<Subject 1> 的面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、体型、性别呈现、肩宽、胸廓、腰胯、四肢比例，以及包含上装、外套、下装、鞋、腰带（如有）与配饰的完整服装都与 ${l}${m} 一致，脸部可见时始终清晰可辨。目标人物的身体与整套服装完整替换原表演者的身体与服装；只有身体动作、姿态、手势与镜头轨迹来自 <Video 1>。<Subject 1>（S1）以【语气、语速、年龄感】靠近麦克风说：<d>[Chinese]【逐字台词，按每秒 2–3 个词控制】</d>。口型、呼吸与细微面部反应贴合新台词。场景、背景、阴影与光线均与 <Video 1> 一致。

overall_soundscape: 【场景底噪】，以及自然呼吸、衣物摩擦与同步动作声。

non_diegetic_music: N/A`}},{id:`character-still`,workflow:`reference`,label:`人物一致性镜头`,labelEn:`Character consistency shot`,hint:`只用人物图或 RefMod 生成新动作，背景和机位允许重新设计。`,hintEn:`Uses only a character image or RefMod to generate a new action; background and camera can be redesigned.`,assetHint:`人物图或 RefMod`,assetHintEn:`Character image or RefMod`,requires:[`identity`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,hasPicture:n=!1,hasRefmod:r=!1}={}){let a=i([d(e,n,r,`en`),t])||`The subject performs 【主要动作】 with clear camera direction and environment sound.`,o=u(n,r,`en`);return`subject_definitions:
<Subject 1>: The person defined by ${o}, keeping the exact face, eyes, eyebrows, nose, lips, skin tone, hairstyle, body proportions and signature outfit.

summary:
[reference generation] One continuous cinematic shot of <Subject 1> performing a clear action in 【地点】, with a defined lens, camera move and light source.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face geometry, hairstyle, skin tone, body proportions and signature clothing fully_preserved from ${o}.
Pose, expression, hand gestures, camera angle, background, weather and lighting may change naturally for this shot.

detailed_description:
[Shot 1] ${s(a)}
Describe the starting pose, causal action chain, camera movement, environment, light direction and final frame. Do not copy the character-reference background unless explicitly requested. Keep one coherent performance and keep the identity from ${o} consistent.

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,hasPicture:n=!1,hasRefmod:r=!1}={}){let a=i([d(e,n,r,`zh`),t])||`主体完成【主要动作】，镜头方向清晰，环境声自然。`,o=u(n,r,`zh`);return`subject_definitions:
<Subject 1>: 以${o} 为角色身份来源，完整保留面部、眼睛、眉毛、鼻子、嘴唇、肤色、发型、身体比例与标志性服装。

summary:
[reference generation] <Subject 1> 在【地点】完成一个清晰动作的单镜电影感镜头，镜头、机位与光源明确。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、面部结构、发型、肤色、身体比例与标志性服装 fully_preserved from ${o}。
姿态、表情、手势、镜头角度、背景、天气与光线可以为本镜自然变化。

detailed_description:
[Shot 1] ${s(a,`zh`)}
描述起始姿态、因果动作链、镜头运动、环境、光线方向与最终画面。除非明确要求，不要复制角色参考素材的背景。保持表演连贯，并始终保持${o} 定义的人物身份。

overall_soundscape: 【与动作同步的环境声、脚步、衣物、呼吸和道具声】

non_diegetic_music: N/A`}},{id:`character-dialogue`,workflow:`reference`,label:`双人对白`,labelEn:`Two-person dialogue`,hint:`两张人物图 + 两段音色参考，按 S1/S2 生成连续双人对话。`,hintEn:`Two character images + two voice references for a continuous S1/S2 dialogue.`,assetHint:`2 人物图 + 2 音频`,assetHintEn:`2 character images + 2 audio`,requires:[`picture2`,`audio2`],split:!1,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`subject_definitions:
<Subject 1>: The first person from <Picture 1>, with the face, hairstyle and wardrobe defined by <Picture 1> and the voice referenced from <Audio 1>.
<Subject 2>: The second person from <Picture 2>, with the face, hairstyle and wardrobe defined by <Picture 2> and the voice referenced from <Audio 2>.

summary:
[reference generation + audio reference] A single continuous two-person dialogue inside 【地点】.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 1>; voice timbre weak_reference from <Audio 1>.
<Subject 2> (throughout [Shot 1]): face, hair, wardrobe and body proportions partially_preserved from <Picture 2>; voice timbre weak_reference from <Audio 2>.
Keep eyelines, screen direction and distance between the two people consistent.

detailed_description:
[Shot 1] ${s(i([e,t])||`Two people have a short natural exchange in the same room.`)}
<Subject 1> (S1), speaking in a 【语气】 voice, says: <d>[English] 【第一句台词】</d>. <Subject 2> (S2) reacts, then replies in a 【语气】 voice: <d>[English] 【第二句台词】</d>. Keep the exchange within the shot duration and preserve natural pauses, breathing and hand gestures.

overall_soundscape: 【室内底噪、衣物摩擦、杯子/桌面等轻微道具声】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`subject_definitions:
<Subject 1>: 来自 <Picture 1> 的第一位人物，面部、发型与服装以 <Picture 1> 为准，声音参考 <Audio 1>。
<Subject 2>: 来自 <Picture 2> 的第二位人物，面部、发型与服装以 <Picture 2> 为准，声音参考 <Audio 2>。

summary:
[reference generation + audio reference] 在【地点】内完成一段单镜连续的双人对话。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 partially_preserved from <Picture 1>；音色 weak_reference from <Audio 1>。
<Subject 2>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 partially_preserved from <Picture 2>；音色 weak_reference from <Audio 2>。
两人之间的视线、画面方向与距离保持连贯。

detailed_description:
[Shot 1] ${s(i([e,t])||`两个人在同一空间里进行一段简短自然的对话。`,`zh`)}
<Subject 1>（S1）以【语气】的嗓音说：<d>[Chinese]【第一句台词】</d>。<Subject 2>（S2）先做出反应，再以【语气】的嗓音回答：<d>[Chinese]【第二句台词】</d>。对话控制在本镜时长内，保留自然停顿、呼吸与手势。

overall_soundscape: 【室内底噪、衣物摩擦、杯子/桌面等轻微道具声】

non_diegetic_music: N/A`}},{id:`reference`,workflow:`reference`,label:`主体/风格参考`,labelEn:`Subject/style reference`,hint:`只用一张图片固定人物、产品或风格，再生成全新的场景与动作。`,hintEn:`Uses one image to lock a person, product or style, then generates a new scene and action.`,assetHint:`图片参考`,assetHintEn:`Image reference`,requires:[`picture`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`Place the subject in a new scene and perform 【主要动作】.`;return`subject_definitions:
<Subject 1>: 【主体 / 场景 / 风格】 shown in <Picture 1>, keeping 【需要保留的外观、材质、配色或风格特征】.

summary:
[reference generation] A ${a(n)}-second cinematic shot of <Subject 1> in 【新场景】, using <Picture 1> only for 【角色外观 / 场景 / 风格 / 构图】.

retention_analysis:
<Subject 1> (throughout [Shot 1]): partially_preserved from <Picture 1>; keep 【需要保留的特征】, while expression, pose, background and lighting may change naturally.

detailed_description:
[Shot 1] ${s(r)}
Define subject position, action chain, camera movement, environment, light source and final frame. Do not copy the source background unless it is explicitly described.

overall_soundscape: 【与画面同步的环境声与动作音效】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`把主体放进新场景，并完成【主要动作】。`;return`subject_definitions:
<Subject 1>: <Picture 1> 中呈现的【主体 / 场景 / 风格】，保留【需要保留的外观、材质、配色或风格特征】。

summary:
[reference generation] <Subject 1> 在【新场景】中的 ${a(n)} 秒电影感镜头，只把 <Picture 1> 用作【角色外观 / 场景 / 风格 / 构图】参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：partially_preserved from <Picture 1>；保持【需要保留的特征】，表情、姿态、背景与光线可以自然变化。

detailed_description:
[Shot 1] ${s(r,`zh`)}
明确主体位置、动作链、镜头运动、环境、光源与最终画面。除非明确描述，否则不要复制参考图背景。

overall_soundscape: 【与画面同步的环境声与动作音效】

non_diegetic_music: N/A`}},{id:`reference-motion`,workflow:`reference`,label:`动作迁移`,labelEn:`Motion transfer`,hint:`图片负责人物造型，静音视频负责舞蹈、动作节奏和镜头运动。`,hintEn:`The image defines the character; the muted video defines dance, action rhythm and camera movement.`,assetHint:`人物图 + 动作视频`,assetHintEn:`Character image + motion video`,requires:[`picture`,`video`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`Transfer the choreography, camera rhythm and pacing from the video to the new subject.`;return`subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the exact face, hairstyle, skin tone, outfit silhouette, colors and body proportions.
<Video 1>: Motion, choreography, framing and camera rhythm reference only.
<Scene 1>: 【新的场景、空间与光线】.

summary:
[reference generation] A ${a(n)}-second shot of <Subject 1> performing in <Scene 1>, transferring motion and camera rhythm from <Video 1>.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, hairstyle, outfit design and body proportions fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): choreography timing, weight shifts, hand accents, travel direction, framing and camera rhythm attribute_transfer from <Video 1>.
The new scene <Scene 1> is generated from the written description.

detailed_description:
[Shot 1] ${s(r)}
Start from the same body orientation as <Video 1>, then follow its main motion beats without copying the original background. Keep the full body readable and let cloth, hair and props react naturally. Camera follows the reference rhythm but remains physically plausible in <Scene 1>.

overall_soundscape: 【新场景的环境底噪与动作声】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`把参考视频的舞蹈、镜头节奏与运动速度迁移到新主体上。`;return`subject_definitions:
<Subject 1>: 来自 <Picture 1> 的表演者，完整保留面部、发型、肤色、服装轮廓、颜色与身体比例。
<Video 1>: 仅作为动作、编排、构图与镜头节奏参考。
<Scene 1>: 【新的场景、空间与光线】。

summary:
[reference generation] <Subject 1> 在 <Scene 1> 中表演的 ${a(n)} 秒镜头，从 <Video 1> 迁移动作与镜头节奏。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、发型、服装设计与身体比例 fully_preserved from <Picture 1>。
<Video 1>（贯穿 [Shot 1]）：动作节奏、重心变化、手势强调、移动方向、构图与镜头节奏 attribute_transfer from <Video 1>。
<Scene 1> 根据文字描述新生成。

detailed_description:
[Shot 1] ${s(r,`zh`)}
从与 <Video 1> 相同的身体朝向开始，然后跟随其主要动作节拍，但不要复制原背景。保持全身清晰可读，让衣物、头发与道具自然反应。镜头跟随参考节奏，同时在 <Scene 1> 中保持物理合理。

overall_soundscape: 【新场景的环境底噪与动作声】

non_diegetic_music: N/A`}},{id:`reference-voice`,workflow:`reference`,label:`声音/对白参考`,labelEn:`Voice/dialogue reference`,hint:`图片负责身份，音频只提供音色、语速和说话节奏，生成新的台词。`,hintEn:`The image defines identity; audio only provides timbre, pace and speaking rhythm for a new line.`,assetHint:`人物图 + 音频`,assetHintEn:`Character image + audio`,requires:[`picture`,`audio`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`The subject speaks directly to the camera with the voice reference's timbre and rhythm.`;return`subject_definitions:
<Subject 1>: The person from <Picture 1>, keeping the exact face, hairstyle, skin tone, wardrobe and body proportions.
<Audio 1>: Voice timbre, rhythm and delivery reference only.

summary:
[reference generation + audio reference] A ${a(n)}-second single-shot performance of <Subject 1> speaking in 【地点】, using <Audio 1> only as the voice reference.

retention_analysis:
<Subject 1> (throughout [Shot 1]): face, hair, wardrobe and body proportions fully_preserved from <Picture 1>.
<Audio 1> (throughout [Shot 1]): vocal timbre, rhythm and speaking energy weak_reference from <Audio 1>; do not copy background noise.

detailed_description:
[Shot 1] ${s(r)}
<Subject 1> (S1), speaking in a voice matching <Audio 1>, says: <d>[English] 【逐字台词】</d>. Use a 【近景/半身】 framing, natural blinking and small hand gestures. Lip movement, breathing and pauses must match the spoken line.

overall_soundscape: 【场景底噪与轻微动作声】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`主体面对镜头说话，声音参考 <Audio 1> 的音色与说话节奏。`;return`subject_definitions:
<Subject 1>: 来自 <Picture 1> 的人物，保留面部、发型、肤色、服装与身体比例。
<Audio 1>: 只作为音色、节奏与表达方式的参考。

summary:
[reference generation + audio reference] <Subject 1> 在【地点】说话的 ${a(n)} 秒单镜表演，只把 <Audio 1> 作为声音参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：面部、头发、服装与身体比例 fully_preserved from <Picture 1>。
<Audio 1>（贯穿 [Shot 1]）：音色、节奏与说话能量 weak_reference from <Audio 1>，不复制背景噪声。

detailed_description:
[Shot 1] ${s(r,`zh`)}
<Subject 1>（S1）以接近 <Audio 1> 的嗓音说：<d>[Chinese]【逐字台词】</d>。使用【近景/半身】构图、自然眨眼与小幅手势。口型、呼吸与停顿必须贴合台词。

overall_soundscape: 【场景底噪与轻微动作声】

non_diegetic_music: N/A`}},{id:`reference-fusion`,workflow:`reference`,label:`多素材融合`,labelEn:`Multi-reference fusion`,hint:`人物图 + 动作视频 + 音频，同时控制身份、动作和声音或节奏。`,hintEn:`Character image + motion video + audio control identity, motion and voice or rhythm together.`,assetHint:`图片 + 视频 + 音频`,assetHintEn:`Image + video + audio`,requires:[`picture`,`video`,`audio`],split:!1,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`Combine the subject, motion, camera and sound references into one new shot.`;return`subject_definitions:
<Subject 1>: The performer from <Picture 1>, keeping the exact face, hairstyle, outfit design, colors and body proportions.
<Video 1>: Motion, choreography, framing and camera rhythm reference only.
<Audio 1>: Rhythm, energy or voice reference only.
<Scene 1>: 【新场景与光线】.

summary:
[reference generation + audio reference] A ${a(n)}-second continuous shot of <Subject 1> in <Scene 1>, using <Picture 1> for identity, <Video 1> for motion and camera rhythm, and <Audio 1> for energy or voice reference.

retention_analysis:
<Subject 1> (throughout [Shot 1]): identity, face, hairstyle, outfit and body proportions fully_preserved from <Picture 1>.
<Video 1> (throughout [Shot 1]): choreography, camera direction, timing and movement amplitude attribute_transfer from <Video 1>.
<Audio 1> (throughout [Shot 1]): rhythm, energy or vocal timbre weak_reference from <Audio 1>.

detailed_description:
[Shot 1] ${s(r)}
Follow the main motion and camera beats from <Video 1>, but place the action in the newly described scene. Keep the subject identity and outfit clear throughout. No cuts or reference overlays.

overall_soundscape: 【新场景底噪与动作声，并与 <Audio 1> 的能量或节奏一致】

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``,frames:n}={}){let r=i([e,t])||`把人物、动作、镜头与声音参考融合成一个新镜头。`;return`subject_definitions:
<Subject 1>: 来自 <Picture 1> 的表演者，保留面部、发型、服装设计、颜色与身体比例。
<Video 1>: 仅作为动作、编排、构图与镜头节奏参考。
<Audio 1>: 仅作为节奏、能量或声音参考。
<Scene 1>: 【新场景与光线】。

summary:
[reference generation + audio reference] <Subject 1> 在 <Scene 1> 中的 ${a(n)} 秒连续镜头，使用 <Picture 1> 定义身份、<Video 1> 定义动作与镜头节奏、<Audio 1> 定义能量或声音参考。

retention_analysis:
<Subject 1>（贯穿 [Shot 1]）：身份、面部、发型、服装与身体比例 fully_preserved from <Picture 1>。
<Video 1>（贯穿 [Shot 1]）：动作编排、镜头方向、时间与动作幅度 attribute_transfer from <Video 1>。
<Audio 1>（贯穿 [Shot 1]）：节奏、能量或音色 weak_reference from <Audio 1>。

detailed_description:
[Shot 1] ${s(r,`zh`)}
跟随 <Video 1> 的主要动作与镜头节拍，但把动作放进新描述的场景中。全程保持主体身份与服装清晰。不剪切，不叠加参考画面。

overall_soundscape: 【新场景底噪与动作声，并与 <Audio 1> 的能量或节奏一致】

non_diegetic_music: N/A`}},{id:`storyboard`,workflow:`storyboard`,label:`剧情短剧`,labelEn:`Drama short`,hint:`建立 → 动作 → 反应 → 收束的四段式剧情节奏，适合 15–30 秒短剧。`,hintEn:`Four-beat establish → action → reaction → payoff rhythm for 15–30 second shorts.`,assetHint:`可选角色 RefMod`,assetHintEn:`Optional character RefMod`,split:!1,shotCount:4,recommended:{aspect:`9:16`,audio:`generate`,cfg:1},global:`Live-action short drama with a consistent lead character, restrained handheld camera, practical motivated lighting, honest skin and fabric texture, natural environmental sound.`,globalZh:`写实短剧，主角身份一致，克制的手持摄影，有动机的实际光线，真实的皮肤与织物质感，自然环境声。`,beats:[`Shot 1 — Establish: define the location, time, weather, subject position and overall light. Start with a wide or medium-wide framing and one clear visual hook.`,`Shot 2 — Action: cut closer as the main action begins. Show cause, movement direction, speed and physical contact; keep wardrobe and props continuous.`,`Shot 3 — Reaction: move to a medium close-up on the face or hands. Show the emotional response, a decision or an important detail.`,`Shot 4 — Payoff: let the action settle, reveal the consequence, and end on a stable frame that suggests what happens next.`,`Shot 5 — Insert: close-up of a key prop, texture, screen, document or environmental detail that carries the story.`,`Shot 6 — Ending: pull back or hold the final composition; leave a clean cut point and a lingering environmental sound.`],beatsZh:[`Shot 1 — 建立：交代地点、时间、天气、主体位置与整体光线。用全景或中全景开始，并给一个清晰的视觉钩子。`,`Shot 2 — 动作：主动作开始时切近，交代起因、运动方向、速度与身体接触；保持服装和道具连续。`,`Shot 3 — 反应：切到面部或手部的中近景，呈现情绪反应、决定或关键细节。`,`Shot 4 — 结果：让动作落定，揭示后果，结束在暗示下一步的稳定画面。`,`Shot 5 — 插入：用关键道具、纹理、屏幕、文件或环境细节的特写承载剧情信息。`,`Shot 6 — 收束：拉远或保持最终构图，留下干净的剪辑点和延续的环境声。`],build:({base:e=``}={})=>String(e||``).trim()||`Live-action short drama with a consistent lead character, restrained handheld camera, practical motivated lighting, natural environmental sound.`,buildZh:({base:e=``}={})=>String(e||``).trim()||`写实短剧，主角身份一致，克制的手持摄影，有动机的实际光线，自然环境声。`},{id:`storyboard-dialogue`,workflow:`storyboard`,label:`双人对白`,labelEn:`Two-person dialogue`,hint:`双人建立、正反打、倾听反应和共同收束，包含 (S1)/(S2) 对白节奏。`,hintEn:`Two-shot setup, shot/reverse-shot, listening reactions and a shared ending with (S1)/(S2) dialogue rhythm.`,assetHint:`2 个人物 RefMod`,assetHintEn:`2 character RefMods`,split:!1,shotCount:6,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},global:`Continuity-focused dialogue scene, matched lens and eyelines, stable screen direction, warm practical light, natural room tone, restrained performances.`,globalZh:`注重连贯性的对话场景，镜头与视线匹配，画面方向稳定，温暖的实际光源，自然室内底噪，表演克制。`,beats:[`Shot 1 — Two-shot: establish both characters, their distance, eyelines and the room layout. Keep speaker positions consistent.`,`Shot 2 — Speaker A: medium close-up on the first character. Use a stable angle, natural breathing and one short spoken line with (S1) and <d>[English] Replace with a short spoken line.</d>.`,`Shot 3 — Listener reaction: show the second character listening, reacting and preparing to answer; no rushed cutaway.`,`Shot 4 — Speaker B: reverse angle on the second character with a matched lens and light direction. Use (S2) and a short spoken reply: <d>[English] 【逐字台词】</d>.`,`Shot 5 — Shared reaction: return to a two-shot or over-the-shoulder framing as the emotional consequence lands.`,`Shot 6 — Hold: let the silence and room tone settle before the cut.`],beatsZh:[`Shot 1 — 双人镜头：建立两个人物、距离、视线关系与房间布局，保持说话人的位置一致。`,`Shot 2 — 说话人 A：第一位人物的中近景。使用稳定机位、自然呼吸，并用 (S1) 与 <d>[Chinese]【逐字台词】</d> 说出一句短台词。`,`Shot 3 — 倾听反应：表现第二位人物倾听、反应并准备回答，不要仓促切走。`,`Shot 4 — 说话人 B：用匹配的镜头与光线方向拍第二位人物的反打，并使用 (S2) 说一句简短回答：<d>[Chinese]【逐字台词】</d>。`,`Shot 5 — 共同反应：回到双人镜头或过肩构图，让情绪后果落在两人之间。`,`Shot 6 — 停留：让沉默与室内底噪停留片刻，再切出。`],build:({base:e=``}={})=>String(e||``).trim()||`Continuity-focused dialogue scene, matched lens and eyelines, stable screen direction, natural room tone.`,buildZh:({base:e=``}={})=>String(e||``).trim()||`注重连贯性的对话场景，镜头与视线匹配，画面方向稳定，自然室内底噪。`},{id:`storyboard-product`,workflow:`storyboard`,label:`产品广告`,labelEn:`Product commercial`,hint:`Hook、产品英雄镜头、材质特写、使用动作、利益点和干净收尾。`,hintEn:`Hook, product hero shot, material insert, usage action, benefit and clean ending.`,assetHint:`产品参考图`,assetHintEn:`Product reference image`,split:!1,shotCount:6,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},global:`Premium product commercial, controlled studio or practical light, crisp material texture, clean composition, consistent product geometry and logo placement.`,globalZh:`高端产品广告，受控的棚拍或实际光线，材质纹理清晰，构图干净，产品几何与 logo 位置一致。`,beats:[`Shot 1 — Hook: show the product in use or in a striking environment; define the target mood and main color palette.`,`Shot 2 — Hero: clean hero shot with the full product shape, logo placement and primary material visible.`,`Shot 3 — Detail: macro insert on texture, surface, mechanism, button, fabric or a key functional detail.`,`Shot 4 — Interaction: a hand enters frame and demonstrates scale, weight or how the product is used.`,`Shot 5 — Benefit: visual payoff showing the result of using the product, without on-screen text.`,`Shot 6 — End card: return to a clean product composition with stable light and a final reflective highlight.`],beatsZh:[`Shot 1 — 钩子：展示产品被使用或置于醒目环境中的状态，确定目标情绪与主色调。`,`Shot 2 — 英雄镜头：干净地展示完整产品形状、logo 位置与主要材质。`,`Shot 3 — 细节：用微距插入纹理、表面、结构、按键、织物或关键功能细节。`,`Shot 4 — 互动：一只手进入画面，展示产品尺度、重量或使用方式。`,`Shot 5 — 利益点：用画面呈现使用产品后的结果，不出现屏幕文字。`,`Shot 6 — 收尾：回到干净的产品构图，保持稳定光线，并以最终反射高光结束。`],build:({base:e=``}={})=>String(e||``).trim()||`Premium product commercial, controlled light, crisp material texture, consistent product geometry.`,buildZh:({base:e=``}={})=>String(e||``).trim()||`高端产品广告，受控光线，材质纹理清晰，产品几何一致。`},{id:`storyboard-action`,workflow:`storyboard`,label:`动作段落`,labelEn:`Action sequence`,hint:`全景、跟拍、冲击、细节、反应和落地，适合跑动、打斗或运动短片。`,hintEn:`Wide, tracking, impact, detail, reaction and recovery for running, fighting or sports shorts.`,assetHint:`可选角色 RefMod`,assetHintEn:`Optional character RefMod`,split:!1,shotCount:6,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},global:`Live-action action sequence, clear screen direction and movement path, physical weight, short shutter feel, practical light, natural impacts and environmental sound.`,globalZh:`写实动作段落，画面方向与运动路径清晰，有真实重量感，短快门观感，实际光线，自然的冲击与环境声。`,beats:[`Shot 1 — Wide: establish the full body, travel direction, obstacles and the movement path.`,`Shot 2 — Track: follow the subject from the side or behind, keeping speed and screen direction continuous.`,`Shot 3 — Impact: move closer for the decisive action, contact or change of direction.`,`Shot 4 — Detail: hand, foot, prop or fabric insert that emphasizes force and texture.`,`Shot 5 — Reaction: show the physical and emotional consequence on the subject's face or body.`,`Shot 6 — Recovery: let the subject slow down or land, with a clean final pose and settling camera.`],beatsZh:[`Shot 1 — 全景：建立全身、移动方向、障碍物与动作路径。`,`Shot 2 — 跟拍：从侧面或后方跟随主体，保持速度与画面方向连续。`,`Shot 3 — 冲击：在决定性动作、接触或方向变化时靠近拍摄。`,`Shot 4 — 细节：用手、脚、道具或织物特写强调力量与质感。`,`Shot 5 — 反应：在主体面部或身体上呈现动作带来的生理与情绪后果。`,`Shot 6 — 恢复：让主体减速或落地，以干净的最终姿态和稳定机位结束。`],build:({base:e=``}={})=>String(e||``).trim()||`Live-action action sequence, clear screen direction, physical weight, practical light and natural impacts.`,buildZh:({base:e=``}={})=>String(e||``).trim()||`写实动作段落，画面方向清晰，有真实重量感，实际光线与自然冲击。`},{id:`extend`,workflow:`extend`,label:`动作续写`,labelEn:`Action continuation`,hint:`从上一段结尾继续主体动作，保持服装、空间、光线和镜头方向。`,hintEn:`Continue the subject's action from the previous clip while keeping wardrobe, space, light and screen direction.`,assetHint:`前续视频`,assetHintEn:`Previous clip`,requires:[`extendClip`],split:!0,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] Continue from the final frame of the previous clip, keeping the existing subject appearance, clothing, setting, lighting and composition. ${s(i([e,t])||`The subject continues from the previous clip's final action: the next action, expression change and interaction`)} Keep motion continuous; do not reset spatial relationships or the visual style. End in a stable settling state for this segment.

overall_soundscape: Continue the previous ambience and add new synchronized action sounds.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] 承接上一段视频结尾的【主体外观、服装、场景、光线与构图】。${s(i([e,t])||`【主体】从上一段结束时的动作继续：接下来的新动作、表情变化与互动`,`zh`)}动作保持连贯，空间关系与画面风格不重置，最后抵达【本段收束状态】。

overall_soundscape: 【延续上一段的环境底噪，并补充新的动作音效】

non_diegetic_music: N/A`},beats:[`承接上一段结尾：补写紧接着发生的动作、对白或环境变化。`,`镜头跟随主体移动：保持服装、场景与光线连续。`,`补写新的动作阶段或互动，避免重复上一段内容。`,`本段落定：镜头减速或停稳，为下一段留下衔接点。`],beatsEn:[`Continue from the previous clip: write the next action, dialogue or environmental change.`,`Follow the subject as they move: keep wardrobe, scene and light continuous.`,`Introduce a new action phase or interaction; avoid repeating the previous segment.`,`Settle the segment: slow or stop the camera and leave a clean handoff to the next part.`]},{id:`extend-dialogue`,workflow:`extend`,label:`对白续写`,labelEn:`Dialogue continuation`,hint:`从上一段结尾继续说话，带 (S1) 与 <d>[Chinese] 台词</d>，注意口型和停顿。`,hintEn:`Continue speaking from the previous clip with (S1) and <d>[English] line</d>; watch lip-sync and pauses.`,assetHint:`前续视频`,assetHintEn:`Previous clip`,requires:[`extendClip`],split:!1,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] Continue directly from the final frame of the source clip. ${s(i([e,t])||`The main character continues speaking from the previous clip's final frame, keeping action, eyeline and breathing continuous`)}
Keep the subject's face, wardrobe, scene layout, camera angle and light direction unchanged. The main character (S1), speaking in a 【语气与语速】 voice, says: <d>[English] 【逐字台词】</d>. Match lip movement, breathing and hand gestures to the new line, then settle into a stable final pose.

overall_soundscape: Continue the existing room tone without a reset, plus close breathing, cloth movement and synchronized action sounds.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] 直接从源视频最后一帧继续。${s(i([e,t])||`【角色】从上一段结尾继续开口说话，动作、视线与呼吸保持连续`,`zh`)}
主体面部、服装、场景布局、镜头角度与光线方向保持不变。主要人物（S1）以【语气与语速】的嗓音说：<d>[Chinese]【逐字台词】</d>。口型、呼吸与手势贴合新台词，随后落定到稳定姿态。

overall_soundscape: 延续已有室内底噪，不重置；加入近场呼吸、衣物摩擦与同步动作声。

non_diegetic_music: N/A`}},{id:`extend-ambient`,workflow:`extend`,label:`环境/空镜续写`,labelEn:`Environment/B-roll continuation`,hint:`人物不动时继续雨势、风、烟雾、灯光、交通或人群变化。`,hintEn:`Continue rain, wind, smoke, lights, traffic or crowd changes when the subject is still.`,assetHint:`前续视频`,assetHintEn:`Previous clip`,requires:[`extendClip`],split:!1,recommended:{aspect:`16:9`,audio:`generate`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] Continue seamlessly from the source clip's final frame. ${s(i([e,t])||`Rain, wind, smoke, lights, traffic or a crowd continues to change subtly`)}
Keep the camera framing, light direction and scene geometry unchanged. Do not introduce a new subject or cut to another location. Let the existing environment move continuously and finish on a stable frame suitable for another continuation.

overall_soundscape: Continue the existing ambience without a reset and add only sounds caused by the visible environmental change.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] 从源视频最后一帧无缝继续。${s(i([e,t])||`【环境继续变化：雨势、风、烟雾、灯光、交通或人群】`,`zh`)}
保持镜头构图、光线方向与场景几何不变。不要引入新主体，也不要切到其他地点。让已有环境持续运动，并在稳定的画面上结束，便于继续续写。

overall_soundscape: 延续已有环境声，不重置；只加入画面中可见环境变化产生的声音。

non_diegetic_music: N/A`}},{id:`dub`,workflow:`dub`,label:`配音重制`,labelEn:`Dub regeneration`,hint:`画面保持不变；请写新的对白、音色、环境声与配乐。`,hintEn:`Keep the picture unchanged; write new dialogue, voice, ambience and music.`,split:!0,build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] Keep the original video picture unchanged and regenerate only the audio. ${s(i([e,t])||`An adult speaker (S1) with a clear voice, tone and speaking pace says: <d>[English] Replace this with the exact spoken line</d>, then closes their mouth`)} Action sounds and ambience stay synchronized with the picture.

overall_soundscape: Indoor room tone, footsteps, fabric movement and breathing.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] 画面保持原视频不变，只重制声音。${s(i([e,t])||`【角色】（S1）用【语气与语速】的嗓音说：<d>[Chinese]【逐字台词】</d>，说完后闭口`,`zh`)}【动作音效与环境声】保持与画面同步。

overall_soundscape: 【环境底噪与动作音效：室内底噪、脚步、衣物摩擦、呼吸等】

non_diegetic_music: 【配乐：乐器、速度与强弱变化；没有配乐写 N/A】`},beats:[`对白进入下一句：保持同一说话人的音色、语速与情绪。`,`补写新的动作音效与环境声，并与画面同步。`,`环境声或配乐随画面推进变化。`,`声音收尾：对白结束，环境声延续到画面结尾。`],beatsEn:[`Move to the next line of dialogue: keep the same speaker's timbre, pace and emotion.`,`Add new action sounds and ambience synchronized with the picture.`,`Let ambience or music evolve as the shot progresses.`,`Land the sound: dialogue ends while ambience continues to the final frame.`]},{id:`edit`,workflow:`edit`,label:`局部重绘`,labelEn:`Local repaint`,hint:`配合画布与遮罩，描述遮罩内要替换成什么。`,hintEn:`Works with canvas and mask; describe what the masked area should become.`,split:!1,build:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] Keep the protected areas, subject, background and composition in the canvas unchanged. Only change the selected object inside the mask from its current state to the intended final state: ${s(i([e,t])||`the intended new appearance, material, color, action and lighting`)} Blend the edited area naturally into the surrounding scene with clean edges. Do not change the camera, depth of field or overall lighting, and avoid seams, ghosting, flicker or extra objects.

overall_soundscape: Preserve the original ambience, or describe new sounds caused by the edited action.

non_diegetic_music: N/A`},buildZh:function({base:e=``,beat:t=``}={}){return`integrated_multimodal_description: [Shot 1] 保持画布中【需要保留的区域、人物、背景与构图】完全不变，只将遮罩区域内的【对象】从【原状态】改为【目标状态】：${s(i([e,t])||`【新外观、材质、颜色、动作与光影描述】`,`zh`)}修改区域与周围环境自然融合，边缘干净，不改变镜头、景深与整体光线，不出现接缝、重影、闪烁或多余物体。

overall_soundscape: 【保持原环境声，或描述局部动作产生的新音效】

non_diegetic_music: N/A`}},{id:`image`,workflow:`image`,label:`H3 文生图`,labelEn:`H3 text-to-image`,hint:`2–3 句写清主体、景别、场景、光线、镜头与材质，不需要上传参考图。`,hintEn:`2–3 sentences for subject, framing, scene, lighting, lens and material; no reference image needed.`,assetHint:`无素材`,assetHintEn:`No assets`,split:!1,recommended:{aspect:`1:1`,megapixels:`4`,audio:`none`,cfg:1},build:function({base:e=``,beat:t=``}={}){let n=c(i([e,t])||`【主体：年龄、性别、外观、服装与姿态】`);return`${n.charAt(0).toUpperCase()}${n.slice(1)}. 【景别与构图】, inside 【场景与环境】, lit by 【光源方向、色温与明暗反差】. Use a 【28mm/35mm/50mm/90mm】 lens at 【机位与距离】, with 【景深】, honest skin and material texture, natural color and restrained grain. The subject is complete and cleanly framed; no text, watermark, extra limbs or distortion.`},buildZh:function({base:e=``,beat:t=``}={}){return`${c(i([e,t])||`【主体：年龄、性别、外观、服装与姿态】`)}。【景别与构图】，位于【场景与环境】中。光线：【光源方向、色温与明暗反差】。使用【28mm/35mm/50mm/90mm】镜头，【机位与距离】，【景深】，皮肤与材质质感真实，色彩自然，颗粒克制。主体完整、构图干净，无文字、水印、多余肢体或畸变。`}},{id:`image-outfit`,workflow:`image`,label:`人物换装`,labelEn:`Character outfit swap`,hint:`<Picture 1> 锁定人物，<Picture 2> 提供上衣、下装、鞋、配饰与材质。`,hintEn:`<Picture 1> locks the person; <Picture 2> provides top, bottom, shoes, accessories and material.`,assetHint:`人物图 + 服装图`,assetHintEn:`Character image + outfit image`,requires:[`picture2`],split:!1,recommended:{aspect:`3:4`,megapixels:`4`,audio:`none`,cfg:1},build:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`Editorial full-body photograph of the person from <Picture 1> wearing the complete outfit from <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone, hairstyle and natural body proportions from <Picture 1>. Transfer the exact top, bottom, shoes, color palette, fabric texture, layering and visible accessories from <Picture 2>. Photograph the subject in a relaxed standing pose against 【场景与背景】, lit by 【光线方向与色调】 from a 【35mm/50mm/90mm】 lens at 【机位】. Full body visible head to toe, honest fabric weave and skin texture, no watermark or extra people.${n?` Additional direction: ${s(n)}`:``}`},buildZh:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`编辑风格全身人像，<Picture 1> 中的人物穿着 <Picture 2> 中的完整服装。保留 <Picture 1> 的面部结构、眼睛、眉毛、鼻子、嘴唇、肤色、发型与自然身体比例。迁移 <Picture 2> 的上衣、下装、鞋、配色、面料质感、层次与可见配饰。人物以放松站姿位于【场景与背景】中，由【光线方向与色调】照明，使用【35mm/50mm/90mm】镜头，【机位】。全身从头到脚完整可见，面料织纹与皮肤质感真实，无水印或多余人物。${n?` 补充方向：${s(n,`zh`)}`:``}`}},{id:`image-face`,workflow:`image`,label:`人物换脸海报`,labelEn:`Character face poster`,hint:`<Picture 1> 提供身份，<Picture 2> 提供场景、构图、服装方向与光线。`,hintEn:`<Picture 1> provides identity; <Picture 2> provides scene, composition, wardrobe direction and lighting.`,assetHint:`人物图 + 场景图`,assetHintEn:`Character image + scene image`,requires:[`picture2`],split:!1,recommended:{aspect:`2:3`,megapixels:`4`,audio:`none`,cfg:1},build:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`Candid 【近景/半身】 photograph of the person from <Picture 1>, naturally integrated into the environment, camera angle, pose direction and practical lighting of <Picture 2>. Keep the exact facial structure, eyes, eyebrows, nose, lips, skin tone and hairstyle of <Picture 1>; let <Picture 2> define the location, atmosphere, color palette, framing and mood. Use a 【28mm/35mm/50mm】 lens, flat or overcast practical light, natural skin pores, realistic fabric texture and restrained grain. No typography, watermark, extra people or duplicated facial features.${n?` Additional direction: ${s(n)}`:``}`},buildZh:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`自然抓拍的【近景/半身】人像，<Picture 1> 中的人物自然融入 <Picture 2> 的环境、机位、姿态方向与实际光线。保留 <Picture 1> 的面部结构、眼睛、眉毛、鼻子、嘴唇、肤色与发型；由 <Picture 2> 决定地点、氛围、配色、构图与情绪。使用【28mm/35mm/50mm】镜头，柔和阴天或实际光线，皮肤毛孔与织物纹理真实，颗粒克制。无文字、水印、多余人物或重复面部特征。${n?` 补充方向：${s(n,`zh`)}`:``}`}},{id:`image-faceswap`,workflow:`image`,label:`人物换脸`,labelEn:`Character face swap`,hint:`<Picture 1> 只提供脸部身份，<Picture 2> 保留身体、姿态、服装、背景与光线，只换脸不换场景。`,hintEn:`<Picture 1> supplies only the face identity; <Picture 2> keeps its body, pose, outfit, background and lighting. Swap the face, not the scene.`,assetHint:`人脸图 + 目标人像图`,assetHintEn:`Face image + target portrait`,requires:[`picture2`],split:!1,recommended:{aspect:`1:1`,megapixels:`4`,audio:`none`,cfg:1},build:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`Photorealistic face swap portrait. Use <Picture 2> as the unchanging base photograph: preserve its exact body, pose, hand positions, hairstyle, outfit, background, camera angle, framing, lighting direction, color grading and depth of field. Replace only the face with the identity of the person from <Picture 1>: keep the exact facial structure, eyes, eyebrows, nose, lips, jawline, skin tone, age appearance and natural expression from <Picture 1>, adapted to the head angle and light of <Picture 2>. Match skin texture, pores, shadows and grain to the target photo; seamless jawline and hairline with no seams, no double face, no duplicated features, and no change to the body or background. Use a 50mm or 85mm lens under soft natural light or available light. No text, watermark or extra people.${n?` Additional direction: ${s(n)}`:``}`},buildZh:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`写实换脸人像：以 <Picture 2> 为完全保留的底图，保持其身体、姿态、手部位置、发型、服装、背景、机位、构图、光线方向、色调与景深不变。只把面部替换为 <Picture 1> 中人物的身份：保留 <Picture 1> 的面部结构、眼睛、眉毛、鼻子、嘴唇、下颌线、肤色、年龄感与自然表情，并自然贴合 <Picture 2> 的头部角度和光线。皮肤纹理、毛孔、阴影与颗粒与目标照片一致，下颌与发际线衔接无痕，无双重面孔、无重复五官，身体与背景不得改变。使用【50mm/85mm】镜头，【柔和自然光/现场光】。无文字、水印或多余人物。${n?` 补充方向：${s(n,`zh`)}`:``}`}},{id:`image-edit`,workflow:`image`,label:`图片编辑/精修`,labelEn:`Image edit/retouch`,hint:`以 <Picture 1> 为原图，明确最终要改什么，并写清哪些身份、构图和背景保持不变。`,hintEn:`Use <Picture 1> as the source; state exactly what changes and which identity, composition and background stay fixed.`,assetHint:`原图 1 张`,assetHintEn:`1 source image`,requires:[`picture`],split:!1,recommended:{aspect:`3:4`,megapixels:`4`,audio:`none`,cfg:1},build:function({base:e=``,beat:t=``}={}){return`Use <Picture 1> as the source photograph. ${s(i([e,t])||`Change 【需要修改的对象】 into 【目标外观、材质或颜色】`)}
Keep the person's exact face, hair, body pose, camera angle, framing, background layout and light direction unchanged. Describe only the final visible result of the edit, not the removed or old object. Match the replacement's perspective, scale, shadows and reflections to the original scene. Natural edges, realistic material texture, no seams, no duplicated objects, no text or watermark.`},buildZh:function({base:e=``,beat:t=``}={}){return`以 <Picture 1> 作为原图。${s(i([e,t])||`把【需要修改的对象】改成【目标外观、材质或颜色】`,`zh`)}
保持人物面部、头发、身体姿态、镜头角度、构图、背景布局与光线方向不变。只描述编辑的最终可见结果，不要描述被移除的旧物体。让替换物的透视、比例、阴影与反射匹配原场景。边缘自然，材质真实，无接缝、无重复物体、无文字或水印。`}},{id:`image-product`,workflow:`image`,label:`产品多参考`,labelEn:`Multi-reference product`,hint:`<Picture 1> 锁定产品外形与文字，<Picture 2> 提供台面、背景和光线。`,hintEn:`<Picture 1> locks product shape and typography; <Picture 2> provides surface, background and lighting.`,assetHint:`产品图 + 场景图`,assetHintEn:`Product image + scene image`,requires:[`picture2`],split:!1,recommended:{aspect:`1:1`,megapixels:`4`,audio:`none`,cfg:1},build:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`Studio product photograph of the product from <Picture 1> placed in the scene or on the surface from <Picture 2>. Keep the product's exact shape, proportions, logo placement, material, color and label typography from <Picture 1>. Let <Picture 2> provide the surface, background palette and lighting direction. Use a 【50mm/90mm macro】 lens at 【机位】, controlled 【key light and fill】, crisp reflections and honest material texture. Product complete and centered, no extra objects, watermark or distorted text.${n?` Additional direction: ${s(n)}`:``}`},buildZh:function({base:e=``,beat:t=``}={}){let n=i([e,t]);return`<Picture 1> 中的产品放置在 <Picture 2> 的场景或台面上的影棚产品摄影。保留 <Picture 1> 中产品的准确形状、比例、logo 位置、材质、颜色与标签字体。由 <Picture 2> 提供台面、背景配色与光线方向。使用【50mm/90mm macro】镜头，【机位】，受控的【key light and fill】，反射清晰，材质真实。产品完整居中，无多余物体、水印或文字变形。${n?` 补充方向：${s(n,`zh`)}`:``}`}}],h=[`延续动作：承接上一镜的主体、服装、场景与光线，继续主要动作并补写新的动作阶段。`,`反应镜头：切到更近的景别，交代人物反应、手部动作或关键道具细节。`,`空间变化：保持空间关系连续，用新的机位或运动方向展示环境与动作变化。`,`收束镜头：动作落定，镜头减速或停稳，给环境声与画面变化留出收尾时间。`],g=[`Continue the action: carry over the subject, wardrobe, scene and light from the previous shot, then write a new action beat.`,`Reaction shot: move to a closer framing for a character reaction, hand action or key prop detail.`,`Spatial change: keep spatial continuity while a new camera angle or movement direction reveals environmental and action changes.`,`Settle the shot: land the action, slow or stop the camera, and leave room for ambience and a clean ending.`],_=6950,v={text:{en:[`Open on the subject with clear pose, lens and light; begin the main action.`,`Push in: develop the next action beat, expression and spatial relationship.`,`Cut closer: show hand action, a key prop and the emotional reaction.`,`Let the environment and light respond, then land the action and settle.`],zh:[`以清晰姿态、镜头与光线开场，随后开始主要动作。`,`镜头推进：补写下一阶段动作、表情变化与空间关系。`,`切到更近景别：交代手部动作、关键道具与情绪反应。`,`环境与光线随动作变化，动作落定，镜头减速停稳。`]},"text-long":{en:[`Establish location, subject, pose, lens and light; begin one continuous action.`,`Continue the action; keep wardrobe, props, background and light continuous.`,`Move closer or change angle; show reaction, hand detail or new spatial relation.`,`Let the environment respond, then settle on a stable frame that can continue.`],zh:[`建立地点、主体、姿态、镜头与光线，开始一段不剪切的连续动作。`,`延续同一动作，保持服装、道具、背景与光线方向连贯。`,`平稳推近或改变机位，交代反应、手部细节或新的空间关系。`,`让环境随动作变化，动作落定在可继续衔接下一镜的稳定画面。`]},extend:{en:[`Continue from the previous clip: write the next action, dialogue or environment change.`,`Follow the subject as they move; keep wardrobe, scene and light continuous.`,`Add a new action phase or interaction; avoid repeating the previous segment.`,`Settle the segment; slow the camera and leave a clean handoff to the next part.`],zh:[`承接上一段结尾：补写紧接着发生的动作、对白或环境变化。`,`镜头跟随主体移动：保持服装、场景与光线连续。`,`补写新的动作阶段或互动，避免重复上一段内容。`,`本段落定：镜头减速或停稳，为下一段留下衔接点。`]},dub:{en:[`Next line: keep the same speaker's timbre, pace and emotion.`,`Add action sounds and ambience synchronized with the picture.`,`Let ambience or music evolve as the shot progresses.`,`Dialogue ends while ambience continues to the final frame.`],zh:[`对白进入下一句：保持同一说话人的音色、语速与情绪。`,`补写新的动作音效与环境声，并与画面同步。`,`环境声或配乐随画面推进变化。`,`声音收尾：对白结束，环境声延续到画面结尾。`]}},y={text:{en:`Consistent subject, wardrobe, location and light.`,zh:`主体、服装、场景与光线保持连贯。`},"text-long":{en:`Consistent subject, wardrobe, location and light.`,zh:`主体、服装、场景与光线保持连贯。`},extend:{en:`Continue seamlessly from the previous clip.`,zh:`从上一段视频结尾无缝继续。`},dub:{en:`Regenerate audio only for the same picture.`,zh:`保持原画面不变，只重制声音。`}},b={text:{en:`Natural ambience and action sounds.`,zh:`自然环境底噪与动作音效。`},"text-long":{en:`Natural ambience and action sounds.`,zh:`自然环境底噪与动作音效。`},extend:{en:`Ambience continues without a reset.`,zh:`延续上一段环境底噪，不重置。`},dub:{en:`Room tone, footsteps and fabric.`,zh:`室内底噪、脚步与衣物摩擦。`}},x=0;function S(){return globalThis.crypto?.randomUUID?.()||`shot-${++x}`}function C(e){if(!Array.isArray(e))return[];let t=!1,n=e.map(e=>e&&typeof e==`object`&&e.id?e:(t=!0,{...e&&typeof e==`object`?e:{},id:S()}));return t?n:e}function w(e){return m.filter(t=>t.workflow===e)}function T(e,{includeFrames:t=!0,language:n=`zh`}={}){let r=M(e).recommended||{},i=n===`en`,a=[];if(t&&r.frames){let e=Number(r.frames)/24;a.push(`${e.toFixed(1).replace(/\.0$/,``)} ${i?`sec`:`秒`}`)}return r.aspect&&a.push(r.aspect),r.megapixels&&a.push(`${r.megapixels} MP`),r.audio===`forced`&&a.push(i?`reuse reference audio`:`沿用参考音频`),r.audio===`generate`&&a.push(i?`auto audio`:`自动音频`),r.audio===`none`&&a.push(i?`no audio`:`无音频`),r.cfg!==void 0&&a.push(`CFG ${r.cfg}`),a.join(` · `)}function E(e,{includeFrames:t=!0}={}){let n=M(e).recommended||{};return{...t&&n.frames?{frames:String(n.frames)}:{},...n.aspect?{aspect:n.aspect,customRes:!1}:{},...n.megapixels?{megapixels:String(n.megapixels)}:{},...n.audio?{audio:n.audio}:{},...n.cfg===void 0?{}:{cfg:String(n.cfg)},windowFrames:``,windowOverlap:``}}function D(e=``,t=`zh`){let n=String(e||``).replace(/\s+/g,` `).trim();if(!n)return``;for(let e of m){let r=t===`en`?e.global||e.globalZh:e.globalZh||e.global;if(!r)continue;let i=r.replace(/\s+/g,` `).trim();if(n===i)return``;if(n.startsWith(`${i} `)){n=n.slice(i.length).trim();break}}return n}function O(e,t,n=`zh`){let r=n===`en`?e.beatsEn:e.beatsZh||e.beats,i=n===`en`?g:h,a=Array.isArray(r)&&r.length?r:i;return t<a.length?a[t]:i[(t-a.length)%i.length]}function k(e){return A(e)/24}function A(e){return(Array.isArray(e)?e:[]).reduce((e,n)=>{let r=Number(n?.frames);if(Number.isFinite(r)&&r>0)return e+Math.round(r);let i=Math.max(0,Number(n?.seconds)||0);return e+t(Math.round(i*24))},0)}function j(e){return(Array.isArray(e)?e:[]).reduce((e,n)=>{let r=Number(n?.frames);if(Number.isFinite(r)&&r>0)return Math.max(e,Math.round(r));let i=Math.max(0,Number(n?.seconds)||0);return Math.max(e,t(Math.round(i*24)))},0)}function M(e){let t=e===`character-silent`?`character`:e;return m.find(e=>e.id===t)||m[0]}function N({templateId:e=`storyboard`,totalSeconds:t=30,basePrompt:r=``,shotCount:a=0,language:o=`zh`,preserveBase:s=!1}={}){let c=M(e),l=String(o===`en`?c.global||c.globalZh||``:c.globalZh||c.global||``).trim(),u=Number(a)||Number(c.shotCount)||0,d=Math.max(1,Math.min(12,u||Math.max(2,Math.ceil(Number(t||30)/8)))),f=Math.max(1,Number(t||30)/d),p=s?D(r,o).replace(/\s*\|\|\s*/g,`；`):``,m=Array.from({length:d},(e,t)=>{let r=O(c,t,o);return{id:S(),prompt:n(i([l,p,r]),o),seconds:Number(f.toFixed(2)),chain:t>0}});return{prompt:n(l,o),shots:m,template:c}}function P(e,t,r=`zh`){let i=String(e||``).split(`||`).map(e=>e.trim()).filter(Boolean),a=Math.max(1,Number(t)||30),o=Math.max(1,Math.min(12,Math.ceil(a/8))),s=Number((a/o).toFixed(2)),c=String(i[0]||``).replace(/\s+/g,` `).slice(0,180);return Array.from({length:o},(e,t)=>{let a=i[t];if(!a){if(r===`en`){let e=c?`Reference from the previous shot: ${c}.`:``;a=`Shot ${t+1}: continue the subject, wardrobe, scene and lighting from the previous shot. ${e} Add a new action beat, framing, camera movement and synchronized ambience for this shot.`}else{let e=c?`参考前一段：${c}。`:``;a=`镜头 ${t+1}：承接上一镜的主体、服装、场景与光线。${e}补写本镜新的动作阶段、景别、镜头运动与同步环境声。`}}return{id:S(),prompt:n(a,r),seconds:s,chain:t>0}})}function F(e){let t=String(e||``).trim();for(let e of[/实拍镜头，匹配\s*<Video\s*1>\s*的镜头视角、构图与摄影机运动。/gi,/Live-action shot matching the lens perspective, framing and camera movement of\s*<Video\s*1>\./gi,/主体完成一个清晰的主要动作，镜头方向清晰，环境声自然。/g,/The subject performs [^.]*clear camera direction and environment sound\./gi,/描述起始姿态、因果动作链、镜头运动、环境、光线方向与最终画面。/g,/Describe the starting pose, causal action chain, camera movement, environment, light direction and final frame\./gi,/除非明确要求，不要复制(?:参考图|角色参考素材)的背景。/g,/Do not copy the (?:reference photo's|character-reference) background unless explicitly requested\./gi,/保持表演连贯(?:，并始终保持[^。]*)?。/g,/Keep one coherent performance(?: and keep the identity from [^.]*)?\./gi,/<Subject\s*1>\s*完成与\s*<Video\s*1>\s*表演者一致的[^。]*。/gi,/<Subject\s*1>\s*完成原表演者相同的[^。]*。/gi,/<Subject\s*1>\s*performs the exact head turns[^.]*\./gi,/人物身份、面部与服装始终以[^。]*。/g,/Identity, face and clothing remain consistent with[^.]*\./gi,/背景表面、(?:场景布局、)?阴影与景深(?:保持)?与\s*<Video\s*1>\s*一致。/g,/(?:Scene layout, )?background surfaces, shadows and depth remain consistent with\s*<Video\s*1>\./gi,/嘴唇与\s*<Audio\s*1>\s*保持同步[^。]*。/g,/Lips stay synchronized with\s*<Audio\s*1>[^.]*\./gi,/沿用原声时不要添加\s*\(S1\)\s*或\s*<d>\s*标签。/g,/Do not add \(S1\) or <d> tags when reusing the original audio\./gi,/沿用原声时不要写说话人或对白标记。/g,/Do not use speaker or dialogue markup when reusing the original audio\./gi,/保持参考视频的场景布局与镜头运动。/g,/口型、呼吸与细微面部反应贴合新台词。/g,/对话控制在本镜时长内，保留自然停顿、呼吸与手势。/g,/<Subject\s*1>（S1）以[^。]*?说：<d>[\s\S]*?<\/d>。/g,/<Subject\s*2>（S2）先做出反应[^。]*?<\/d>。/g,/<Subject\s*1>\s*\(S1\),\s*speaking in[^.]*?says:\s*<d>[\s\S]*?<\/d>\./gi,/Match lip movement, breathing and small facial reactions to the new line\./gi,/Preserve the (?:guide video's|scene layout and camera movement of <Video 1>)[^.]*\./gi])t=t.replace(e,` `);t=t.replace(/^\[Shot\s+\d+\]\s*/i,``).replace(/\s+/g,` `).trim();let n=t.split(/(?<=[。！？.!?])\s*/).map(e=>e.trim()).filter(Boolean);return n.filter((e,t)=>n.indexOf(e)===t).join(` `)}function I(e,t=null){let n=String(e||``).match(/detailed_description\s*:\s*([\s\S]*?)(?=\n\s*(?:overall_soundscape|non_diegetic_music)\s*:|$)/i),r=String(n?n[1]:e).trim(),i=r.search(/\[Shot\s+\d+\]/i);return i>=0&&(r=r.slice(i)),r=r.replace(/^\[Shot\s+\d+\]\s*/i,``).trim(),t?.workflow===`character`?F(r):r}function L(e,t,i={}){let a=String(t||``).trim();if(!a)return``;if(/subject_definitions\s*:/i.test(a)&&/detailed_description\s*:/i.test(a))return I(a,e);let o=i.language===`en`?`en`:`zh`,s=o===`en`?`zh`:`en`,c=m.filter(t=>t.workflow===e.workflow&&(typeof t.build==`function`||typeof t.buildZh==`function`));for(let e of c)for(let t of[o,s]){let o=t===`en`?e.build:e.buildZh||e.build;if(typeof o!=`function`)continue;let s=n(o({...i,base:r,beat:``}),t),c=s.indexOf(r);if(c<0)continue;let l=s.slice(0,c),u=s.slice(c+r.length);if((l||u)&&a.startsWith(l)&&a.endsWith(u))return a.slice(l.length,a.length-u.length).trim()}return a}function R(e,t){let n=String(e||``).trim();if(t<=0)return``;if(n.length<=t)return n;if(t<8)return``;let r=n.slice(0,t-1),i=r.lastIndexOf(` `);return`${(/[\u3400-\u9fff]/.test(r)?r:i>t*.5?r.slice(0,i):r).replace(/[\s,;:，；：、.。!?！？]+$/u,``)}…`}function z(e,t,n){if(t>=e.length||n<8)return{chunk:``,next:t};let r=e.slice(t).replace(/^[\s,;:，；：、。]+/u,``);if(!r)return{chunk:``,next:e.length};if(r.length<=n)return{chunk:r,next:e.length};let i=r.slice(0,Math.max(1,n-1)),a=Math.max(i.lastIndexOf(` `),i.lastIndexOf(`，`),i.lastIndexOf(`、`),i.lastIndexOf(`；`));a>i.length*.5&&(i=i.slice(0,a));let o=i.replace(/[\s,;:，；：、.。!?！？]+$/u,``);if(!o)return{chunk:``,next:t};let s=e.indexOf(i,t);return{chunk:`${o}…`,next:s>=0?s+i.length:t+i.length}}function B(e,t,n=`en`){let r=v[e]?e:`text`,i=v[r][n]||v[r].en;return i[t%i.length]}function V({template:e,base:t=``,language:r=`en`,beatCount:a}){let o=v[e.id]?e.id:`text`,s=`
overall_soundscape: ${n(b[o][r]||b[o].en,r)}
non_diegetic_music: N/A`,c=44+s.length,l=Math.max(0,_-c*a-4*(a-1)),u=Math.floor(l/a),d=n(y[o][r]||y[o].en,r),f=n(String(t||``).replace(/\s*\|\|\s*/g,r===`zh`?`；`:`; `).replace(/\s+/g,` `).trim(),r),p=Array.from({length:a},(t,i)=>n(B(e.id,i,r),r)),m=Math.max(...p.map(e=>e.length)),h=!!(f&&f.length+1+m<=u),g=0;return Array.from({length:a},(e,t)=>{let n=p[t];n.length>u&&(n=R(n,u));let r=Math.max(0,u-n.length-1),a=``;if(h)a=f;else if(f){if(g<f.length&&r>=8){let e=z(f,g,r);a=e.chunk,g=e.next}}else d.length<=r&&(a=d);return`integrated_multimodal_description: [Shot 1] ${i([a,n])}${s}`}).join(` || `)}function H(t,r=``,i={}){let a=M(t),o=i.language===`en`?`en`:`zh`,s=o===`en`?a.build:a.buildZh||a.build,c=i.preserveBase===!0?L(a,r,i):``,l=Number(i.frames)||Math.round((Number(i.seconds)||0)*24),u=a.split!==!0||l<=532?1:e(l);return u<=1?n(s({...i,base:c,frames:l,beat:``}),o):V({template:a,base:c,language:o,beatCount:u})}export{N as buildStoryboardFromTemplate,C as ensureShotIds,n as neutralizeTemplatePlaceholders,S as nextShotId,H as promptFromTemplate,P as splitStoryboardFromPrompt,A as storyboardFrameCount,j as storyboardMaxShotFrames,k as storyboardSeconds,M as templateByID,E as templateParameterPatch,T as templatePresetSummary,w as templatesForWorkflow};