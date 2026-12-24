// Frontend capability probe mirroring backend webui/engine/tela_caps.py
// supports_flag / supports_capability rules, driven by the feature manifest
// published through /api/bootstrap and /api/capabilities.

function parseVersion(text) {
  const match = String(text || "").match(/(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1, 4).map(Number) : null;
}

function versionAtLeast(version, minimum) {
  if (!version || !minimum) return true;
  for (let index = 0; index < 3; index += 1) {
    if (version[index] > minimum[index]) return true;
    if (version[index] < minimum[index]) return false;
  }
  return true;
}

export function createCapabilityProbe(capabilities) {
  const caps = capabilities && typeof capabilities === "object" ? capabilities : null;
  const probed = Boolean(caps?.probed);
  const flags = new Set((caps?.flags || []).map((flag) => String(flag).toLowerCase()));
  const features = caps?.features && typeof caps.features === "object" ? caps.features : {};
  const semantic = caps?.semantic && typeof caps.semantic === "object" ? caps.semantic : {};
  const version = Array.isArray(caps?.version_tuple) && caps.version_tuple.length === 3
    ? caps.version_tuple.map(Number)
    : parseVersion(caps?.version);

  const featureList = () => Object.values(features);

  const supportsFlag = (flag) => {
    if (!caps) return true;
    const lowered = String(flag || "").toLowerCase();
    if (probed) {
      if (flags.has(lowered)) return true;
      const gated = featureList().filter((feature) => (
        (feature?.flags || []).map((item) => String(item).toLowerCase()).includes(lowered)
      ));
      if (gated.length) return gated.some((feature) => feature?.supported !== false);
      return false;
    }
    if (version) {
      const gated = featureList().filter((feature) => (
        feature?.min_version
        && (feature?.flags || []).map((item) => String(item).toLowerCase()).includes(lowered)
      ));
      if (gated.some((feature) => (
        !versionAtLeast(version, parseVersion(feature.min_version))
      ))) {
        return false;
      }
    }
    return true;
  };

  const supportsFeature = (name) => {
    if (!caps) return true;
    if (name in semantic) return Boolean(semantic[name]);
    const feature = features[name];
    if (feature) return feature.supported !== false;
    return true;
  };

  return { probed, features, supportsFlag, supportsFeature };
}
