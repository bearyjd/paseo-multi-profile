// The listing update for the Paseo plugin registry (getpaseo/plugins). Pure.

const REGISTRY_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SCREENSHOT = /^assets\/screenshots\/[^/]+\.png$/;

export class ListingError extends Error {
  constructor(message) {
    super(message);
    this.name = "ListingError";
  }
}

/** The manifest's screenshots as raw.githubusercontent.com URLs pinned to `sha`, in order. */
export function listingMedia(manifest, { owner, repo, sha }) {
  const media = manifest?.media;
  if (!Array.isArray(media) || media.length === 0) {
    throw new ListingError(`paseo-plugin.json at ${sha} has no media`);
  }
  return media.map((entry, i) => {
    if (typeof entry !== "string" || !SCREENSHOT.test(entry)) {
      throw new ListingError(`media[${i}] is not an assets/screenshots/*.png path`);
    }
    let path;
    try {
      path = entry.split("/").map(encodeURIComponent).join("/");
    } catch {
      throw new ListingError(`media[${i}] is not a valid file name`);
    }
    return `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${path}`;
  });
}

/** null when the URL served a PNG, otherwise the problem as one line. */
export function checkMediaResponse(url, { status, contentType, error }) {
  if (error) return `${url} returned ${error}`;
  const mediaType = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (status === 200 && mediaType === "image/png") return null;
  return `${url} returned ${status} ${contentType ?? ""}`.trimEnd();
}

/**
 * The fields of the registry record to set for a release commit. The registry id is
 * `<owner>/<manifest id>`; the rest of the record (categories, dates) is left as it is.
 */
export function registryRecord(manifest, { owner, repo, sha, media }) {
  const id = `${owner.toLowerCase()}/${manifest?.id}`;
  if (typeof manifest?.id !== "string" || !REGISTRY_ID.test(id)) {
    throw new ListingError(`"${id}" is not a valid registry id`);
  }
  return {
    id,
    artifact: { kind: "git", remote: `https://github.com/${owner}/${repo}.git`, commit: sha },
    repository: { url: `https://github.com/${owner}/${repo}`, commit: sha },
    listing: { media },
  };
}
