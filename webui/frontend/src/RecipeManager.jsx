import React, { useState } from "react";
import { getWorkflow } from "./workflows.js";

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

export function RecipeManager({ recipes = [], creative, loras, onSave, onApply, onDelete }) {
  const [name, setName] = useState("");
  const selectedLoras = [...loras.values()].filter((entry) => entry.checked).length;

  const save = () => {
    const value = name.trim();
    onSave?.(value);
    setName("");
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
          <button type="button" className="mini-button accent-outline" onClick={save}>保存当前</button>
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
