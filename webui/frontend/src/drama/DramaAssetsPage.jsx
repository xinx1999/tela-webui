import React from "react";
import { Pagination } from "../ui/Pagination.jsx";
import { AssetCard, assetProgressKey } from "./dramaParts.jsx";
import { createCharacter, createScene } from "./dramaHelpers.js";

/**
 * 系列资产页：角色库与场景库（系列级共享，分集自动沿用）。
 *
 * 从 DramaDetailPage 的 characters / scenes 页签抽出的独立页面。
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
}) {
  return (
    <div className="drama-assets-page">
      <header className="drama-list-head">
        <div>
          <span className="eyebrow">SERIES ASSETS</span>
          <h1>系列资产</h1>
          <p>角色与场景在整个短剧系列内共享，修改一次后各分集自动沿用。</p>
        </div>
        <div className="drama-list-actions">
          <button type="button" className="button secondary-button" onClick={onBack}>返回本集</button>
        </div>
      </header>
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
    </div>
  );
}

