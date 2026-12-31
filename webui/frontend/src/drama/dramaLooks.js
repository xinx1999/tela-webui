// Character looks: one identity, multiple hairstyle/outfit variants.
// The default look stays inline on the character (legacy wardrobe/ref_path fields);
// extra looks live in character.looks[] and each carries its own reference sheet.

export const DEFAULT_LOOK_NAME = "默认造型";
const INLINE_LOOK_KEYS = [
  "hairstyle",
  "wardrobe",
  "wardrobe_ref_path",
  "wardrobe_ref_url",
  "ref_path",
  "ref_url",
  "status",
  "generation_job_id",
  "source_job_id",
];

export function dramaLookId() {
  const suffix = globalThis.crypto?.randomUUID?.().replaceAll("-", "").slice(0, 12)
    || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `look-${suffix}`;
}

/** Default look first (id ""), then extra looks from character.looks[]. */
export function characterLooks(character) {
  const c = character || {};
  const base = {
    id: "",
    name: DEFAULT_LOOK_NAME,
    hairstyle: String(c.hairstyle || ""),
    wardrobe: String(c.wardrobe || ""),
    wardrobe_ref_path: String(c.wardrobe_ref_path || ""),
    wardrobe_ref_url: String(c.wardrobe_ref_url || ""),
    ref_path: String(c.ref_path || ""),
    ref_url: String(c.ref_url || ""),
    status: c.status || "draft",
    generation_job_id: String(c.generation_job_id || ""),
    source_job_id: String(c.source_job_id || ""),
    is_default: true,
  };
  const extra = (Array.isArray(c.looks) ? c.looks : [])
    .filter((item) => item && typeof item === "object")
    .map((item, index) => ({
      id: String(item.id || `look-extra-${index + 1}`),
      name: String(item.name || "").trim() || `造型 ${index + 2}`,
      hairstyle: String(item.hairstyle || ""),
      wardrobe: String(item.wardrobe || ""),
      wardrobe_ref_path: String(item.wardrobe_ref_path || ""),
      wardrobe_ref_url: String(item.wardrobe_ref_url || ""),
      ref_path: String(item.ref_path || ""),
      ref_url: String(item.ref_url || ""),
      status: item.status || "draft",
      generation_job_id: String(item.generation_job_id || ""),
      source_job_id: String(item.source_job_id || ""),
      is_default: false,
    }));
  return [base, ...extra];
}

export function resolveCharacterLook(character, lookId = "") {
  const looks = characterLooks(character);
  if (!lookId) return looks[0];
  const key = String(lookId);
  return looks.find((look) => look.id === key) || looks[0];
}

export function createCharacterLook(name = "") {
  return {
    id: dramaLookId(),
    name,
    hairstyle: "",
    wardrobe: "",
    wardrobe_ref_path: "",
    wardrobe_ref_url: "",
    ref_path: "",
    ref_url: "",
    status: "draft",
    generation_job_id: "",
    source_job_id: "",
  };
}

/**
 * Build a character patch for editing/updating one look.
 * Default look edits map onto the character's inline fields; extra looks update looks[].
 */
export function patchLookOnCharacter(character, lookId, patch = {}) {
  const c = character || {};
  if (!lookId) {
    const inline = {};
    for (const key of INLINE_LOOK_KEYS) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) inline[key] = patch[key];
    }
    return inline;
  }
  const key = String(lookId);
  const looks = (Array.isArray(c.looks) ? c.looks : []).map((look) => {
    if (!look || String(look.id || "") !== key) return look;
    const merged = { ...look, ...patch, id: look.id };
    delete merged.is_default;
    return merged;
  });
  return { looks };
}
