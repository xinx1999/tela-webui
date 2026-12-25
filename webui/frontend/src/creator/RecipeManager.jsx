import React, { useRef, useState } from "react";
import { toast } from "../shared/api.js";
import { getWorkflow } from "../shared/workflows.js";
import { useI18n } from "../i18n/i18n.jsx";

const STORAGE_KEY = "tela-webui-recipes-v1";

export function readRecipes() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeRecipes(recipes) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(recipes));
    return true;
  } catch {
    return false;
  }
}

function recipeTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

function downloadRecipes(recipes) {
  const payload = {
    format: "tela-webui-recipes",
    version: 1,
    exported_at: new Date().toISOString(),
    recipes,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  anchor.href = url;
  anchor.download = `tela-recipes-${stamp}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function RecipeManager({ recipes = [], creative, loras, onSave, onApply, onDelete, onImport }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const importRef = useRef(null);
  const selectedLoras = [...loras.values()].filter((entry) => entry.checked).length;

  const save = () => {
    const value = name.trim();
    onSave?.(value);
    setName("");
  };

  const exportAll = () => {
    if (!recipes.length) {
      toast("还没有可导出的配方。", "warning");
      return;
    }
    downloadRecipes(recipes);
    toast(`已导出 ${recipes.length} 个配方。`, "success", 3600);
  };

  const importFile = async (file) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : parsed?.recipes;
      if (!Array.isArray(list)) throw new Error("文件里没有 recipes 数组。");
      const valid = list.filter((item) => item && typeof item === "object" && item.creative && typeof item.creative === "object");
      if (!valid.length) throw new Error("没有找到有效的配方。");
      const result = onImport?.(valid);
      toast(`已导入 ${result?.imported ?? valid.length} 个配方${result?.replaced ? `，覆盖 ${result.replaced} 个同名配方` : ""}。`, "success", 5200);
    } catch (error) {
      toast(`导入失败：${error.message}`, "error", 6000);
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  };

  return (
    <details className="recipe-manager">
      <summary>
        <span>我的配方</span>
        <small>保存当前整套参数，随时一键套用</small>
        <span className="recipe-count">{recipes.length}</span>
      </summary>
      <div className="recipe-body">
        <div className="recipe-save-row">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") save(); }}
            placeholder={`例如：${getWorkflow(creative.workflow || "text").shortTitle} · ${creative.precision?.toUpperCase() || "INT8"} ${creative.steps}步`}
          />
          <button type="button" className="mini-button accent-outline" onClick={save}>{t("保存当前")}</button>
          <button type="button" className="mini-button" onClick={exportAll}
            title={t("导出全部配方为 JSON")} aria-label={t("导出全部配方为 JSON")}>{t("导出")}</button>
          <button type="button" className="mini-button" onClick={() => importRef.current?.click()}
            title={t("从 JSON 导入配方")} aria-label={t("从 JSON 导入配方")}>{t("导入")}</button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(event) => importFile(event.target.files?.[0])}
          />
        </div>
        {recipes.length === 0 ? (
          <div className="recipe-empty">还没有保存的配方。调好模型、步数、采样参数后，点「保存当前」即可。</div>
        ) : (
          <div className="recipe-list">
            {recipes.map((recipe) => {
              const flow = getWorkflow(recipe.creative?.workflow || "text");
              const precision = String(recipe.creative?.precision || "int8").toUpperCase();
              const steps = recipe.creative?.steps || 6;
              const loraCount = Array.isArray(recipe.loras) ? recipe.loras.length : 0;
              return (
                <div className="recipe-row" key={recipe.id}>
                  <div className="recipe-row-main">
                    <strong title={recipe.name}>{recipe.name}</strong>
                    <span>
                      {flow.shortTitle} · {precision} · {steps}步 · {loraCount} 个 LoRA
                      {recipe.created_at ? ` · ${recipeTime(recipe.created_at)}` : ""}
                    </span>
                  </div>
                  <div className="recipe-actions">
                    <button type="button" className="mini-button" onClick={() => onApply?.(recipe)}>套用</button>
                    <button type="button" className="mini-button danger-button" onClick={() => onDelete?.(recipe.id)}>删除</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="recipe-foot">
          当前将保存：{getWorkflow(creative.workflow || "text").shortTitle} · {creative.steps}步 · {selectedLoras} 个已勾选 LoRA
        </div>
      </div>
    </details>
  );
}
