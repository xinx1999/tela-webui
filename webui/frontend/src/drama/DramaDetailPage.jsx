import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { DramaShotsTab } from "./DramaShotsTab.jsx";
import { DramaOverviewSettings } from "./DramaOverviewSettings.jsx";
import { Pagination } from "../ui/Pagination.jsx";
import { Select } from "../ui/Select.jsx";
import { DRAMA_TABS, createCharacter, createExtension, createScene, dramaChainedUpscale, dramaJobLabel, dramaRerunImpact, dramaStoryboardBusy, dramaUpscaleLabel, isDramaVideoModel } from "./dramaHelpers.js";
import { AssetCard, DramaHeadMoreMenu, DramaTimeline, ExtensionCard, PreflightPanel, ScriptPanel, assetProgressKey, effectiveRenderStatus, effectiveShotStatus, episodeNumber, parseDramaTitle } from "./dramaParts.jsx";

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

      <DramaOverviewSettings
        {...{
          project,
          settingsOpen,
          setSettingsOpen,
          storyboardLocked,
          modelLabel,
          setCurrentProject,
          changePrecision,
          applyVideoPreset,
          models,
          videoCheckpoints,
          chainedUpscale,
          setChainedUpscale,
          upscaleModels,
          upscalerFamily,
        }}
      />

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
