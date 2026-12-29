import React, { useId, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { Select } from "../ui/Select.jsx";
import { composeExtensionPrompt, composeShotPrompt, dramaShotSeconds, planDramaRender } from "./dramaHelpers.js";
import { ThumbImage } from "../ui/ThumbImage.jsx";
import { assetName, effectiveShotStatus, statusText, statusTone } from "./dramaUtils.js";

export function AssetCard({
  kind, asset, refmods, busy, progress, onChange, onDelete, onUpload, onGenerate, onPreview,
  onSelectLibrary,
}) {
  const { t } = useI18n();
  const uploadInputId = useId();
  const isCharacter = kind === "character";
  const label = assetName(kind);
  const progressStatus = progress?.status || "";
  const progressPercent = !progress
    ? 0
    : progressStatus === "completed"
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(progress.progress) || 0)));
  const progressTone = ["failed", "canceled", "interrupted"].includes(progressStatus)
    ? "is-error"
    : progressStatus === "completed"
      ? "is-complete"
      : "is-active";
  const progressLabel = progressStatus === "completed"
    ? "生成完成"
    : progressStatus === "failed"
      ? "生成失败"
      : progressStatus === "canceled"
        ? "已取消"
        : progressStatus === "interrupted"
          ? "已中断"
          : progressStatus === "queued"
            ? "排队中"
            : progressStatus === "submitting"
              ? "提交中"
              : progressPercent >= 96
                ? "正在收尾"
                : "生成中";
  const validRefmods = (Array.isArray(refmods) ? refmods : []).filter((item) => item.valid);
  const currentRefmod = String(asset.refmod || "").trim();
  const refmodKnown = !currentRefmod || validRefmods.some((item) => item.name === currentRefmod);
  return (
    <article className="drama-asset-card">
      <div className="drama-asset-preview">
        {asset.ref_url ? (
          <button
            type="button"
            className="drama-asset-image-button"
            onClick={() => onPreview?.({ asset, kind })}
            aria-label={`预览${asset.name}${label}参考图`}
          >
            <img src={asset.ref_url} alt={asset.name} loading="lazy" />
            <span className="drama-asset-preview-hint" aria-hidden="true">点击放大预览</span>
          </button>
        ) : (
          <div className="drama-asset-placeholder">
            <span>{isCharacter ? "◉" : "▧"}</span>
            <strong>{asset.status === "generating" ? "形象生成中" : `尚未设置${label}参考图`}</strong>
            <small>{isCharacter ? "可上传定妆照，也可直接生成形象图" : "可上传场景图，也可直接生成概念图"}</small>
          </div>
        )}
        <div className="drama-asset-badges">
          <span className={`drama-status ${statusTone(asset.status)}`}>{statusText(asset.status)}</span>
          {isCharacter && asset.refmod ? <span className="drama-status refmod">RefMod</span> : null}
          {asset.ref_path ? <span className="drama-status ok">已就绪</span> : <span className="drama-status">缺参考</span>}
        </div>
      </div>

      {progress ? (
        <div className={`drama-asset-progress ${progressTone}`}>
          <div className="drama-asset-progress-copy">
            <span>{progressLabel}</span>
            <strong>{progressPercent}%</strong>
          </div>
          <div
            className="drama-asset-progress-track"
            role="progressbar"
            aria-label={`${asset.name}${label}参考图生成进度`}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={progressPercent}
          >
            <span style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}

      <div className="drama-asset-body">
        <div className="drama-asset-title">
          <input
            value={asset.name}
            aria-label={`${label}名称`}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          <button type="button" className="icon-button danger-text" onClick={onDelete} title={`删除${label}`}>✕</button>
        </div>
        <textarea
          rows="3"
          value={asset.description || ""}
          placeholder={isCharacter ? "身份、性格、年龄、服装与关键道具…" : "空间结构、时间、陈设、天气与氛围…"}
          onChange={(event) => onChange({ description: event.target.value })}
        />
        {isCharacter ? (
          <textarea
            rows="2"
            value={asset.appearance || ""}
            placeholder="固定外观：脸型、发型、身形、服装颜色与材质…"
            onChange={(event) => onChange({ appearance: event.target.value })}
          />
        ) : null}
        <input
          value={asset.style || ""}
          placeholder={isCharacter ? "造型风格（可选）" : "影像风格（可选）"}
          onChange={(event) => onChange({ style: event.target.value })}
        />
        {isCharacter ? (
          <Select
            className="drama-refmod-select"
            value={currentRefmod}
            onChange={(event) => onChange({ refmod: event.target.value })}
            aria-label={t("已烘焙 RefMod（可选）")}
          >
            <option value="">不使用 RefMod（可选）</option>
            {!refmodKnown && <option value={currentRefmod}>{currentRefmod}（自定义）</option>}
            {validRefmods.map((item) => (
              <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>
            ))}
          </Select>
        ) : null}
        <div className="drama-asset-actions">
          <label className={`mini-button${busy ? " disabled" : ""}`} htmlFor={uploadInputId}>
            上传图片
            <input
              type="file"
              accept="image/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={uploadInputId} />
          </label>
          <button
            type="button"
            className="mini-button"
            onClick={onSelectLibrary}
            title={`从作品库选择${label}参考图`}
          >
            作品库
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            disabled={busy || asset.status === "generating"}
            onClick={onGenerate}
          >
            {asset.status === "generating"
              ? `生成中${progress ? ` ${progressPercent}%` : "…"}`
              : `生成${label}图`}
          </button>
        </div>
      </div>
    </article>
  );
}

export function ShotCard({
  index, total, shot, characters, scenes, onChange, onOptimize, onMove, onDelete, onRender, onClearOutput, busy,
  selectable = false, checked = false, onToggleSelect, locked = false,
}) {
  const shotStatus = effectiveShotStatus(shot);
  const selectId = useId();
  const secondsId = useId();
  const chainId = useId();
  const keyframeFirstId = useId();
  const chipIdBase = useId();
  const [expanded, setExpanded] = useState(() => !String(shot.prompt || "").trim());
  const [aiState, setAiState] = useState({ busy: false, draft: "", error: "" });
  const runAi = async (mode) => {
    if (!onOptimize || aiState.busy) return;
    setAiState({ busy: true, draft: "", error: "" });
    try {
      const result = await onOptimize(shot.id, mode);
      setAiState({ busy: false, draft: String(result || "").trim(), error: "" });
    } catch (error) {
      setAiState({ busy: false, draft: "", error: error?.message || "AI 优化失败" });
    }
  };
  const selectedAssets = [
    ...characters.filter((item) => (shot.character_ids || []).includes(item.id)),
    ...scenes.filter((item) => item.id === shot.scene_id),
  ];
  const promptLine = String(shot.prompt || "").trim().split(/\r?\n/)[0] || "";
  const preview = composeShotPrompt({
    style: "",
    characters,
    scenes,
  }, shot);
  return (
    <article
      id={`drama-shot-${shot.id}`}
      className={`drama-shot-card${expanded ? " expanded" : ""}${checked ? " selected" : ""}`}
    >
      <header className="drama-shot-head">
        {selectable ? (
          <label className="drama-shot-select" title={`选择镜头 ${index + 1}`} htmlFor={selectId}>
            <input
              type="checkbox"
              checked={checked}
              disabled={locked}
              onChange={() => onToggleSelect?.()}
              aria-label={`选择镜头 ${index + 1}`}
              id={selectId} />
          </label>
        ) : null}
        <button
          type="button"
          className="drama-shot-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="drama-shot-caret" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          {shot.output_url ? (
            shot.job_id ? (
              <ThumbImage
                className="drama-shot-thumb"
                jobId={shot.job_id}
                fallbackUrl={shot.output_url}
                videoFallback
                width={160}
                alt=""
              />
            ) : (
              <video className="drama-shot-thumb" src={shot.output_url} muted playsInline preload="metadata" />
            )
          ) : shot.keyframe_url ? (
            <img className="drama-shot-thumb" src={shot.keyframe_url} alt="关键帧预览" />
          ) : shot.keyframe_status === "generating" ? (
            <span className="drama-shot-thumb drama-keyframe-loading">试拍中…</span>
          ) : null}
          <strong>镜头 {index + 1}</strong>
          <span className="drama-shot-seconds">{Number(shot.seconds || 5).toFixed(1)} 秒</span>
          {shotStatus.text !== "草稿" ? (
            <span className={`drama-status ${shotStatus.tone}`}>{shotStatus.text}</span>
          ) : null}
          {!expanded ? (
            <span className="drama-shot-summary" title={shot.prompt || ""}>
              {promptLine || "未填写提示词"}
            </span>
          ) : null}
        </button>
        <div className="drama-shot-head-actions">
          <button type="button" className="icon-button" disabled={locked || index === 0} onClick={() => onMove(-1)} title="上移">↑</button>
          <button type="button" className="icon-button" disabled={locked || index === total - 1} onClick={() => onMove(1)} title="下移">↓</button>
          <button type="button" className="icon-button danger-text" onClick={onDelete} disabled={locked} title="删除镜头">✕</button>
        </div>
      </header>

      {!expanded && selectedAssets.length ? (
        <div className="drama-shot-cast-row">
          {selectedAssets.map((item) => (
            <span key={item.id} className="drama-shot-cast-chip">
              {item.ref_url ? <img src={item.ref_url} alt="" /> : <i aria-hidden="true">◉</i>}
              {item.name}
            </span>
          ))}
        </div>
      ) : null}

      {expanded ? (
      <div className="drama-shot-body">
      <textarea
        rows="4"
        value={shot.prompt || ""}
        disabled={locked}
        placeholder={`镜头 ${index + 1}：主体动作、景别、机位、光线、环境与同步声音…`}
        onChange={(event) => onChange({ prompt: event.target.value })}
      />

      {onOptimize ? (
        <div className="drama-shot-ai-row">
          <button
            type="button"
            className="mini-button"
            disabled={locked || aiState.busy || !String(shot.prompt || "").trim()}
            onClick={() => runAi("optimize")}
            title="结合角色、场景与前后镜优化本镜手写描述"
          >
            {aiState.busy ? "AI 处理中…" : "AI 优化本镜"}
          </button>
          <button
            type="button"
            className="mini-button"
            disabled={locked || aiState.busy || !String(shot.prompt || "").trim()}
            onClick={() => runAi("generate")}
            title="把本镜的一句话扩写成标准单镜描述"
          >
            AI 一句话生成
          </button>
          {aiState.error ? <span className="drama-shot-ai-error">{aiState.error}</span> : null}
        </div>
      ) : null}

      {aiState.draft ? (
        <div className="drama-shot-ai-preview">
          <div className="drama-shot-ai-head">AI 建议（仅替换本镜描述，角色/场景/风格仍自动拼装）</div>
          <pre>{aiState.draft}</pre>
          <div className="drama-shot-ai-actions">
            <button
              type="button"
              className="mini-button accent-button"
              disabled={locked}
              onClick={() => {
                onChange({ prompt: aiState.draft });
                setAiState({ busy: false, draft: "", error: "" });
              }}
            >
              应用建议
            </button>
            <button
              type="button"
              className="mini-button"
              onClick={() => setAiState({ busy: false, draft: "", error: "" })}
            >
              放弃
            </button>
          </div>
        </div>
      ) : null}

      <details className="drama-shot-advanced">
        <summary>本镜提示词预览</summary>
        <pre className="drama-shot-prompt-preview">{preview}</pre>
      </details>

      <div className="drama-shot-actions">
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={locked || busy || !shot.prompt}
          onClick={onRender}
        >
          {busy ? "试拍中…" : "试拍本镜"}
        </button>
        {shot.output_url ? (
          <>
            <a className="mini-button" href={shot.output_url} download target="_blank" rel="noreferrer">
              下载本镜
            </a>
            <button
              type="button"
              className="mini-button danger-text"
              disabled={locked || busy}
              onClick={onClearOutput}
              title="只清除本镜在项目里的成片引用（磁盘文件保留），下次生成短剧成片会重新生成这一镜"
            >
              移除本镜成片
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="mini-button drama-shot-collapse"
          onClick={() => setExpanded(false)}
        >
          收起本镜 ▴
        </button>
      </div>

      {shot.output_url ? (
        <div className="drama-shot-output">
          <video src={shot.output_url} controls preload="metadata" />
          {shot.output_name ? <small>{shot.output_name}</small> : null}
          <div className="drama-shot-review">
            <button
              type="button"
              className={`mini-button${shot.review === "approved" ? " accent-outline" : ""}`}
              disabled={locked}
              onClick={() => onChange({ review: shot.review === "approved" ? "" : "approved" })}
            >
              通过
            </button>
            <button
              type="button"
              className={`mini-button${shot.review === "needs_fix" ? " danger-outline" : ""}`}
              disabled={locked}
              onClick={() => onChange({ review: shot.review === "needs_fix" ? "" : "needs_fix" })}
            >
              需修改
            </button>
          </div>
        </div>
      ) : null}

      <div className="drama-shot-meta">
        <label htmlFor={secondsId}>
          <span>时长</span>
          <input
            type="number"
            min="0.2"
            max="120"
            step="0.5"
            value={shot.seconds}
            disabled={locked}
            onChange={(event) => onChange({ seconds: Number(event.target.value) || 0.2 })}
            onBlur={() => {
              const seconds = dramaShotSeconds(shot);
              if (Number(shot.seconds) !== seconds) onChange({ seconds });
            }}
            id={secondsId} />
          <em>秒</em>
        </label>
        <label className="drama-check" htmlFor={chainId}>
          <input
            type="checkbox"
            checked={index > 0 && Boolean(shot.chain)}
            disabled={locked || index === 0}
            onChange={(event) => onChange({ chain: event.target.checked })}
            id={chainId} />
          <span>{index === 0 ? "首镜独立起拍" : "承接上一镜尾帧"}</span>
        </label>
        {shot.keyframe_url ? (
          <label className="drama-check" htmlFor={keyframeFirstId}>
            <input
              type="checkbox"
              checked={Boolean(shot.keyframe_first)}
              disabled={locked}
              onChange={(event) => onChange({ keyframe_first: event.target.checked })}
              id={keyframeFirstId} />
            <span>用本镜关键帧作首帧</span>
          </label>
        ) : null}
      </div>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">出场角色</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (shot.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`} htmlFor={`${chipIdBase}-${character.id}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={(event) => {
                      const current = shot.character_ids || [];
                      onChange({
                        character_ids: event.target.checked
                          ? [...current, character.id]
                          : current.filter((id) => id !== character.id),
                      });
                    }}
                    id={`${chipIdBase}-${character.id}`} />
                  {character.ref_url ? <img src={character.ref_url} alt="" /> : <span>◉</span>}
                  {character.name}
                </label>
              );
            }) : <small>先到「角色」页添加角色。</small>}
          </div>
        </div>
        <label>
          <span className="drama-mini-label">所在场景</span>
          <Select size="sm" value={shot.scene_id || ""} disabled={locked} onChange={(event) => onChange({ scene_id: event.target.value })}>
            <option value="">不指定场景</option>
            {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
          </Select>
        </label>
      </div>

      {selectedAssets.some((item) => item.ref_url) ? (
        <div className="drama-shot-refs">
          {selectedAssets.filter((item) => item.ref_url).map((item) => (
            <figure key={item.id}>
              <img src={item.ref_url} alt={item.name} />
              <figcaption>{item.name}</figcaption>
            </figure>
          ))}
        </div>
      ) : null}

      <details className="drama-shot-advanced">
        <summary>本镜高级设置</summary>
        <div>
          <input
            type="number"
            placeholder="seed"
            value={shot.seed ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ seed: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="1"
            max="200"
            placeholder="steps"
            value={shot.steps ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ steps: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="0"
            max="20"
            step="0.1"
            placeholder="cfg"
            value={shot.cfg ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ cfg: event.target.value === "" ? null : Number(event.target.value) })}
          />
        </div>
        <textarea
          rows="2"
          value={shot.negative_prompt || ""}
          disabled={locked}
          placeholder="本镜负向提示词（可选）"
          onChange={(event) => onChange({ negative_prompt: event.target.value })}
        />
        <small title={preview}>提交时会自动拼接统一风格、角色外观与场景设定。</small>
      </details>
      </div>
      ) : null}
    </article>
  );
}

export function ExtensionCard({
  extension, characters, scenes, busy, onUpdate, onUpload, onRender, onDelete, onContinue,
}) {
  const sourceInputId = useId();
  const chipIdBase = useId();
  const secondsId = useId();
  const replaceInputId = useId();
  return (
    <article className="drama-extension-card">
      <header>
        <div>
          <strong>{extension.source_name || "未选择前续视频"}</strong>
          <span className={`drama-status ${statusTone(extension.status)}`}>{statusText(extension.status)}</span>
        </div>
        <button type="button" className="icon-button danger-text" onClick={onDelete} title="删除续写段">✕</button>
      </header>

      <div className="drama-extension-media">
        {extension.output_url ? (
          <video src={extension.output_url} controls preload="metadata" />
        ) : extension.source_url ? (
          <video src={extension.source_url} controls preload="metadata" />
        ) : (
          <label className="drama-extension-drop" htmlFor={sourceInputId}>
            <strong>上传前续视频</strong>
            <span>MP4 / MOV / WEBM / MKV</span>
            <input
              type="file"
              accept="video/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={sourceInputId} />
          </label>
        )}
      </div>

      <textarea
        rows="4"
        value={extension.prompt || ""}
        placeholder="从上一段结尾继续：人物接下来做什么、镜头如何运动、环境与声音如何变化…"
        onChange={(event) => onUpdate({ prompt: event.target.value })}
      />

      <details className="drama-shot-advanced">
        <summary>续写提示词预览</summary>
        <pre className="drama-shot-prompt-preview">
          {composeExtensionPrompt({ style: "", characters, scenes }, extension)}
        </pre>
      </details>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">出场角色</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (extension.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`} htmlFor={`${chipIdBase}-${character.id}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const current = extension.character_ids || [];
                      onUpdate({
                        character_ids: event.target.checked
                          ? [...current, character.id]
                          : current.filter((id) => id !== character.id),
                      });
                    }}
                    id={`${chipIdBase}-${character.id}`} />
                  {character.ref_url ? <img src={character.ref_url} alt="" /> : <span>◉</span>}
                  {character.name}
                </label>
              );
            }) : <small>先到「角色」页添加角色。</small>}
          </div>
        </div>
        <label>
          <span className="drama-mini-label">所在场景</span>
          <Select
            size="sm"
            value={extension.scene_id || ""}
            onChange={(event) => onUpdate({ scene_id: event.target.value })}
          >
            <option value="">不指定场景</option>
            {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
          </Select>
        </label>
      </div>

      <div className="drama-extension-meta">
        <label htmlFor={secondsId}>
          <span>新增时长</span>
          <input
            type="number"
            min="2"
            max="120"
            step="0.5"
            value={extension.seconds}
            onChange={(event) => onUpdate({ seconds: Number(event.target.value) || 2 })}
            id={secondsId} />
          <em>秒</em>
        </label>
        <span>默认锚定前 39 帧，保持人物、空间和声音连续</span>
      </div>
      <div className="drama-extension-actions">
        {extension.source_path ? (
          <label className="mini-button" htmlFor={replaceInputId}>
            更换源视频
            <input
              type="file"
              accept="video/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={replaceInputId} />
          </label>
        ) : null}
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={busy || !extension.source_path || ["queued", "running", "generating"].includes(extension.status)}
          onClick={onRender}
        >
          {["queued", "running", "generating"].includes(extension.status) ? "续写中…" : "生成续写"}
        </button>
        {extension.output_path ? (
          <button type="button" className="mini-button" onClick={onContinue}>以本段继续</button>
        ) : null}
      </div>
    </article>
  );
}


/**
 * 本集时间线视图：把分镜按镜号排成一条时间轴，一屏看清每镜的时长、角色、
 * 场景、状态、关键帧、衔接关系和预计重跑，方便在提交前核对整集节奏。
 */

export function DramaTimeline({ project, characters = [], scenes = [], jobMap = {}, renderQueue = [], rerunImpact = null, onOpenJob = null, onUpdateShot = null, onJumpToShot = null }) {
  const characterNames = new Map((Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name]));
  const sceneNames = new Map((Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name]));
  const plan = planDramaRender({ ...project, characters, scenes });
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const secondsIdPrefix = useId();
  if (!shots.length) {
    return (
      <section>
        <header className="drama-section-head">
          <div>
            <span className="eyebrow">TIMELINE</span>
            <h2>本集时间线</h2>
            <p>还没有分镜。先在「分镜」里添加或用 AI 拆解剧本，时间线会自动排好。</p>
          </div>
        </header>
      </section>
    );
  }
  const totalSeconds = shots.reduce((sum, shot) => sum + dramaShotSeconds(shot), 0);
  let elapsed = 0;
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">TIMELINE</span>
          <h2>本集时间线</h2>
          <p>{shots.length} 镜 · 约 {totalSeconds.toFixed(1)} 秒。每格代表一镜的时长，悬停可看镜头详情。</p>
        </div>
        <div className="drama-section-actions">
          {rerunImpact && rerunImpact.pendingCount ? (
            <span className="drama-upscale-chip" title="按当前衔接与关键帧设置，预计需要重新生成的镜头数">
              预计重跑 {rerunImpact.pendingCount} 镜
            </span>
          ) : null}
        </div>
      </header>
      <div className="drama-timeline-ruler">
        <div className="drama-timeline-total">总时长 {totalSeconds.toFixed(1)} 秒</div>
        <div className="drama-timeline-bar" aria-hidden="true">
          {shots.map((shot, index) => {
            const width = totalSeconds ? (dramaShotSeconds(shot) / totalSeconds) * 100 : 0;
            const status = effectiveShotStatus(shot);
            return (
              <div
                key={shot.id || index}
                className={`drama-timeline-seg drama-status-${status.tone}`}
                style={{ width: `${width}%` }}
                title={`第 ${index + 1} 镜 · ${dramaShotSeconds(shot).toFixed(1)} 秒`}
              />
            );
          })}
        </div>
      </div>
      <ol className="drama-timeline-list">
        {shots.map((shot, index) => {
          const entry = plan.entries[index];
          const status = effectiveShotStatus(shot);
          const start = elapsed;
          const duration = dramaShotSeconds(shot);
          elapsed += duration;
          const jobId = jobMap[shot.id] || String(shot.job_id || "");
          const queued = renderQueue.includes(shot.id);
          const chained = entry?.chain ? "衔接上一镜" : entry?.chain === false ? "独立" : "自动";
          return (
            <li key={shot.id || index} className="drama-timeline-row">
              <div className="drama-timeline-index">
                <span className="drama-timeline-index-num">{String(index + 1).padStart(2, "0")}</span>
                <span className="drama-timeline-time">
                  {start.toFixed(1)}–{elapsed.toFixed(1)} 秒
                </span>
              </div>
              <div className="drama-timeline-bar-cell">
                <div
                  className={`drama-timeline-bar-fill drama-status-${status.tone}`}
                  style={{ width: `${totalSeconds ? (duration / totalSeconds) * 100 : 0}%` }}
                  title={`${duration.toFixed(1)} 秒`}
                />
              </div>
              <div className="drama-timeline-info">
                {(shot.output_url || shot.keyframe_url) ? (
                  <div className="drama-timeline-thumbs">
                    {shot.keyframe_url ? (
                      <button
                        type="button"
                        className="drama-timeline-thumb"
                        onClick={() => onJumpToShot?.(index)}
                        title="关键帧 · 跳转分镜台"
                      >
                        <img src={shot.keyframe_url} alt="" />
                      </button>
                    ) : null}
                    {shot.output_url ? (
                      <button
                        type="button"
                        className="drama-timeline-thumb drama-timeline-thumb-video"
                        onClick={() => onJumpToShot?.(index)}
                        title="成片 · 跳转分镜台"
                      >
                        <span>成片</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div className="drama-timeline-info-main">
                  <span className={`drama-status ${status.tone}`}>{status.text}</span>
                  {shot.review === "approved" ? <span className="drama-timeline-review approved">已通过</span> : null}
                  {shot.review === "needs_fix" ? <span className="drama-timeline-review needs-fix">需修改</span> : null}
                  <span className="drama-timeline-chain">{chained}</span>
                  {shot.keyframe_url || shot.keyframe_status ? (
                    <span className="drama-timeline-keyframe">关键帧就绪</span>
                  ) : null}
                  {entry && !entry.reusable ? (
                    <span className="drama-timeline-rerun">待重跑</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="drama-timeline-prompt"
                  onClick={() => onJumpToShot?.(index)}
                  title={`${shot.prompt || ""}\n点击跳转分镜台`}
                >
                  {shot.prompt || "（未填写提示词）"}
                </button>
                <div className="drama-timeline-meta">
                  <label className="drama-timeline-seconds" htmlFor={`${secondsIdPrefix}-${index}`}>
                    <span>时长</span>
                    <input
                      type="number"
                      min="0.2"
                      max="120"
                      step="0.5"
                      value={Number(shot.seconds) || 0}
                      disabled={!onUpdateShot}
                      onChange={(event) => onUpdateShot?.(shot.id, { seconds: Number(event.target.value) || 0.2 })}
                      id={`${secondsIdPrefix}-${index}`}
                    />
                    <span>秒</span>
                  </label>
                  {(shot.character_ids || []).map((characterId) => (
                    characterNames.get(characterId) ? (
                      <span key={characterId}>{characterNames.get(characterId)}</span>
                    ) : null
                  ))}
                  {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
                  {queued ? <span className="drama-timeline-queued">已入队</span> : null}
                  {jobId ? <span className="drama-timeline-job">{jobId}</span> : null}
                  {jobId && onOpenJob ? (
                    <button type="button" className="mini-button" onClick={() => onOpenJob(jobId)}>查看任务</button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
