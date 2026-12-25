import { useState } from "react";
import { readSettingsOpen } from "./dramaParts.jsx";

/** D4：列表 / 分集 / 素材弹窗与确认框状态归位，避免 DramaStudio 顶层堆积。 */
export function useDramaDialogs() {
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectBusy, setNewProjectBusy] = useState(false);
  const [inheritAssets, setInheritAssets] = useState(true);
  const [inheritSource, setInheritSource] = useState(null);
  const [newDialogMode, setNewDialogMode] = useState("series");
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(readSettingsOpen);
  const [assetPreview, setAssetPreview] = useState(null);
  const [assetLibraryTarget, setAssetLibraryTarget] = useState(null);
  return {
    newProjectOpen, setNewProjectOpen,
    newProjectName, setNewProjectName,
    newProjectBusy, setNewProjectBusy,
    inheritAssets, setInheritAssets,
    inheritSource, setInheritSource,
    newDialogMode, setNewDialogMode,
    confirmDialog, setConfirmDialog,
    settingsOpen, setSettingsOpen,
    assetPreview, setAssetPreview,
    assetLibraryTarget, setAssetLibraryTarget,
  };
}
