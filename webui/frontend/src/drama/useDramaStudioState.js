import { useState } from "react";
import { isValidDramaTab } from "../shared/dramaRoute.js";

/**
 * DramaStudio 的状态按领域归组（纯状态声明，默认值与 setter 名称保持不变）。
 *
 * - 库与持久化：项目列表、系列库、当前项目、加载/保存/脏标记与保存错误。
 * - 渲染与预检：任务忙碌表、提交预检、参数检查、拆镜数量、关键帧试拍、删除撤销缓冲。
 * - 导航：列表/详情/分集视图、当前系列、当前页签、系列资产跳转令牌。
 */
export function useDramaLibraryState() {
  const [projects, setProjects] = useState([]);
  const [seriesLibrary, setSeriesLibrary] = useState([]);
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [seriesSyncError, setSeriesSyncError] = useState("");
  return {
    projects, setProjects,
    seriesLibrary, setSeriesLibrary,
    project, setProject,
    loading, setLoading,
    saving, setSaving,
    dirty, setDirty,
    saveError, setSaveError,
    seriesSyncError, setSeriesSyncError,
  };
}

export function useDramaRenderState() {
  const [busy, setBusy] = useState({});
  const [preflight, setPreflight] = useState(null);
  const [renderCheck, setRenderCheck] = useState({ loading: false, issues: [] });
  const [splitCount, setSplitCount] = useState(4);
  const [keyframing, setKeyframing] = useState(false);
  // T0.4：单镜删除后的 8 秒撤销缓冲区（仅内存，不持久化）。
  const [undoDelete, setUndoDelete] = useState(null);
  return {
    busy, setBusy,
    preflight, setPreflight,
    renderCheck, setRenderCheck,
    splitCount, setSplitCount,
    keyframing, setKeyframing,
    undoDelete, setUndoDelete,
  };
}

export function useDramaNavigationState(initialRoute = {}) {
  // T1.2：初始视图/页签来自 #hash 路由（#/drama?series=… / #/drama?project=…&tab=…）。
  const [view, setView] = useState(() => (
    initialRoute.project ? "detail" : initialRoute.series ? "episodes" : "list"
  ));
  const [activeSeries, setActiveSeries] = useState(initialRoute.series || "");
  const [activeTab, setActiveTab] = useState(() => (
    isValidDramaTab(initialRoute.tab) ? initialRoute.tab : "script"
  ));
  // T3.7：剧本页「去编辑」跳到 系列资产·剧情状态 子页的令牌。
  const [assetsJump, setAssetsJump] = useState({ sub: "", seq: 0 });
  return {
    view, setView,
    activeSeries, setActiveSeries,
    activeTab, setActiveTab,
    assetsJump, setAssetsJump,
  };
}
