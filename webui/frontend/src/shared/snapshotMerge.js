const MISSING = Symbol("missing");

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function equal(left, right) {
  if (Object.is(left, right)) return true;
  if (left === MISSING || right === MISSING) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  }
  if (isObject(left) && isObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
      && leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && equal(left[key], right[key]));
  }
  return false;
}

function idArray(value) {
  return Array.isArray(value)
    && value.length > 0
    && value.every((item) => isObject(item) && typeof item.id === "string" && item.id);
}

function byId(items) {
  return new Map((items || []).map((item) => [item.id, item]));
}

function mergeArrays(base, remote, local, path, conflicts) {
  const keyed = idArray(base) || idArray(remote) || idArray(local);
  if (!keyed) {
    conflicts.push(path);
    return local;
  }
  const baseMap = byId(base);
  const remoteMap = byId(remote);
  const localMap = byId(local);
  const result = [];
  const handled = new Set();

  for (const item of local) {
    const id = item.id;
    handled.add(id);
    const merged = mergeValue(baseMap.get(id) ?? MISSING, remoteMap.get(id) ?? MISSING, item, `${path}.${id}`, conflicts);
    if (merged !== MISSING) result.push(merged);
  }
  for (const item of remote) {
    if (handled.has(item.id)) continue;
    const baseItem = baseMap.get(item.id) ?? MISSING;
    if (baseItem !== MISSING) {
      // Local deletion wins over an otherwise untouched remote item; if the
      // remote also changed, record the conflict but do not resurrect it.
      if (!equal(item, baseItem)) conflicts.push(`${path}.${item.id}`);
      continue;
    }
    result.push(item);
  }
  if (localMap.size === handled.size) return result;
  return result;
}

function mergeObjects(base, remote, local, path, conflicts) {
  const result = {};
  const baseObject = isObject(base) ? base : {};
  const remoteObject = isObject(remote) ? remote : {};
  const localObject = isObject(local) ? local : {};
  const keys = new Set([
    ...Object.keys(baseObject),
    ...Object.keys(remoteObject),
    ...Object.keys(localObject),
  ]);
  for (const key of keys) {
    const merged = mergeValue(
      Object.prototype.hasOwnProperty.call(baseObject, key) ? baseObject[key] : MISSING,
      Object.prototype.hasOwnProperty.call(remoteObject, key) ? remoteObject[key] : MISSING,
      Object.prototype.hasOwnProperty.call(localObject, key) ? localObject[key] : MISSING,
      `${path}.${key}`,
      conflicts,
    );
    if (merged !== MISSING) result[key] = merged;
  }
  return result;
}

function mergeValue(base, remote, local, path, conflicts) {
  if (equal(local, base)) return remote;
  if (equal(remote, base)) return local;
  if (isObject(base) && isObject(remote) && isObject(local)) {
    return mergeObjects(base, remote, local, path, conflicts);
  }
  if (Array.isArray(base) && Array.isArray(remote) && Array.isArray(local)) {
    return mergeArrays(base, remote, local, path, conflicts);
  }
  conflicts.push(path);
  return local;
}

/**
 * Three-way merge for a stale full-snapshot save.
 * Remote-only changes survive; local changes win only when both sides edited
 * the same field. Keyed arrays retain additions/deletions from both tabs.
 */
export function mergeSnapshots(base, remote, local) {
  const conflicts = [];
  const merged = mergeValue(base, remote, local, "$", conflicts);
  const value = isObject(merged) ? { ...merged } : (isObject(local) ? { ...local } : local);
  if (isObject(remote) && Object.prototype.hasOwnProperty.call(remote, "rev")) {
    value.rev = remote.rev;
  }
  return { value, conflicts };
}
