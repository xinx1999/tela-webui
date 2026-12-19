import React from "react";
import { countPromptBeats, toast } from "./api.js";
import {
  buildStoryboardFromTemplate,
  splitStoryboardFromPrompt,
  storyboardFrameCount,
  storyboardSeconds,
  templateParameterPatch,
  templatePresetSummary,
  templatesForWorkflow,
} from "./storyboard.js";
import { PromptTemplatePicker } from "./PromptTemplatePicker.jsx";

function updateShot(shots, index, patch) {
  return shots.map((shot, current) => (
    current === index ? { ...shot, ...patch } : shot
  ));
}

export function StoryboardEditor({
  creative,
  set,
  targetSeconds,
  refmods = [],
  promptLanguage = "zh",
  onPromptLanguageChange,
}) {
  const enabled = Boolean(creative.storyboardEnabled);
  const shots = Array.isArray(creative.storyboard) ? creative.storyboard : [];
  const totalSeconds = storyboardSeconds(shots);
  const totalFrames = storyboardFrameCount(shots);
  const fallbackSeconds = Math.max(
    1,
    Number(targetSeconds) || Number(creative.frames) / 24 || 30
  );
  const [planSeconds, setPlanSeconds] = React.useState(fallbackSeconds);
  const availableTemplates = templatesForWorkflow("storyboard");

  React.useEffect(() => {
    if (!enabled) setPlanSeconds(fallbackSeconds);
  }, [enabled, fallbackSeconds]);

  const setShots = (next) => set({ storyboard: next });

  const toggle = (checked) => {
    let next = shots;
    if (checked && !next.length) {
      next = [{
        prompt: creative.prompt.trim() || "镜头一：建立环境、主体与主要动作。",
        seconds: Math.min(8, planSeconds),
        chain: false,
      }];
    }
    set({ storyboardEnabled: checked, storyboard: next });
  };

  const applyTemplate = (templateId) => {
    const parameterPatch = templateParameterPatch(templateId, { includeFrames: false });
    const built = buildStoryboardFromTemplate({
      templateId,
      totalSeconds: planSeconds,
      basePrompt: creative.prompt,
      language: promptLanguage,
    });
    set({
      ...parameterPatch,
      storyboardEnabled: true,
      prompt: built.prompt,
      storyboard: built.shots,
    });
    const presetSummary = templatePresetSummary(templateId, { includeFrames: false });
    const templateLabel = promptLanguage === "en"
      ? (built.template.labelEn || built.template.label)
      : built.template.label;
    toast(
      `已套用「${templateLabel}」并设置 ${presetSummary}，生成 ${built.shots.length} 个分镜。`,
      "success",
      6000
    );
  };

  const splitCurrentPrompt = () => {
    const sourceBeats = countPromptBeats(creative.prompt);
    const next = splitStoryboardFromPrompt(creative.prompt, planSeconds, promptLanguage);
    set({ storyboardEnabled: true, storyboard: next });
    if (next.length > sourceBeats) {
      toast(
        `已生成 ${next.length} 个分镜；原提示词只有 ${sourceBeats} 段，其余镜头已放入待补写占位，请逐镜检查。`,
        "warning",
        6800
      );
    } else if (sourceBeats > next.length) {
      toast(
        `已生成 ${next.length} 个分镜；原提示词超出的 ${sourceBeats - next.length} 段没有写入，请确认是否需要增加镜头。`,
        "warning",
        6800
      );
    } else {
      toast(`已按时长生成 ${next.length} 个分镜，可继续逐镜修改。`, "success", 4200);
    }
  };

  const addShot = () => {
    const previous = shots[shots.length - 1] || {};
    setShots([
      ...shots,
      {
        prompt: "",
        seconds: Number(previous.seconds) || 5,
        chain: true,
      },
    ]);
  };

  const moveShot = (index, direction) => {
    const destination = index + direction;
    if (destination < 0 || destination >= shots.length) return;
    const next = [...shots];
    [next[index], next[destination]] = [next[destination], next[index]];
    setShots(next);
  };

  return (
    <div className="section-card storyboard-card">
      <div className="section-title-row storyboard-head">
        <div>
          <h2>分段故事板</h2>
          <span className="section-meta">每镜独立提示词与时长，适合 22 秒以上长视频</span>
        </div>
        <label className="switch-row inline storyboard-switch">
          <span><strong>{enabled ? "已启用" : "未启用"}</strong></span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => toggle(event.target.checked)}
          />
          <span className="switch-track" />
        </label>
      </div>

      {!enabled ? (
        <div className="storyboard-off">
          <span>开启后，Tela 会通过 <code>--shots</code> 按镜头逐段连续渲染，不再使用 <code>||</code> 自动分窗。</span>
          <button type="button" className="mini-button accent-outline" onClick={() => toggle(true)}>启用故事板</button>
        </div>
      ) : (
        <>
          <div className="storyboard-toolbar">
            <div className="storyboard-summary">
              <strong>{shots.length} 镜</strong>
              <span>{totalSeconds.toFixed(2)} 秒 · {totalFrames} 帧</span>
            </div>
            <div className="storyboard-toolbar-actions">
              <label className="storyboard-target">
                <span>目标总时长</span>
                <input
                  type="number"
                  min="1"
                  max="208"
                  step="1"
                  value={Number(planSeconds.toFixed(2))}
                  onChange={(event) => setPlanSeconds(Math.max(1, Number(event.target.value) || 1))}
                />
                <em>秒</em>
              </label>
              <button type="button" className="mini-button" onClick={splitCurrentPrompt}>按时长生成分镜</button>
              <button type="button" className="mini-button accent-outline" onClick={addShot}>＋ 添加镜头</button>
            </div>
          </div>

          {availableTemplates.length > 0 && (
            <PromptTemplatePicker
              compact
              templates={availableTemplates}
              onApply={(template) => applyTemplate(template.id)}
              language={promptLanguage}
              onLanguageChange={onPromptLanguageChange}
              title="故事板模板"
              titleEn="Storyboard templates"
              hint="套用模板会按模板节奏生成固定镜头数，并把目标总时长平均分配；同时设置推荐画面比例、自动音频与 CFG 1.0。统一风格会写入每个镜头。"
              hintEn="Applying a template generates a fixed shot count, splits the target duration evenly, and sets the recommended aspect, auto audio and CFG 1.0. The global style is written into every shot."
            />
          )}

          {shots.length === 0 ? (
            <div className="storyboard-empty">
              <span>还没有分镜。添加镜头，或先用模板生成一组可编辑的分镜。</span>
              <button type="button" className="mini-button" onClick={addShot}>添加第一镜</button>
            </div>
          ) : (
            <div className="shot-list">
              {shots.map((shot, index) => (
                <div className="shot-card" key={index}>
                  <div className="shot-card-head">
                    <div className="shot-index">镜头 {index + 1}</div>
                    <div className="shot-tools">
                      <button type="button" className="icon-button" disabled={index === 0}
                        onClick={() => moveShot(index, -1)} title="上移">↑</button>
                      <button type="button" className="icon-button" disabled={index === shots.length - 1}
                        onClick={() => moveShot(index, 1)} title="下移">↓</button>
                      <button type="button" className="icon-button danger-text" title="删除镜头"
                        onClick={() => setShots(shots.filter((_, current) => current !== index))}>✕</button>
                    </div>
                  </div>
                  <textarea
                    rows="3"
                    value={shot.prompt || ""}
                    placeholder={`镜头 ${index + 1}：描述主体、动作、镜头运动、环境与声音…`}
                    onChange={(event) => setShots(updateShot(shots, index, { prompt: event.target.value }))}
                  />
                  <div className="shot-meta-row">
                    <label>
                      <span>时长</span>
                      <input
                        type="number"
                        min="1"
                        max="120"
                        step="0.5"
                        value={shot.seconds ?? 5}
                        onChange={(event) => setShots(updateShot(shots, index, {
                          seconds: Number(event.target.value) || 1,
                          frames: undefined,
                        }))}
                      />
                      <em>秒</em>
                    </label>
                    <label className="shot-chain">
                      <input
                        type="checkbox"
                        checked={Boolean(shot.chain)}
                        disabled={index === 0}
                        onChange={(event) => setShots(updateShot(shots, index, { chain: event.target.checked }))}
                      />
                      <span>{index === 0 ? "首镜" : "承接上一镜"}</span>
                    </label>
                    <details className="shot-advanced">
                      <summary>本镜高级</summary>
                      <div>
                        <input
                          type="number"
                          placeholder="seed"
                          value={shot.seed ?? ""}
                          onChange={(event) => setShots(updateShot(shots, index, {
                            seed: event.target.value === "" ? undefined : event.target.value,
                          }))}
                        />
                        <input
                          type="number"
                          min="1"
                          max="200"
                          placeholder="steps"
                          value={shot.steps ?? ""}
                          onChange={(event) => setShots(updateShot(shots, index, {
                            steps: event.target.value === "" ? undefined : event.target.value,
                          }))}
                        />
                        <input
                          type="number"
                          min="0"
                          max="20"
                          step="0.1"
                          placeholder="cfg"
                          value={shot.cfg ?? ""}
                          onChange={(event) => setShots(updateShot(shots, index, {
                            cfg: event.target.value === "" ? undefined : event.target.value,
                          }))}
                        />
                        <input
                          className="shot-refmod"
                          list="storyboard-refmod-options"
                          placeholder="refmod:0.8"
                          title="可选：本镜使用的人物 RefMod，格式 name[:strength[:copies]]"
                          value={shot.refmod ?? ""}
                          onChange={(event) => setShots(updateShot(shots, index, {
                            refmod: event.target.value || undefined,
                          }))}
                        />
                        {String(shot.refmod || "").trim() ? (
                          <button
                            type="button"
                            className="mini-button shot-refmod-clear"
                            onClick={() => setShots(updateShot(shots, index, { refmod: undefined }))}
                          >
                            清空本镜 RefMod
                          </button>
                        ) : null}
                      </div>
                      <textarea
                        rows="2"
                        className="shot-negative"
                        placeholder="本镜负向提示词（可选）"
                        value={shot.negativePrompt || ""}
                        onChange={(event) => setShots(updateShot(shots, index, {
                          negativePrompt: event.target.value,
                        }))}
                      />
                    </details>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <datalist id="storyboard-refmod-options">
        {refmods.filter((item) => item.valid).map((item) => (
          <option key={item.name} value={`${item.name}:0.85:1`}>
            {item.label || item.name}
          </option>
        ))}
        <option value="none">不使用 RefMod</option>
      </datalist>
    </div>
  );
}
