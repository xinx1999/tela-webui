import React, { useState } from "react";
import { Pagination } from "../ui/Pagination.jsx";
import { AssetCard } from "./dramaParts.jsx";
import { createCharacter, createScene } from "./dramaHelpers.js";
import { useI18n } from "../i18n/i18n.jsx";

/**
 * 系列资产页：角色库与场景库（系列级共享，分集自动沿用）。
 *
 * 从 DramaDetailPage 的 characters / scenes 页签抽出的独立页面。
 * 用页签在角色与场景之间切换，避免两个长列表叠在一起滚动。
 */
export function DramaAssetsPage({
  project,
  setCurrentProject,
  characterPager,
  scenePager,
  refmods,
  busy,
  assetProgress,
  updateAsset,
  deleteAsset,
  uploadAssetImage,
  generateAssetImage,
  setAssetPreview,
  setAssetLibraryTarget,
  onBack,
  embedded = false,
  stateCarry = "",
  onChangeStateCarry,
  seriesEpisodeCount = 0,
  jumpSub = null,
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState("characters");
  // T3.7：外部「去编辑」跳转——jumpSub 变化时切到对应子页。
  React.useEffect(() => {
    if (jumpSub?.sub) setTab(jumpSub.sub);
  }, [jumpSub]);
  const Root = embedded ? "section" : "div";
  return (
    <Root className={`drama-assets-page${embedded ? " is-embedded" : ""}`}>
      {embedded ? null : (
        <header className="drama-list-head">
          <div>
            <span className="eyebrow">SERIES ASSETS</span>
            <h1>{t("系列资产")}</h1>
            <p>{t("角色与场景在整个短剧系列内共享，修改一次后各分集自动沿用。")}</p>
          </div>
          <div className="drama-list-actions">
            <button type="button" className="button secondary-button" onClick={onBack}>{t("返回本集")}</button>
          </div>
        </header>
      )}
      <nav className="drama-tabs drama-asset-tabs" aria-label={t("系列资产")}>
        <button
          type="button"
          className={tab === "characters" ? "active" : ""}
          aria-pressed={tab === "characters"}
          onClick={() => setTab("characters")}
        >
          {t("角色")}
          <span className="drama-tab-count">{project.characters.length}</span>
        </button>
        <button
          type="button"
          className={tab === "scenes" ? "active" : ""}
          aria-pressed={tab === "scenes"}
          onClick={() => setTab("scenes")}
        >
          {t("场景")}
          <span className="drama-tab-count">{project.scenes.length}</span>
        </button>
        <button
          type="button"
          className={tab === "carry" ? "active" : ""}
          aria-pressed={tab === "carry"}
          onClick={() => setTab("carry")}
        >
          {t("剧情状态承接")}
          <span className="drama-tab-count">{(stateCarry || "").trim() ? t("{n} 字", { n: (stateCarry || "").length }) : t("未填写")}</span>
        </button>
      </nav>
      {tab === "characters" || tab === "scenes" ? (
        <p className="drama-shared-hint" role="note">
          {tab === "characters"
            ? t("角色为系列共享：修改会同步到本系列的全部 {n} 集", { n: seriesEpisodeCount || 1 })
            : t("场景为系列共享：修改会同步到本系列的全部 {n} 集", { n: seriesEpisodeCount || 1 })}
        </p>
      ) : null}
      {tab === "characters" ? (
        <section>
          <header className="drama-section-head">
            <div>
              <span className="eyebrow">CAST</span>
              <h2>{t("角色库")}</h2>
              <p>{t("每个角色维护一张默认定妆设定图，可按需添加多套造型（发型 / 服装）各存一张设定图；分镜里勾选角色并选择造型即可作为该镜的人物参考。")}</p>
            </div>
            <button
              type="button"
              className="button model-path-button"
              onClick={() => {
                const next = createCharacter(t("角色 {n}", { n: project.characters.length + 1 }));
                setCurrentProject({ ...project, characters: [...project.characters, next] });
                characterPager.setPage(Math.max(1, Math.ceil((project.characters.length + 1) / characterPager.pageSize)));
              }}
            >
              {t("＋ 添加角色")}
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
                    projectId={project.id}
                    refmods={refmods}
                    busy={Boolean(busy[`asset-upload-${character.id}`] || busy[`asset-generate-${character.id}`])}
                    assetProgress={assetProgress}
                    onChange={(patch) => updateAsset("character", character.id, patch)}
                    onDelete={() => deleteAsset("character", character.id)}
                    onUpload={(file, lookId) => uploadAssetImage("character", character.id, file, lookId || "")}
                    onUploadWardrobe={(file, lookId) => uploadAssetImage("character", character.id, file, lookId || "", "wardrobe")}
                    onUploadIdentity={(file) => uploadAssetImage("character", character.id, file, "", "identity")}
                    onGenerate={(lookId) => generateAssetImage("character", character.id, lookId || "")}
                    onPreview={setAssetPreview}
                    onSelectLibrary={(lookId) => setAssetLibraryTarget({ kind: "character", id: character.id, lookId: lookId || "" })}
                    onSelectWardrobeLibrary={(lookId) => setAssetLibraryTarget({ kind: "character", id: character.id, lookId: lookId || "", field: "wardrobe" })}
                    onSelectIdentityLibrary={() => setAssetLibraryTarget({ kind: "character", id: character.id, field: "identity" })}
                  />
                ))}
              </div>
              {characterPager.total > 0 ? (
                <Pagination
                  className="drama-pager"
                  page={characterPager.page}
                  pageSize={characterPager.pageSize}
                  total={characterPager.total}
                  unit={t("个角色")}
                  onPageChange={characterPager.setPage}
                  onPageSizeChange={characterPager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state">
              <strong>{t("还没有角色")}</strong>
              <span>{t("先添加主角和配角，后续每个分镜都能沿用同一套人物参考。")}</span>
            </div>
          )}
        </section>
      ) : tab === "carry" ? (
        <section>
          <header className="drama-section-head">
            <div>
              <span className="eyebrow">CONTINUITY</span>
              <h2>{t("剧情状态承接")}</h2>
              <p>{t("系列共享 · 影响全部 {n} 集与每一镜提示词", { n: seriesEpisodeCount || 1 })}</p>
            </div>
          </header>
          <label className="drama-wide-field" htmlFor="drama-state-carry-input">
            <span>{t("剧情状态承接（全剧共享，自动注入每集每镜）")}</span>
            <textarea
              id="drama-state-carry-input"
              className="drama-state-carry-input"
              rows="4"
              value={stateCarry || ""}
              disabled={Boolean(busy["storyboard-render"])}
              placeholder={t("例如：从第三集起凌霜左肩受伤、改穿黑色风衣；时间是深夜；苏屿已知道她的真实身份。")}
              onChange={(event) => onChangeStateCarry?.(event.target.value)}
            />
          </label>
          <p className="drama-script-hint">{t("填写跨集要延续的状态（伤势、服装、时间、关系进展），所有分镜和续写会自动带上，避免剧情凭空跳跃。")}</p>
          <p className="drama-script-hint">{t("修改后本集需重新生成才能带上新状态。")}</p>
        </section>
      ) : (
        <section>
          <header className="drama-section-head">
            <div>
              <span className="eyebrow">LOCATIONS</span>
              <h2>{t("场景库")}</h2>
              <p>{t("一个项目可反复使用同一场景图，保持空间布局、时间、天气和光线方向一致。")}</p>
            </div>
            <button
              type="button"
              className="button model-path-button"
              onClick={() => {
                const next = createScene(t("场景 {n}", { n: project.scenes.length + 1 }));
                setCurrentProject({ ...project, scenes: [...project.scenes, next] });
                scenePager.setPage(Math.max(1, Math.ceil((project.scenes.length + 1) / scenePager.pageSize)));
              }}
            >
              {t("＋ 添加场景")}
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
                    projectId={project.id}
                    refmods={refmods}
                    busy={Boolean(busy[`asset-upload-${scene.id}`] || busy[`asset-generate-${scene.id}`])}
                    assetProgress={assetProgress}
                    onChange={(patch) => updateAsset("scene", scene.id, patch)}
                    onDelete={() => deleteAsset("scene", scene.id)}
                    onUpload={(file) => uploadAssetImage("scene", scene.id, file)}
                    onGenerate={() => generateAssetImage("scene", scene.id)}
                    onPreview={setAssetPreview}
                    onSelectLibrary={() => setAssetLibraryTarget({ kind: "scene", id: scene.id })}
                  />
                ))}
              </div>
              {scenePager.total > 0 ? (
                <Pagination
                  className="drama-pager"
                  page={scenePager.page}
                  pageSize={scenePager.pageSize}
                  total={scenePager.total}
                  unit={t("个场景")}
                  onPageChange={scenePager.setPage}
                  onPageSizeChange={scenePager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state">
              <strong>{t("还没有场景")}</strong>
              <span>{t("先建立主场景和常用空间，续写与新镜头都能继续沿用相同视觉。")}</span>
            </div>
          )}
        </section>
      )}
    </Root>
  );
}
