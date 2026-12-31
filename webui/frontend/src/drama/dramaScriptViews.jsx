import React, { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { ASPECTS } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { dramaShotSeconds, normalizeDramaDraftEpisodes } from "./dramaHelpers.js";
import { EPISODE_DURATION_OPTIONS } from "./dramaUtils.js";

const AI_DRAFT_STYLE_PRESETS = [
  {
    value: "真人电影感",
    label: "真人电影感",
    description: "真实表演与自然镜头，配合电影级布光与克制调色。",
    tone: "live-cinema",
    image: "/static/style-previews/live-cinema.webp",
  },
  {
    value: "都市偶像剧",
    label: "都市偶像剧",
    description: "明亮通透的都市质感，时尚造型、柔和肤质与细腻情感光线。",
    tone: "urban-idol",
    image: "/static/style-previews/urban-idol.webp",
  },
  {
    value: "3D CG 半写实",
    label: "3D CG 半写实",
    description: "半写实角色比例、精细材质与立体光影，不是低龄卡通。",
    tone: "cg-semi-real",
    image: "/static/style-previews/cg-semi-real.webp",
  },
  {
    value: "国风 3D 动画",
    label: "国风 3D 动画",
    description: "东方角色造型、古风或仙侠气韵，配合锐利光影与华丽材质。",
    tone: "guofeng-3d",
    image: "/static/style-previews/guofeng-3d.webp",
  },
  {
    value: "欧美 3D 动画",
    label: "欧美 3D 动画",
    description: "圆润夸张的角色造型、清晰表情与柔和全局光，适合合家欢和奇幻。",
    tone: "western-3d",
    image: "/static/style-previews/western-3d.webp",
  },
  {
    value: "日系 2D 动画",
    label: "日系 2D 动画",
    description: "清晰线稿、赛璐璐上色与鲜明色彩，适合青春、恋爱和幻想。",
    tone: "anime-2d",
    image: "/static/style-previews/anime-2d.webp",
  },
  {
    value: "冷调悬疑电影",
    label: "冷调悬疑电影",
    description: "低照度、冷色对比、深阴影与压迫构图，强调悬疑和危险感。",
    tone: "noir-cinema",
    image: "/static/style-previews/noir-cinema.webp",
  },
  {
    value: "复古胶片",
    label: "复古胶片",
    description: "胶片颗粒、柔和反差与偏暖褪色，带出年代感和怀旧质地。",
    tone: "retro-film",
    image: "/static/style-previews/retro-film.webp",
  },
  {
    value: "custom",
    label: "自定义风格",
    description: "写下专属的质感、色彩与镜头语言。",
    tone: "custom",
  },
];

const AI_DRAFT_IDEA_STARTERS = [
  {
    label: "雨夜悬疑",
    idea: "一名被停职的刑警在雨夜收到自己声音打来的电话，对方预告下一场命案。",
  },
  {
    label: "逆袭复仇",
    idea: "被扫地出门的继承人改名归来，在旧敌的婚礼上递出一份收购协议。",
  },
  {
    label: "轻喜甜宠",
    idea: "社恐插画师和毒舌房东被迫合租，却意外一起经营起一家深夜甜品店。",
  },
];

export function ScriptPanel({
  script, onChangeScript, onSplit, onAiSplit, aiSplitting, splitCount, onChangeSplitCount, onOpenStoryboard, busy, locked = false,
  onPreviewKeyframes, keyframing, stateCarry, onChangeStateCarry,
  aiPreview, onApplyAiSplit, onReplaceAiSplit, onCancelAiSplit, onCreateMissingAssets = null, onUpdateAiPreviewShot = null, characters = [], scenes = [],
  onAiExpandEpisode, aiEpisodeExpanding = false, canExpandEpisode = false,
  aiEpisodePreview, onApplyAiEpisode, onCancelAiEpisode,
}) {
  const { t } = useI18n();
  const splitCountId = useId();
  const previewShots = Array.isArray(aiPreview?.shots) ? aiPreview.shots : [];
  const episodePreviewShots = Array.isArray(aiEpisodePreview?.shots) ? aiEpisodePreview.shots : [];
  const characterNames = new Map(
    (Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name])
  );
  const splitMissingAssets = aiPreview?.missingAssets || { characters: [], scenes: [] };
  const splitMissingCount = splitMissingAssets.characters.length + splitMissingAssets.scenes.length;
  const sceneNames = new Map(
    (Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name])
  );
  const previewSeconds = previewShots.reduce(
    (sum, shot) => sum + dramaShotSeconds(shot),
    0,
  );
  const episodePreviewSeconds = episodePreviewShots.reduce(
    (sum, shot) => sum + dramaShotSeconds(shot),
    0,
  );
  const splitOriginalShots = Array.isArray(aiPreview?.originalShots) ? aiPreview.originalShots : [];
  const episodeOriginalShots = Array.isArray(aiEpisodePreview?.originalShots) ? aiEpisodePreview.originalShots : [];

  const renderPreviewShot = (shot, index, mode) => {
    const originals = mode === "split" ? splitOriginalShots : episodeOriginalShots;
    const original = originals[index];
    const promptEdited = original ? original.prompt !== shot.prompt : false;
    const secondsEdited = original ? dramaShotSeconds(original) !== dramaShotSeconds(shot) : false;
    const edited = promptEdited || secondsEdited;
    const originalPrompt = original ? String(original.prompt || "") : "";
    return (
      <li key={shot.id || index}>
        <div className="drama-ai-split-index">{String(index + 1).padStart(2, "0")}</div>
        <div className="drama-ai-split-copy">
          <textarea
            className="drama-ai-shot-prompt"
            value={shot.prompt || ""}
            rows={2}
            onChange={(event) => onUpdateAiPreviewShot?.(mode, index, { prompt: event.target.value })}
          />
          {edited ? (
            <div className="drama-ai-shot-diff">
              <span className="drama-ai-shot-diff-label">{t("已修改")}</span>
              {promptEdited ? (
                <p title={originalPrompt}>
                  {t("原始提示：{text}", { text: originalPrompt.length > 90 ? `${originalPrompt.slice(0, 90)}…` : originalPrompt })}
                </p>
              ) : null}
              {secondsEdited ? <p>{t("原始时长：{seconds} 秒", { seconds: dramaShotSeconds(original).toFixed(1) })}</p> : null}
            </div>
          ) : null}
          <div className="drama-ai-shot-meta">
            <label className="drama-ai-shot-seconds">
              <span>{t("时长")}</span>
              <input
                type="number"
                min="0.5"
                max="60"
                step="0.5"
                value={Number(dramaShotSeconds(shot)) || 0}
                onChange={(event) => onUpdateAiPreviewShot?.(mode, index, { seconds: Number(event.target.value) || 0 })}
              />
              <span>{t("秒")}</span>
            </label>
            {(shot.character_ids || []).map((characterId) => (
              characterNames.get(characterId) ? (
                <span key={characterId}>{characterNames.get(characterId)}</span>
              ) : null
            ))}
            {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
          </div>
        </div>
      </li>
    );
  };
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">SCRIPT</span>
          <h2>{t("剧本")}</h2>
          <p>{t("粘贴完整剧本，或用分隔符（空行加 --- / ===）划分场次，一键拆成分镜；也可手动维护分镜台。")}</p>
        </div>
        <div className="drama-section-actions">
          <label
            className={`drama-split-count${locked ? " is-disabled" : ""}`}
            htmlFor={splitCountId}
          >
            <span className="drama-split-count-label">{t("镜头数")}</span>
            <input
              type="number"
              min="1"
              max="12"
              inputMode="numeric"
              aria-label={t("镜头数")}
              value={splitCount}
              disabled={locked}
              onChange={(event) => onChangeSplitCount(Number(event.target.value) || 1)}
              id={splitCountId} />
            <span className="drama-split-count-unit" aria-hidden="true">{t("镜")}</span>
          </label>
          <button type="button" className="mini-button accent-outline" onClick={onSplit} disabled={locked || !script.trim()}>
            {t("拆分为分镜")}
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiSplit}
            disabled={locked || !script.trim() || aiSplitting}
            title={t("调用已配置的 AI 模型，按角色和场景智能拆解为结构化分镜")}
          >
            {aiSplitting ? t("AI 拆解中…") : t("AI 智能拆解")}
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiExpandEpisode}
            disabled={locked || !canExpandEpisode || aiEpisodeExpanding}
            title={
              canExpandEpisode
                ? t("根据系列规划、上一集钩子和剧情状态，先生成本集剧本与分镜预览")
                : t("当前短剧没有可用的分集规划，请先使用 AI 帮我起稿")
            }
          >
            {aiEpisodeExpanding ? t("AI 扩写中…") : t("AI 扩写本集")}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={onPreviewKeyframes}
            disabled={locked || busy || keyframing || !script.trim()}
            title={t("先为每个分镜出一张静帧，确认角色与风格一致后再渲染视频")}
          >
            {keyframing ? t("试拍中…") : t("批量试拍关键帧")}
          </button>
          <button
            type="button"
            className="button model-path-button"
            onClick={onOpenStoryboard}
            title={t("到分镜台逐镜确认角色、场景与衔接，再点「生成短剧成片」")}
          >
            {t("去分镜台生成 ›")}
          </button>
        </div>
      </header>
      <div className="drama-script-wrap">
        <textarea
          className="drama-script-input"
          rows="16"
          value={script}
          disabled={locked}
          placeholder={t("例如：\n场景一 · 雨夜街道\n林默撑伞走来，镜头从背后跟入，街灯在湿地面上拉出长影……\n\n---\n\n场景二 · 屋内\n林默放下伞，抬头，暖光从窗侧打在脸上。")}
          onChange={(event) => onChangeScript(event.target.value)}
        />
      </div>
      <p className="drama-script-hint">
        {t("已写入 {n} 字。手动拆分和确认后的 AI 拆解都会追加到分镜台末尾；AI 结果会先展示预览，不会直接改动现有镜头。", { n: script.length })}
      </p>
      {previewShots.length ? (
        <section className="drama-ai-split-preview" aria-label={t("AI 分镜拆解预览")}>
          <header>
            <div>
              <span className="eyebrow">AI STORYBOARD PREVIEW</span>
              <strong>{t("AI 拆解预览 · {n} 镜", { n: previewShots.length })}</strong>
              <p>
                {t("约 {seconds} 秒，确认前不会修改现有分镜。", { seconds: previewSeconds.toFixed(1) })}
                {aiPreview?.model ? t(" 模型：{model}", { model: aiPreview.model }) : ""}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => onCancelAiSplit?.()}
              disabled={locked || busy}
              aria-label={t("放弃 AI 拆解预览")}
            >
              ×
            </button>
          </header>
          {splitMissingCount ? (
            <div className="drama-ai-missing-assets">
              <strong>{t("待创建资产")}</strong>
              <div>
                {splitMissingAssets.characters.map((name) => <span key={name}>{t("角色 · {name}", { name })}</span>)}
                {splitMissingAssets.scenes.map((name) => <span key={name}>{t("场景 · {name}", { name })}</span>)}
              </div>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => onCreateMissingAssets?.("split")}
                disabled={locked || busy}
              >
                {t("创建并绑定缺失资产")}
              </button>
            </div>
          ) : null}
          <ol className="drama-ai-split-list">
            {previewShots.map((shot, index) => renderPreviewShot(shot, index, "split"))}
          </ol>
          <footer>
            <button
              type="button"
              className="mini-button"
              onClick={() => onCancelAiSplit?.()}
              disabled={locked || busy}
            >
              {t("放弃预览")}
            </button>
            {onReplaceAiSplit ? (
              <button
                type="button"
                className="mini-button danger-text"
                onClick={() => onReplaceAiSplit?.()}
                disabled={locked || busy}
              >
                {t("替换现有分镜")}
              </button>
            ) : null}
            <button
              type="button"
              className="button model-path-button"
              onClick={() => onApplyAiSplit?.()}
              disabled={locked || busy}
            >
              {t("确认追加到分镜")}
            </button>
          </footer>
        </section>
      ) : null}
      {episodePreviewShots.length ? (
        <section className="drama-ai-episode-preview" aria-label={t("AI 本集扩写预览")}>
          <header>
            <div>
              <span className="eyebrow">AI EPISODE PREVIEW</span>
              <strong>
                {t("第 {n} 集扩写预览", { n: aiEpisodePreview.episodeNumber || 1 })}
                {aiEpisodePreview.title ? ` · ${aiEpisodePreview.title}` : ""}
              </strong>
              <p>
                {t("{chars} 字剧本，{shots} 个分镜，约 {seconds} 秒；确认前不会修改本集。", {
                  chars: String(aiEpisodePreview.script || "").length,
                  shots: episodePreviewShots.length,
                  seconds: episodePreviewSeconds.toFixed(1),
                })}
                {aiEpisodePreview.model ? t(" 模型：{model}", { model: aiEpisodePreview.model }) : ""}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => onCancelAiEpisode?.()}
              disabled={locked || busy}
              aria-label={t("放弃 AI 本集扩写预览")}
            >
              ×
            </button>
          </header>
          {(aiEpisodePreview?.missingAssets?.characters.length
            + aiEpisodePreview?.missingAssets?.scenes.length) ? (
            <div className="drama-ai-missing-assets">
              <strong>{t("待创建资产")}</strong>
              <div>
                {(aiEpisodePreview?.missingAssets?.characters || []).map((name) => <span key={name}>{t("角色 · {name}", { name })}</span>)}
                {(aiEpisodePreview?.missingAssets?.scenes || []).map((name) => <span key={name}>{t("场景 · {name}", { name })}</span>)}
              </div>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => onCreateMissingAssets?.("episode")}
                disabled={locked || busy}
              >
                {t("创建并绑定缺失资产")}
              </button>
            </div>
          ) : null}
          <div className="drama-ai-episode-script">
            <span>{t("剧本预览")}</span>
            <pre>{aiEpisodePreview.script}</pre>
          </div>
          <ol className="drama-ai-split-list">
            {episodePreviewShots.map((shot, index) => renderPreviewShot(shot, index, "episode"))}
          </ol>
          <footer>
            <button
              type="button"
              className="mini-button"
              onClick={() => onCancelAiEpisode?.()}
              disabled={locked || busy}
            >
              {t("放弃预览")}
            </button>
            <button
              type="button"
              className="button model-path-button"
              onClick={() => onApplyAiEpisode?.()}
              disabled={locked || busy}
            >
              {t("确认应用到本集")}
            </button>
          </footer>
        </section>
      ) : null}
      <div className="drama-state-carry">
        <label className="drama-wide-field" htmlFor="drama-state-carry-input">
          <span>{t("剧情状态承接（全剧共享，自动注入每集每镜）")}</span>
          <textarea
            id="drama-state-carry-input"
            className="drama-state-carry-input"
            rows="3"
            value={stateCarry || ""}
            disabled={locked}
            placeholder={t("例如：从第三集起凌霜左肩受伤、改穿黑色风衣；时间是深夜；苏屿已知道她的真实身份。")}
            onChange={(event) => onChangeStateCarry?.(event.target.value)}
          />
        </label>
        <p className="drama-script-hint">{t("填写跨集要延续的状态（伤势、服装、时间、关系进展），所有分镜和续写会自动带上，避免剧情凭空跳跃。")}</p>
      </div>
    </section>
  );
}

export function AiDramaDraftDialog({
  open, onClose, onGenerate, onCreate, validateTitle,
}) {
  const { t } = useI18n();
  const [idea, setIdea] = useState("");
  const [episodeCount, setEpisodeCount] = useState(10);
  const [episodeSeconds, setEpisodeSeconds] = useState(60);
  const [stylePreset, setStylePreset] = useState("真人电影感");
  const [customStyle, setCustomStyle] = useState("");
  const [genre, setGenre] = useState("");
  const [aspect, setAspect] = useState("9:16");
  const [draft, setDraft] = useState(null);
  const [model, setModel] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const ideaId = useId();
  const styleGroupName = useId();
  const customStyleId = useId();
  const genreId = useId();
  const aspectId = useId();
  const durationId = useId();
  const episodeCountId = useId();
  const titleId = useId();
  const ideaRef = useRef(null);
  const working = busy || creating;
  const trapRef = useFocusTrap(open, () => {
    if (!working) onClose?.();
  });

  useEffect(() => {
    if (!open) return undefined;
    setIdea("");
    setEpisodeCount(10);
    setEpisodeSeconds(60);
    setStylePreset("真人电影感");
    setCustomStyle("");
    setGenre("");
    setAspect("9:16");
    setDraft(null);
    setModel("");
    setTitle("");
    setBusy(false);
    setCreating(false);
    setError("");
    const timer = window.setTimeout(() => ideaRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const cleanTitle = String(title || "").trim();
  const plannedEpisodeCount = Math.min(30, Math.max(1, Math.trunc(Number(episodeCount) || 1)));
  const durationPreset = EPISODE_DURATION_OPTIONS.find(
    (item) => item.seconds === Number(episodeSeconds)
  ) || EPISODE_DURATION_OPTIONS[1];
  const plannedTotalMinutes = Number(
    ((plannedEpisodeCount * durationPreset.seconds) / 60).toFixed(1)
  );
  const effectiveStyle = stylePreset === "custom"
    ? String(customStyle || "").trim()
    : stylePreset;
  const titleError = !cleanTitle
    ? t("请输入短剧名称。")
    : (cleanTitle.length > 60
      ? t("名称请控制在 60 字以内。")
      : String(typeof validateTitle === "function" ? validateTitle(cleanTitle) || "" : ""));

  const generateDraft = async () => {
    const cleanIdea = String(idea || "").trim();
    if (!cleanIdea || working) {
      if (!cleanIdea) setError(t("请先写一句故事创意。"));
      return;
    }
    setBusy(true);
    setDraft(null);
    setError("");
    try {
      const result = await onGenerate({
        idea: cleanIdea,
        episode_count: plannedEpisodeCount,
        episode_seconds: durationPreset.seconds,
        shots_per_episode: durationPreset.shots,
        style: effectiveStyle,
        genre: String(genre || "").trim(),
        aspect,
      });
      const nextDraft = result?.draft;
      if (!nextDraft || !Array.isArray(nextDraft.shots) || !nextDraft.shots.length) {
        throw new Error(t("AI 没有返回可用的短剧草稿，请重试。"));
      }
      setDraft(nextDraft);
      setTitle(String(nextDraft.title || "").slice(0, 60));
      setModel(String(result.model || ""));
    } catch (generateError) {
      setError(generateError?.message || t("AI 起稿失败，请重试。"));
    } finally {
      setBusy(false);
    }
  };

  const createDraft = async () => {
    if (!draft || titleError || working) return;
    setCreating(true);
    setError("");
    try {
      await onCreate({ title: cleanTitle, draft });
    } catch (createError) {
      setError(createError?.message || t("创建短剧失败，请重试。"));
    } finally {
      setCreating(false);
    }
  };

  const characters = Array.isArray(draft?.characters) ? draft.characters : [];
  const scenes = Array.isArray(draft?.scenes) ? draft.scenes : [];
  const shots = Array.isArray(draft?.shots) ? draft.shots : [];
  const episodes = draft ? normalizeDramaDraftEpisodes(draft) : [];
  const characterNames = new Map(characters.map((item) => [item.id, item.name]));
  const sceneNames = new Map(scenes.map((item) => [item.id, item.name]));
  const totalSeconds = shots.reduce(
    (sum, shot) => sum + dramaShotSeconds(shot),
    0,
  );
  const targetEpisodeSeconds = Number(draft?.episode_seconds) || 0;

  return (
    <div
      className="modal-backdrop drama-prompt-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !working) onClose?.();
      }}
    >
      <section
        ref={trapRef}
        className="modal-card drama-prompt-card drama-ai-draft-card"
        role="dialog"
        aria-modal="true"
          aria-label={t("AI 帮我起稿")}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-header drama-ai-draft-header">
          <div className="drama-ai-draft-heading">
            <span className="drama-ai-draft-mark" aria-hidden="true">✦</span>
            <div>
              <span className="eyebrow">DRAMA STUDIO · AI DRAFT</span>
              <h2>{t("AI 帮我起稿")}</h2>
              <p>{t("先规划整部短剧和第一集详细分镜；确认后才会创建系列与分集项目。")}</p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={() => onClose?.()} disabled={working} aria-label={t("关闭")}>
            ×
          </button>
        </header>

        {!draft ? (
          <form
            className="drama-prompt-body drama-ai-draft-form"
            onSubmit={(event) => {
              event.preventDefault();
              generateDraft();
            }}
          >
            <div className="drama-ai-draft-guide">
              <div className="drama-ai-draft-guide-copy">
                <span className="drama-prompt-mark" aria-hidden="true">✦</span>
                <div>
                  <strong>{t("把一句想法交给 AI")}</strong>
                  <span>{t("你只需要负责故事，角色名、场景与分镜由 AI 统一整理。")}</span>
                </div>
              </div>
              <div className="drama-ai-draft-guide-flow" aria-hidden="true">
                <span><b>01</b>{t("故事想法")}</span>
                <i>→</i>
                <span><b>02</b>{t("创作规格")}</span>
                <i>→</i>
                <span><b>03</b>{t("视觉方向")}</span>
              </div>
            </div>

            <section className="drama-ai-draft-section" aria-label={t("故事想法")}>
              <header className="drama-ai-draft-section-title">
                <span className="drama-ai-draft-step">01</span>
                <div>
                  <h3>{t("故事想法")}</h3>
                  <p>{t("一句梗概就够，AI 会接着搭出人物关系、核心冲突与场景。")}</p>
                </div>
              </header>
              <div className="drama-ai-draft-story-grid">
                <div className="drama-ai-draft-story-field">
                  <div className="drama-ai-draft-field-head">
                    <label htmlFor={ideaId}>{t("故事创意")}</label>
                    <span aria-hidden="true">{idea.length}/2000</span>
                  </div>
                  <textarea
                    id={ideaId}
                    ref={ideaRef}
                    data-autofocus="true"
                    rows="5"
                    maxLength={2000}
                    value={idea}
                    disabled={working}
                    placeholder={t("例如：一名被停职的刑警在雨夜收到自己声音打来的电话，对方预告下一场命案……")}
                    onChange={(event) => setIdea(event.target.value)}
                  />
                </div>
                <div className="drama-ai-draft-story-aside">
                  <label className="drama-ai-draft-compact-field" htmlFor={genreId}>
                    <span>{t("题材与时代（可选）")}</span>
                    <input
                      id={genreId}
                      value={genre}
                      maxLength={400}
                      disabled={working}
                      placeholder={t("例如：古装权谋、现代都市、民国悬疑")}
                      onChange={(event) => setGenre(event.target.value)}
                    />
                  </label>
                  <div className="drama-ai-draft-starters">
                    <span>{t("灵感起点")}</span>
                    <div>
                      {AI_DRAFT_IDEA_STARTERS.map((starter) => (
                        <button
                          key={starter.label}
                          type="button"
                          className="drama-ai-draft-starter"
                          aria-pressed={idea === starter.idea}
                          disabled={working}
                          onClick={() => setIdea(starter.idea)}
                        >
                          {t(starter.label)}
                          <span aria-hidden="true">↗</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section className="drama-ai-draft-section" aria-label={t("创作规格")}>
              <header className="drama-ai-draft-section-title">
                <span className="drama-ai-draft-step">02</span>
                <div>
                  <h3>{t("创作规格")}</h3>
                  <p>{t("先定下体量和画幅，AI 会据此控制节奏与分镜密度。")}</p>
                </div>
              </header>
              <div className="drama-ai-draft-options drama-ai-draft-options-plan">
                <label htmlFor={episodeCountId}>
                  <span>{t("集数")}</span>
                  <input
                    id={episodeCountId}
                    type="number"
                    min="1"
                    max="30"
                    value={episodeCount}
                    disabled={working}
                    onChange={(event) => setEpisodeCount(Math.min(
                      30,
                      Math.max(1, Math.trunc(Number(event.target.value) || 1))
                    ))}
                  />
                </label>
                <label htmlFor={durationId}>
                  <span>{t("每集时长")}</span>
                  <Select
                    id={durationId}
                    size="sm"
                    value={String(durationPreset.seconds)}
                    disabled={working}
                    onChange={(event) => setEpisodeSeconds(Number(event.target.value) || 60)}
                  >
                    {EPISODE_DURATION_OPTIONS.map((option) => (
                      <option key={option.seconds} value={option.seconds}>{t(option.label)}</option>
                    ))}
                  </Select>
                </label>
                <label htmlFor={aspectId}>
                  <span>{t("画面比例")}</span>
                  <Select
                    id={aspectId}
                    size="sm"
                    value={aspect}
                    disabled={working}
                    onChange={(event) => setAspect(event.target.value)}
                  >
                    {ASPECTS.map(([value, label]) => (
                      <option key={value} value={value}>{t(label)}</option>
                    ))}
                  </Select>
                </label>
              </div>
              <div className="drama-ai-draft-blueprint">
                <div className="drama-ai-draft-blueprint-head">
                  <div>
                    <strong>{t("草稿产出")}</strong>
                    <p>{t("确认创建前只生成草稿预览，不会写入项目。")}</p>
                  </div>
                  <span>{t("仅预览")}</span>
                </div>
                <div className="drama-ai-draft-blueprint-grid">
                  <div className="drama-ai-draft-blueprint-item">
                    <span className="drama-ai-draft-blueprint-index">01</span>
                    <div>
                      <span>{t("全剧规划")}</span>
                      <strong>{t("{n} 集 · 约 {minutes} 分钟", {
                        n: plannedEpisodeCount,
                        minutes: plannedTotalMinutes,
                      })}</strong>
                    </div>
                  </div>
                  <div className="drama-ai-draft-blueprint-item">
                    <span className="drama-ai-draft-blueprint-index">02</span>
                    <div>
                      <span>{t("首集分镜")}</span>
                      <strong>{t("约 {n} 镜 · 单镜 {min}–{max} 秒", {
                        n: durationPreset.shots,
                        min: durationPreset.minSeconds,
                        max: durationPreset.maxSeconds,
                      })}</strong>
                    </div>
                  </div>
                  <div className="drama-ai-draft-blueprint-item">
                    <span className="drama-ai-draft-blueprint-index">03</span>
                    <div>
                      <span>{t("角色与场景")}</span>
                      <strong>{t("自动整理角色名与场景")}</strong>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section className="drama-ai-draft-section drama-ai-draft-visual-section" aria-label={t("视觉方向")}>
              <header className="drama-ai-draft-section-title">
                <span className="drama-ai-draft-step">03</span>
                <div>
                  <h3>{t("视觉方向")}</h3>
                  <p>{t("选一个整体质感，也可以在最后用文字定义自己的镜头语言。")}</p>
                </div>
              </header>
              <fieldset className="drama-ai-draft-style-fieldset">
                <legend className="drama-ai-draft-sr-only">{t("视觉风格")}</legend>
                <div className="drama-ai-draft-style-grid">
                  {AI_DRAFT_STYLE_PRESETS.map((style) => {
                    const selected = stylePreset === style.value;
                    return (
                      <label
                        key={style.value}
                        className={`drama-ai-draft-style-card tone-${style.tone}${selected ? " is-selected" : ""}${working ? " is-disabled" : ""}`}
                      >
                        <input
                          type="radio"
                          name={styleGroupName}
                          value={style.value}
                          checked={selected}
                          disabled={working}
                          onChange={(event) => setStylePreset(event.target.value)}
                        />
                        <span
                          className={`drama-ai-draft-style-art${style.image ? " has-image" : ""}`}
                          aria-hidden="true"
                        >
                          {style.image ? (
                            <img src={style.image} alt="" loading="lazy" decoding="async" />
                          ) : (
                            <>
                              <span className="drama-ai-draft-style-streak" />
                              <span className="drama-ai-draft-style-figure" />
                              <span className="drama-ai-draft-style-plus">＋</span>
                            </>
                          )}
                        </span>
                        <span className="drama-ai-draft-style-copy">
                          <span className="drama-ai-draft-style-name">
                            <strong>{t(style.label)}</strong>
                            <span className="drama-ai-draft-style-check" aria-hidden="true">✓</span>
                          </span>
                          <span className="drama-ai-draft-style-desc">{t(style.description)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              {stylePreset === "custom" ? (
                <label className="form-field drama-ai-text-field drama-ai-draft-custom-style" htmlFor={customStyleId}>
                  <span>{t("自定义风格")}</span>
                  <input
                    id={customStyleId}
                    value={customStyle}
                    maxLength={600}
                    disabled={working}
                    placeholder={t("例如：冷色雨夜、低饱和胶片质感")}
                    onChange={(event) => setCustomStyle(event.target.value)}
                  />
                </label>
              ) : null}
            </section>

            <p className="drama-script-hint">{t("AI 只负责起稿，不会直接生成视频，也不会改动已有短剧。")}</p>
            {error ? <div className="drama-ai-draft-error" role="alert">{error}</div> : null}
          </form>
        ) : (
          <div className="drama-prompt-body drama-ai-draft-result">
            <div className="drama-ai-draft-summary">
              <div>
                <span className="eyebrow">PREVIEW</span>
                <strong>{draft.logline || t("已生成短剧草稿")}</strong>
                <div className="drama-ai-draft-plan-meta">
                  {draft.genre ? <span>{draft.genre}</span> : null}
                  {draft.style ? <span>{draft.style}</span> : null}
                  {draft.aspect ? <span>{draft.aspect}</span> : null}
                </div>
              </div>
              <div className="drama-ai-draft-stats">
                <span>{t("{n} 集", { n: episodes.length })}</span>
                <span>{t("{n} 个角色", { n: characters.length })}</span>
                <span>{t("{n} 个场景", { n: scenes.length })}</span>
                <span>{t("首集 {n} 个镜头", { n: shots.length })}</span>
                <span>{t("首集约 {seconds} 秒", { seconds: totalSeconds.toFixed(1) })}</span>
                {targetEpisodeSeconds ? <span>{t("目标 {n} 秒/集", { n: targetEpisodeSeconds })}</span> : null}
              </div>
            </div>

            <label className="form-field drama-ai-text-field" htmlFor={titleId}>
              <span>{t("短剧名称")}</span>
              <input
                id={titleId}
                value={title}
                maxLength={60}
                disabled={working}
                aria-invalid={Boolean(titleError)}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            {titleError ? <small className="drama-prompt-error">{t(titleError)}</small> : null}

            <section className="drama-ai-draft-episodes" aria-label={t("分集规划")}>
              <div className="drama-ai-draft-section-head">
                <div>
                  <strong>{t("分集规划")}</strong>
                  <span>{t("共 {n} 集，后续分集先保留剧情梗概与结尾钩子", { n: episodes.length })}</span>
                </div>
                <span>{t("本次只生成第一集详细分镜")}</span>
              </div>
              <div className="drama-ai-draft-episode-list">
                {episodes.map((episode, index) => (
                  <article
                    key={episode.number}
                    className={`drama-ai-draft-episode${index === 0 ? " is-current" : ""}`}
                  >
                    <header>
                      <strong>{t("第 {n} 集", { n: episode.number })}</strong>
                      <span>{index === 0 ? t("首集 · {n} 镜", { n: shots.length }) : t("已规划梗概")}</span>
                    </header>
                    {episode.title && episode.title !== `第${episode.number}集` ? (
                      <h4>{episode.title}</h4>
                    ) : null}
                    <p>{episode.synopsis || t("暂无分集梗概，进入项目后可以继续补全。")}</p>
                    {episode.hook ? (
                      <div className="drama-ai-draft-hook">
                        <span>{t("结尾钩子")}</span>
                        <p>{episode.hook}</p>
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            </section>

            {characters.length || scenes.length ? (
              <div className="drama-ai-draft-assets">
                {characters.length ? (
                  <div>
                    <span>{t("角色")}</span>
                    <p>{characters.map((item) => item.name).join(t("、"))}</p>
                  </div>
                ) : null}
                {scenes.length ? (
                  <div>
                    <span>{t("场景")}</span>
                    <p>{scenes.map((item) => item.name).join(t("、"))}</p>
                  </div>
                ) : null}
              </div>
            ) : null}

            <section className="drama-ai-draft-shots">
              <div className="drama-ai-draft-section-head">
                <div>
                  <strong>{t("第一集分镜")}</strong>
                  <span>{t("进入项目后可直接修改提示词、台词、角色和场景")}</span>
                </div>
                <span>
                  {t("{n} 镜 · 约 {seconds} 秒", { n: shots.length, seconds: totalSeconds.toFixed(1) })}
                  {targetEpisodeSeconds ? t(" / 目标 {n} 秒", { n: targetEpisodeSeconds }) : ""}
                </span>
              </div>
              <div className="drama-ai-draft-shot-list" aria-label={t("AI 分镜预览")}>
                {shots.map((shot, index) => (
                  <article key={shot.id || index} className="drama-ai-draft-shot">
                    <header>
                      <strong>{t("镜头 {n}", { n: index + 1 })}</strong>
                      <span>{t("{n} 秒", { n: dramaShotSeconds(shot).toFixed(1) })}</span>
                    </header>
                    <p>{shot.prompt}</p>
                    <div>
                      {(shot.character_ids || []).map((characterId) => (
                        characterNames.get(characterId) ? (
                          <span key={characterId}>{characterNames.get(characterId)}</span>
                        ) : null
                      ))}
                      {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
                    </div>
                  </article>
                ))}
              </div>
            </section>
            {model ? <p className="drama-ai-draft-model">{t("生成模型：{model}", { model })}</p> : null}
            {error ? <div className="drama-ai-draft-error" role="alert">{error}</div> : null}
          </div>
        )}

        <footer className="modal-actions">
          {!draft ? (
            <>
              <button type="button" className="button secondary-button" onClick={() => onClose?.()} disabled={working}>
                {t("取消")}
              </button>
              <button type="button" className="button model-path-button" onClick={generateDraft} disabled={working || !idea.trim()}>
                {busy ? t("AI 正在起稿…") : t("生成短剧草稿")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button secondary-button" onClick={() => setDraft(null)} disabled={working}>
                {t("返回修改")}
              </button>
              <button type="button" className="button secondary-button" onClick={generateDraft} disabled={working}>
                {busy ? t("重新生成中…") : t("重新生成")}
              </button>
              <button type="button" className="button model-path-button" onClick={createDraft} disabled={working || Boolean(titleError)}>
                {creating
                  ? t("正在创建…")
                  : (episodes.length > 1 ? t("创建 {n} 集短剧", { n: episodes.length }) : t("创建并查看剧本"))}
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}
