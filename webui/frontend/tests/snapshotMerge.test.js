import { describe, expect, it } from "vitest";
import { mergeSnapshots } from "../src/shared/snapshotMerge.js";

describe("optimistic save snapshot merge", () => {
  it("keeps independent object edits from both tabs", () => {
    const base = { title: "旧标题", style: "冷色", rev: 2 };
    const remote = { title: "另一窗口标题", style: "冷色", rev: 3 };
    const local = { title: "旧标题", style: "暖色", rev: 2 };
    const result = mergeSnapshots(base, remote, local);
    expect(result.value).toMatchObject({ title: "另一窗口标题", style: "暖色", rev: 3 });
    expect(result.conflicts).toEqual([]);
  });

  it("merges keyed arrays without dropping additions from either side", () => {
    const base = { shots: [{ id: "a", prompt: "A" }] };
    const remote = { shots: [{ id: "a", prompt: "A" }, { id: "r", prompt: "R" }] };
    const local = { shots: [{ id: "a", prompt: "A" }, { id: "l", prompt: "L" }] };
    const result = mergeSnapshots(base, remote, local);
    expect(result.value.shots.map((shot) => shot.id)).toEqual(["a", "l", "r"]);
  });

  it("records same-field conflicts and keeps the current tab value", () => {
    const result = mergeSnapshots(
      { title: "旧标题", rev: 1 },
      { title: "远端标题", rev: 2 },
      { title: "本地标题", rev: 1 },
    );
    expect(result.value).toMatchObject({ title: "本地标题", rev: 2 });
    expect(result.conflicts).toContain("$.title");
  });
});
