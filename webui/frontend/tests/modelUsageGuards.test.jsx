import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, toast: vi.fn() };
});

import { ModelStep } from "../src/creator/ModelPanel.jsx";
import { AdvancedPanel } from "../src/creator/AdvancedPanel.jsx";
import { payloadFixToCreative } from "../src/shared/appHelpers.js";
import { creativeForSubmission, jobParamsUseExpertMode } from "../src/shared/appPayload.js";

const MODELS = {
  checkpoints: [
    { name: "minimax-h3-fl2va-int4.safetensors", path: "/m/fl4.safetensors" },
    { name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors", path: "/m/sing.safetensors" },
    { name: "minimax_h3_image_pruned_int8_convrot.safetensors", path: "/m/h3img.safetensors" },
    { name: "ideogram_4.6_int8_convrot.safetensors", path: "/m/ideo.safetensors" },
  ],
  loras: [
    { name: "anyflow2_h3_t2va_33b_4step_bf16.safetensors", path: "/l/af.safetensors" },
    { name: "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", path: "/l/turbo8.safetensors" },
    { name: "pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors", path: "/l/pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors" },
    { name: "pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors", path: "/l/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors" },
  ],
  text_encoders: [
    { name: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors", path: "/t/q32_8.safetensors" },
    { name: "qwen3vl_32b_minimax_h3_int4.safetensors", path: "/t/q32_4.safetensors" },
    { name: "qwen3vl_8b_int8_convrot.safetensors", path: "/t/q8.safetensors" },
  ],
  vaes: [
    { name: "flux2-vae.safetensors", path: "/v/flux2-vae.safetensors", kind: "image" },
    { name: "ostris_h3_image_vae_fp16.safetensors", path: "/v/ostris.safetensors", kind: "image" },
  ],
};

function ModelHarness({ initial }) {
  const [creative, setCreative] = useState(initial);
  const [loras, setLoras] = useState(new Map(MODELS.loras.map((l) => [l.path, { checked: false, strength: 1, modifier: "" }])));
  const set = (patch) => setCreative((prev) => ({ ...prev, ...patch }));
  return (
    <>
      <div data-testid="state">{JSON.stringify(creative)}</div>
      <ModelStep models={MODELS} settings={{}} creative={creative} set={set} loras={loras} setLoras={setLoras} />
    </>
  );
}

afterEach(cleanup);

describe("ModelStep model/LoRA guards", () => {
  it("disables and does not activate low-step preset when matching LoRA is missing", () => {
    render(<ModelHarness initial={{
      mode: "t2va", workflow: "text", precision: "int8", steps: 6, sampler: "lcm",
      checkpoint: "/m/sing.safetensors", lora: "",
    }} />);
    const sixBtn = [...document.querySelectorAll(".quick-preset-button")].find((b) => b.textContent.includes("6步"));
    expect(sixBtn).toBeTruthy();
    expect(sixBtn.disabled).toBe(true);
    expect(sixBtn.classList.contains("active")).toBe(false);
  });

  it("clears stale flux2 imageVae when applying H3-Image 6-step preset", () => {
    render(<ModelHarness initial={{
      mode: "image", workflow: "image", precision: "int8", steps: 12, sampler: "euler",
      checkpoint: "/m/ideo.safetensors", imageVae: "/v/flux2-vae.safetensors",
    }} />);
    const sixBtn = [...document.querySelectorAll(".quick-preset-button")].find((b) => b.textContent.includes("6步"));
    fireEvent.click(sixBtn);
    const state = JSON.parse(screen.getByTestId("state").textContent);
    expect(state.checkpoint).toBe("/m/h3img.safetensors");
    expect(state.imageVae).toBe("");
  });

  it("syncs precision, quant and imageVae on manual checkpoint change", () => {
    render(<ModelHarness initial={{
      mode: "t2va", workflow: "text", precision: "int4", steps: 8, sampler: "euler",
      checkpoint: "/m/fl4.safetensors", quant: "dit=w4a8",
    }} />);
    const ditField = [...document.querySelectorAll(".form-field")].find((el) =>
      el.querySelector("label")?.textContent.includes("DiT")
    );
    const combo = ditField?.querySelector('[role="combobox"]');
    expect(combo).toBeTruthy();
    fireEvent.click(combo);
    const option = [...document.querySelectorAll('[role="option"]')].find((el) =>
      el.getAttribute("title") === "/m/sing.safetensors"
    );
    expect(option).toBeTruthy();
    fireEvent.click(option);
    const state = JSON.parse(screen.getByTestId("state").textContent);
    expect(state.checkpoint).toBe("/m/sing.safetensors");
    expect(state.precision).toBe("int8");
    expect(state.quant).toContain("dit=int8");
    expect(state.quant).not.toContain("dit=w4a8");
  });
});

describe("AdvancedPanel DWD toggle & fix patch mapping", () => {
  it("prefers 4-step DWD adapter and restores sampler on disable", () => {
    function Harness() {
      const [creative, setCreative] = useState({
        mode: "t2va", workflow: "text", steps: 8, sampler: "euler", spark: true, dwdAdapter: "",
      });
      const [loras, setLoras] = useState(new Map(MODELS.loras.map((l) => [l.path, { checked: false, strength: 1, modifier: "" }])));
      return (
        <>
          <div data-testid="dwd-state">{JSON.stringify(creative)}</div>
          <AdvancedPanel creative={creative} set={(p) => setCreative((prev) => ({ ...prev, ...p }))}
            system={null} workflow={{ id: "text", title: "文生视频" }} models={{ upscalers: [], vaes: [], controlnet: [], latent_upscalers: [] }}
            loras={loras} setLoras={setLoras} />
        </>
      );
    }
    render(<Harness />);
    const row = [...document.querySelectorAll(".switch-row")].find((el) => el.textContent.includes("pi-H3 DWD 适配器"));
    const box = row.querySelector('input[type="checkbox"]');
    fireEvent.click(box);
    let st = JSON.parse(screen.getByTestId("dwd-state").textContent);
    expect(st.dwdAdapter).toBe("/l/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors");
    expect(Number(st.steps)).toBe(4);
    expect(st.sampler).toBe("piflow");
    fireEvent.click(box);
    st = JSON.parse(screen.getByTestId("dwd-state").textContent);
    expect(st.dwdAdapter).toBe("");
    expect(st.sampler).toBe("euler");
    expect(Number(st.steps)).toBe(8);
  });

  it("maps scale and lora2 fix patches back to creative keys", () => {
    expect(payloadFixToCreative({ upscaler: "relayvsr", scale: "2" })).toEqual({ upscaler: "relayvsr", upscaleScale: "2" });
    expect(payloadFixToCreative({ lora2: "", lora2_strength: "" })).toEqual({ lora2: "", lora2Strength: "" });
  });

  it("strips hidden expert stale values in compact mode while keeping visible/quant/DWD fields", () => {
    const base = {
      expertMode: false, lora2: "x.safetensors", guidance: "apg:0.5", quant: "dit=w4a8",
      dwdAdapter: "dwd.safetensors", refTokens: "pcrg:0.5",
      chainedUpscale: { enabled: true, upscaler: "relayvsr", scale: "4", upscaler_detail: "0.3", upscaler_quant: "bf16" },
    };
    const clean = creativeForSubmission(base);
    expect(clean.lora2).toBe("");
    expect(clean.guidance).toBe("");
    expect(clean.quant).toBe("dit=w4a8");
    expect(clean.dwdAdapter).toBe("dwd.safetensors");
    expect(clean.refTokens).toBe("");
    expect(clean.chainedUpscale.scale).toBe("4");
    expect(clean.chainedUpscale.upscaler_detail).toBe("1");
    expect(clean.chainedUpscale.upscaler_quant).toBe("auto");

    const expert = creativeForSubmission({ ...base, expertMode: true });
    expect(expert.lora2).toBe("x.safetensors");
    expect(expert.chainedUpscale.upscaler_detail).toBe("0.3");
  });

  it("detects expert-only job params when reusing saved jobs", () => {
    expect(jobParamsUseExpertMode({ prompt: "hi", steps: 8, quant: ["dit=int8"], guidance: "apg:0.5" })).toBe(true);
    expect(jobParamsUseExpertMode({ prompt: "hi", steps: 8, quant: ["dit=int8"] })).toBe(false);
  });
});
