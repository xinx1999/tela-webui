import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "../shared/api.js";
import { checkSkillVersion } from "../shared/skillVersion.js";
import { requestPromptAssistant } from "../shared/promptAssistantClient.js";
import { BriefComposer } from "./BriefComposer.jsx";

const WORKFLOW_LABELS = {
  text: "文生视频",
  frames: "首尾帧",
  character: "视频换人",
  reference: "参考生视频",
  storyboard: "短剧分镜",
  extend: "视频续写",
  dub: "配音重制",
  edit: "局部重绘",
  image: "图片创作",
};

const WORKFLOW_EXAMPLE_BRIEFS = {
  text: [
    "雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作",
    "便利店门口近景口播，女孩对镜头说：你终于来了，我等了你很久。语气疲惫又释然",
    "产品广告：黑色香水瓶在湿润石台上缓慢旋转，冷色轮廓光，棚拍质感",
    "用两个镜头讲完雨夜故事：女孩在街头回头，然后推门走进便利店，请用 || 分成两段",
    "清晨厨房，手冲咖啡的蒸汽和窗外逆光，安静生活感",
  ],
  frames: [
    "首帧动画：首帧女孩站在清晨窗边，她转身推开门走进走廊，动作自然连贯",
    "尾帧抵达：画面从街边走来的人逐渐抵达尾帧的咖啡馆门口，停在尾帧构图",
    "首尾转场：从首帧的室内窗边一路走到尾帧的雨夜街头，保持同一人物和服装",
    "无缝循环：同一张海边日落图作为首尾帧，海浪、云层和光线无缝循环流动",
    "自动匹配关键帧：女孩从首帧的窗边转身，走到尾帧的走廊尽头",
  ],
  character: [
    "把参考视频里的表演者完整换成<Picture 1>的黑发女性，保留动作、机位和场景，沿用原声",
    "把表演者换成<Picture 1>的人物，保留原视频动作和镜头，静音输出",
    "用<Picture 1>替换参考视频里的表演者，保留动作和场景，自动生成环境声",
    "用<Picture 1>的人物替换表演者，并生成一句新台词：别回头，快走。语气急切",
  ],
  reference: [
    "主体/风格参考：参考<Picture 1>里的人物，把她放进雨夜街头的新场景，镜头缓慢环绕",
    "动作迁移：把<Video 1>的舞蹈动作和镜头节奏迁移到<Picture 1>的人物身上，场景换到黄昏天台",
    "声音参考：用<Picture 1>的人物形象和<Audio 1>的音色，生成一段面对镜头的口播",
    "多素材融合：结合<Picture 1>的人物、<Video 1>的动作和<Audio 1>的节奏，生成一段天台舞蹈镜头",
    "人物一致性镜头：只参考<Picture 1>的人物，让她撑伞走过霓虹街头，背景和机位重新设计",
    "双人对白：<Picture 1>和<Picture 2>两人在咖啡馆对话，音色分别参考<Audio 1>和<Audio 2>",
  ],
  storyboard: [
    "剧情短剧：雨夜便利店门口的短暂相遇，15 秒写实短剧",
    "双人对白：咖啡馆双人对话，正反打和倾听反应，暖色室内光",
    "产品广告：高端香水产品广告，黑金棚拍质感，产品几何与 logo 位置一致",
    "动作段落：雨夜巷口追逐，全景跟拍、冲击、细节和落地，方向清晰",
  ],
  extend: [
    "动作续写：承接上一段结尾，人物继续向前走并抬头看向天空",
    "对白续写：承接上一段结尾，主角继续对着镜头说：别回头，快走。语气急促",
    "环境/空镜续写：上一段人物停住后，雨势渐大，霓虹灯在积水里晃动",
  ],
  dub: [
    "新对白：把原视频换成一句中文新台词：你终于来了。语气平静，并补写环境声",
    "音色与情绪：保持画面不变，用低沉耳语重说同一句台词，并补上雨声和远处车流",
    "环境声与配乐：画面不变，只重制声音，加入脚步声、室内底噪和克制的钢琴配乐",
  ],
  edit: [
    "把遮罩里的红色雨伞换成一把透明雨伞，其余画面保持不变",
    "把遮罩内的旧招牌替换成暖色霓虹灯牌，保持周围墙面和光线不变",
    "去掉遮罩里的路人，补全后面的街道和积水倒影，镜头和光线不动",
  ],
  image: [
    "H3 文生图：清晨窗边的手冲咖啡，蒸汽升起，逆光，写实摄影",
    "人物换装：让<Picture 1>中的人物穿上<Picture 2>的整套服装，保留脸和发型",
    "人物换脸海报：把<Picture 1>的脸换到<Picture 2>的电影海报人物上，保留构图和光线",
    "人物换脸：只把<Picture 1>的脸换到<Picture 2>的人像上，保留身体、姿态、服装和背景",
    "图片编辑：以<Picture 1>为原图，把阴天改成黄昏暖光，其余构图和人物不变",
    "产品多参考：用<Picture 1>锁定产品外形和文字，用<Picture 2>的台面背景和光线拍产品图",
  ],
};

const WORKFLOW_EXAMPLE_BRIEFS_EN = {
  text: [
    "A woman turns toward camera under a transparent umbrella on a neon-lit rainy street, slow motion",
    "Close-up talking head outside a convenience store: she tells the camera, You finally came, I waited so long. Tired and relieved",
    "Product ad: black perfume bottle slowly rotating on wet stone, cool rim light, studio look",
    "Tell a rainy-night story in two shots: she turns back on the street, then pushes open the store door. Use || to split into two segments",
    "Quiet morning kitchen, pour-over coffee steam against backlit windows",
  ],
  frames: [
    "First-frame animation: start on the girl at the window in morning light; she turns, opens the door and walks into the hallway",
    "Arrive at last frame: someone walks in from the street and reaches the cafe doorway in the closing frame",
    "Transition: move from the indoor window in the first frame to the rainy street in the last frame, keeping the same person and outfit",
    "Seamless loop: use the same seaside sunset image as opening and closing frame, with waves, clouds and light looping seamlessly",
    "Auto match keyframes: the girl turns from the window in the first frame and walks to the end of the hallway in the last frame",
  ],
  character: [
    "Replace the performer in the reference video with the woman from <Picture 1>, keep motion, camera and scene, reuse original audio",
    "Swap the performer with <Picture 1>, keep the source motion and camera, silent output",
    "Replace the performer with <Picture 1>, keep motion and scene, generate new ambient sound",
    "Replace the performer with the person from <Picture 1> and generate a new line: Don't look back, run. Urgent tone",
  ],
  reference: [
    "Subject/style reference: put the person from <Picture 1> into a rainy neon street at night, slow orbiting camera",
    "Motion transfer: move the dance choreography and camera rhythm from <Video 1> onto the person in <Picture 1> on a rooftop at dusk",
    "Voice reference: use the person from <Picture 1> and the voice from <Audio 1> for a direct-to-camera spoken line",
    "Multi-reference fusion: combine the person from <Picture 1>, motion from <Video 1> and rhythm from <Audio 1> in a rooftop dance shot",
    "Character consistency shot: use only the person from <Picture 1>, walking under an umbrella on a neon street with a newly designed background and camera",
    "Two-person dialogue: <Picture 1> and <Picture 2> talk in a cafe, voices referencing <Audio 1> and <Audio 2>",
  ],
  storyboard: [
    "Drama short: a brief encounter outside a convenience store on a rainy night, 15-second realistic short drama",
    "Two-person dialogue: cafe conversation with shot-reverse-shot, listening reactions and warm practical light",
    "Product commercial: premium perfume ad, black-and-gold studio look, consistent product geometry and logo placement",
    "Action sequence: rainy alley chase with wide, tracking, impact, detail and recovery beats, clear screen direction",
  ],
  extend: [
    "Action continuation: continue from the previous clip, the subject keeps walking and looks up at the sky",
    "Dialogue continuation: continue from the previous clip, the main character tells the camera, Don't look back, run. Urgent tone",
    "Environment continuation: after the subject stops, rain grows heavier and neon lights ripple in the puddles",
  ],
  dub: [
    "New line: replace the audio with a calm Chinese line, You finally came, plus ambience",
    "Voice and emotion: keep the picture unchanged and redo the line as a low whisper, adding rain and distant traffic",
    "Ambience and music: keep the picture unchanged, rebuild audio with footsteps, room tone and restrained piano music",
  ],
  edit: [
    "Replace the red umbrella inside the mask with a transparent umbrella, keep the rest unchanged",
    "Replace the old sign inside the mask with a warm neon sign, keeping the wall and lighting unchanged",
    "Remove the passerby inside the mask, fill in the street and puddle reflections, keep camera and lighting fixed",
  ],
  image: [
    "H3 text-to-image: morning pour-over coffee by a window, steam rising, backlit, photorealistic",
    "Outfit swap: dress the person from <Picture 1> in the full outfit from <Picture 2>, keep face and hairstyle",
    "Face poster: put the face from <Picture 1> onto the movie poster figure in <Picture 2>, keep composition and lighting",
    "Face swap: swap only the face from <Picture 1> onto the portrait in <Picture 2>, keep body, pose, outfit and background",
    "Image edit: use <Picture 1> as the source, change overcast light to warm dusk, keep composition and subject",
    "Multi-reference product: use <Picture 1> for product shape and typography, <Picture 2> for surface, background and lighting",
  ],
};

const WORKFLOW_BRIEF_PLACEHOLDERS = {
  text: "例如：雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作，电影感…",
  frames: "例如：首帧女孩站在窗边，她转身推开门走进走廊，停在尾帧的构图…",
  character: "例如：把参考视频里的表演者换成<Picture 1>的黑发女性，保留动作和机位…",
  reference: "例如：参考<Picture 1>里的人物，把她放进雨夜街头的新场景，镜头缓慢环绕…",
  storyboard: "例如：雨夜便利店门口的短暂相遇，15 秒写实短剧的统一风格…",
  extend: "例如：承接上一段结尾，人物继续向前走并抬头看向天空…",
  dub: "例如：把原视频换成一句中文新台词：你终于来了。语气平静…",
  edit: "例如：把遮罩里的红色雨伞换成透明雨伞，其余画面保持不变…",
  image: "例如：清晨窗边的手冲咖啡，蒸汽升起，逆光，写实摄影…",
};

const WORKFLOW_BRIEF_PLACEHOLDERS_EN = {
  text: "e.g. A woman turns toward camera under a transparent umbrella on a neon-lit rainy street, slow motion…",
  frames: "e.g. Start on the girl at the window; she turns and walks into the hallway, ending on the closing frame…",
  character: "e.g. Replace the performer with the woman from <Picture 1>, keep motion and camera…",
  reference: "e.g. Put the person from <Picture 1> into a new rainy street scene, slow orbiting camera…",
  storyboard: "e.g. A brief encounter outside a convenience store on a rainy night, unified style for a 15s short…",
  extend: "e.g. Continue from the previous clip: the subject keeps walking and looks up at the sky…",
  dub: "e.g. Replace the audio with a new Chinese line: You finally came. Calm tone…",
  edit: "e.g. Replace the red umbrella inside the mask with a transparent umbrella, keep the rest unchanged…",
  image: "e.g. Morning pour-over coffee by a window, steam rising, backlit, photorealistic…",
};

export function PromptAssistant({
  open,
  onClose,
  currentPrompt = "",
  language = "zh",
  onLanguageChange,
  workflow = "text",
  context = {},
  onApply,
}) {
  const [mode, setMode] = useState("optimize");
  const [brief, setBrief] = useState("");
  const [instruction, setInstruction] = useState("");
  const [result, setResult] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [skillIds, setSkillIds] = useState([]);
  const [availableSkills, setAvailableSkills] = useState([]);
  const [usedSkills, setUsedSkills] = useState([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const requestRef = useRef(0);
  const abortRef = useRef(null);

  // 关闭时中止在途请求并让晚到的结果失效；请求最长可能等 180 秒，不该把人锁在弹窗里。
  const close = useCallback(() => {
    requestRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    setMode(String(currentPrompt || "").trim() ? "optimize" : "generate");
    setBrief("");
    setInstruction("");
    setResult("");
    setError("");
    setSkillIds([]);
    setUsedSkills([]);
    setComposerOpen(false);
    setLoading(false);
    requestRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/prompt/skills")
      .then((response) => (response.ok ? response.json() : { skills: [] }))
      .then((data) => {
        if (cancelled) return;
        if (checkSkillVersion(data.skill_version)) {
          toast("检测到提示词技能变更，请刷新页面以同步最新技能。", "success", 4200);
        }
        setAvailableSkills(data.skills || []);
      })
      .catch(() => {
        if (!cancelled) setAvailableSkills([]);
      });
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  if (!open) return null;

  const run = async (briefOverride) => {
    const source = mode === "optimize"
      ? String(currentPrompt || "").trim()
      : String(briefOverride ?? brief).trim();
    if (!source) {
      setError(mode === "optimize" ? "当前提示词为空，请改用「一句话生成」。" : "请先写一句你想生成的画面或剧情。");
      return;
    }
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    setResult("");
    try {
      const data = await requestPromptAssistant({
        mode,
        prompt: mode === "optimize" ? source : "",
        instruction: mode === "optimize" ? instruction.trim() : source,
        language,
        workflow,
        context,
        ...(skillIds.length ? { skill_ids: skillIds } : {}),
      }, { signal: controller.signal });
      if (requestRef.current !== requestId) return;
      setResult(data.prompt);
      setUsedSkills(data.skills);
      toast(mode === "optimize" ? "提示词优化完成。" : "提示词生成完成。", "success", 3200);
    } catch (requestError) {
      if (requestRef.current !== requestId) return;
      setError(requestError.message);
      toast(requestError.message, "error", 7200);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  };

  const apply = () => {
    if (!result || loading) return;
    onApply?.(result);
    onClose?.();
  };

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setResult("");
    setError("");
  };

  const promptLength = String(currentPrompt || "").length;
  const resultLength = result.length;
  const examples = (
    language === "en" ? WORKFLOW_EXAMPLE_BRIEFS_EN : WORKFLOW_EXAMPLE_BRIEFS
  )[workflow] || (language === "en" ? WORKFLOW_EXAMPLE_BRIEFS_EN.text : WORKFLOW_EXAMPLE_BRIEFS.text);
  const briefPlaceholder = (
    language === "en" ? WORKFLOW_BRIEF_PLACEHOLDERS_EN : WORKFLOW_BRIEF_PLACEHOLDERS
  )[workflow] || (language === "en"
    ? WORKFLOW_BRIEF_PLACEHOLDERS_EN.text
    : WORKFLOW_BRIEF_PLACEHOLDERS.text);

  return (
    <div
      className="modal-backdrop prompt-ai-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section className="prompt-ai-card" role="dialog" aria-modal="true" aria-label="AI 提示词助手">
        <header className="prompt-ai-head">
          <div>
            <span className="eyebrow">AI PROMPT</span>
            <h2>AI 提示词助手</h2>
            <p>{WORKFLOW_LABELS[workflow] || workflow} · 使用顶栏「AI 模型」中配置的接口</p>
          </div>
          <button type="button" className="icon-button" onClick={close} aria-label="关闭">×</button>
        </header>

        <div className="prompt-ai-controls">
          <div className="prompt-ai-tabs" role="tablist" aria-label="AI 模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "optimize"}
              className={mode === "optimize" ? "active" : ""}
              onClick={() => switchMode("optimize")}
              disabled={!String(currentPrompt || "").trim() || loading}
            >
              优化当前提示词
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "generate"}
              className={mode === "generate" ? "active" : ""}
              onClick={() => switchMode("generate")}
              disabled={loading}
            >
              一句话生成
            </button>
          </div>
          <div className="prompt-ai-language" role="group" aria-label="输出语言">
            <span>输出语言</span>
            <button type="button" className={language === "zh" ? "active" : ""} onClick={() => onLanguageChange?.("zh")} disabled={loading}>中文</button>
            <button type="button" className={language === "en" ? "active" : ""} onClick={() => onLanguageChange?.("en")} disabled={loading}>English</button>
          </div>
        </div>

        <div className="prompt-ai-body">
          {mode === "optimize" ? (
            <>
              <div className="prompt-ai-current">
                <div className="prompt-ai-block-head">
                  <span>当前提示词</span>
                  <small>{promptLength} 字符</small>
                </div>
                <pre>{String(currentPrompt || "").trim() || "当前为空"}</pre>
              </div>
              <label className="prompt-ai-field">
                <span>补充优化要求（可选）</span>
                <input
                  value={instruction}
                  onChange={(event) => setInstruction(event.target.value)}
                  placeholder="例如：更电影感、减少形容词、补全镜头运动和环境声…"
                  maxLength="4000"
                  disabled={loading}
                />
              </label>
              <p className="prompt-ai-note">
                会保留原有意图、参考语法与 <code>||</code> 分段，补全主体动作、镜头、光线与声音。
              </p>
            </>
          ) : (
            <>
              <div className="brief-composer-toggle">
                <button
                  type="button"
                  className={composerOpen ? "active" : ""}
                  onClick={() => setComposerOpen((previous) => !previous)}
                  disabled={loading}
                >
                  {composerOpen ? "收起结构化 Brief 构造器" : "结构化 Brief 构造器"}
                </button>
                <span>点选画幅、时长、机位、光影等参数，离线组装结构化 brief</span>
              </div>
              {composerOpen ? (
                <BriefComposer
                  language={language}
                  busy={loading}
                  onUse={(text) => {
                    setBrief(text);
                    setComposerOpen(false);
                  }}
                  onGenerate={(text) => {
                    setBrief(text);
                    setComposerOpen(false);
                    run(text);
                  }}
                />
              ) : null}
              <label className="prompt-ai-field">
                <span>一句话描述你想要的画面或剧情</span>
                <textarea
                  rows="3"
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                  placeholder={briefPlaceholder}
                  maxLength="4000"
                  disabled={loading}
                />
              </label>
              <div className="prompt-ai-examples">
                <span>试试：</span>
                {examples.map((example) => (
                  <button key={example} type="button" onClick={() => setBrief(example)} disabled={loading}>
                    {example}
                  </button>
                ))}
              </div>
            </>
          )}

          <details className="prompt-ai-skills">
            <summary>
              指定提示词技能
              {skillIds.length ? `（已选 ${skillIds.length} 项）` : "（按工作流自动匹配）"}
            </summary>
            <div className="prompt-ai-skills-list">
              {availableSkills.length ? availableSkills.map((skill) => (
                <label key={skill.id} title={skill.id}>
                  <input
                    type="checkbox"
                    checked={skillIds.includes(skill.id)}
                    disabled={loading}
                    onChange={(event) => setSkillIds((previous) => (
                      event.target.checked
                        ? [...previous, skill.id]
                        : previous.filter((item) => item !== skill.id)
                    ))}
                  />
                  <span>{skill.name}</span>
                  <code>{skill.id}</code>
                  {skill.enabled === false ? <em>已禁用</em> : null}
                </label>
              )) : <span className="prompt-ai-skills-empty">暂无可用技能。</span>}
            </div>
            <small>勾选后本次请求只使用所选技能；不勾选则按工作流自动组合。可在「AI 模型配置 → 提示词技能」中在线编辑。</small>
          </details>

          <div className="prompt-ai-run-row">
            <button type="button" className="mini-button accent-button prompt-ai-run" onClick={run} disabled={loading || (mode === "generate" && !brief.trim())}>
              {loading ? "AI 正在写提示词…" : mode === "optimize" ? "开始优化" : "生成提示词"}
            </button>
            <span>结果会先放在下方预览，不会立即覆盖当前提示词。</span>
          </div>

          {error ? <div className="prompt-ai-error">{error}</div> : null}

          {result ? (
            <div className="prompt-ai-result">
              <div className="prompt-ai-block-head">
                <span>AI 结果</span>
                <small>
                  {resultLength} 字符{usedSkills.length ? ` · ${usedSkills.length} 个技能` : ""}
                </small>
              </div>
              <textarea
                rows="9"
                value={result}
                onChange={(event) => setResult(event.target.value)}
                spellCheck="false"
                disabled={loading}
              />
              <div className="prompt-ai-result-actions">
                <button type="button" className="mini-button" onClick={run} disabled={loading}>重新生成</button>
                <button type="button" className="mini-button accent-button" onClick={apply} disabled={loading || !result.trim()}>
                  使用并替换当前提示词
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <footer className="prompt-ai-foot">
          <span>AI 生成的内容建议检查后再提交渲染。</span>
          <button type="button" className="mini-button" onClick={onClose} disabled={loading}>关闭</button>
        </footer>
      </section>
    </div>
  );
}
