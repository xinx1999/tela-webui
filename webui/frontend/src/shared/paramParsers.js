// Small pure parsers shared by the creator form, payload builder and tests.
// They split legacy composite CLI strings (model:strength:start:end etc.)
// into structured fields without breaking Windows drive colons.

export function parseControlnetSpec(value) {
  const text = String(value || "").trim();
  if (!text) return { model: "", strength: "", start: "", end: "" };
  const parts = text.split(":");
  const nums = [];
  while (
    parts.length > 1
    && nums.length < 3
    && /^-?\d+(\.\d+)?$/.test(parts[parts.length - 1].trim())
  ) {
    nums.unshift(parts.pop().trim());
  }
  return {
    model: parts.join(":"),
    strength: nums[0] ?? "",
    start: nums[1] ?? "",
    end: nums[2] ?? "",
  };
}

export function parseMaskSpec(value) {
  let text = String(value || "").trim();
  let invert = false;
  let grow = "";
  let feather = "";
  for (;;) {
    const match = text.match(/^(.*?)(?::|\|)(inv|invert|grow=[^:|]+|feather=[^:|]+)$/i);
    if (!match) break;
    const token = match[2].toLowerCase();
    if (token === "inv" || token === "invert") invert = true;
    else if (token.startsWith("grow=")) grow = token.slice(5);
    else if (token.startsWith("feather=")) feather = token.slice(8);
    text = match[1];
  }
  return { model: text, invert, grow, feather };
}

export function parseExtraLoras(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(":");
      let sigma = "";
      let blocks = "";
      while (parts.length > 1) {
        const tail = parts[parts.length - 1].trim();
        const lower = tail.toLowerCase();
        if (lower.startsWith("sigma=")) {
          sigma = tail.slice(6).trim();
          parts.pop();
          continue;
        }
        if (lower.startsWith("blocks=")) {
          blocks = tail.slice(7).trim();
          parts.pop();
          continue;
        }
        break;
      }
      let mode = "";
      if (
        parts.length > 1
        && ["auto", "fold", "branch", "ref"].includes(parts[parts.length - 1].trim().toLowerCase())
      ) {
        mode = parts.pop().trim().toLowerCase();
      }
      let strength = 1;
      if (
        parts.length > 1
        && /^\d+(\.\d+)?$/.test(parts[parts.length - 1].trim())
      ) {
        strength = Number(parts.pop().trim());
      }
      return { file: parts.join(":").trim(), strength, mode, sigma, blocks };
    })
    .filter((item) => item.file);
}

export function formatExtraLoras(list) {
  if (!Array.isArray(list)) return "";
  return list
    .map((item) => {
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "";
      const file = item.file || item.lora || item.name || item.path || "";
      if (!file) return "";
      const strength = item.strength ?? 1;
      const mode = item.mode || item.modifier || "";
      const gates = [
        item.sigma ? `sigma=${item.sigma}` : "",
        item.blocks ? `blocks=${item.blocks}` : "",
      ].filter(Boolean);
      const gateSuffix = gates.length ? `:${gates.join(":")}` : "";
      if (mode) return `${file}:${strength}:${mode}${gateSuffix}`;
      if (Number(strength) !== 1) return `${file}:${strength}${gateSuffix}`;
      return gateSuffix ? `${file}:${strength}${gateSuffix}` : file;
    })
    .filter(Boolean)
    .join("\n");
}
