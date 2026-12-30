import React from "react";
import { Select } from "../ui/Select.jsx";
import { Icon } from "../ui/icons.jsx";
import { useI18n } from "../i18n/i18n.jsx";

function parseRows(value) {
  return String(value || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const parts = token.split(":");
      const name = parts[0] || "";
      const strength = parts.length > 1 ? parts[1] : "";
      const copies = parts.length > 2 ? parts[2] : "";
      return { name, strength, copies };
    });
}

function serialize(rows) {
  return rows
    .filter((row) => row.name.trim())
    .map((row) => {
      const strength = String(row.strength ?? "").trim();
      const copies = String(row.copies ?? "").trim();
      if (copies) return `${row.name.trim()}:${strength || "1"}:${copies}`;
      if (strength) return `${row.name.trim()}:${strength}`;
      return row.name.trim();
    })
    .join(" ");
}

export function RefModPicker({ value, onChange, refmods = [], onManage }) {
  const { t } = useI18n();
  const rows = parseRows(value);
  const available = refmods.filter((item) => item.valid);
  const names = available.map((item) => item.name);

  const patchRow = (index, patch) => {
    const next = rows.map((row, current) => current === index ? { ...row, ...patch } : row);
    onChange(serialize(next));
  };

  const addRow = () => {
    const fallback = names[0] || "";
    onChange(serialize([...rows, { name: fallback, strength: "1", copies: "1" }]));
  };

  return (
    <div className="refmod-picker">
      <div className="section-title-row">
        <div>
          <h2>{t("角色 RefMod")}</h2>
          <span className="section-meta">{t("烘焙 retention × 渲染 strength = 最终强度")}</span>
        </div>
        <div className="refmod-picker-actions">
          <span className="workflow-badge">{t("{n} 个可用", { n: refmods.length })}</span>
          <button type="button" className="mini-button accent-outline" onClick={onManage}>
            {refmods.length ? t("管理 / 新建") : t("新建 RefMod")}
          </button>
        </div>
      </div>

      {rows.length ? (
        <div className="refmod-picker-list">
          {rows.map((row, index) => (
            <div className="refmod-picker-row" key={`${index}-${row.name}`}>
              <label htmlFor={`refmod-name-${index}`}>
                <span>{t("RefMod")}</span>
                <Select
                  id={`refmod-name-${index}`}
                  value={row.name}
                  onChange={(event) => patchRow(index, { name: event.target.value })}
                >
                  {!names.includes(row.name) && row.name ? <option value={row.name}>{t("{name}（自定义）", { name: row.name })}</option> : null}
                  {available.map((item) => <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>)}
                  {!names.length && !row.name ? <option value="">{t("暂无已安装 RefMod")}</option> : null}
                </Select>
              </label>
              <label htmlFor={`refmod-strength-${index}`}>
                <span>{t("渲染强度")}</span>
                <input
                  id={`refmod-strength-${index}`}
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  value={row.strength}
                  onChange={(event) => patchRow(index, { strength: event.target.value })}
                />
                <input
                  className="refmod-strength-slider"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={row.strength}
                  aria-label={t("拖动调节 RefMod 渲染强度")}
                  title={t("拖动调节：1.0 完整换人 / 0.95 严格 / 0.85 均衡 / 0.6 柔和")}
                  onChange={(event) => patchRow(index, { strength: event.target.value })}
                />
              </label>
              <label htmlFor={`refmod-copies-${index}`}>
                <span>copies</span>
                <input
                  id={`refmod-copies-${index}`}
                  type="number"
                  min="1"
                  max="10"
                  step="1"
                  value={row.copies}
                  onChange={(event) => patchRow(index, { copies: event.target.value })}
                />
              </label>
              <button
                type="button"
                className="icon-button danger-text"
                title={t("移除")}
                aria-label={t("移除 RefMod {name}", { name: row.name })}
                onClick={() => onChange(serialize(rows.filter((_, current) => current !== index)))}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="refmod-picker-empty">
          <span>{t("还没有选择 RefMod。也可以只用角色参考图；纯 RefMod 不需要原图，跨镜头复用更稳定。")}</span>
        </div>
      )}

      <div className="refmod-picker-footer">
        <button type="button" className="mini-button" onClick={addRow} disabled={!names.length}>
          {t("＋ 添加 RefMod")}
        </button>
        <span>
          <strong>strength</strong> {t("控制 latent 细节保留，")}<strong>copies</strong> {t("是条件权重复制次数，不是角色数量。")}
        </span>
      </div>

      <details className="refmod-raw">
        <summary>{t("手动编辑参数")}</summary>
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="hero:1:1 other:0.85:2"
          spellCheck="false"
        />
        <small>{t("格式")} <code>name[:strength[:copies]]</code>{t("，空格分隔多个；")}<code>none</code>{t(" 可清空。")}</small>
      </details>
    </div>
  );
}
