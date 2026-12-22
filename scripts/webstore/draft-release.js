#!/usr/bin/env node
// Keeps the Draft Release up to date: run by .github/workflows/draft-release.yml
// after every push to master, and from the Actions tab.
//
// The draft's tag is the next version computed from the commits since the last
// v* tag (conventional-commit headers: feat -> minor, ! or a BREAKING CHANGE
// footer -> major, anything else -> patch), and its notes are GitHub's generated
// notes since that tag. Publishing the draft creates the tag, and the tag push is
// what starts release.yml - so this script never publishes anything itself.
//
// Needs a full-history checkout with tags, and gh authenticated with
// contents: write (GH_TOKEN, plus GH_REPO outside a clone).
import { execFileSync } from "node:child_process";
import { compareChromeVersions, parseTagVersion, resolveReleaseVersion } from "./version.js";

export const DRAFT_TARGET = "master";
// The base a bump starts from when there is no v* tag at all.
export const INITIAL_VERSION = "0.0.0";

const PATCH = 0;
const MINOR = 1;
const MAJOR = 2;

// `type(scope)!: subject` - only ever matched against a commit's first line.
const HEADER = /^(?<type>[a-z][\w-]*)(?:\([^)]*\))?(?<breaking>!)?:/i;
// A breaking-change footer may sit anywhere in the message, at the start of a line.
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

/** How much one commit bumps the version: major, minor, or (for anything else) patch. */
export function bumpFor(message) {
  const header = HEADER.exec(message.split("\n", 1)[0].trim());

  if (header?.groups.breaking || BREAKING_FOOTER.test(message)) {
    return MAJOR;
  }

  return header?.groups.type.toLowerCase() === "feat" ? MINOR : PATCH;
}

/**
 * Applies the highest bump across the commits to the base version. A four-part
 * Chrome version is cut to its first three parts first: v3.3.2.7 + fix is 3.3.3.
 */
export function nextVersion(baseVersion, messages) {
  const [major, minor, patch] = baseVersion.split(".").slice(0, 3).map(Number);
  const bump = Math.max(PATCH, ...messages.map(bumpFor));

  if (bump === MAJOR) {
    return `${major + 1}.0.0`;
  }
  if (bump === MINOR) {
    return `${major}.${minor + 1}.0`;
  }
  return `${major}.${minor}.${patch + 1}`;
}

/** A v* tag's version, or null when the tag is not a valid release version. */
function tagVersion(tagName) {
  try {
    return resolveReleaseVersion(tagName);
  } catch {
    return null;
  }
}

/**
 * The drafts the automation owns - those whose tag matches v* - newest first.
 * Published releases are never in here, so nothing below can modify one.
 */
export function ownedDrafts(releases) {
  return releases
    .filter((release) => release.draft && release.tagName.startsWith("v"))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/**
 * The tag the draft should carry: the computed one, unless the maintainer has
 * raised the draft's tag by hand to a valid version above it.
 */
export function chooseTag(computedTag, existingTag) {
  const existing = existingTag ? tagVersion(existingTag) : null;

  if (existing && compareChromeVersions(existing, parseTagVersion(computedTag)) > 0) {
    return existingTag;
  }

  return computedTag;
}

/**
 * Brings the Draft Release up to date with what has been committed since the
 * last v* tag: creates it, or updates the newest automation-owned draft.
 *
 *   git.latestTag()                 -> "v3.3.2" | null
 *   git.commitMessagesSince(tag)    -> full commit messages since tag (all, for null)
 *   releases.list()                 -> [{ id, tagName, name, draft, createdAt }]
 *   releases.generateNotes({ tagName, previousTagName, target }) -> body
 *   releases.createDraft({ tagName, name, body, target })
 *   releases.updateDraft(id, { tagName, name, body, target })
 */
export async function syncDraftRelease({ git, releases, log = console.log }) {
  const latestTag = await git.latestTag();
  const messages = await git.commitMessagesSince(latestTag);

  if (messages.length === 0) {
    log(`Nothing committed since ${latestTag ?? "the beginning"} - no draft to update.`);
    return { action: "none" };
  }

  const baseVersion = latestTag ? parseTagVersion(latestTag) : INITIAL_VERSION;
  const computedTag = `v${nextVersion(baseVersion, messages)}`;

  const [draft, ...others] = ownedDrafts(await releases.list());
  for (const other of others) {
    log(`Leaving draft ${other.tagName} (id ${other.id}) alone - only the newest draft is kept up to date.`);
  }

  const tagName = chooseTag(computedTag, draft?.tagName);
  if (tagName !== computedTag) {
    log(`Keeping the hand-set ${tagName}, above the computed ${computedTag}.`);
  }

  const body = await releases.generateNotes({ tagName, previousTagName: latestTag, target: DRAFT_TARGET });
  const fields = { tagName, name: tagName, body, target: DRAFT_TARGET };

  if (draft) {
    await releases.updateDraft(draft.id, fields);
    log(`Updated draft ${tagName} (${messages.length} commits since ${latestTag ?? "the beginning"}).`);
    return { action: "updated", tagName };
  }

  await releases.createDraft(fields);
  log(`Created draft ${tagName} (${messages.length} commits since ${latestTag ?? "the beginning"}).`);
  return { action: "created", tagName };
}

function run(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024
    });
  } catch (error) {
    const details = String(error.stderr ?? "").trim();
    throw new Error(details ? `${command} ${args[0]} failed - ${details}` : `${command} ${args[0]} failed`);
  }
}

/** The git port, backed by the checkout the workflow made. */
export function createGit(exec = (args) => run("git", args)) {
  return {
    latestTag: async () => {
      try {
        return exec(["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"]).trim();
      } catch {
        // No v* tag reachable from HEAD: every commit counts, from 0.0.0.
        return null;
      }
    },
    commitMessagesSince: async (tag) => {
      // A NUL before each message, so an empty or multi-line message still
      // comes back as exactly one entry.
      const range = tag ? `${tag}..HEAD` : "HEAD";
      return exec(["log", "--format=%x00%B", range]).split("\0").slice(1);
    }
  };
}

/** The releases port, backed by the GitHub REST API through gh. */
export function createReleases(exec = (args) => run("gh", args)) {
  const api = (args) => exec(["api", ...args]);
  const fieldArgs = ({ tagName, name, body, target }) => [
    "-f", `tag_name=${tagName}`,
    "-f", `name=${name}`,
    "-f", `body=${body}`,
    "-f", `target_commitish=${target}`
  ];

  return {
    list: async () => api([
      "--paginate",
      "repos/{owner}/{repo}/releases",
      "--jq", ".[] | {id, tagName: .tag_name, name, draft, createdAt: .created_at}"
    ]).split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    generateNotes: async ({ tagName, previousTagName, target }) => api([
      "-X", "POST",
      "repos/{owner}/{repo}/releases/generate-notes",
      "-f", `tag_name=${tagName}`,
      "-f", `target_commitish=${target}`,
      ...(previousTagName ? ["-f", `previous_tag_name=${previousTagName}`] : []),
      "--jq", ".body"
    ]).trim(),
    createDraft: async (fields) => {
      api(["-X", "POST", "repos/{owner}/{repo}/releases", ...fieldArgs(fields), "-F", "draft=true"]);
    },
    updateDraft: async (id, fields) => {
      api(["-X", "PATCH", `repos/{owner}/{repo}/releases/${id}`, ...fieldArgs(fields), "-F", "draft=true"]);
    }
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  syncDraftRelease({ git: createGit(), releases: createReleases() }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
