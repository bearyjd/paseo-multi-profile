// Checks paseo-plugin.json. No I/O: file facts come in through `fsInfo`.

// Copied from the asset path rule in @getpaseo/server 0.18.1,
// dist/server/server/plugins/manifest.js:11-19.
const isAssetPath = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value === value.trim() &&
  !value.startsWith("/") &&
  !/[\\:?#\p{Cc}]/u.test(value) &&
  !value.split("/").includes("..") &&
  !value.endsWith("/") &&
  value.split("/").at(-1) !== ".";

const isText = (value) => typeof value === "string" && value !== "";

/** Whether package.json `files` ships the path: a directory entry, or the exact file. */
const isShipped = (path, files) =>
  files.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));

/** The first problem with a file the manifest points at, or null. */
function fileProblem(field, path, files, fsInfo) {
  const info = fsInfo(path);
  if (!info.exists) return `${field} not found: ${path}`;
  if (info.isSymlink) return `${field} must not be a symlink`;
  if (!info.realInside) return `${field} resolves outside the package`;
  if (!info.isFile) return `${field} is not a file`;
  if (!isShipped(path, files)) return `${field} is not shipped (not under package.json files)`;
  return null;
}

function assetProblem(field, path, files, fsInfo) {
  if (!isAssetPath(path)) return `${field} is not a relative path inside the package`;
  return fileProblem(field, path, files, fsInfo);
}

function iconProblem(icon, files, fsInfo) {
  if (icon === undefined) return "icon is required";
  if (!isAssetPath(icon)) return "icon is not a relative path inside the package";
  if (!/\.png$/i.test(icon)) return "icon must be a .png";
  return fileProblem("icon", icon, files, fsInfo);
}

function mediaProblem(field, entry, files, fsInfo) {
  if (typeof entry !== "string") return `${field} must be a string`;
  if (/^http:/i.test(entry)) return `${field} must use https`;
  if (/^https:/i.test(entry)) {
    return URL.canParse(entry) ? null : `${field} is not a valid URL`;
  }
  return assetProblem(field, entry, files, fsInfo);
}

/**
 * Returns every problem found, one string each.
 * `fsInfo(path)` returns { exists, isFile, isSymlink, realInside }.
 */
export function checkManifest(manifest, pkgFiles, fsInfo) {
  const { id, requirements, icon, media } = manifest ?? {};
  const files = pkgFiles ?? [];
  const problems = [];
  if (!isText(id)) problems.push("id is required");
  if (!isText(requirements?.paseo)) problems.push("requirements.paseo is required");
  problems.push(iconProblem(icon, files, fsInfo));
  if (Array.isArray(media)) {
    media.forEach((entry, i) => problems.push(mediaProblem(`media[${i}]`, entry, files, fsInfo)));
  } else {
    problems.push("media must be an array");
  }
  return problems.filter((problem) => problem !== null);
}
