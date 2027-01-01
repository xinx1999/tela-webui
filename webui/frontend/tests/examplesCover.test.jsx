import { existsSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    api: vi.fn(async () => ({})),
    postJson: vi.fn(async () => ({})),
    toast: vi.fn(),
  };
});

import { EXAMPLES } from "../src/examples/examples.js";
import { ExamplePage } from "../src/examples/ExamplePage.jsx";

const PUBLIC_DIR = resolve(process.cwd(), "public");

afterEach(() => {
  cleanup();
});

describe("example covers", () => {
  it("ships a cover file for every example under public/example-covers", () => {
    expect(EXAMPLES.length).toBe(30);
    for (const example of EXAMPLES) {
      expect(example.cover).toBe(`/static/example-covers/${example.id}.webp`);
      expect(existsSync(`${PUBLIC_DIR}/example-covers/${example.id}.webp`)).toBe(true);
    }
  });

  it("renders the photo cover on cards and falls back to the gradient cover on load error", () => {
    const view = render(<ExamplePage onApply={() => {}} />);
    const cover = () => view.container.querySelector(".example-cover");
    expect(cover().classList.contains("has-cover")).toBe(true);
    const image = cover().querySelector(".example-cover-media");
    expect(image.getAttribute("src")).toBe(EXAMPLES[0].cover);
    expect(image.getAttribute("loading")).toBe("lazy");

    fireEvent.error(image);
    expect(cover().classList.contains("has-cover")).toBe(false);
    expect(cover().querySelector(".example-cover-media")).toBeNull();
    expect(cover().querySelector(".example-glyph")).toBeTruthy();
  });
});
