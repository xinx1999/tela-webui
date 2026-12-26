import { api, postJson } from "./api.js";
import { mergeSnapshots } from "./snapshotMerge.js";

/**
 * Save a full snapshot with an optional one-shot 409 merge retry.
 * Returns the server record, the merged local snapshot and changed-field paths.
 */
export async function saveSnapshotWithMerge(path, snapshot, base, { normalizeRemote } = {}) {
  try {
    const saved = await postJson(path, snapshot);
    return { saved, snapshot, conflicts: [] };
  } catch (error) {
    if (error?.status !== 409) throw error;
    const loaded = await api(path);
    const remote = normalizeRemote ? normalizeRemote(loaded) : loaded;
    const merged = mergeSnapshots(base || remote, remote, snapshot);
    const saved = await postJson(path, merged.value);
    return { saved, snapshot: merged.value, conflicts: merged.conflicts };
  }
}
