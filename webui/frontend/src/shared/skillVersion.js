const SKILL_VERSION_KEY = "tela.prompt_skill_version";

export function readSkillVersion() {
  try {
    return localStorage.getItem(SKILL_VERSION_KEY) || "";
  } catch {
    return "";
  }
}

// Returns true only when a previously seen version differs from the current one.
export function checkSkillVersion(version) {
  const next = String(version || "").trim();
  if (!next) return false;
  try {
    const previous = localStorage.getItem(SKILL_VERSION_KEY) || "";
    localStorage.setItem(SKILL_VERSION_KEY, next);
    return Boolean(previous && previous !== next);
  } catch {
    return false;
  }
}
