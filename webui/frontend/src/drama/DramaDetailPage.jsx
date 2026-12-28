import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { Pagination } from "../ui/Pagination.jsx";
import { Select } from "../ui/Select.jsx";
import { ASPECTS, SAMPLERS, VIDEO_MEGAPIXELS, basename } from "../shared/api.js";
import { DRAMA_TABS, alignDramaModelForCheckpoint, createCharacter, createExtension, createScene, dramaChainedUpscale, dramaJobLabel, dramaRerunImpact, dramaStoryboardBusy, dramaUpscaleLabel, isDramaVideoModel, quantForCheckpoint } from "./dramaHelpers.js";
import { AssetCard, DramaHeadMoreMenu, DramaTimeline, ExtensionCard, FilterChips, PreflightPanel, ScriptPanel, ShotCard, assetProgressKey, effectiveRenderStatus, effectiveShotStatus, episodeNumber, parseDramaTitle, rememberSettingsOpen } from "./dramaParts.jsx";

export function DramaDetailPage({ activeSeries, activeTab, addShot, aiEpisodeExpanding, aiEpisodePreview, aiExpandEpisode, aiSplitPreview, aiSplitScript, aiSplitting, applyAiSplit, applyBatchShotCharacters, applyBatchShotChain, applyBatchShotKeyframeFirst, applyBatchShotReview, applyBatchShotScene, applyBatchShotSeconds, applyVideoPreset, assetProgress, backToEpisodes, batchShotCharacterIds, setBatchShotCharacterIds, batchShotCharacterMode, setBatchShotCharacterMode, batchShotChain, setBatchShotChain, batchShotKeyframeFirst, setBatchShotKeyframeFirst, batchShotSceneId, setBatchShotSceneId, batchShotSeconds, busy, canExpandEpisode, cancelAiEpisode, cancelAiSplit, changePrecision, characterPager, clearRenderOutput, clearShotOutput, continueExtension, createMissingAiAssets, deleteAsset, deleteProject, deleteShot, dirty, extensionPager, generateAssetImage, jumpToShot, jumpToShotIndex, keyframing, modelLabel, models, moveShot, onOpenJob, optimizeShotPrompt, openNewEpisodeDialog, preflight, previewKeyframes, project, projectRef, projects, readiness, redrawAllShots, rerunNeedsFixShots, refmods, renderCheck, renderShot, replaceWithAiSplit, requestApplyAiEpisode, requestBatchDeleteShots, runBusy, runPreflight, saveError, saveProjectNow, saving, scenePager, selectedShotIds, seriesSyncError, setActiveTab, setAssetLibraryTarget, setAssetPreview, setBatchShotSeconds, setCurrentProject, setSelectedShotIds, setSettingsOpen, setShotFilter, setShotJumpValue, setShotSelectMode, settingsOpen, shotEntries, shotFilter, shotJumpValue, shotFilterCounts, shotPager, shotSelectMode, shotStats, splitCount, splitScript, submitExtension, onUpdateAiPreviewShot, submitStoryboard, switchProject, toggleSelectCurrentPage, toggleSelectShot, totalFrames, updateAsset, updateExtension, updateScript, updateShot, updateSplitCount, updateStateCarry, uploadAssetImage, uploadExtensionSource }) {
  const { t } = useI18n();
  const chainedUpscale = dramaChainedUpscale(project);
  const upscaleLabel = dramaUpscaleLabel(project);
  const renderStatus = effectiveRenderStatus(project);
  const jobMap = project.render_job_ids || {};
  const renderQueue = Array.isArray(project.render_queue) ? project.render_queue : [];
  const queueActive = Boolean(
    renderQueue.length
    || ["queued", "running", "assembling", "submitting"].includes(project.render_status || "")
  );
  const storyboardBusy = dramaStoryboardBusy(project);
  const rerunImpact = project ? dramaRerunImpact(project) : null;
  const shotRenderSubmitting = Object.keys(busy).some((key) => key.startsWith("shot-render-"));
  const storyboardLocked = storyboardBusy
    || Boolean(busy["storyboard-render"] || busy["storyboard-redraw"] || keyframing || shotRenderSubmitting);
  const queueRows = (project.shots || [])
    .map((shot, index) => ({ shot, index }))
    .filter(({ shot }) => jobMap[shot.id] || renderQueue.includes(shot.id))
    .map(({ shot, index }) => ({
      key: shot.id,
      index: index + 1,
      jobId: jobMap[shot.id] || String(shot.job_id || ""),
      ...effectiveShotStatus(shot),
      chained: shot.chain !== false && index > 0,
    }));
  const queueLabel = dramaJobLabel(project).label;
  const videoCheckpoints = (models?.checkpoints || []).filter(isDramaVideoModel);
  const upscaleModels = models?.upscalers || [];
  const upscalerText = String(chainedUpscale.upscaler || "").toLowerCase();
  const upscalerFamily = upscalerText.includes("seedvr2")
    ? "seedvr2"
    : upscalerText.includes("relayvsr")
      ? "relayvsr"
      : "";
  const setChainedUpscale = (patch) => setCurrentProject({
    ...project,
    chained_upscale: { ...chainedUpscale, ...patch },
  });
  return (
    <>
      <section className="drama-head">
        <div className="drama-head-title">
          <span className="eyebrow">{activeSeries ? activeSeries : "DRAMA STUDIO"}</span>
          <div className="drama-title-row">
            <input
              className="drama-title-input"
              value={parseDramaTitle(project.title).episode || project.title}
              aria-label={t("分集名称")}
              onChange={(event) => {
                const series = parseDramaTitle(project.title).series;
                setCurrentProject({
                  ...project,
                  title: series ? `${series}·${event.target.value}` : event.target.value,
                });
              }}
            />
            <button
              type="button"
              className={`drama-save-chip${dirty ? " dirty" : ""}${saveError || seriesSyncError ? " error" : ""}`}
              onClick={saveProjectNow}
              disabled={saving}
              title={
                saveError
                  ? `自动保存失败：${saveError}\n点击手动保存重试`
                  : seriesSyncError
                    ? `本集已保存，但系列资产同步失败：${seriesSyncError}\n点击重试同步`
                    : dirty
                      ? "点击保存项目"
                      : "所有修改已保存"
              }
            >
              <span className="dot" aria-hidden="true" />
              {saving
                ? "保存中…"
                : saveError
                  ? "自动保存失败 · 点击重试"
                  : seriesSyncError
                    ? "已保存 · 系列未同步 · 点击重试"
                    : dirty
                      ? "未保存 · 点击保存"
                      : "已保存"}
            </button>
          </div>
          <div className="drama-head-meta">
            <span>{project.characters.length} 个角色</span>
            <span>{project.scenes.length} 个场景</span>
            <span>{project.shots.length} 个分镜</span>
            <span>
              参考就绪 {readiness.charactersReady}/{readiness.characters} 角色 · {readiness.scenesReady}/{readiness.scenes} 场景
            </span>
          </div>
        </div>
        <div className="drama-head-actions">
          <button type="button" className="mini-button" onClick={backToEpisodes}>← 返回分集</button>
          <Select className="drama-head-select" value={project.id} onChange={(event) => switchProject(event.target.value)} aria-label={t("切换分集")}>
            {projects
              .filter((item) => parseDramaTitle(item.title).series === parseDramaTitle(project.title).series)
              .sort((a, b) => (
                episodeNumber(parseDramaTitle(a.title).episode)
                - episodeNumber(parseDramaTitle(b.title).episode)
              ))
              .map((item) => <option key={item.id} value={item.id}>{parseDramaTitle(item.title).episode || item.title}</option>)}
          </Select>
          <button type="button" className="mini-button" onClick={() => openNewEpisodeDialog(parseDramaTitle(project.title).series)}>＋ 新建一集</button>
          <DramaHeadMoreMenu
            saving={saving}
            dirty={dirty}
            onSave={saveProjectNow}
            onDelete={() => runBusy("delete-project", deleteProject)}
          />
        </div>
      </section>

      <PreflightPanel preflight={preflight} renderCheck={renderCheck} rerunImpact={rerunImpact} onRefresh={() => runPreflight(projectRef.current)} />

      <section className="drama-overview">
        <details
          className="drama-settings"
          open={settingsOpen}
          onToggle={(event) => {
            const nextOpen = event.currentTarget.open;
            setSettingsOpen(nextOpen);
            rememberSettingsOpen(nextOpen);
          }}
        >
          <summary>
            <span>项目设定</span>
            <em>{project.aspect} · {project.megapixels} MP · {modelLabel} · {settingsOpen ? "点击收起" : "点击展开"}</em>
          </summary>
          <fieldset className="drama-settings-body drama-settings-lock" disabled={storyboardLocked}>
            <label className="drama-wide-field" htmlFor="drama-field-1">
              <span>统一影像风格</span>
              <textarea
                rows="3"
                value={project.style || ""}
                placeholder="会写入每个分镜与续写提示词，例如：实拍电影短剧、冷色雨夜、暖色实用光、克制的镜头运动…"
                onChange={(event) => setCurrentProject({ ...project, style: event.target.value })}
               id="drama-field-1" />
            </label>
            <div className="drama-config-grid">
              <label><span>画幅</span>
                <Select size="sm" value={project.aspect} onChange={(event) => setCurrentProject({ ...project, aspect: event.target.value })}>
                  {ASPECTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </label>
              <label><span>像素</span>
                <Select size="sm" value={project.megapixels} onChange={(event) => setCurrentProject({ ...project, megapixels: event.target.value })}>
                  {VIDEO_MEGAPIXELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </label>
              <label><span>精度</span>
                <Select size="sm" value={project.precision} onChange={(event) => changePrecision(event.target.value)}>
                  <option value="int4">INT4 · 低显存</option>
                  <option value="int8">INT8 · 高画质</option>
                </Select>
              </label>
              <label><span>声音</span>
                <Select size="sm" value={project.audio} onChange={(event) => setCurrentProject({ ...project, audio: event.target.value })}>
                  <option value="generate">自动生成</option>
                  <option value="forced">强制生成对白/声音</option>
                  <option value="none">静音</option>
                </Select>
              </label>
            </div>
            <div className="drama-preset-row">
              <span>快速预设</span>
              <div className="drama-preset-segment" role="group" aria-label={t("快速预设")}>
                {[4, 6, 8].map((steps) => (
                  <button
                    type="button"
                    key={steps}
                    className={`mini-button${String(project.model?.steps) === String(steps) ? " accent-outline" : ""}`}
                    onClick={() => applyVideoPreset(steps)}
                  >
                    {steps} 步 · {steps === 6 ? "LCM" : steps === 8 ? "画质" : "极速"}
                  </button>
                ))}
              </div>
              <small>会同步匹配主模型、文本编码器、采样器和 LoRA。</small>
            </div>
            <div className="drama-config-grid model-grid">
              <label className="drama-model-field"><span>视频主模型</span>
                <Select
                  value={project.model?.checkpoint || ""}
                  onChange={(event) => {
                    const checkpoint = event.target.value;
                    const prequant = /int4|w4a4|nvfp4/i.test(basename(checkpoint));
                    setCurrentProject({
                      ...project,
                      precision: prequant ? "int4" : "int8",
                      model: alignDramaModelForCheckpoint(project.model, checkpoint),
                    });
                  }}
                >
                  <option value="">请选择主模型</option>
                  {videoCheckpoints.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                </Select>
              </label>
              <label className="drama-model-field"><span>文本编码器</span>
                <Select
                  value={project.model?.text_encoder || ""}
                  onChange={(event) => {
                    const textEncoder = event.target.value;
                    setCurrentProject({
                      ...project,
                      model: {
                        ...project.model,
                        text_encoder: textEncoder,
                        quant: quantForCheckpoint(project.model?.checkpoint || "", textEncoder),
                      },
                    });
                  }}
                >
                  <option value="">自动 / 不使用</option>
                  {models.text_encoders.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                </Select>
              </label>
              <label className="drama-sampler-field"><span>采样器</span>
                <Select
                  size="sm"
                  value={project.model?.sampler || "lcm"}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, sampler: event.target.value },
                  })}
                >
                  {SAMPLERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </label>
              <label htmlFor="drama-field-2"><span>采样步数</span>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={project.model?.steps || "6"}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, steps: event.target.value },
                  })}
                 id="drama-field-2" />
              </label>
              <label htmlFor="drama-field-3"><span>CFG</span>
                <input
                  type="number"
                  min="0"
                  max="20"
                  step="0.1"
                  value={project.model?.cfg || "1"}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, cfg: event.target.value },
                  })}
                 id="drama-field-3" />
              </label>
            </div>
            <div className="drama-model-hint">
              <span title={project.model?.checkpoint || undefined}>
                {project.model?.checkpoint ? basename(project.model.checkpoint) : "尚未选择主模型"}
              </span>
              <small>图片生成会独立选择 H3-Image 模型，不受这里影响。</small>
            </div>
            <div className="drama-upscale-card">
              <label className="switch-row inline drama-upscale-toggle" htmlFor="drama-field-4">
                <span>
                  <strong>两阶段超分（生成后自动超分）</strong>
                  <small>阶段 1 正常生成；完成后自动对成片或分镜做 AI 超分并输出最终结果。生成短剧成片和单镜试拍都会生效；阶段 2 失败时会保留第一阶段成片。</small>
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(chainedUpscale.enabled)}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    setChainedUpscale({
                      enabled,
                      ...(enabled && !String(chainedUpscale.upscaler || "").trim()
                        ? { upscaler: "relayvsr" }
                        : {}),
                    });
                  }}
                 id="drama-field-4" />
                <span className="switch-track" aria-hidden="true" />
              </label>
              {chainedUpscale.enabled ? (
                <>
                  <div className="drama-upscale-grid">
                    <label className="drama-upscale-model"><span>超分模型</span>
                      <Select
                        value={chainedUpscale.upscaler || ""}
                        onChange={(event) => setChainedUpscale({ upscaler: event.target.value })}
                      >
                        <option value="">请选择超分模型</option>
                        <option value="relayvsr">relayvsr · RelayVSR（快速、低显存）</option>
                        <option value="seedvr2">seedvr2 · SeedVR2 3B</option>
                        <option value="seedvr2-7b">seedvr2-7b · SeedVR2 7B</option>
                        {upscaleModels.map((item) => (
                          <option key={item.path} value={item.path} title={item.path}>{item.name}</option>
                        ))}
                      </Select>
                    </label>
                    <label><span>超分倍数</span>
                      <Select
                        value={String(chainedUpscale.scale || "2")}
                        onChange={(event) => setChainedUpscale({ scale: event.target.value })}
                      >
                        <option value="1">x1</option>
                        <option value="2">x2</option>
                        <option value="4">x4</option>
                      </Select>
                    </label>
                    <label><span>超分量化</span>
                      <Select
                        value={chainedUpscale.upscaler_quant || "auto"}
                        onChange={(event) => setChainedUpscale({ upscaler_quant: event.target.value })}
                      >
                        <option value="auto">auto</option>
                        <option value="int8">int8</option>
                        <option value="bf16">bf16</option>
                      </Select>
                    </label>
                    <label htmlFor="drama-field-5"><span>超分种子</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={chainedUpscale.upscaler_seed ?? ""}
                        placeholder="留空自动"
                        onChange={(event) => setChainedUpscale({ upscaler_seed: event.target.value })}
                       id="drama-field-5" />
                    </label>
                  </div>
                  <details className="drama-upscale-advanced">
                    <summary>高级超分参数{upscalerFamily === "relayvsr" ? " · RelayVSR" : upscalerFamily === "seedvr2" ? " · SeedVR2" : ""}</summary>
                    {(upscalerFamily === "relayvsr" || upscalerFamily === "seedvr2") ? (
                      <div className="drama-config-grid">
                        {upscalerFamily === "relayvsr" ? (
                          <>
                            <label htmlFor="drama-field-6"><span>细节强度 detail</span>
                              <input
                                type="number"
                                min="0"
                                max="1"
                                step="0.05"
                                value={chainedUpscale.upscaler_detail ?? "1"}
                                onChange={(event) => setChainedUpscale({ upscaler_detail: event.target.value })}
                               id="drama-field-6" />
                            </label>
                            <label htmlFor="drama-field-7"><span>关键帧间隔 interval</span>
                              <input
                                type="number"
                                min="1"
                                max="1000"
                                step="1"
                                value={chainedUpscale.upscaler_interval ?? "15"}
                                onChange={(event) => setChainedUpscale({ upscaler_interval: event.target.value })}
                               id="drama-field-7" />
                            </label>
                          </>
                        ) : null}
                        {upscalerFamily === "seedvr2" ? (
                          <>
                            <label><span>校色 color-fix</span>
                              <Select
                                value={chainedUpscale.upscaler_color_fix || "lab"}
                                onChange={(event) => setChainedUpscale({ upscaler_color_fix: event.target.value })}
                              >
                                <option value="lab">lab</option>
                                <option value="wavelet">wavelet</option>
                                <option value="adain">adain</option>
                                <option value="off">off</option>
                              </Select>
                            </label>
                            <label htmlFor="drama-field-8"><span>空间分块 tile</span>
                              <input
                                type="number"
                                min="0"
                                value={chainedUpscale.upscaler_tile ?? "0"}
                                onChange={(event) => setChainedUpscale({ upscaler_tile: event.target.value })}
                               id="drama-field-8" />
                            </label>
                            <label htmlFor="drama-field-9"><span>分块重叠 tile-overlap</span>
                              <input
                                type="number"
                                min="0"
                                value={chainedUpscale.upscaler_tile_overlap ?? "64"}
                                onChange={(event) => setChainedUpscale({ upscaler_tile_overlap: event.target.value })}
                               id="drama-field-9" />
                            </label>
                          </>
                        ) : null}
                      </div>
                    ) : (
                      <small className="drama-upscale-note">自定义超分模型的参数由模型本身决定。</small>
                    )}
                    {upscalerFamily === "relayvsr" ? (
                      <div className="drama-upscale-chunk">
                        <label className="drama-upscale-check" htmlFor="drama-field-10">
                          <input
                            type="checkbox"
                            checked={chainedUpscale.chunk_enabled !== false}
                            onChange={(event) => setChainedUpscale({ chunk_enabled: event.target.checked })}
                           id="drama-field-10" />
                          <span>长视频自动分块（超过阈值时逐段超分、无损拼接并保留原音轨）</span>
                        </label>
                        <div className="drama-config-grid">
                          <label htmlFor="drama-field-11"><span>分块时长（秒）</span>
                            <input
                              type="number"
                              min="5"
                              max="600"
                              value={chainedUpscale.chunk_seconds ?? "30"}
                              disabled={chainedUpscale.chunk_enabled === false}
                              onChange={(event) => setChainedUpscale({ chunk_seconds: event.target.value })}
                             id="drama-field-11" />
                          </label>
                          <label htmlFor="drama-field-12"><span>分块阈值（秒）</span>
                            <input
                              type="number"
                              min="10"
                              max="3600"
                              value={chainedUpscale.chunk_threshold ?? "45"}
                              disabled={chainedUpscale.chunk_enabled === false}
                              onChange={(event) => setChainedUpscale({ chunk_threshold: event.target.value })}
                             id="drama-field-12" />
                          </label>
                        </div>
                      </div>
                    ) : null}
                  </details>
                </>
              ) : null}
            </div>
            <div className="drama-qc-card">
              <label className="drama-upscale-check" htmlFor="drama-qc-gate">
                <input
                  type="checkbox"
                  id="drama-qc-gate"
                  checked={project.qc_gate !== false}
                  onChange={(event) => setCurrentProject({ ...project, qc_gate: event.target.checked })}
                />
                <span><strong>关键帧核验关卡</strong>：高风险镜（多人同框/手部特写/大幅运动/换装）须先试拍关键帧并点「通过」，才允许生成整集。</span>
              </label>
              <label className="drama-upscale-check" htmlFor="drama-qc-strict">
                <input
                  type="checkbox"
                  id="drama-qc-strict"
                  checked={Boolean(project.require_keyframe_all)}
                  disabled={project.qc_gate === false}
                  onChange={(event) => setCurrentProject({ ...project, require_keyframe_all: event.target.checked })}
                />
                <span>严格模式：所有镜头都必须通过关键帧核验（适合一致性要求高的连载）。</span>
              </label>
            </div>
          </fieldset>
        </details>
      </section>

      <nav className="drama-tabs" aria-label={t("短剧创作步骤")}>
        {DRAMA_TABS.map(([id, label]) => (
          <button
            type="button"
            key={id}
            className={activeTab === id ? "active" : ""}
            onClick={() => setActiveTab(id)}
          >
            {label}
            <span>{id === "script" ? (project.script ? project.script.length : 0) : id === "characters" ? project.characters.length : id === "scenes" ? project.scenes.length : id === "shots" ? project.shots.length : id === "timeline" ? project.shots.length : project.extensions.length}</span>
          </button>
        ))}
      </nav>

      <main className="drama-workspace">
        {activeTab === "script" ? (
          <ScriptPanel
            script={project.script || ""}
            onChangeScript={updateScript}
            onSplit={(count) => splitScript(count)}
            onAiSplit={aiSplitScript}
            aiSplitting={aiSplitting}
            onAiExpandEpisode={aiExpandEpisode}
            aiEpisodeExpanding={aiEpisodeExpanding}
            canExpandEpisode={canExpandEpisode}
            splitCount={splitCount}
            onChangeSplitCount={updateSplitCount}
            onRenderAll={submitStoryboard}
            busy={Boolean(busy["storyboard-render"])}
            locked={storyboardLocked}
            canRender={project.shots.length > 0}
            onPreviewKeyframes={previewKeyframes}
            keyframing={keyframing}
            stateCarry={project.state_carry || ""}
            onChangeStateCarry={updateStateCarry}
            aiPreview={aiSplitPreview}
            onApplyAiSplit={() => applyAiSplit?.("append")}
            onReplaceAiSplit={(project.shots || []).length ? replaceWithAiSplit : undefined}
            onCancelAiSplit={cancelAiSplit}
            aiEpisodePreview={aiEpisodePreview}
            onApplyAiEpisode={requestApplyAiEpisode}
            onCancelAiEpisode={cancelAiEpisode}
            characters={project.characters || []}
            scenes={project.scenes || []}
            onCreateMissingAssets={createMissingAiAssets}
            onUpdateAiPreviewShot={onUpdateAiPreviewShot}
          />
        ) : null}

        {activeTab === "characters" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">CAST</span>
                <h2>角色库</h2>
                <p>每个角色只维护一次外观与 RefMod，分镜里勾选即可复用，并自动作为该镜的人物参考。</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  const next = createCharacter(`角色 ${project.characters.length + 1}`);
                  setCurrentProject({ ...project, characters: [...project.characters, next] });
                  characterPager.setPage(Math.max(1, Math.ceil((project.characters.length + 1) / characterPager.pageSize)));
                }}
              >
                ＋ 添加角色
              </button>
            </header>
            {project.characters.length ? (
              <>
                <div className="drama-asset-grid">
                  {characterPager.pageItems.map((character) => (
                    <AssetCard
                      key={character.id}
                      kind="character"
                      asset={character}
                      refmods={refmods}
                      busy={Boolean(busy[`asset-upload-${character.id}`] || busy[`asset-generate-${character.id}`])}
                      progress={assetProgress[assetProgressKey(project.id, character.id)]}
                      onChange={(patch) => updateAsset("character", character.id, patch)}
                      onDelete={() => deleteAsset("character", character.id)}
                      onUpload={(file) => uploadAssetImage("character", character.id, file)}
                      onGenerate={() => generateAssetImage("character", character.id)}
                      onPreview={setAssetPreview}
                      onSelectLibrary={() => setAssetLibraryTarget({ kind: "character", id: character.id })}
                    />
                  ))}
                </div>
                {characterPager.total > characterPager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={characterPager.page}
                    pageSize={characterPager.pageSize}
                    total={characterPager.total}
                    unit="个角色"
                    onPageChange={characterPager.setPage}
                    onPageSizeChange={characterPager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>还没有角色</strong>
                <span>先添加主角和配角，后续每个分镜都能沿用同一套人物参考。</span>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "scenes" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">LOCATIONS</span>
                <h2>场景库</h2>
                <p>一个项目可反复使用同一场景图，保持空间布局、时间、天气和光线方向一致。</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  const next = createScene(`场景 ${project.scenes.length + 1}`);
                  setCurrentProject({ ...project, scenes: [...project.scenes, next] });
                  scenePager.setPage(Math.max(1, Math.ceil((project.scenes.length + 1) / scenePager.pageSize)));
                }}
              >
                ＋ 添加场景
              </button>
            </header>
            {project.scenes.length ? (
              <>
                <div className="drama-asset-grid">
                  {scenePager.pageItems.map((scene) => (
                    <AssetCard
                      key={scene.id}
                      kind="scene"
                      asset={scene}
                      refmods={refmods}
                      busy={Boolean(busy[`asset-upload-${scene.id}`] || busy[`asset-generate-${scene.id}`])}
                      progress={assetProgress[assetProgressKey(project.id, scene.id)]}
                      onChange={(patch) => updateAsset("scene", scene.id, patch)}
                      onDelete={() => deleteAsset("scene", scene.id)}
                      onUpload={(file) => uploadAssetImage("scene", scene.id, file)}
                      onGenerate={() => generateAssetImage("scene", scene.id)}
                      onPreview={setAssetPreview}
                      onSelectLibrary={() => setAssetLibraryTarget({ kind: "scene", id: scene.id })}
                    />
                  ))}
                </div>
                {scenePager.total > scenePager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={scenePager.page}
                    pageSize={scenePager.pageSize}
                    total={scenePager.total}
                    unit="个场景"
                    onPageChange={scenePager.setPage}
                    onPageSizeChange={scenePager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>还没有场景</strong>
                <span>先建立主场景和常用空间，续写与新镜头都能继续沿用相同视觉。</span>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "shots" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">STORYBOARD</span>
                <h2>分镜台</h2>
                <p>{project.shots.length} 镜 · 约 {(totalFrames / 24).toFixed(1)} 秒 · {totalFrames} 帧。勾选角色和场景后，每镜会自动带上对应参考图。</p>
              </div>
              <div className="drama-section-actions">
                {upscaleLabel ? (
                  <span className="drama-upscale-chip" title="启用两阶段超分：生成短剧成片与单镜试拍完成后会自动超分">
                    生成后自动超分 · {upscaleLabel}
                  </span>
                ) : null}
                <button type="button" className="mini-button" onClick={addShot} disabled={storyboardLocked}>＋ 添加镜头</button>
                {redrawAllShots && project.shots.length ? (
                  <button
                    type="button"
                    className="mini-button"
                    title="清空所有镜头成片并全部重新生成（自动复用改为强制重抽）"
                    disabled={storyboardLocked || Boolean(busy["storyboard-redraw"] || busy["storyboard-render"])}
                    onClick={redrawAllShots}
                  >
                    {busy["storyboard-redraw"] ? "清理中…" : "全部重绘"}
                  </button>
                ) : null}
                {(rerunNeedsFixShots
                  && (project.shots || []).some((shot) => shot.review === "needs_fix" && shot.output_url)) ? (
                  <button
                    type="button"
                    className="mini-button"
                    title="清空所有标记为「需修改」且已生成的镜头，重新生成这些镜头，其余镜头自动复用"
                    disabled={storyboardLocked || Boolean(busy["storyboard-render"])}
                    onClick={rerunNeedsFixShots}
                  >
                    {busy["storyboard-render"] ? "重跑中…" : "重跑需修改镜头"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button model-path-button"
                  disabled={storyboardLocked || !project.shots.length || Boolean(busy["storyboard-render"])}
                  onClick={submitStoryboard}
                >
                  {busy["storyboard-render"]
                    ? "提交中…"
                    : storyboardBusy ? "生成中…" : "生成短剧成片"}
                </button>
              </div>
            </header>

            {project.shots.length ? (
              <div className="drama-shot-overview">
                <div
                  className="drama-shot-progress"
                  role="img"
                  aria-label={`成片进度 ${shotStats.done}/${shotStats.total}`}
                >
                  <span
                    style={{
                      width: `${shotStats.total ? Math.round((shotStats.done / shotStats.total) * 100) : 0}%`,
                    }}
                  />
                </div>
                <div className="drama-shot-progress-meta">
                  <span className="ok">已成片 {shotStats.done}/{shotStats.total}</span>
                  {shotStats.busy ? <span className="busy">生成中 {shotStats.busy}</span> : null}
                  {shotStats.failed ? <span className="error">失败 {shotStats.failed}</span> : null}
                  <span>草稿 {shotStats.draft}</span>
                </div>
              </div>
            ) : null}
            {shotStats.total ? (
              <div className="drama-review-progress" aria-label="审片进度概览">
                <div className="drama-review-progress-head">
                  <strong>审片进度</strong>
                  <span>已通过 {shotStats.approved}/{shotStats.total} · 需修改 {shotStats.needsFix} · 未审 {shotStats.unreviewed}</span>
                </div>
                <div className="drama-review-progress-bar">
                  <span
                    className="approved"
                    style={{ width: `${shotStats.total ? Math.round((shotStats.approved / shotStats.total) * 100) : 0}%` }}
                    title={`已通过 ${shotStats.approved} 镜`}
                  />
                  <span
                    className="needs-fix"
                    style={{ width: `${shotStats.total ? Math.round((shotStats.needsFix / shotStats.total) * 100) : 0}%` }}
                    title={`需修改 ${shotStats.needsFix} 镜`}
                  />
                </div>
              </div>
            ) : null}

            {queueActive && queueRows.length ? (
              <div className="drama-render-queue">
                <div className="drama-render-queue-head">
                  <strong>生成队列 · {queueLabel}</strong>
                  <span>共 {queueRows.length} 镜，已按镜头顺序一次性排好，服务端逐个执行</span>
                </div>
                <ol className="drama-render-queue-list">
                  {queueRows.map((row) => (
                    <li key={row.key} className="drama-render-queue-row">
                      <span className="drama-render-queue-index">{String(row.index).padStart(2, "0")}</span>
                      <span className="drama-render-queue-name" title={row.jobId}>
                        第 {row.index}/{project.shots.length} 镜
                        {row.chained ? <small> · 衔接上一镜尾帧</small> : null}
                      </span>
                      <span className={`drama-status ${row.tone}`}>{row.text}</span>
                      <small className="drama-render-queue-job">{row.jobId || "等待提交"}</small>
                      {row.jobId && onOpenJob ? (
                        <button type="button" className="mini-button" onClick={() => onOpenJob(row.jobId)}>查看任务</button>
                      ) : null}
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}

            {project.render_job_id || project.render_output_url ? (
              <div className="drama-render-panel">
                <div>
                  <span className={`drama-status ${renderStatus.tone}`}>{renderStatus.text}</span>
                  <strong>项目成片</strong>
                  <small>{project.render_job_id ? `任务 ${project.render_job_id}` : "已生成稳定成片"}</small>
                  {upscaleLabel ? <span className="drama-upscale-chip">两阶段超分 · {upscaleLabel}</span> : null}
                </div>
                {project.render_output_url ? (
                  <video src={project.render_output_url} controls preload="metadata" />
                ) : ["submitting", "queued", "running", "assembling"].includes(project.render_status || "") ? (
                  <div className="drama-render-wait">
                    <span className="drama-spinner small" />
                    <p>正在逐镜渲染并拼接，完成后会自动收进项目。</p>
                  </div>
                ) : (
                  <div className="drama-render-wait failed">
                    <p>
                      {project.render_status === "failed"
                        ? "成片渲染失败；已完成的镜头会保留，重新点「生成短剧成片」只补缺失镜头。"
                        : "成片任务已停止；已完成的镜头会保留，重新点「生成短剧成片」只补缺失镜头。"}
                    </p>
                  </div>
                )}
                <div className="drama-render-actions">
                  {project.render_job_id && onOpenJob ? (
                    <button type="button" className="mini-button" onClick={() => onOpenJob(project.render_job_id)}>查看任务与日志</button>
                  ) : null}
                  {project.render_output_url ? <a className="mini-button" href={project.render_output_url} download>下载成片</a> : null}
                  {project.render_output_url ? (
                    <button
                      type="button"
                      className="mini-button danger-text"
                      onClick={clearRenderOutput}
                      disabled={storyboardLocked}
                      title="只清除项目里的成片引用（磁盘文件保留），各镜头片段不受影响，可重新拼接或重新生成"
                    >
                      移除成片
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {project.shots.length ? (
              <>
                <div className="drama-shot-toolbar">
                  <FilterChips
                    ariaLabel="按分镜状态筛选"
                    value={shotFilter}
                    onChange={setShotFilter}
                    options={[
                      ["all", "全部", shotFilterCounts.all],
                      ["needs_fix", "需修改", shotFilterCounts.needs_fix],
                      ["approved", "已通过", shotFilterCounts.approved],
                      ["unreviewed", "未审", shotFilterCounts.unreviewed],
                      ["draft", "草稿", shotFilterCounts.draft],
                      ["busy", "生成中", shotFilterCounts.busy],
                      ["failed", "失败", shotFilterCounts.failed],
                      ["done", "已成片", shotFilterCounts.done],
                    ]}
                  />
                  <div className="drama-shot-toolbar-right">
                    <div className="drama-shot-jump">
                      <input
                        type="number"
                        min="1"
                        max={project.shots.length}
                        value={shotJumpValue}
                        placeholder="镜号"
                        aria-label={t("跳到第几镜")}
                        onChange={(event) => setShotJumpValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            jumpToShot();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="mini-button"
                        onClick={jumpToShot}
                        disabled={!String(shotJumpValue).trim()}
                      >
                        跳到
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`mini-button${shotSelectMode ? " accent-outline" : ""}`}
                      onClick={() => {
                        setShotSelectMode((value) => !value);
                        setSelectedShotIds([]);
                      }}
                    >
                      {shotSelectMode ? "退出批量" : "批量选择"}
                    </button>
                  </div>
                </div>

                {shotSelectMode ? (
                  <div className="drama-shot-batch">
                    <span className="drama-batch-count">已选 {selectedShotIds.length} 镜</span>
                    <button type="button" className="mini-button" onClick={toggleSelectCurrentPage} disabled={storyboardLocked}>
                      本页全选/取消
                    </button>
                    <label className="drama-batch-seconds" htmlFor="drama-field-13">
                      <span>时长</span>
                      <input
                        type="number"
                        min="0.2"
                        max="120"
                        step="0.5"
                        value={batchShotSeconds}
                        disabled={storyboardLocked}
                        onChange={(event) => setBatchShotSeconds(Number(event.target.value) || 0.2)}
                        onBlur={() => setBatchShotSeconds(Math.max(0.2, Math.min(120, Number(batchShotSeconds) || 5)))}
                       id="drama-field-13" />
                      <em>秒</em>
                    </label>
                    <button
                      type="button"
                      className="mini-button"
                      disabled={storyboardLocked || !selectedShotIds.length}
                      onClick={applyBatchShotSeconds}
                    >
                      设为该时长
                    </button>
                    <details className="drama-batch-more">
                      <summary>更多批量</summary>
                      <div className="drama-batch-more-body">
                        <div className="drama-batch-group">
                          <span className="drama-mini-label">出场角色</span>
                          <div className="drama-batch-chips">
                            {(project.characters || []).map((character) => (
                              <label
                                key={character.id}
                                className={`drama-batch-chip${batchShotCharacterIds.includes(character.id) ? " active" : ""}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={batchShotCharacterIds.includes(character.id)}
                                  disabled={storyboardLocked}
                                  onChange={() => setBatchShotCharacterIds((previous) => (
                                    previous.includes(character.id)
                                      ? previous.filter((id) => id !== character.id)
                                      : [...previous, character.id]
                                  ))}
                                />
                                {character.name}
                              </label>
                            ))}
                          </div>
                          <div className="drama-batch-row">
                            <Select
                              size="sm"
                              value={batchShotCharacterMode}
                              disabled={storyboardLocked}
                              onChange={(event) => setBatchShotCharacterMode(event.target.value)}
                            >
                              <option value="add">添加角色</option>
                              <option value="replace">替换角色</option>
                            </Select>
                            <button
                              type="button"
                              className="mini-button"
                              disabled={storyboardLocked || !selectedShotIds.length}
                              onClick={applyBatchShotCharacters}
                            >
                              应用角色
                            </button>
                          </div>
                        </div>
                        <div className="drama-batch-group">
                          <span className="drama-mini-label">所在场景</span>
                          <div className="drama-batch-row">
                            <Select
                              size="sm"
                              value={batchShotSceneId}
                              disabled={storyboardLocked}
                              onChange={(event) => setBatchShotSceneId(event.target.value)}
                            >
                              <option value="">不指定</option>
                              {(project.scenes || []).map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
                            </Select>
                            <button
                              type="button"
                              className="mini-button"
                              disabled={storyboardLocked || !selectedShotIds.length}
                              onClick={applyBatchShotScene}
                            >
                              应用场景
                            </button>
                          </div>
                        </div>
                        <div className="drama-batch-group">
                          <span className="drama-mini-label">关键帧首帧</span>
                          <div className="drama-batch-row">
                            <label className="drama-check" htmlFor="drama-batch-kf">
                              <input
                                id="drama-batch-kf"
                                type="checkbox"
                                checked={batchShotKeyframeFirst}
                                disabled={storyboardLocked}
                                onChange={(event) => setBatchShotKeyframeFirst(event.target.checked)}
                              />
                              <span>用本镜关键帧作首帧</span>
                            </label>
                            <button
                              type="button"
                              className="mini-button"
                              disabled={storyboardLocked || !selectedShotIds.length}
                              onClick={applyBatchShotKeyframeFirst}
                            >
                              应用关键帧
                            </button>
                          </div>
                        </div>
                        <div className="drama-batch-group">
                          <span className="drama-mini-label">衔接关系</span>
                          <div className="drama-batch-row">
                            <label className="drama-check" htmlFor="drama-batch-chain">
                              <input
                                id="drama-batch-chain"
                                type="checkbox"
                                checked={batchShotChain}
                                disabled={storyboardLocked}
                                onChange={(event) => setBatchShotChain(event.target.checked)}
                              />
                              <span>承接上一镜尾帧</span>
                            </label>
                            <button
                              type="button"
                              className="mini-button"
                              disabled={storyboardLocked || !selectedShotIds.length}
                              onClick={applyBatchShotChain}
                            >
                              应用衔接
                            </button>
                          </div>
                        </div>
                        <div className="drama-batch-group">
                          <span className="drama-mini-label">审片状态</span>
                          <div className="drama-batch-row">
                            <button
                              type="button"
                              className="mini-button"
                              disabled={storyboardLocked || !selectedShotIds.length}
                              onClick={() => applyBatchShotReview?.("approved")}
                            >
                              批量通过
                            </button>
                            <button
                              type="button"
                              className="mini-button danger-outline"
                              disabled={storyboardLocked || !selectedShotIds.length}
                              onClick={() => applyBatchShotReview?.("needs_fix")}
                            >
                              批量标记需修改
                            </button>
                          </div>
                        </div>
                      </div>
                    </details>
                    <button
                      type="button"
                      className="mini-button danger-outline"
                      disabled={storyboardLocked || !selectedShotIds.length}
                      onClick={requestBatchDeleteShots}
                    >
                      删除所选
                    </button>
                    {selectedShotIds.length ? (
                      <button type="button" className="mini-button" onClick={() => setSelectedShotIds([])}>
                        清空选择
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {shotEntries.length ? (
                  <>
                    <div className="drama-shot-list">
                      {shotPager.pageItems.map((entry) => {
                        const { shot, index } = entry;
                        return (
                          <ShotCard
                            key={shot.id}
                            index={index}
                            total={project.shots.length}
                            shot={shot}
                            characters={project.characters}
                            scenes={project.scenes}
                            onChange={(patch) => updateShot(shot.id, patch)}
                            onOptimize={optimizeShotPrompt}
                            onMove={(direction) => {
                              const destination = index + direction;
                              moveShot(shot.id, direction);
                              // 跨页移动时跟随镜头切换页码，避免它从当前页“消失”。
                              if (shotFilter === "all" && destination >= 0 && destination < project.shots.length) {
                                shotPager.setPage(Math.floor(destination / shotPager.pageSize) + 1);
                              }
                            }}
                            onDelete={() => deleteShot(shot.id)}
                            onRender={() => renderShot(shot.id)}
                            onClearOutput={() => clearShotOutput(shot.id)}
                            busy={Boolean(busy[`shot-render-${shot.id}`])}
                            locked={storyboardLocked}
                            selectable={shotSelectMode}
                            checked={selectedShotIds.includes(shot.id)}
                            onToggleSelect={() => toggleSelectShot(shot.id)}
                            requireKeyframeAll={Boolean(project.require_keyframe_all)}
                            qcGate={project.qc_gate !== false}
                          />
                        );
                      })}
                    </div>
                    {shotPager.total > shotPager.pageSize ? (
                      <Pagination
                        className="drama-pager"
                        page={shotPager.page}
                        pageSize={shotPager.pageSize}
                        total={shotPager.total}
                        unit="个分镜"
                        onPageChange={shotPager.setPage}
                        onPageSizeChange={shotPager.setPageSize}
                      />
                    ) : null}
                  </>
                ) : (
                  <div className="drama-empty-state">
                    <strong>没有符合筛选的镜头</strong>
                    <span>当前状态筛选下没有匹配的分镜。</span>
                    <button type="button" className="mini-button" onClick={() => setShotFilter("all")}>
                      查看全部分镜
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>分镜台还是空的</strong>
                <span>添加第一镜，写清主体动作、景别、镜头运动、光线与声音。</span>
                <button type="button" className="mini-button accent-outline" onClick={addShot} disabled={storyboardLocked}>
                  添加第一镜
                </button>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "timeline" ? (
          <DramaTimeline
            project={project}
            characters={project.characters || []}
            scenes={project.scenes || []}
            jobMap={project.render_job_ids || {}}
            renderQueue={Array.isArray(project.render_queue) ? project.render_queue : []}
            rerunImpact={rerunImpact}
            onOpenJob={onOpenJob}
            onUpdateShot={updateShot}
            onJumpToShot={jumpToShotIndex}
          />
        ) : null}

        {activeTab === "extensions" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">CONTINUATION</span>
                <h2>视频续写</h2>
                <p>从已有片段结尾继续动作；完成后可直接“以本段继续”，逐段延长同一场戏。</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  setCurrentProject({
                    ...project,
                    extensions: [...project.extensions, createExtension()],
                  });
                  extensionPager.setPage(Math.max(1, Math.ceil((project.extensions.length + 1) / extensionPager.pageSize)));
                }}
              >
                ＋ 新建续写段
              </button>
            </header>
            {project.extensions.length ? (
              <>
                <div className="drama-extension-list">
                  {extensionPager.pageItems.map((extension) => (
                    <ExtensionCard
                      key={extension.id}
                      extension={extension}
                      characters={project.characters}
                      scenes={project.scenes}
                      busy={Boolean(busy[`extension-upload-${extension.id}`] || busy[`extension-render-${extension.id}`])}
                      onUpdate={(patch) => updateExtension(extension.id, patch)}
                      onUpload={(file) => uploadExtensionSource(extension.id, file)}
                      onRender={() => submitExtension(extension.id)}
                      onDelete={() => setCurrentProject({
                        ...project,
                        extensions: project.extensions.filter((item) => item.id !== extension.id),
                      })}
                      onContinue={() => continueExtension(extension)}
                    />
                  ))}
                </div>
                {extensionPager.total > extensionPager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={extensionPager.page}
                    pageSize={extensionPager.pageSize}
                    total={extensionPager.total}
                    unit="段续写"
                    onPageChange={extensionPager.setPage}
                    onPageSizeChange={extensionPager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>还没有续写片段</strong>
                <span>上传已有视频，写清结尾之后发生什么，再生成下一段。</span>
              </div>
            )}
          </section>
        ) : null}
      </main>
    </>
  );
}
