import { describe, expect, it } from "vitest";
import { isPlaceholderHudLine, parseHudPictureFrame } from "../src/creator/hudPreview.js";

const pixel = (fr, fg, fb, br, bg, bb) => `\x1b[38;2;${fr};${fg};${fb}m\x1b[48;2;${br};${bg};${bb}m▀`;

describe("parseHudPictureFrame", () => {
  it("maps foreground to the top half and background to the bottom half", () => {
    const frame = parseHudPictureFrame([
      "",
      `${pixel(10, 20, 30, 40, 50, 60)}${pixel(70, 80, 90, 100, 110, 120)}`,
      `${pixel(1, 2, 3, 4, 5, 6)}${pixel(7, 8, 9, 10, 11, 12)}`,
    ]);
    expect(frame).not.toBeNull();
    expect([frame.width, frame.height]).toEqual([2, 4]);
    expect([...frame.data.slice(0, 8)]).toEqual([
      10, 20, 30, 255,
      70, 80, 90, 255,
    ]);
    expect([...frame.data.slice(8, 16)]).toEqual([
      40, 50, 60, 255,
      100, 110, 120, 255,
    ]);
  });

  it("skips blank/status-only rows and startup checkerboard placeholder rows", () => {
    const placeholder = `${pixel(31, 27, 24, 21, 18, 16)}`;
    expect(isPlaceholderHudLine(placeholder)).toBe(true);
    const frame = parseHudPictureFrame([
      placeholder,
      "step 2/6",
      pixel(200, 100, 50, 20, 40, 60),
    ]);
    expect([frame.width, frame.height]).toEqual([1, 2]);
    expect([...frame.data.slice(0, 4)]).toEqual([200, 100, 50, 255]);
  });

  it("supports SGR resets and 256-color palettes", () => {
    const row = `\x1b[38;5;196m\x1b[48;5;21m▀\x1b[0m▀`;
    const frame = parseHudPictureFrame([row]);
    expect([frame.width, frame.height]).toEqual([2, 2]);
    expect([...frame.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...frame.data.slice(8, 12)]).toEqual([0, 0, 255, 255]);
  });

  it("returns null when there is no picture data", () => {
    expect(parseHudPictureFrame([])).toBeNull();
    expect(parseHudPictureFrame(["step 1/4"])).toBeNull();
  });
});
