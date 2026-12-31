import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiDramaDraftDialog, DramaEpisodes, EpisodeCard, ScriptPanel, ShotCard } from "../src/drama/dramaParts.jsx";
import {
  buildStoryboardFromTemplate,
  ensureShotIds,
  splitStoryboardFromPrompt,
} from "../src/storyboard/storyboard.js";

afterEach(() => cleanup());

const SHOT = {
  id: "shot-1",
  prompt: "她推门走进办公室。",
  seconds: 5,
  status: "draft",
};

describe("短剧单镜 AI 优化入口", () => {
  it("调用 onOptimize 并只把建议写回本镜 prompt", async () => {
    const onChange = vi.fn();
    const onOptimize = vi.fn(async () => "她缓缓推门走进办公室，镜头跟移，脚步声回响。");
    const view = render(
      <ShotCard
        index={0}
        total={1}
        shot={SHOT}
        characters={[]}
        scenes={[]}
        onChange={onChange}
        onOptimize={onOptimize}
      />
    );
    fireEvent.click(view.container.querySelector(".drama-shot-toggle"));
    const button = view.getByRole("button", { name: "AI 优化本镜" });
    fireEvent.click(button);
    await waitFor(() => expect(view.container.querySelector(".drama-shot-ai-preview")).toBeTruthy());
    expect(onOptimize).toHaveBeenCalledWith("shot-1", "optimize");
    expect(view.container.querySelector(".drama-shot-ai-preview pre").textContent)
      .toBe("她缓缓推门走进办公室，镜头跟移，脚步声回响。");
    fireEvent.click(view.getByRole("button", { name: "应用建议" }));
    expect(onChange).toHaveBeenCalledWith({ prompt: "她缓缓推门走进办公室，镜头跟移，脚步声回响。" });
  });

  it("一句话生成使用 generate 模式，并展示接口错误", async () => {
    const onOptimize = vi.fn(async () => { throw new Error("AI 模型接口不可用"); });
    const view = render(
      <ShotCard
        index={0}
        total={1}
        shot={SHOT}
        characters={[]}
        scenes={[]}
        onChange={() => {}}
        onOptimize={onOptimize}
      />
    );
    fireEvent.click(view.container.querySelector(".drama-shot-toggle"));
    fireEvent.click(view.getByRole("button", { name: "AI 一句话生成" }));
    await waitFor(() => expect(view.container.querySelector(".drama-shot-ai-error")).toBeTruthy());
    expect(onOptimize).toHaveBeenCalledWith("shot-1", "generate");
    expect(view.container.querySelector(".drama-shot-ai-error").textContent).toBe("AI 模型接口不可用");
  });
});

describe("短剧 AI 起稿与拆镜确认", () => {
  it("用灵感起点填入故事，并用视觉风格卡切换自定义风格", () => {
    const view = render(
      <AiDramaDraftDialog
        open
        onClose={() => {}}
        onGenerate={vi.fn()}
        onCreate={vi.fn()}
      />
    );

    fireEvent.click(view.getByRole("button", { name: "逆袭复仇" }));
    expect(view.getByLabelText("故事创意").value).toContain("收购协议");
    expect(view.getByRole("radio", { name: /真人电影感/ }).checked).toBe(true);
    const previewImages = view.container.querySelectorAll(".drama-ai-draft-style-art.has-image img");
    expect(previewImages).toHaveLength(8);
    expect(Array.from(previewImages).every((image) => (
      image.getAttribute("src")?.startsWith("/static/style-previews/")
    ))).toBe(true);
    expect(view.container.querySelectorAll(".tone-custom .drama-ai-draft-style-plus")).toHaveLength(1);

    fireEvent.click(view.getByRole("radio", { name: /自定义风格/ }));
    const customStyle = view.getByLabelText("自定义风格");
    fireEvent.change(customStyle, { target: { value: "冷色雨夜、低饱和胶片" } });
    expect(customStyle.value).toBe("冷色雨夜、低饱和胶片");
  });

  it("AI 起稿先展示草稿，用户确认后才创建项目", async () => {
    const draft = {
      title: "雨夜来电",
      logline: "刑警接到自己的预告电话",
      script: "雨夜，林夏走进咖啡馆。",
      style: "冷色写实",
      characters: [{ id: "character-1", name: "林夏" }],
      scenes: [{ id: "scene-1", name: "咖啡馆" }],
      shots: [
        {
          id: "shot-1",
          prompt: "林夏推门进入咖啡馆。",
          seconds: 5,
          character_ids: ["character-1"],
          scene_id: "scene-1",
        },
      ],
    };
    const onGenerate = vi.fn(async () => ({ draft, model: "draft-model" }));
    const onCreate = vi.fn(async () => {});
    const view = render(
      <AiDramaDraftDialog
        open
        onClose={() => {}}
        onGenerate={onGenerate}
        onCreate={onCreate}
      />
    );

    fireEvent.change(view.getByLabelText("故事创意"), {
      target: { value: "刑警在雨夜接到自己打来的电话" },
    });
    expect(view.getByRole("combobox", { name: "每集时长" }).textContent).toContain("60 秒");
    expect(view.getByText("10 集 · 约 10 分钟")).toBeTruthy();
    expect(view.getByText("约 10 镜 · 单镜 4–8 秒")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "生成短剧草稿" }));

    await waitFor(() => expect(view.getAllByText("刑警接到自己的预告电话").length).toBeGreaterThan(0));
    expect(onCreate).not.toHaveBeenCalled();
    expect(view.getByText("林夏推门进入咖啡馆。")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "创建并查看剧本" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({
      title: "雨夜来电",
      draft,
    }));
  });

  it("按集数、每集时长、风格和题材规划整部短剧，并只预览首集详细分镜", async () => {
    const draft = {
      title: "长安夜行",
      logline: "女捕快追查一桩牵动朝局的密室案",
      script: "第一集，长安雨夜。",
      style: "国风 3D 动画",
      genre: "古装权谋",
      aspect: "9:16",
      episode_count: 3,
      episode_seconds: 90,
      shots_per_episode: 12,
      episodes: [
        { number: 1, title: "雨夜密令", synopsis: "沈砚收到匿名密令。", hook: "密令落款竟是她自己。" },
        { number: 2, title: "旧案重启", synopsis: "沈砚重查十年前的宫门旧案。", hook: "证人称凶手早已死去。" },
        { number: 3, title: "宫门对峙", synopsis: "所有线索指向宫中权臣。", hook: "真正的幕后主使现身。" },
      ],
      characters: [{ id: "character-1", name: "沈砚" }],
      scenes: [{ id: "scene-1", name: "长安御街" }],
      shots: [{
        id: "shot-1",
        prompt: "沈砚撑伞穿过雨夜御街。",
        seconds: 5,
        character_ids: ["character-1"],
        scene_id: "scene-1",
      }],
    };
    const onGenerate = vi.fn(async () => ({ draft, model: "draft-model" }));
    const onCreate = vi.fn(async () => {});
    const view = render(
      <AiDramaDraftDialog
        open
        onClose={() => {}}
        onGenerate={onGenerate}
        onCreate={onCreate}
      />
    );

    fireEvent.change(view.getByLabelText("故事创意"), {
      target: { value: "女捕快在长安雨夜追查密室案" },
    });
    fireEvent.change(view.getByLabelText("集数"), { target: { value: "3" } });
    fireEvent.change(view.getByLabelText("题材与时代（可选）"), {
      target: { value: "古装权谋" },
    });
    fireEvent.click(view.getByRole("combobox", { name: "每集时长" }));
    fireEvent.click(screen.getByRole("option", { name: "90 秒 · 舒展" }));
    expect(view.getByText("3 集 · 约 4.5 分钟")).toBeTruthy();
    expect(view.getByText("约 12 镜 · 单镜 6–8 秒")).toBeTruthy();
    fireEvent.click(view.getByRole("radio", { name: /国风 3D 动画/ }));
    fireEvent.click(view.getByRole("button", { name: "生成短剧草稿" }));

    await waitFor(() => expect(onGenerate).toHaveBeenCalledWith({
      idea: "女捕快在长安雨夜追查密室案",
      episode_count: 3,
      episode_seconds: 90,
      shots_per_episode: 12,
      style: "国风 3D 动画",
      genre: "古装权谋",
      aspect: "9:16",
    }));
    expect(view.getByText("目标 90 秒/集")).toBeTruthy();
    expect(view.getByRole("region", { name: "分集规划" })).toBeTruthy();
    expect(view.getByText("第 2 集")).toBeTruthy();
    expect(view.getByText("旧案重启")).toBeTruthy();
    expect(view.getByText("证人称凶手早已死去。")).toBeTruthy();
    expect(view.getByText("第一集分镜")).toBeTruthy();
    expect(view.getByText("沈砚撑伞穿过雨夜御街。")).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "创建 3 集短剧" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({
      title: "长安夜行",
      draft,
    }));
  });

  it("AI 拆镜结果先显示预览，确认追加前不写回分镜", () => {
    const onApply = vi.fn();
    const onCancel = vi.fn();
    const view = render(
      <ScriptPanel
        script="林夏走进咖啡馆。"
        onChangeScript={() => {}}
        onSplit={() => {}}
        onAiSplit={() => {}}
        aiSplitting={false}
        splitCount={4}
        onChangeSplitCount={() => {}}
        onRenderAll={() => {}}
        busy={false}
        onPreviewKeyframes={() => {}}
        keyframing={false}
        stateCarry=""
        onChangeStateCarry={() => {}}
        characters={[{ id: "character-1", name: "林夏" }]}
        scenes={[{ id: "scene-1", name: "咖啡馆" }]}
        aiPreview={{
          model: "draft-model",
          shots: [{
            id: "shot-ai-1",
            prompt: "林夏推门进入咖啡馆。",
            seconds: 5,
            character_ids: ["character-1"],
            scene_id: "scene-1",
          }],
        }}
        onApplyAiSplit={onApply}
        onCancelAiSplit={onCancel}
      />
    );

    expect(view.getByRole("region", { name: "AI 分镜拆解预览" })).toBeTruthy();
    expect(view.getByText("林夏推门进入咖啡馆。")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "确认追加到分镜" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole("button", { name: "放弃预览" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("AI 本集扩写先展示剧本与分镜预览，确认前不写入当前集", () => {
    const onExpand = vi.fn();
    const onApply = vi.fn();
    const onCancel = vi.fn();
    const view = render(
      <ScriptPanel
        script="第二集梗概：重查十年前旧案。"
        onChangeScript={() => {}}
        onSplit={() => {}}
        onAiSplit={() => {}}
        aiSplitting={false}
        splitCount={6}
        onChangeSplitCount={() => {}}
        onRenderAll={() => {}}
        busy={false}
        onPreviewKeyframes={() => {}}
        keyframing={false}
        stateCarry=""
        onChangeStateCarry={() => {}}
        canExpandEpisode
        onAiExpandEpisode={onExpand}
        aiEpisodeExpanding={false}
        aiEpisodePreview={{
          projectId: "episode-2",
          episodeNumber: 2,
          title: "旧案重启",
          script: "第二集，沈砚带伤重查旧案。",
          model: "episode-model",
          shots: [{
            id: "shot-episode-2",
            prompt: "沈砚在御街翻看旧案卷宗。",
            seconds: 5,
            character_ids: ["character-1"],
            scene_id: "scene-1",
          }],
        }}
        onApplyAiEpisode={onApply}
        onCancelAiEpisode={onCancel}
        characters={[{ id: "character-1", name: "沈砚" }]}
        scenes={[{ id: "scene-1", name: "长安御街" }]}
      />
    );

    fireEvent.click(view.getByRole("button", { name: "AI 扩写本集" }));
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(view.getByRole("region", { name: "AI 本集扩写预览" })).toBeTruthy();
    expect(view.getByText("第二集，沈砚带伤重查旧案。")).toBeTruthy();
    expect(view.getByText("沈砚在御街翻看旧案卷宗。")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "确认应用到本集" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getAllByRole("button", { name: "放弃预览" })[0]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("分镜稳定 id (E3)", () => {
  it("新建镜头都带唯一 id，旧数据读取时补齐 id", () => {
    const fromTemplate = buildStoryboardFromTemplate({ templateId: "storyboard", totalSeconds: 24 });
    const fromPrompt = splitStoryboardFromPrompt("甲||乙||丙", 24);
    const all = [...fromTemplate.shots, ...fromPrompt];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((shot) => typeof shot.id === "string" && shot.id.length > 0)).toBe(true);
    expect(new Set(all.map((shot) => shot.id)).size).toBe(all.length);

    const legacy = [{ prompt: "旧一", seconds: 5 }, { prompt: "旧二", seconds: 5 }];
    const migrated = ensureShotIds(legacy);
    expect(migrated.every((shot) => typeof shot.id === "string" && shot.id.length > 0)).toBe(true);
    expect(migrated[0].id).not.toBe(migrated[1].id);
    expect(ensureShotIds(migrated)).toBe(migrated);
  });
});

describe("短剧分集卡缩略图与状态 (B8)", () => {
  it("用首镜 jobId 请求缩略图，展示已生成进度；未传 onDelete 时不渲染删除按钮", () => {
    const project = {
      id: "ep-1",
      episodeLabel: "第一集",
      status: "draft",
      shots: [
        { id: "s1", job_id: "job-shot-1", output_url: "/api/output/1", seconds: 5, status: "completed" },
        { id: "s2", job_id: "job-shot-2", seconds: 5, status: "failed" },
        { id: "s3", seconds: 5, status: "draft" },
      ],
    };
    const view = render(<EpisodeCard project={project} onOpen={() => {}} />);
    const thumb = view.container.querySelector(".drama-episode-thumb");
    expect(thumb).toBeTruthy();
    expect(thumb.getAttribute("data-thumb")).toBe("job-shot-1");
    expect(thumb.querySelector("img")?.getAttribute("src")).toContain("w=440");
    expect(view.container.querySelector(".drama-episode-progress").getAttribute("aria-valuenow")).toBe("1");
    expect(view.container.textContent).toContain("已生成 1 / 3 镜");
    expect(view.container.querySelector(".drama-status-dot")).toBeTruthy();
    expect(view.container.querySelector(".drama-episode-delete")).toBeNull();
  });

  it("无成片时给出差异化占位（集号大字 + 阶段），不回退角色参考图", () => {
    const view = render(
      <EpisodeCard
        project={{ id: "ep-2", episodeLabel: "第二集", status: "draft", shots: [] }}
        onOpen={() => {}}
      />
    );
    const placeholder = view.container.querySelector(".drama-episode-cover-placeholder");
    expect(placeholder).toBeTruthy();
    expect(placeholder.textContent).toContain("第二集");
    expect(placeholder.textContent).toContain("待资产");
    expect(view.container.querySelector(".drama-episode-thumb")).toBeNull();
  });


  it("T4.1 复查：有整集成片时封面渲染视频帧预览（Thumb 视频 URL）", () => {
    const view = render(
      <EpisodeCard
        project={{
          id: "ep-film", episodeLabel: "第五集", status: "rendered",
          characters: [{ id: "c1", name: "林夏", ref_url: "/c.png" }],
          shots: [{ id: "s1", seconds: 5, status: "draft" }],
          render_output_url: "/api/output/drama/final-5.mp4",
        }}
        onOpen={() => {}}
      />
    );
    expect(view.container.querySelector(".drama-episode-thumb video")).toBeTruthy();
    expect(view.container.querySelector(".drama-episode-thumb video")?.getAttribute("src"))
      .toBe("/api/output/drama/final-5.mp4");
  });
  it("T4.1 有关键帧无成片时封面回退关键帧，卡片带阶段标签", () => {
    const view = render(
      <EpisodeCard
        project={{
          id: "ep-4", episodeLabel: "第四集", status: "draft",
          characters: [{ id: "c1", name: "林夏", ref_url: "/c.png" }],
          shots: [{ id: "s1", seconds: 5, status: "draft", keyframe_url: "/k.png" }],
        }}
        onOpen={() => {}}
      />
    );
    expect(view.container.querySelector(".drama-episode-thumb img")?.getAttribute("src")).toBe("/k.png");
    expect(view.container.querySelector(".drama-stage-tag").textContent).toBe("待生成");
  });

  it("传入 onDelete 时渲染删除按钮，点击只触发删除而不进入分集", () => {
    const onOpen = vi.fn();
    const onDelete = vi.fn();
    const project = { id: "ep-3", episodeLabel: "第三集", status: "draft", shots: [] };
    const view = render(<EpisodeCard project={project} onOpen={onOpen} onDelete={onDelete} />);
    const button = view.container.querySelector(".drama-episode-delete");
    expect(button).toBeTruthy();
    expect(button.getAttribute("aria-label")).toContain("第三集");
    fireEvent.click(button);
    expect(onDelete).toHaveBeenCalledWith(project);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("分集列表把 onDelete 透传给分集卡片", () => {
    const onDelete = vi.fn();
    const project = { id: "ep-1", episodeLabel: "第一集", status: "draft", shots: [] };
    const view = render(
      <DramaEpisodes
        seriesName="测试短剧"
        episodes={[project]}
        onOpen={() => {}}
        onBack={() => {}}
        onCreateEpisode={() => {}}
        onDelete={onDelete}
        onRefresh={() => {}}
        refreshing={false}
      />
    );
    fireEvent.click(view.container.querySelector(".drama-episode-delete"));
    expect(onDelete).toHaveBeenCalledWith(project);
  });
});
