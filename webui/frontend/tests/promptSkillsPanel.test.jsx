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
});
