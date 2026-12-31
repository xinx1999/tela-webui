// Character/scene asset card

import { useId, useState } from "react";

import { useI18n } from "../i18n/i18n.jsx";

import { Select } from "../ui/Select.jsx";

import { DRAMA_REF_VIEWS } from "./dramaPayloads.js";

import {
  characterLooks,
  createCharacterLook,
  patchLookOnCharacter,
  resolveCharacterLook,
} from "./dramaLooks.js";

import { assetName, assetProgressKey } from "./dramaUtils.js";

const ACTIVE_STATUSES = ["generating", "queued", "running", "submitting"];
const FAILED_STATUSES = ["failed", "canceled", "interrupted"];

export function AssetCard({
  kind, asset, projectId = "", refmods, busy, assetProgress = {}, onChange, onDelete, onUpload, onUploadWardrobe,
  onUploadIdentity, onPreview, onSelectLibrary, onSelectWardrobeLibrary, onSelectIdentityLibrary,
  onGenerate,
}) {
  const { t } = useI18n();
  const uploadInputId = useId();
  const wardrobeInputId = useId();
  const identityInputId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const [selectedLookId, setSelectedLookId] = useState("");
  // T4.2：卡片默认折叠——只露主图/名称/状态/造型/生成按钮；低频设定展开后编辑。
  const [cardOpen, setCardOpen] = useState(false);
  const isCharacter = kind === "character";
  const label = t(assetName(kind));
  // 角色造型：默认造型（内联字段）+ 额外造型（character.looks[]），各自一张设定图。
  const looks = isCharacter ? characterLooks(asset) : [];
  const activeLookId = isCharacter && looks.some((look) => look.id === selectedLookId) ? selectedLookId : "";
  const activeLook = isCharacter ? resolveCharacterLook(asset, activeLookId) : null;
  const rawLook = activeLookId ? (asset.looks || []).find((look) => look && look.id === activeLookId) : null;
  const refUrl = isCharacter ? activeLook.ref_url : asset.ref_url;
  const statusValue = isCharacter ? activeLook.status : asset.status;
  const progress = assetProgress?.[assetProgressKey(projectId, asset.id, activeLookId)] || null;

  const progressStatus = progress?.status || "";
  const progressPercent = !progress
    ? 0
    : progressStatus === "completed"
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(progress.progress) || 0)));
  const progressTone = FAILED_STATUSES.includes(progressStatus)
    ? "is-error"
    : progressStatus === "completed"
      ? "is-complete"
      : "is-active";
  const progressLabel = progressStatus === "completed"
    ? t("生成完成")
    : progressStatus === "failed"
      ? t("生成失败")
      : progressStatus === "canceled"
        ? t("已取消")
        : progressStatus === "interrupted"
          ? t("已中断")
          : progressStatus === "queued"
            ? t("排队中")
            : progressStatus === "submitting"
              ? t("提交中")
              : progressPercent >= 96
                ? t("正在收尾")
                : t("生成中");

  const validRefmods = (Array.isArray(refmods) ? refmods : []).filter((item) => item.valid);
  const currentRefmod = String(asset.refmod || "").trim();
  const refmodKnown = !currentRefmod || validRefmods.some((item) => item.name === currentRefmod);
  // 历史多视图项目只有默认造型有 ref_views，继续按三视图小图展示。
  const readyViews = !activeLookId ? DRAMA_REF_VIEWS.filter((view) => asset.ref_views?.[view.id]?.url) : [];
  const hasImage = Boolean(refUrl || readyViews.length);
  const isGenerating = ACTIVE_STATUSES.includes(statusValue);
  // 状态只留一个：生成中 / 已就绪 / 失败 / 缺参考。
  const statusBadge = isGenerating
    ? { text: t("生成中"), tone: "busy" }
    : hasImage
      ? { text: t("已就绪"), tone: "ok" }
      : FAILED_STATUSES.includes(statusValue)
        ? { text: t("生成失败"), tone: "error" }
        : { text: t("缺参考"), tone: "" };
  // 更多设定收纳：造型级字段（发型/服装，随激活造型切换）+ 角色级低频字段（人物设定/禁改项）。
  // 计数按展开后可见的字段统计（造型名称常年必填，不计入）。
  const advancedFilled = isCharacter
    ? [activeLook?.hairstyle, activeLook?.wardrobe, asset.description, asset.lock_fields]
      .filter((value) => String(value || "").trim()).length
    : 0;
  const closeSwapMenu = (event) => {
    event.currentTarget.closest("details")?.removeAttribute("open");
  };
  const updateActiveLook = (patch) => {
    onChange(patchLookOnCharacter(asset, activeLookId, patch));
  };
  const handleAddLook = () => {
    const look = createCharacterLook(t("造型 {n}", { n: looks.length + 1 }));
    onChange({ looks: [...(Array.isArray(asset.looks) ? asset.looks : []), look] });
    setSelectedLookId(look.id);
  };
  const handleDeleteLook = (lookId) => {
    onChange({ looks: (Array.isArray(asset.looks) ? asset.looks : []).filter((look) => look?.id !== lookId) });
    if (selectedLookId === lookId) setSelectedLookId("");
  };
  const previewAsset = isCharacter && activeLook
    ? { ...asset, ref_url: refUrl, name: activeLookId ? `${asset.name} · ${activeLook.name}` : asset.name }
    : asset;

  return (
    <article className={`drama-asset-card${isCharacter ? " is-character" : ""}`}>
      <div className="drama-asset-preview">
        {refUrl ? (
          <button
            type="button"
            className="drama-asset-image-button"
            onClick={() => onPreview?.({ asset: previewAsset, kind, lookId: activeLookId })}
            aria-label={t("预览{name}{label}参考图", { name: previewAsset.name, label })}
          >
            <img src={refUrl} alt={previewAsset.name} loading="lazy" />
            <span className="drama-asset-preview-hint" aria-hidden="true">{t("点击放大预览")}</span>
          </button>
        ) : (
          <div className="drama-asset-placeholder">
            <span>{isCharacter ? "◉" : "▧"}</span>
            <strong>{isGenerating ? t("形象生成中") : t("尚未设置{label}参考图", { label })}</strong>
            <small>{isCharacter ? t("可上传定妆设定图（面部特写 + 三视图），也可直接生成") : t("可上传场景图，也可直接生成概念图")}</small>
          </div>
        )}
        <div className="drama-asset-badges">
          <span className={`drama-status ${statusBadge.tone}`}>{statusBadge.text}</span>
          {isCharacter && currentRefmod ? <span className="drama-status refmod">RefMod</span> : null}
        </div>
      </div>

      {isCharacter ? (
        <div className="drama-look-tabs" aria-label={t("角色造型")}>
          {looks.map((look) => {
            const selected = look.id === activeLookId;
            const lookBusy = ACTIVE_STATUSES.includes(look.status);
            const lookReady = Boolean(look.ref_path || look.ref_url);
            return (
              <span key={look.id || "default"} className={`drama-look-tab${selected ? " active" : ""}`}>
                <button
                  type="button"
                  className="drama-look-tab-main"
                  aria-pressed={selected}
                  onClick={() => setSelectedLookId(look.id)}
                >
                  {look.is_default ? t("默认造型") : look.name}
                  {lookBusy ? <i className="drama-look-dot is-busy" aria-hidden="true" />
                    : lookReady ? <i className="drama-look-dot is-ready" aria-hidden="true" /> : null}
                </button>
                {!look.is_default ? (
                  <button
                    type="button"
                    className="drama-look-tab-remove"
                    aria-label={t("删除造型 {name}", { name: look.name })}
                    title={t("删除造型 {name}", { name: look.name })}
                    disabled={lookBusy}
                    onClick={() => handleDeleteLook(look.id)}
                  >
                    ✕
                  </button>
                ) : null}
              </span>
            );
          })}
          <button type="button" className="drama-look-add" onClick={handleAddLook} title={t("新增造型")}>
            {t("＋ 造型")}
          </button>
        </div>
      ) : null}

      {cardOpen && readyViews.length ? (
        <div className="drama-asset-views" aria-label={t("角色三视图参考")}>
          {DRAMA_REF_VIEWS.map((view) => {
            const item = asset.ref_views?.[view.id];
            return (
              <div className={`drama-asset-view${item?.url ? " ready" : ""}`} key={view.id} title={view.label}>
                {item?.url ? <img src={item.url} alt={view.label} loading="lazy" /> : <span>{view.label}</span>}
              </div>
            );
          })}
        </div>
      ) : null}

      {progress ? (
        <div className={`drama-asset-progress ${progressTone}`}>
          <div className="drama-asset-progress-copy">
            <span>{progressLabel}</span>
            <strong>{progressPercent}%</strong>
          </div>
          <div
            className="drama-asset-progress-track"
            role="progressbar"
            aria-label={t("{name}{label}参考图生成进度", { name: asset.name, label })}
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
            aria-label={t("{label}名称", { label })}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          {cardOpen && isCharacter ? (
            <Select
              className="drama-refmod-select drama-asset-title-refmod"
              value={currentRefmod}
              onChange={(event) => onChange({ refmod: event.target.value })}
              aria-label={t("RefMod（可选）")}
            >
              <option value="">{t("无 RefMod")}</option>
              {!refmodKnown && <option value={currentRefmod}>{t("{name}（自定义）", { name: currentRefmod })}</option>}
              {validRefmods.map((item) => (
                <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>
              ))}
            </Select>
          ) : null}
          <button type="button" className="icon-button drama-asset-delete" onClick={onDelete} title={t("删除{label}", { label })}>✕</button>
        </div>

        {isCharacter ? (
          cardOpen ? (
          <>
            <label className="drama-asset-field">
              <span>{t("外观")}</span>
              <textarea
                rows="3"
                value={asset.appearance || ""}
                placeholder={t("可选：脸型、年龄、体型、气质…；已上传形象图时无需填写")}
                onChange={(event) => onChange({ appearance: event.target.value })}
              />
            </label>
            <div className="drama-asset-field">
              <span>{t("形象参考图（可选）")}</span>
              <span className="drama-wardrobe-ref-row">
                {asset.identity_ref_url ? (
                  <img
                    className="drama-wardrobe-ref-thumb"
                    src={asset.identity_ref_url}
                    alt={t("形象参考图")}
                    loading="lazy"
                  />
                ) : null}
                <label
                  className={`mini-button${busy ? " disabled" : ""}`}
                  htmlFor={identityInputId}
                >
                  {asset.identity_ref_url ? t("更换形象图") : t("上传形象图")}
                </label>
                <button
                  type="button"
                  className="mini-button"
                  onClick={() => onSelectIdentityLibrary?.()}
                  title={t("从作品库选择形象参考图")}
                >
                  {t("从作品库选择")}
                </button>
                {asset.identity_ref_url ? (
                  <button
                    type="button"
                    className="mini-button"
                    disabled={busy}
                    onClick={() => onChange({ identity_ref_path: "", identity_ref_url: "" })}
                    title={t("移除形象参考图")}
                  >
                    {t("移除")}
                  </button>
                ) : null}
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) onUploadIdentity?.(file);
                  }}
                  id={identityInputId}
                />
              </span>
            </div>
            <button
              type="button"
              className="drama-asset-more"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((value) => !value)}
            >
              <span>{t("更多设定（{n}）", { n: advancedFilled })}</span>
              <span className="drama-asset-more-caret">{moreOpen ? t("收起") : t("展开")}</span>
            </button>
            {moreOpen ? (
              <div className="drama-asset-advanced">
                {activeLookId ? (
                  <label className="drama-asset-field">
                    <span>{t("造型名称")}</span>
                    <input
                      value={rawLook?.name ?? ""}
                      placeholder={t("如：礼服、睡衣、雨夜湿发")}
                      onChange={(event) => updateActiveLook({ name: event.target.value })}
                    />
                  </label>
                ) : null}
                <label className="drama-asset-field">
                  <span>{t("发型与妆容")}</span>
                  <input
                    value={activeLook?.hairstyle || ""}
                    placeholder={t("如：黑色长直发配空气刘海；盘发、卷发…")}
                    onChange={(event) => updateActiveLook({ hairstyle: event.target.value })}
                  />
                </label>
                <div className="drama-asset-field">
                  <span>{t("服装与配饰")}</span>
                  <textarea
                    rows="2"
                    value={activeLook?.wardrobe || ""}
                    placeholder={t("可选：如浅灰风衣…；已上传服装图时无需填写，款式以服装图为准")}
                    onChange={(event) => updateActiveLook({ wardrobe: event.target.value })}
                    aria-label={t("服装与配饰")}
                  />
                  <span className="drama-wardrobe-ref-row">
                    {activeLook?.wardrobe_ref_url ? (
                      <img
                        className="drama-wardrobe-ref-thumb"
                        src={activeLook.wardrobe_ref_url}
                        alt={t("服装参考图")}
                        loading="lazy"
                      />
                    ) : null}
                    <label
                      className={`mini-button${busy ? " disabled" : ""}`}
                      htmlFor={wardrobeInputId}
                    >
                      {activeLook?.wardrobe_ref_url ? t("更换服装图") : t("上传服装图")}
                    </label>
                    <button
                      type="button"
                      className="mini-button"
                      onClick={() => onSelectWardrobeLibrary?.(activeLookId)}
                      title={t("从作品库选择服装参考图")}
                    >
                      {t("从作品库选择")}
                    </button>
                    {activeLook?.wardrobe_ref_url ? (
                      <button
                        type="button"
                        className="mini-button"
                        disabled={busy}
                        onClick={() => updateActiveLook({ wardrobe_ref_path: "", wardrobe_ref_url: "" })}
                        title={t("移除服装参考图")}
                      >
                        {t("移除")}
                      </button>
                    ) : null}
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      disabled={busy}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) onUploadWardrobe?.(file, activeLookId);
                      }}
                      id={wardrobeInputId}
                    />
                  </span>
                </div>
                <label className="drama-asset-field">
                  <span>{t("人物设定")}</span>
                  <textarea
                    rows="2"
                    value={asset.description || ""}
                    placeholder={t("身份、性格、年龄、服装与关键道具…")}
                    onChange={(event) => onChange({ description: event.target.value })}
                  />
                </label>
                <label className="drama-asset-field">
                  <span>{t("禁改项")}</span>
                  <textarea
                    rows="2"
                    value={asset.lock_fields || ""}
                    placeholder={t("身份级锁定（每镜必须一致）：如左耳银耳钉、泪痣、疤痕…")}
                    onChange={(event) => onChange({ lock_fields: event.target.value })}
                  />
                </label>
              </div>
            ) : null}
          </>
          ) : null
        ) : (
          cardOpen ? (
          <>
            <label className="drama-asset-field">
              <span>{t("场景描述")}</span>
              <textarea
                rows="3"
                value={asset.description || ""}
                placeholder={t("空间结构、时间、陈设、天气与氛围…")}
                onChange={(event) => onChange({ description: event.target.value })}
              />
            </label>
            <label className="drama-asset-field">
              <span>{t("影像风格（可选）")}</span>
              <input
                value={asset.style || ""}
                placeholder={t("影像风格（可选）")}
                onChange={(event) => onChange({ style: event.target.value })}
              />
            </label>
          </>
          ) : null
        )}

        <div className="drama-asset-actions">
          <button
            type="button"
            className="mini-button accent-outline drama-asset-generate"
            disabled={busy || statusValue === "generating"}
            onClick={() => onGenerate?.(activeLookId)}
          >
            {statusValue === "generating"
              ? t("生成中{progress}", { progress: progress ? ` ${progressPercent}%` : "…" })
              : (isCharacter
                ? (activeLookId ? t("生成此造型设定图") : t("生成定妆设定图"))
                : t("生成场景图"))}
          </button>
          <details className="drama-asset-swap">
            <summary className="mini-button">{t("换图")}</summary>
            <div className="drama-asset-swap-menu">
              <label
                className={`mini-button${busy ? " disabled" : ""}`}
                htmlFor={uploadInputId}
                onClick={closeSwapMenu}
              >
                {t("上传图片")}
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    closeSwapMenu(event);
                    if (file) onUpload?.(file, activeLookId);
                  }}
                  id={uploadInputId} />
              </label>
              <button
                type="button"
                className="mini-button"
                onClick={(event) => {
                  closeSwapMenu(event);
                  onSelectLibrary?.(activeLookId);
                }}
                title={t("从作品库选择{label}参考图", { label })}
              >
                {t("从作品库选择")}
              </button>
            </div>
          </details>
          <button
            type="button"
            className="mini-button drama-asset-expand"
            aria-expanded={cardOpen}
            onClick={() => setCardOpen((value) => !value)}
          >
            {cardOpen ? t("收起设定 ▴") : t("展开设定 ▾")}
          </button>
        </div>
      </div>
    </article>
  );
}
