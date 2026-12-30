import { useCallback } from "react";
import { api, postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import { saveSnapshotWithMerge } from "../shared/optimisticSave.js";
import {
  canvasExportFilename,
  canvasExportPayload,
  parseCanvasImport,
} from "./canvasExport.js";
import { readLastVisit, writeLastVisit } from "./canvasStorage.js";

/**
 * 画布项目操作：标题提交、新建/切换/删除项目、导入导出与列表重命名/删除。
 *
 * 从 CanvasPage 抽出的逻辑块；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useCanvasProjects({
  projectRef,
  savedSnapshotRef,
  listRenameDraftRef,
  projectId,
  creating,
  projects,
  titleDraft,
  setTitleDraft,
  setCreating,
  setProjects,
  setConfirmDelete,
  setRenamingListId,
  setListRenameDraft,
  setConfirmDeleteListId,
  setProject,
  flushPendingSave,
  selectProject,
  persistProject,
  mutateProject,
}) {
  const { t } = useI18n();
  // ---------- 项目操作 ----------
  const commitTitle = () => {
    const current = projectRef.current;
    if (!current) return;
    const value = titleDraft.trim();
    if (!value) {
      setTitleDraft(current.title || t("未命名画布"));
      return;
    }
    if (value !== current.title) mutateProject({ ...current, title: value });
  };

  const createProject = async () => {
    if (creating) return;
    const flushed = await flushPendingSave();
    if (!flushed) return;
    setCreating(true);
    try {
      const created = await postJson("/api/canvas/projects", { title: t("未命名画布") });
      setProjects((previous) => [created, ...previous.filter((item) => item.id !== created.id)]);
      selectProject(created);
      toast(t("已新建画布，点底部工具栏开始添加卡片。"), "success", 3600);
    } catch (error) {
      toast(t("新建画布失败：{error}", { error: t(error.message) }), "error", 6500);
    } finally {
      setCreating(false);
    }
  };

  const exportCanvas = useCallback(() => {
    const current = projectRef.current;
    if (!current) return;
    const text = JSON.stringify(canvasExportPayload(current, t("未命名画布")), null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = canvasExportFilename(current.title, t("未命名画布"));
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("已导出「{title}」的 JSON 备份。", { title: t(current.title || "未命名画布") }), "success", 3600);
  }, [projectRef, t]);

  const importCanvasText = useCallback(async (text) => {
    const parsed = parseCanvasImport(text, t("导入的画布"));
    if (!parsed.ok) {
      toast(t("导入失败：{error}", { error: t(parsed.error) }), "error", 6000);
      return null;
    }
    const flushed = await flushPendingSave();
    if (!flushed) return null;
    setCreating(true);
    try {
      const created = await postJson("/api/canvas/projects", parsed.project);
      setProjects((previous) => [created, ...previous.filter((item) => item.id !== created.id)]);
      selectProject(created);
      toast(t("已导入「{title}」为新画布。", { title: t(created.title || "导入的画布") }), "success", 4200);
      return created;
    } catch (error) {
      toast(t("导入画布失败：{error}", { error: t(error.message) }), "error", 6500);
      return null;
    } finally {
      setCreating(false);
    }
  }, [flushPendingSave, selectProject, setCreating, setProjects, t]);

  const handleImportPicked = useCallback(async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      await importCanvasText(text);
    } catch (error) {
      toast(t("读取导入文件失败：{error}", { error: t(error.message) }), "error", 6500);
    }
  }, [importCanvasText, t]);

  const onSwitchProject = async (event) => {
    const nextId = event.target.value;
    if (!nextId || nextId === projectId) return;
    const target = projects.find((item) => item.id === nextId);
    if (!target) return;
    const flushed = await flushPendingSave();
    if (!flushed) return;
    selectProject(target);
  };

  const confirmDeleteProject = async () => {
    const current = projectRef.current;
    if (!current) return;
    const flushed = await flushPendingSave();
    if (!flushed) {
      setConfirmDelete(false);
      return;
    }
    try {
      await api(`/api/canvas/projects/${encodeURIComponent(current.id)}`, { method: "DELETE" });
      const remaining = projects.filter((item) => item.id !== current.id);
      setProjects(remaining);
      setConfirmDelete(false);
      toast(t("画布项目已删除，已生成的作品仍保留在作品库。"), "success", 4200);
      selectProject(remaining[0] || null);
    } catch (error) {
      toast(t("删除画布失败：{error}", { error: t(error.message) }), "error", 6500);
    }
  };

  const retrySave = () => {
    const current = projectRef.current;
    if (current?.id) persistProject(current);
  };

  // ---------- 列表模式操作 ----------
  const showProjectList = async () => {
    const flushed = await flushPendingSave();
    if (!flushed) return;
    // 回到列表时保留「最近使用」记录，下次进入画布仍可直接回到刚才的画布。
    selectProject(null, { clearVisit: false });
  };

  const commitListRename = async (item) => {
    const value = listRenameDraftRef.current.trim();
    setRenamingListId("");
    listRenameDraftRef.current = "";
    setListRenameDraft("");
    if (!value || value === item.title) return;
    try {
      const result = await saveSnapshotWithMerge(
        `/api/canvas/projects/${encodeURIComponent(item.id)}`,
        { ...item, title: value },
        item,
      );
      const updated = result.saved;
      setProjects((previous) => previous.map((entry) => (entry.id === item.id ? updated : entry)));
      if (projectRef.current?.id === item.id) {
        const next = { ...projectRef.current, title: updated.title, rev: updated.rev, updated_at: updated.updated_at };
        projectRef.current = next;
        savedSnapshotRef.current = next;
        setProject(next);
        setTitleDraft(updated.title);
      }
      if (result.conflicts.length) {
        toast(t("画布名称已在其他窗口修改，已合并 {n} 处冲突。", { n: result.conflicts.length }), "warning", 7000);
      }
      toast(t("画布名称已更新。"), "success", 2600);
    } catch (error) {
      toast(t("重命名画布失败：{error}", { error: t(error.message) }), "error", 5600);
    }
  };

  const deleteListProject = async (id) => {
    const item = projects.find((entry) => entry.id === id);
    if (!item) return;
    try {
      await api(`/api/canvas/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      setProjects((previous) => previous.filter((entry) => entry.id !== id));
      if (readLastVisit() === id) writeLastVisit("");
      setConfirmDeleteListId("");
      toast(t("画布项目已删除，已生成的作品仍保留在作品库。"), "success", 4200);
    } catch (error) {
      toast(t("删除画布失败：{error}", { error: t(error.message) }), "error", 6500);
    }
  };

  return {
    commitTitle,
    createProject,
    exportCanvas,
    importCanvasText,
    handleImportPicked,
    onSwitchProject,
    confirmDeleteProject,
    retrySave,
    showProjectList,
    commitListRename,
    deleteListProject,
  };
}
