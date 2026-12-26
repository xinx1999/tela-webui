import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api, postJson } from "../src/shared/api.js";
import { PromptSkillsPanel } from "../src/settings/PromptSkillsPanel.jsx";

const SKILLS = [{
  id: "base.language",
  name: "输出语言",
  version: "1.0.0",
  layer: "base",
  priority: 11,
  enabled: true,
  modes: [],
  workflows: [],
  languages: [],
  when_all: [],
  when_any: [],
  constraints: { max_chars: 7000 },
  issue_messages: { output_language_wrong: "输出语言错误：{language_label}" },
  body: "正文必须使用 {{language_label}}。",
  source: "builtin",
}];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("提示词技能面板的守卫约束与 issue 文案编辑", () => {
  it("把 constraints 与 issue_messages 作为 JSON 对象提交保存", async () => {
    api.mockResolvedValue({ skills: SKILLS, skill_version: "skills-1" });
    postJson.mockImplementation(async (_url, body) => ({
      skills: [{ ...SKILLS[0], ...body, source: "user" }],
    }));
    const { container } = render(<PromptSkillsPanel />);
    await waitFor(() => expect(container.querySelector(".prompt-skills-select")).toBeTruthy());
    fireEvent.click(container.querySelector(".prompt-skills-select"));
    fireEvent.click(screen.getByText("守卫约束与校验文案（JSON）"));
    const constraints = document.getElementById("skill-constraints");
    const messages = document.getElementById("skill-issue-messages");
    expect(JSON.parse(constraints.value)).toEqual({ max_chars: 7000 });
    expect(JSON.parse(messages.value)).toEqual({ output_language_wrong: "输出语言错误：{language_label}" });

    fireEvent.change(constraints, { target: { value: '{"max_chars": 300}' } });
    fireEvent.change(messages, { target: { value: '{"output_language_wrong": "自定义语言错误"}' } });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));
    await waitFor(() => expect(postJson).toHaveBeenCalledWith(
      "/api/prompt/skills/save",
      expect.objectContaining({
        constraints: { max_chars: 300 },
        issue_messages: { output_language_wrong: "自定义语言错误" },
      })
    ));
  });

  it("JSON 非法时不提交请求并给出提示", async () => {
    api.mockResolvedValue({ skills: SKILLS, skill_version: "skills-1" });
    const { container } = render(<PromptSkillsPanel />);
    await waitFor(() => expect(container.querySelector(".prompt-skills-select")).toBeTruthy());
    fireEvent.click(container.querySelector(".prompt-skills-select"));
    fireEvent.click(screen.getByText("守卫约束与校验文案（JSON）"));
    fireEvent.change(document.getElementById("skill-constraints"), { target: { value: "{bad" } });
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("不是有效的 JSON"));
    expect(postJson).not.toHaveBeenCalled();
  });

  it("已弃用的用户技能会提示替代 ID 并禁止重新启用", async () => {
    const deprecated = {
      ...SKILLS[0],
      id: "task.optimize.base",
      name: "旧优化任务",
      source: "user",
      deprecated: true,
      replacement: "task.base",
    };
    api.mockResolvedValue({ skills: [deprecated], skill_version: "skills-2" });
    const { container } = render(<PromptSkillsPanel />);
    await waitFor(() => expect(container.querySelector(".prompt-skills-select")).toBeTruthy());
    fireEvent.click(container.querySelector(".prompt-skills-select"));

    expect(screen.getByText("已弃用")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("task.base");
    expect(screen.getByLabelText("启用（总开关）").disabled).toBe(true);
    expect(screen.getByLabelText("加入自动匹配").disabled).toBe(true);
    expect(screen.getByRole("button", { name: "保存技能" }).disabled).toBe(true);
  });

  it("从 GitHub 导入技能时提交链接并展示转换提示", async () => {
    const imported = { ...SKILLS[0], id: "custom.camera", name: "镜头规则", source: "user", auto_apply: false };
    api.mockResolvedValue({ skills: SKILLS, skill_version: "skills-1" });
    postJson.mockResolvedValue({
      skills: [imported],
      skill: imported,
      warnings: ["已自动补齐本项目所需的 frontmatter 字段。"],
    });
    const { container } = render(<PromptSkillsPanel />);
    await waitFor(() => expect(container.querySelector(".prompt-skills-select")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "从 GitHub 导入" }));
    fireEvent.change(screen.getByPlaceholderText(/github.com\/owner\/repo/), {
      target: { value: "https://github.com/owner/repo/blob/main/SKILL.md" },
    });
    fireEvent.change(screen.getByPlaceholderText("custom.my-skill"), {
      target: { value: "custom.camera" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入技能" }));

    await waitFor(() => expect(postJson).toHaveBeenCalledWith(
      "/api/prompt/skills/import",
      { source: "https://github.com/owner/repo/blob/main/SKILL.md", id: "custom.camera", auto_apply: false }
    ));
    await waitFor(() => expect(screen.getByText("已自动补齐本项目所需的 frontmatter 字段。")).toBeTruthy());
    expect(screen.getAllByText("镜头规则").length).toBeGreaterThan(0);
    expect(screen.getByText("仅手动")).toBeTruthy();
  });

  it("编辑用户技能时可切换自动匹配开关并随保存提交", async () => {
    const userSkill = { ...SKILLS[0], id: "custom.opt-in", name: "手动技能", source: "user", auto_apply: false };
    api.mockResolvedValue({ skills: [userSkill], skill_version: "skills-2" });
    postJson.mockResolvedValue({ skills: [{ ...userSkill, auto_apply: true }] });
    const { container } = render(<PromptSkillsPanel />);
    await waitFor(() => expect(container.querySelector(".prompt-skills-select")).toBeTruthy());
    fireEvent.click(container.querySelector(".prompt-skills-select"));

    const autoBox = screen.getByLabelText("加入自动匹配");
    expect(autoBox.checked).toBe(false);
    fireEvent.click(autoBox);
    fireEvent.click(screen.getByRole("button", { name: "保存技能" }));
    await waitFor(() => expect(postJson).toHaveBeenCalledWith(
      "/api/prompt/skills/save",
      expect.objectContaining({ id: "custom.opt-in", auto_apply: true })
    ));
  });
});
