import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { DramaShotsTab } from "./DramaShotsTab.jsx";
import { Pagination } from "../ui/Pagination.jsx";
import { Select } from "../ui/Select.jsx";
import { ASPECTS, SAMPLERS, VIDEO_MEGAPIXELS, basename } from "../shared/api.js";
import { DRAMA_TABS, alignDramaModelForCheckpoint, createCharacter, createExtension, createScene, dramaChainedUpscale, dramaJobLabel, dramaRerunImpact, dramaStoryboardBusy, dramaUpscaleLabel, isDramaVideoModel, quantForCheckpoint } from "./dramaHelpers.js";
import { AssetCard, DramaHeadMoreMenu, DramaTimeline, ExtensionCard, PreflightPanel, ScriptPanel, assetProgressKey, effectiveRenderStatus, effectiveShotStatus, episodeNumber, parseDramaTitle, rememberSettingsOpen } from "./dramaParts.jsx";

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
          <DramaShotsTab
            {...{
              addShot,
              applyBatchShotChain,
              applyBatchShotCharacters,
              applyBatchShotKeyframeFirst,
              applyBatchShotReview,
              applyBatchShotScene,
              applyBatchShotSeconds,
              batchShotChain,
              batchShotCharacterIds,
              batchShotCharacterMode,
              batchShotKeyframeFirst,
              batchShotSceneId,
              batchShotSeconds,
              busy,
              clearRenderOutput,
              clearShotOutput,
              deleteShot,
              jumpToShot,
              moveShot,
              onOpenJob,
              optimizeShotPrompt,
              project,
              queueActive,
              queueLabel,
              queueRows,
              redrawAllShots,
              renderShot,
              renderStatus,
              requestBatchDeleteShots,
              rerunNeedsFixShots,
              selectedShotIds,
              setBatchShotChain,
              setBatchShotCharacterIds,
              setBatchShotCharacterMode,
              setBatchShotKeyframeFirst,
              setBatchShotSceneId,
              setBatchShotSeconds,
              setSelectedShotIds,
              setShotFilter,
              setShotJumpValue,
              setShotSelectMode,
              shotEntries,
              shotFilter,
              shotFilterCounts,
              shotJumpValue,
              shotPager,
              shotSelectMode,
              shotStats,
              storyboardBusy,
              storyboardLocked,
              submitStoryboard,
              toggleSelectCurrentPage,
              toggleSelectShot,
              totalFrames,
              updateShot,
              upscaleLabel,
            }}
          />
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
