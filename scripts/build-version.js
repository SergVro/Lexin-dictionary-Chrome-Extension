// The version the build stamps into dist/manifest.json, resolved from the Release Tag
// or `git describe` - never from the version committed in src/manifest.json.
import { execFileSync } from "node:child_process";
import { resolveReleaseVersion } from "./webstore/version.js";

// `git describe --tags --match 'v*'` prints the tag itself when HEAD is exactly at
// it, and `<tag>-<distance>-g<sha>` otherwise.
const DESCRIBE_PATTERN = /^(v\S+?)(?:-(\d+)-g([0-9a-f]+))?$/;

/** What a build with no `v*` tag in reach - a shallow checkout, the E2E image - carries. */
export const NO_TAG_VERSION = "0.0.0";

/** A sortable local-time stamp - `2026-08-02 13:45:10` - for version_name. */
function buildTimestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** The `version` and `version_name` a build carries, `version_name` absent for a release. */
function resolveVersionFields(buildVersion, now) {
  if (buildVersion.releaseTag) {
    return { version: resolveReleaseVersion(buildVersion.releaseTag) };
  }

  if (!buildVersion.describe) {
    // No tag to describe from. Not a valid store version - Chrome's all-zero rule -
    // but an unpacked extension loads with it, and a release build never gets here.
    return { version: NO_TAG_VERSION, version_name: `dev (dev build ${buildTimestamp(now)})` };
  }

  const [, tag, distance, sha] = DESCRIBE_PATTERN.exec(buildVersion.describe.trim());
  const version = resolveReleaseVersion(tag);
  const position = distance ? `${version}+${distance} ${sha}` : version;
  return { version, version_name: `${position} (dev build ${buildTimestamp(now)})` };
}

/**
 * Returns `manifest` with its version fields replaced for this build.
 *
 * `buildVersion` is `{ releaseTag }` for a release build, `{ describe }` - the
 * output of `git describe --tags --match 'v*'` - for a dev build.
 */
export function stampManifest(manifest, buildVersion, now = new Date()) {
  const fields = resolveVersionFields(buildVersion, now);

  // Rebuilt key-by-key so version_name sits right after version in the output.
  const stamped = {};
  for (const [key, value] of Object.entries(manifest)) {
    if (key === "version_name") { continue; }
    if (key === "version") {
      Object.assign(stamped, fields);
    } else {
      stamped[key] = value;
    }
  }
  return stamped;
}

/**
 * Finds this build's version input: `{ releaseTag }` when RELEASE_TAG is set (the
 * release workflow sets it from the pushed tag), else `{ describe }` from git, else
 * `{}` when git has no `v*` tag to offer - or is not there at all.
 */
export function resolveBuildVersion(env = process.env) {
  if (env.RELEASE_TAG) {
    return { releaseTag: env.RELEASE_TAG };
  }

  try {
    const describe = execFileSync("git", ["describe", "--tags", "--match", "v*"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return describe ? { describe } : {};
  } catch {
    return {};
  }
}
