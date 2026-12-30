import { useCallback, useState } from "react";
import { basename, normalizeMegapixels, toast, uploadPreviewUrl } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import { getWorkflow } from "../shared/workflows.js";
import { readRecipes, writeRecipes } from "./RecipeManager.jsx";

export function useCreatorRecipes({
  defaults,
  creative,
  setCreative,
  setLoras,
  refs,
  setRefs,
  firstFrame,
  setFirstFrame,
  lastFrame,
  setLastFrame,
  modelLoras,
  selectedLoras,
  setStep,
  setView,
}) {
  const { t } = useI18n();
  const [recipes, setRecipes] = useState(() => readRecipes());

  const persistRecipes = useCallback((next) => {
    setRecipes(next);
    if (!writeRecipes(next)) {
      toast(t("浏览器存储不可用，配方仅保留到本次会话结束。"), "warning", 5000);
    }
  }, [t]);

  const saveRecipe = useCallback((label) => {
    const flow = getWorkflow(creative.workflow || "text");
    const fallbackName = `${flow.shortTitle} · ${String(creative.precision || "int4").toUpperCase()} ${creative.steps}步`;
    const recipe = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: String(label || "").trim() || fallbackName,
      created_at: new Date().toISOString(),
      creative: { ...creative },
      loras: selectedLoras.map((item) => ({ ...item })),
      refs: refs.map((item) => ({
        path: item.path,
        name: item.name,
        kind: item.kind,
        url: uploadPreviewUrl(item.path, item.url),
      })),
      firstFrame: firstFrame ? {
        path: firstFrame.path,
        name: firstFrame.name,
        url: uploadPreviewUrl(firstFrame.path, firstFrame.url),
      } : null,
      lastFrame: lastFrame ? {
        path: lastFrame.path,
        name: lastFrame.name,
        url: uploadPreviewUrl(lastFrame.path, lastFrame.url),
      } : null,
    };
    persistRecipes([recipe, ...recipes].slice(0, 30));
    toast(t("已保存配方「{name}」。", { name: recipe.name }), "success", 4200);
  }, [creative, firstFrame, lastFrame, persistRecipes, recipes, refs, selectedLoras, t]);

  const applyRecipe = useCallback((recipe) => {
    if (!recipe?.creative) return;
    const savedLoras = Array.isArray(recipe.loras) ? recipe.loras : [];
    const nextLoras = new Map();
    for (const item of modelLoras) {
      const entry = savedLoras.find((candidate) => candidate.path === item.path);
      nextLoras.set(item.path, {
        checked: Boolean(entry),
        strength: entry?.strength ?? 1,
        modifier: entry?.modifier || "",
        sigma: entry?.sigma || "",
        blocks: entry?.blocks || "",
      });
    }
    const missing = savedLoras.filter((entry) => !modelLoras.some((item) => item.path === entry.path)).length;
    const recipeMode = recipe.creative.mode || defaults.mode;
    setCreative({
      ...defaults,
      ...recipe.creative,
      megapixels: normalizeMegapixels(recipeMode, recipe.creative.megapixels),
    });
    setLoras(nextLoras);
    setRefs((Array.isArray(recipe.refs) ? recipe.refs : []).map((item) => ({
      path: item.path || "",
      name: item.name || basename(item.path || ""),
      kind: item.kind || "image",
      url: uploadPreviewUrl(item.path, item.url),
    })));
    setFirstFrame(recipe.firstFrame ? {
      ...recipe.firstFrame,
      url: uploadPreviewUrl(recipe.firstFrame.path, recipe.firstFrame.url),
    } : null);
    setLastFrame(recipe.lastFrame ? {
      ...recipe.lastFrame,
      url: uploadPreviewUrl(recipe.lastFrame.path, recipe.lastFrame.url),
    } : null);
    setStep(5);
    setView("create");
    toast(
      missing
        ? t("已套用配方「{name}」，但有 {missing} 个 LoRA 不在当前目录，已跳过。", { name: recipe.name, missing })
        : t("已套用配方「{name}」。", { name: recipe.name }),
      missing ? "warning" : "success",
      5200
    );
    document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
  }, [defaults, modelLoras, setCreative, setFirstFrame, setLastFrame, setLoras, setRefs, setStep, setView, t]);

  const importRecipes = useCallback((incoming) => {
    const valid = (Array.isArray(incoming) ? incoming : []).filter(
      (item) => item && typeof item === "object" && item.creative && typeof item.creative === "object"
    );
    if (!valid.length) return { imported: 0, replaced: 0 };
    const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
    let imported = 0;
    let replaced = 0;
    for (const recipe of valid) {
      const existingId = recipe.id && byId.has(recipe.id) ? recipe.id : "";
      const nextId = existingId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const next = {
        ...recipe,
        id: nextId,
        name: String(recipe.name || "").trim() || `导入配方 ${imported + replaced + 1}`,
        created_at: recipe.created_at || new Date().toISOString(),
      };
      if (existingId) replaced += 1;
      else imported += 1;
      byId.set(nextId, next);
    }
    persistRecipes([...byId.values()].slice(0, 100));
    return { imported, replaced };
  }, [recipes, persistRecipes]);

  const deleteRecipe = useCallback((id) => {
    persistRecipes(recipes.filter((recipe) => recipe.id !== id));
    toast(t("配方已删除。"), "success", 3200);
  }, [persistRecipes, recipes, t]);

  return { recipes, saveRecipe, applyRecipe, importRecipes, deleteRecipe };
}
