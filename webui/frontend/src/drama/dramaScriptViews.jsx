import React, { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { ASPECTS } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { dramaShotSeconds, normalizeDramaDraftEpisodes } from "./dramaHelpers.js";
import { EPISODE_DURATION_OPTIONS } from "./dramaUtils.js";

export function ScriptPanel({
  script, onChangeScript, onSplit, onAiSplit, aiSplitting, splitCount, onChangeSplitCount, onRenderAll, busy, locked = false, canRender = true,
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
              <span className="drama-ai-shot-diff-label">已修改</span>
              {promptEdited ? <p title={originalPrompt}>原始提示：{originalPrompt.length > 90 ? `${originalPrompt.slice(0, 90)}…` : originalPrompt}</p> : null}
              {secondsEdited ? <p>原始时长：{dramaShotSeconds(original).toFixed(1)} 秒</p> : null}
            </div>
          ) : null}
          <div className="drama-ai-shot-meta">
            <label className="drama-ai-shot-seconds">
              <span>时长</span>
              <input
                type="number"
                min="0.5"
                max="60"
                step="0.5"
                value={Number(dramaShotSeconds(shot)) || 0}
                onChange={(event) => onUpdateAiPreviewShot?.(mode, index, { seconds: Number(event.target.value) || 0 })}
              />
              <span>秒</span>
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
          <h2>剧本</h2>
          <p>粘贴完整剧本，或用分隔符（空行加 --- / ===）划分场次，一键拆成分镜；也可手动维护分镜台。</p>
        </div>
        <div className="drama-section-actions">
          <label
            className={`drama-split-count${locked ? " is-disabled" : ""}`}
            htmlFor={splitCountId}
          >
            <span className="drama-split-count-label">镜头数</span>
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
            <span className="drama-split-count-unit" aria-hidden="true">镜</span>
          </label>
          <button type="button" className="mini-button accent-outline" onClick={onSplit} disabled={locked || !script.trim()}>
            拆分为分镜
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiSplit}
            disabled={locked || !script.trim() || aiSplitting}
            title="调用已配置的 AI 模型，按角色和场景智能拆解为结构化分镜"
          >
            {aiSplitting ? "AI 拆解中…" : "AI 智能拆解"}
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiExpandEpisode}
            disabled={locked || !canExpandEpisode || aiEpisodeExpanding}
            title={
              canExpandEpisode
                ? "根据系列规划、上一集钩子和剧情状态，先生成本集剧本与分镜预览"
                : "当前短剧没有可用的分集规划，请先使用 AI 帮我起稿"
            }
          >
            {aiEpisodeExpanding ? "AI 扩写中…" : "AI 扩写本集"}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={onPreviewKeyframes}
            disabled={locked || busy || keyframing || !script.trim()}
            title="先为每个分镜出一张静帧，确认角色与风格一致后再渲染视频"
          >
            {keyframing ? "试拍中…" : "批量试拍关键帧"}
          </button>
          <button type="button" className="button model-path-button" onClick={onRenderAll} disabled={locked || busy || !canRender}>
            {busy ? "提交中…" : "生成短剧成片"}
          </button>
        </div>
      </header>
      <div className="drama-script-wrap">
        <textarea
          className="drama-script-input"
          rows="16"
          value={script}
          disabled={locked}
          placeholder={"例如：\n场景一 · 雨夜街道\n林默撑伞走来，镜头从背后跟入，街灯在湿地面上拉出长影……\n\n---\n\n场景二 · 屋内\n林默放下伞，抬头，暖光从窗侧打在脸上。"}
          onChange={(event) => onChangeScript(event.target.value)}
        />
      </div>
      <p className="drama-script-hint">
        已写入 {script.length} 字。手动拆分和确认后的 AI 拆解都会追加到分镜台末尾；AI 结果会先展示预览，不会直接改动现有镜头。
      </p>
      {previewShots.length ? (
        <section className="drama-ai-split-preview" aria-label="AI 分镜拆解预览">
          <header>
            <div>
              <span className="eyebrow">AI STORYBOARD PREVIEW</span>
              <strong>AI 拆解预览 · {previewShots.length} 镜</strong>
              <p>
                约 {previewSeconds.toFixed(1)} 秒，确认前不会修改现有分镜。
                {aiPreview?.model ? ` 模型：${aiPreview.model}` : ""}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => onCancelAiSplit?.()}
              disabled={locked || busy}
              aria-label="放弃 AI 拆解预览"
            >
              ×
            </button>
          </header>
          {splitMissingCount ? (
            <div className="drama-ai-missing-assets">
              <strong>待创建资产</strong>
              <div>
                {splitMissingAssets.characters.map((name) => <span key={name}>角色 · {name}</span>)}
                {splitMissingAssets.scenes.map((name) => <span key={name}>场景 · {name}</span>)}
              </div>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => onCreateMissingAssets?.("split")}
                disabled={locked || busy}
              >
                创建并绑定缺失资产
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
              放弃预览
            </button>
            {onReplaceAiSplit ? (
              <button
                type="button"
                className="mini-button danger-text"
                onClick={() => onReplaceAiSplit?.()}
                disabled={locked || busy}
              >
                替换现有分镜
              </button>
            ) : null}
            <button
              type="button"
              className="button model-path-button"
              onClick={() => onApplyAiSplit?.()}
              disabled={locked || busy}
            >
              确认追加到分镜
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
                第 {aiEpisodePreview.episodeNumber || 1} 集扩写预览
                {aiEpisodePreview.title ? ` · ${aiEpisodePreview.title}` : ""}
              </strong>
              <p>
                {String(aiEpisodePreview.script || "").length} 字剧本，{episodePreviewShots.length} 个分镜，
                约 {episodePreviewSeconds.toFixed(1)} 秒；确认前不会修改本集。
                {aiEpisodePreview.model ? ` 模型：${aiEpisodePreview.model}` : ""}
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
              <strong>待创建资产</strong>
              <div>
                {(aiEpisodePreview?.missingAssets?.characters || []).map((name) => <span key={name}>角色 · {name}</span>)}
                {(aiEpisodePreview?.missingAssets?.scenes || []).map((name) => <span key={name}>场景 · {name}</span>)}
              </div>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => onCreateMissingAssets?.("episode")}
                disabled={locked || busy}
              >
                创建并绑定缺失资产
              </button>
            </div>
          ) : null}
          <div className="drama-ai-episode-script">
            <span>剧本预览</span>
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
              放弃预览
            </button>
            <button
              type="button"
              className="button model-path-button"
              onClick={() => onApplyAiEpisode?.()}
              disabled={locked || busy}
            >
              确认应用到本集
            </button>
          </footer>
        </section>
      ) : null}
      <div className="drama-state-carry">
        <label className="drama-wide-field" htmlFor="drama-state-carry-input">
          <span>剧情状态承接（全剧共享，自动注入每集每镜）</span>
          <textarea
            id="drama-state-carry-input"
            className="drama-state-carry-input"
            rows="3"
            value={stateCarry || ""}
            disabled={locked}
            placeholder={"例如：从第三集起凌霜左肩受伤、改穿黑色风衣；时间是深夜；苏屿已知道她的真实身份。"}
            onChange={(event) => onChangeStateCarry?.(event.target.value)}
          />
        </label>
        <p className="drama-script-hint">填写跨集要延续的状态（伤势、服装、时间、关系进展），所有分镜和续写会自动带上，避免剧情凭空跳跃。</p>
      </div>
    </section>
  );
}

export function AiDramaDraftDialog({
  open, onClose, onGenerate, onCreate, validateTitle,
}) {
  const { t } = useI18n();
  const stylePresets = [
    ["3D 半写实", "3D 半写实"],
    ["电影写实", "电影写实"],
    ["国漫 3D", "国漫 3D"],
    ["二次元", "二次元"],
    ["暗黑悬疑", "暗黑悬疑"],
    ["custom", "自定义风格"],
  ];
  const [idea, setIdea] = useState("");
  const [episodeCount, setEpisodeCount] = useState(10);
  const [episodeSeconds, setEpisodeSeconds] = useState(60);
  const [stylePreset, setStylePreset] = useState("3D 半写实");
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
  const styleId = useId();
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
    setStylePreset("3D 半写实");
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
    ? "请输入短剧名称。"
    : (cleanTitle.length > 60
      ? "名称请控制在 60 字以内。"
      : String(typeof validateTitle === "function" ? validateTitle(cleanTitle) || "" : ""));

  const generateDraft = async () => {
    const cleanIdea = String(idea || "").trim();
    if (!cleanIdea || working) {
      if (!cleanIdea) setError("请先写一句故事创意。");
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
        throw new Error("AI 没有返回可用的短剧草稿，请重试。");
      }
      setDraft(nextDraft);
      setTitle(String(nextDraft.title || "").slice(0, 60));
      setModel(String(result.model || ""));
    } catch (generateError) {
      setError(generateError?.message || "AI 起稿失败，请重试。");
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
      setError(createError?.message || "创建短剧失败，请重试。");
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
        <header className="modal-header">
          <div>
            <span className="eyebrow">DRAMA STUDIO · AI DRAFT</span>
            <h2>AI 帮我起稿</h2>
            <p>先规划整部短剧和第一集详细分镜；确认后才会创建系列与分集项目。</p>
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
            <div className="drama-prompt-lead">
              <span className="drama-prompt-mark" aria-hidden="true">✦</span>
              <span>只需写故事想法，不需要写模型提示词。角色名和场景会由 AI 统一整理。</span>
            </div>
            <label className="form-field drama-ai-text-field" htmlFor={ideaId}>
              <span>故事创意</span>
              <textarea
                id={ideaId}
                ref={ideaRef}
                data-autofocus="true"
                rows="6"
                maxLength={2000}
                value={idea}
                disabled={working}
                  placeholder={t("例如：一名被停职的刑警在雨夜收到自己声音打来的电话，对方预告下一场命案……")}
                onChange={(event) => setIdea(event.target.value)}
              />
            </label>
            <div className="drama-ai-draft-options drama-ai-draft-options-plan">
              <label htmlFor={episodeCountId}>
                <span>集数</span>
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
                <span>每集时长</span>
                <Select
                  id={durationId}
                  size="sm"
                  value={String(durationPreset.seconds)}
                  disabled={working}
                  onChange={(event) => setEpisodeSeconds(Number(event.target.value) || 60)}
                >
                  {EPISODE_DURATION_OPTIONS.map((option) => (
                    <option key={option.seconds} value={option.seconds}>{option.label}</option>
                  ))}
                </Select>
              </label>
              <label htmlFor={aspectId}>
                <span>画面比例</span>
                <Select
                  id={aspectId}
                  size="sm"
                  value={aspect}
                  disabled={working}
                  onChange={(event) => setAspect(event.target.value)}
                >
                  {ASPECTS.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </Select>
              </label>
              <label htmlFor={styleId}>
                <span>视觉风格</span>
                <Select
                  id={styleId}
                  size="sm"
                  value={stylePreset}
                  disabled={working}
                  onChange={(event) => setStylePreset(event.target.value)}
                >
                  {stylePresets.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </Select>
              </label>
              <label className="drama-ai-draft-genre-field" htmlFor={genreId}>
                <span>题材与时代（可选）</span>
                <input
                  id={genreId}
                  value={genre}
                  maxLength={400}
                  disabled={working}
                  placeholder={t("例如：古装权谋、现代都市、民国悬疑")}
                  onChange={(event) => setGenre(event.target.value)}
                />
              </label>
              {stylePreset === "custom" ? (
                <label className="drama-ai-draft-custom-style" htmlFor={customStyleId}>
                  <span>自定义风格</span>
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
            </div>
            <p className="drama-ai-draft-scale">
              {plannedEpisodeCount} 集 × 约 {durationPreset.seconds} 秒 ≈ {plannedTotalMinutes} 分钟；每集约 {durationPreset.shots} 镜（单镜 {durationPreset.minSeconds}–{durationPreset.maxSeconds} 秒）；本次先生成第一集详细分镜。
            </p>
            <p className="drama-script-hint">AI 只负责起稿，不会直接生成视频，也不会改动已有短剧。</p>
            {error ? <div className="drama-ai-draft-error" role="alert">{error}</div> : null}
          </form>
        ) : (
          <div className="drama-prompt-body drama-ai-draft-result">
            <div className="drama-ai-draft-summary">
              <div>
                <span className="eyebrow">PREVIEW</span>
                <strong>{draft.logline || "已生成短剧草稿"}</strong>
                <div className="drama-ai-draft-plan-meta">
                  {draft.genre ? <span>{draft.genre}</span> : null}
                  {draft.style ? <span>{draft.style}</span> : null}
                  {draft.aspect ? <span>{draft.aspect}</span> : null}
                </div>
              </div>
              <div className="drama-ai-draft-stats">
                <span>{episodes.length} 集</span>
                <span>{characters.length} 个角色</span>
                <span>{scenes.length} 个场景</span>
                <span>首集 {shots.length} 个镜头</span>
                <span>首集约 {totalSeconds.toFixed(1)} 秒</span>
                {targetEpisodeSeconds ? <span>目标 {targetEpisodeSeconds} 秒/集</span> : null}
              </div>
            </div>

            <label className="form-field drama-ai-text-field" htmlFor={titleId}>
              <span>短剧名称</span>
              <input
                id={titleId}
                value={title}
                maxLength={60}
                disabled={working}
                aria-invalid={Boolean(titleError)}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            {titleError ? <small className="drama-prompt-error">{titleError}</small> : null}

            <section className="drama-ai-draft-episodes" aria-label={t("分集规划")}>
              <div className="drama-ai-draft-section-head">
                <div>
                  <strong>分集规划</strong>
                  <span>共 {episodes.length} 集，后续分集先保留剧情梗概与结尾钩子</span>
                </div>
                <span>本次只生成第一集详细分镜</span>
              </div>
              <div className="drama-ai-draft-episode-list">
                {episodes.map((episode, index) => (
                  <article
                    key={episode.number}
                    className={`drama-ai-draft-episode${index === 0 ? " is-current" : ""}`}
                  >
                    <header>
                      <strong>第 {episode.number} 集</strong>
                      <span>{index === 0 ? `首集 · ${shots.length} 镜` : "已规划梗概"}</span>
                    </header>
                    {episode.title && episode.title !== `第${episode.number}集` ? (
                      <h4>{episode.title}</h4>
                    ) : null}
                    <p>{episode.synopsis || "暂无分集梗概，进入项目后可以继续补全。"}</p>
                    {episode.hook ? (
                      <div className="drama-ai-draft-hook">
                        <span>结尾钩子</span>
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
                    <span>角色</span>
                    <p>{characters.map((item) => item.name).join("、")}</p>
                  </div>
                ) : null}
                {scenes.length ? (
                  <div>
                    <span>场景</span>
                    <p>{scenes.map((item) => item.name).join("、")}</p>
                  </div>
                ) : null}
              </div>
            ) : null}

            <section className="drama-ai-draft-shots">
              <div className="drama-ai-draft-section-head">
                <div>
                  <strong>第一集分镜</strong>
                  <span>进入项目后可直接修改提示词、台词、角色和场景</span>
                </div>
                <span>
                  {shots.length} 镜 · 约 {totalSeconds.toFixed(1)} 秒
                  {targetEpisodeSeconds ? ` / 目标 ${targetEpisodeSeconds} 秒` : ""}
                </span>
              </div>
              <div className="drama-ai-draft-shot-list" aria-label={t("AI 分镜预览")}>
                {shots.map((shot, index) => (
                  <article key={shot.id || index} className="drama-ai-draft-shot">
                    <header>
                      <strong>镜头 {index + 1}</strong>
                      <span>{dramaShotSeconds(shot).toFixed(1)} 秒</span>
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
            {model ? <p className="drama-ai-draft-model">生成模型：{model}</p> : null}
            {error ? <div className="drama-ai-draft-error" role="alert">{error}</div> : null}
          </div>
        )}

        <footer className="modal-actions">
          {!draft ? (
            <>
              <button type="button" className="button secondary-button" onClick={() => onClose?.()} disabled={working}>
                取消
              </button>
              <button type="button" className="button model-path-button" onClick={generateDraft} disabled={working || !idea.trim()}>
                {busy ? "AI 正在起稿…" : "生成短剧草稿"}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button secondary-button" onClick={() => setDraft(null)} disabled={working}>
                返回修改
              </button>
              <button type="button" className="button secondary-button" onClick={generateDraft} disabled={working}>
                {busy ? "重新生成中…" : "重新生成"}
              </button>
              <button type="button" className="button model-path-button" onClick={createDraft} disabled={working || Boolean(titleError)}>
                {creating
                  ? "正在创建…"
                  : (episodes.length > 1 ? `创建 ${episodes.length} 集短剧` : "创建并查看分镜")}
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}
