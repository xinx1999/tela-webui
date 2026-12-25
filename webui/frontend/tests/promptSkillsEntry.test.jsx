import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/layout/HardwareDock.jsx", () => ({ HardwareDock: () => null }));
vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api } from "../src/shared/api.js";
import { I18nProvider } from "../src/i18n/i18n.jsx";
import { Topbar } from "../src/layout/Topbar.jsx";
import { PromptSkillsModal } from "../src/settings/PromptSkillsModal.jsx";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("提示词技能独立入口", () => {
  it("设置下拉直接提供提示词技能入口", () => {
    const onOpenPromptSkills = vi.fn();
    const view = render(
      <I18nProvider>
        <Topbar
          system={{}}
          models={{ checkpoints: [] }}
          onOpenPromptSkills={onOpenPromptSkills}
          settings={{}}
        />
      </I18nProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "设置" }));
    const item = view.getByRole("menuitem", { name: /提示词技能/ });
    expect(item).toBeTruthy();
    fireEvent.click(item);
    expect(onOpenPromptSkills).toHaveBeenCalledTimes(1);
  });

  it("独立弹窗加载技能面板并可关闭", async () => {
    api.mockResolvedValue({ skills: [], skill_version: "skills-0" });
    const onClose = vi.fn();
    const view = render(<PromptSkillsModal onClose={onClose} />);

    expect(view.getByRole("dialog", { name: "提示词技能（Skill）" })).toBeTruthy();
    await screen.findByText("新建技能");
    fireEvent.click(view.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
