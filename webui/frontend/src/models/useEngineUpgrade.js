import { useCallback, useEffect, useState } from "react";
import { api, postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";

export function useEngineUpgrade() {
  const { t } = useI18n();
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeInfo, setUpgradeInfo] = useState(null);

  const loadUpgrade = useCallback(async (force = false) => {
    const payload = await api(`/api/engine/upgrade${force ? "?refresh=1" : ""}`);
    setUpgradeInfo(payload);
    return payload;
  }, []);

  useEffect(() => {
    if (!upgradeOpen) return undefined;
    loadUpgrade().catch(() => {});
    const timer = window.setInterval(() => loadUpgrade().catch(() => {}), 2000);
    return () => window.clearInterval(timer);
  }, [upgradeOpen, loadUpgrade]);

  const startUpgrade = async () => {
    if (!upgradeInfo?.url || !upgradeInfo?.sha256) return;
    try {
      await postJson("/api/engine/upgrade", {
        url: upgradeInfo.url,
        sha256: upgradeInfo.sha256,
        size: upgradeInfo.size,
      });
      toast(t("引擎升级已开始，请等待下载与校验完成。"), "success");
      await loadUpgrade();
    } catch (error) {
      toast(t(error.message), "error", 6500);
    }
  };

  return { upgradeOpen, setUpgradeOpen, upgradeInfo, setUpgradeInfo, loadUpgrade, startUpgrade };
}
