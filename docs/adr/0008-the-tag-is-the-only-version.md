# The tag is the only version

Until 3.3.2 the extension's version lived in four places: `src/manifest.json`,
`package.json`, `package-lock.json`, and the `vX.Y.Z` tag that starts
`release.yml`. Most of the release machinery existed to keep them in step. A bump
script wrote the three files, a release script committed the bump, pushed `master`,
tagged and pushed the tag, a unit test held the three files to each other on every
pull request, and the release workflow's first job refused a tag that disagreed
with them.

That worked from a host terminal. It did not work from the GitHub web interface,
which is where the maintainer wants to release from, with no checkout and no
version picked by hand. Any web-only flow had to land a bump commit on `master`
before the tag existed, and `master` is protected - required status checks, strict
up-to-date, linear history - so a workflow cannot just push one.

**The Release Tag is now the only place the version lives.** The committed
manifest, `package.json` and `package-lock.json` hold a fixed `0.0.0` for good, and
releasing means publishing the Draft Release.

## The decision

- `draft-release.yml` keeps a single **Draft Release** up to date after every push to
  `master`. Its tag is the next semantic version, computed from the conventional-commit
  headers since the last `v*` tag; its notes are GitHub's generated notes since that
  tag. The maintainer can raise the tag by hand, and a later run keeps a higher one.
- Publishing the draft from the Releases page creates the tag on the tip of `master`.
  That tag push starts `release.yml`, which is otherwise unchanged: lint, unit tests,
  build, E2E, the `chrome-web-store-production` approval, the store preflight, upload
  and submission. `release.yml` still triggers only on the tag push - adding
  `release: published` as well would start two runs for one publish.
- Every build stamps the real version into `dist/manifest.json`
  (`scripts/build-version.js`): the tag's version for a release build, the latest tag
  plus its `git describe` distance as `version_name` for a dev build, and `0.0.0` /
  `dev` when there are no tags. `scripts/webstore/package.js` stamps the tag again and
  `inspect-zip.js` checks it, so the ZIP submitted to the store always carries the
  version the release is named after.
- The bump script, the release script, the version-check job and script, the `release`
  and `release:version` npm scripts and their tests are gone. There is no terminal
  release path.
- `tests/unit/ManifestTests.ts` holds the manifest, `package.json` and both of
  `package-lock.json`'s root entries to `0.0.0`. It replaces the version-sync test.

## Alternatives rejected

- **A "prepare release" workflow that opens a bump PR.** Adds a pull request per
  release, and a PR opened with the workflow token does not trigger CI, so it could
  not pass the required checks without a second token.
- **Auto-tagging on the merge of a bump PR.** Same extra PR, and the tag is then made
  by automation the maintainer does not see happen.
- **A one-click workflow that commits the bump to `master`.** Needs a token that
  bypasses branch protection, which is exactly what the protection is there to stop.
- **A follow-up PR that syncs the committed files after each release.** An extra PR to
  review for something no reader of the repo needs.
- **A standing release-please-style PR.** Two workflows and a permanently open bot PR.
- **The third-party release-drafter action.** Hands `contents: write` to code outside
  this repo, and does not understand Chrome's four-part versions.

## What it costs

- **The repo no longer says which version it is.** `npm` prints `0.0.0` at the head of
  every script it runs. The built manifest is the place to look - a dev build's
  `version_name` names the last tag, the distance from it and the commit.
- **A shallow checkout builds as `0.0.0`.** Ordinary CI runs and the E2E Docker image
  (which has no `.git`) build that way. Chrome loads it fine, and neither ships.
- **The release page is public before the store has the package.** Publishing the
  draft is the first step, not the last: E2E, the environment approval and the store
  preflight all come after it. The release job prepends a "Submitted to the Chrome Web
  Store on DATE" line to the notes once the submission is made, and that line is what
  tells a reader the store has it. A release that fails after publishing is recovered
  by deleting the release and its tag, fixing, and re-running the draft workflow - see
  [RELEASE.md](../../RELEASE.md).
- **GitHub release immutability must stay off.** The package exists only after the tag,
  so it is attached to a release that is already published, which an immutable release
  refuses; and recovery reuses the tag name, which immutability forbids. The v3.3.3
  release was published while it was on and has no ZIP attached as a result.
- **The trigger moved, so the agent guard moved with it.** Publishing a release now
  creates a tag, so `.claude/settings.json` denies `gh release` writes and `gh api`
  calls to `/releases` alongside `git tag` and tag pushes. As before, this stops an
  accident, not a determined agent - see
  [ADR 0007](0007-develop-in-a-container-to-sandbox-the-agent.md).

## Consequences

- Do not commit a real version to `src/manifest.json`, `package.json` or
  `package-lock.json`. The placeholder test fails the pull request that tries.
- Do not reintroduce a check that compares the tag with committed files: there is
  nothing for it to compare.
- The version is chosen by commit messages (`feat:` minor, `!` or a `BREAKING CHANGE:`
  footer major, everything else patch), or by raising the draft's tag by hand. It is
  never chosen by editing a file.
