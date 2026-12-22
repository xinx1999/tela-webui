import assert from "node:assert/strict";
import test from "node:test";

import {
  alignedResolution,
  alignFramesUp,
  countPromptBeats,
  nearestAlignedFrames,
  normalizeMegapixels,
  parseAspect,
  recommendedLongVideoBeats,
  shortName,
  uploadPreviewUrl,
} from "../src/api.js";
import { comparePairForJob } from "../src/comparePair.js";
import {
  promptFromTemplate,
  storyboardFrameCount,
  templatesForWorkflow,
} from "../src/storyboard.js";
import { WORKFLOW_PROMPT_TEMPLATES } from "../src/storyboardData.js";
import {
  getWorkflow,
  workflowForMode,
  workflowForParams,
  workflowLabel,
  WORKFLOWS,
} from "../src/workflows.js";

test("workflowForParams mirrors backend _job_workflow_id", () => {
  assert.equal(workflowForParams({ kind: "upscale" }), "upscale");
  assert.equal(workflowForParams({ mode: "upscale" }), "upscale");
  assert.equal(workflowForParams({ mode: "ref2va", workflow: "character" }), "character");
  assert.equal(workflowForParams({ mode: "ref2va", refmods: ["a", "b"] }), "character");
  assert.equal(workflowForParams({ mode: "ref2va", refmods: "a b" }), "character");
  assert.equal(workflowForParams({ mode: "ref2va", refmods: "" }), "reference");
  assert.equal(workflowForParams({ mode: "t2va", storyboard: [{ prompt: "x" }] }), "storyboard");
  assert.equal(workflowForParams({ mode: "t2va", extend_clip: "clip.mp4" }), "extend");
  assert.equal(workflowForParams({ mode: "t2va", dub: "dub.mp4" }), "dub");
  assert.equal(workflowForParams({ mode: "t2va", canvas: "canvas.png" }), "edit");
  assert.equal(workflowForParams({ mode: "image" }), "image");
  assert.equal(workflowForParams({ mode: "fl2va" }), "frames");
  assert.equal(workflowForParams({}), "text");
});

test("workflow labels and mode mapping stay consistent", () => {
  assert.equal(workflowForMode("image"), "image");
  assert.equal(workflowForMode("fl2va"), "frames");
  assert.equal(workflowForMode("ref2va"), "reference");
  assert.equal(workflowForMode("t2va"), "text");
  assert.equal(getWorkflow("missing").id, WORKFLOWS[0].id);
  assert.equal(workflowLabel("text"), "文生视频");
  assert.equal(workflowLabel("upscale"), "超分");
});

test("comparePairForJob builds upscale and character swaps only", () => {
  const upscale = comparePairForJob({
    output_url: "/api/jobs/j1/output",
    params: {
      kind: "upscale",
      source_url: "/api/uploads/src.png",
      source_kind: "image",
      source_name: "src.png",
      upscaler_modifiers: "relayvsr:x2:detail",
    },
  });
  assert.equal(upscale.sourceUrl, "/api/uploads/src.png");
  assert.equal(upscale.resultUrl, "/api/jobs/j1/output");
  assert.equal(upscale.mediaKind, "image");
  assert.match(upscale.resultLabel, /x2/);

  const swap = comparePairForJob({
    output_url: "/api/jobs/j2/output",
    params: {
      workflow: "character",
      refs: [{ kind: "video", url: "/api/uploads/act.mp4" }],
    },
  });
  assert.equal(swap.mediaKind, "video");
  assert.equal(swap.sourceUrl, "/api/uploads/act.mp4");

  assert.equal(comparePairForJob({ output_url: "", params: {} }), null);
  assert.equal(comparePairForJob({ output_url: "/x", params: { kind: "upscale" } }), null);
  assert.equal(
    comparePairForJob({ output_url: "/x", params: { workflow: "character", refs: [] } }),
    null
  );
});

test("resolution and frame alignment helpers keep engine constraints", () => {
  const portrait = alignedResolution("9:16", 1);
  assert.equal(portrait.width % 32, 0);
  assert.equal(portrait.height % 32, 0);
  assert.ok(Math.abs(portrait.width / portrait.height - 9 / 16) < 0.03);
  assert.equal(alignFramesUp(1), 5);
  assert.equal(alignFramesUp(6), 22);
  assert.equal(nearestAlignedFrames(21), 22);
  assert.equal(parseAspect("bad"), 9 / 16);
  assert.equal(countPromptBeats("a || b || "), 2);
  assert.equal(recommendedLongVideoBeats(209), 1);
  assert.ok(recommendedLongVideoBeats(532) >= 2);
});

test("storyboard templates survive the data/prompt split", () => {
  assert.ok(WORKFLOW_PROMPT_TEMPLATES.length > 10);
  const templates = templatesForWorkflow("text");
  assert.ok(templates.length > 0);
  const templateId = templates[0].id;
  const english = promptFromTemplate(templateId, "", {
    language: "en",
    frames: 120,
    seconds: 5,
  });
  const chinese = promptFromTemplate(templateId, "", {
    language: "zh",
    frames: 120,
    seconds: 5,
  });
  assert.ok(english.length > 20);
  assert.ok(chinese.length > 10);
  assert.ok(storyboardFrameCount([{ seconds: 5 }]) >= 120);
});

test("megapixel, shortName and upload url helpers", () => {
  assert.equal(normalizeMegapixels("image", "2"), "2");
  assert.equal(normalizeMegapixels("image", "999"), "4");
  assert.equal(normalizeMegapixels("t2va", "2"), "2");
  assert.equal(normalizeMegapixels("t2va", "999"), "1");
  const shortened = shortName("very-long-model-name-that-keeps-going.safetensors", 24);
  assert.ok(shortened.length <= 26);
  assert.ok(shortened.endsWith(".safetensors"));
  assert.equal(
    uploadPreviewUrl("D:/data/uploads/a b.png"),
    "/api/uploads/a%20b.png"
  );
  assert.equal(uploadPreviewUrl("D:/data/outputs/a.png"), "");
  assert.equal(uploadPreviewUrl("", "/api/uploads/x.png"), "/api/uploads/x.png");
});
