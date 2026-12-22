# Releasing to the Chrome Web Store

**To release, publish the Draft Release.** Everything else is automated, and there is
no other way: no script, no terminal, no version file to edit. The tag is the only
version - see [ADR 0008](docs/adr/0008-the-tag-is-the-only-version.md).

- [`.github/workflows/draft-release.yml`](.github/workflows/draft-release.yml) keeps a
  single Draft Release up to date after every push to `master`.
- Publishing it creates its `vX.Y.Z` tag, and that tag push runs
  [`.github/workflows/release.yml`](.github/workflows/release.yml). It reuses the same
  lint/test/build gate ([`ci.yml`](.github/workflows/ci.yml)) and Docker E2E suite
  ([`test.yml`](.github/workflows/test.yml)) as ordinary CI - both are declared with
  `workflow_call`, so `release.yml` calls them as jobs instead of duplicating their
  steps - then packages a deterministic ZIP, authenticates to Google Cloud via OIDC
  (no stored service-account key), submits the package to the Chrome Web Store API v2
  for automatic publication once Google's review succeeds, and attaches the package
  to the release.

## Cutting a release

1. Open **Releases** on GitHub. The Draft Release is at the top, named after its tag
   (say `v3.3.3`), with notes listing the pull requests merged since the last release.
2. Look it over. Raise the version if you want to (see below), edit the notes if you
   want to.
3. Click **Publish release**. GitHub creates the tag on the tip of `master`, and the
   tag push starts `release.yml`.
4. When the run reaches the `publish` job, approve the `chrome-web-store-production`
   deployment. Nothing reaches the store without that approval.

There is no draft when nothing has been committed since the last tag. If you need one
straight away - after deleting a failed release, say - run **Draft Release** by hand
from the Actions tab.

Agents cannot do any of this: `.claude/settings.json` denies `gh release` writes,
`gh api` calls to `/releases`, `git tag` and tag pushes. Releasing is the maintainer's
click. See [ADR 0007](docs/adr/0007-develop-in-a-container-to-sandbox-the-agent.md).

## The version

The draft's tag is computed from the first line of every commit on `master` since the
last `v*` tag, read as a conventional-commit header and matched case-insensitively:

| Commit | Bump |
|---|---|
| `!` before the colon (`feat!:`, `refactor(api)!:`), or a `BREAKING CHANGE:` footer anywhere in the message | major - `3.3.2` → `4.0.0` |
| `feat:` or `feat(scope):` | minor - `3.3.2` → `3.4.0` |
| anything else - `fix:`, `chore:`, `docs:`, Dependabot's `chore(deps):`, untyped messages | patch - `3.3.2` → `3.3.3` |

The highest bump among the commits wins. Only the first line counts (plus the
`BREAKING CHANGE:` footer), so a `feat:` listed in the body of a squashed fix PR does
not make a minor release.

Chrome allows a fourth version component, so `vX.Y.Z.W` tags work. A bump from one
drops the fourth component and bumps the rest: `v3.3.2.1` → `v3.3.3`.

`src/manifest.json`, `package.json` and `package-lock.json` hold `0.0.0` and always
will; a unit test fails any pull request that changes that. The build stamps the real
version into `dist/manifest.json` instead (`scripts/build-version.js`): the tag's
version for the release build, and for a local build the last tag's version with a
`version_name` like `3.3.2+5 abc1234 (dev build <time>)`. Packaging stamps the tag
again and the ZIP inspection checks it, so the submitted manifest always carries the
release's version.

## Editing the draft by hand

Edit it on GitHub like any release.

- **The tag.** A version *higher* than the computed one is kept: later runs of the
  draft workflow leave it alone. One that is lower, equal or not a valid version is
  replaced by the computed one on the next run. Pick a version higher than what the
  store has; the store preflight rejects a version that does not increment the
  published one.
- **The notes** are regenerated from scratch on every run, so hand edits last only
  until the next push to `master`. Make them just before publishing.
- **The title** is always reset to the tag.
- The draft workflow owns the newest draft with a `v*` tag. If there are several, it
  updates that one and leaves the rest alone; it never touches a published release.

## The release page goes public first

Publishing the draft is the first step of a release, not the last. The release page
is public while E2E runs, while the environment awaits your approval, and while the
store preflight checks the item - any of which can still stop the release. Once the
submission is made, the `github-release` job attaches the ZIP and its checksum and
puts a line at the top of the notes:

> Submitted to the Chrome Web Store on DATE. Google publishes it automatically once
> review passes - see the store listing

That line is what tells a reader the store has the package. Google publishes it
hours to days later.

## When a release fails after publishing

If E2E, the store preflight or the upload rejects the release - or Google rejects
the submission in review:

1. Delete the release and its tag on GitHub (the release's **Delete** button, then the
   tag under **Tags**). A tag left behind would be the base of the next version.
2. Fix the problem and merge the fix to `master`.
3. The push rebuilds the draft. To get it without waiting, run **Draft Release** from
   the Actions tab.
4. Publish again. After a rejection in review the store has already seen that
   version, so raise the draft's tag by hand first.

If only the `github-release` job failed - a transient GitHub API error - do not delete
anything: use **Re-run failed jobs**. The store already has the package, and that job
is safe to repeat (see step 11 below).

If it failed with "immutable release", release immutability was switched on (see step 7
of the one-time setup). The store already has the package and the store line is on the
notes, but GitHub will never accept assets on that release: turn immutability off for
the next release, and take the package from the run's `chrome-web-store-package-X.Y.Z`
artifact if you need it. Re-running will not help.

## One-time setup

Most of this is scripted. [`scripts/webstore/setup-wif.sh`](scripts/webstore/setup-wif.sh)
creates the Google Cloud project, the publisher service account, the workload
identity pool and its GitHub OIDC provider, then the protected GitHub
environment and the variables the workflow reads. Every step checks before it
acts, so the script is safe to re-run:

```bash
CWS_PUBLISHER_ID=<publisher id> CWS_EXTENSION_ID=<extension id> \
  bash scripts/webstore/setup-wif.sh
```

It needs `gcloud` and `gh` installed and authenticated as an account that can
create Google Cloud projects and administer this repository. Names and IDs are
overridable through the environment - see section 0 of the script. Steps 2 and
6 below are dashboard-only and have no API, and step 7 is a repository setting;
everything else the script handles.

1. **Google Cloud project and APIs** - scripted. Enables `iam`,
   `iamcredentials`, `sts`, `chromewebstore` and `cloudresourcemanager`.
   `iamcredentials` is the one that backs the workflow's `token_format:
   access_token`, and is easy to miss.
2. **Link the service account to the publisher** - *manual*. The script
   creates the account; add its email under the Chrome Web Store Developer
   Dashboard's Account section yourself. Only one service account can be
   linked to a publisher at a time. Skipping this is silent until release
   time: authentication succeeds and the upload then fails with a 403.
   ([service-account setup](https://developer.chrome.com/docs/webstore/service-accounts))
3. **Workload Identity Federation** - scripted; see the table below for what
   it grants. This is what avoids storing a long-lived JSON key in GitHub.
   ([GitHub OIDC guidance](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-google-cloud-platform))
4. **Protected GitHub environment** - scripted. Creates
   `chrome-web-store-production` with a required-reviewer rule and a `v*.*.*`
   tag deployment policy, so no branch can deploy to it.
5. **Environment variables** on that environment (Settings → Environments →
   chrome-web-store-production → Variables - not secrets, none of these are
   sensitive on their own). The script sets the first three unconditionally
   and the last two only if you pass them in:
   - `GCP_PROJECT_ID`
   - `GCP_WIF_PROVIDER` - the full workload identity provider resource name
   - `GCP_SERVICE_ACCOUNT` - the service account email to impersonate
   - `CWS_PUBLISHER_ID`
   - `CWS_EXTENSION_ID`
6. **For a brand-new store item** - *manual*. Create it in the Developer
   Dashboard and complete its Store Listing, Privacy, and visibility settings
   once. The API's upload endpoint only updates an existing item - it cannot
   create one.
7. **Release immutability off** - *manual*. Under Settings → General →
   Releases, leave **Enable release immutability** unchecked (and no
   organization policy forcing it). The package is built only after the tag
   exists, so it can only be attached after the release is published, and
   GitHub refuses new assets on a published immutable release. Immutability
   would also make the recovery above impossible: a deleted immutable
   release's tag name can never be used again.

### What the federation grants

| | |
|---|---|
| Issuer | `https://token.actions.githubusercontent.com` |
| Mapped attributes | `google.subject`, `repository`, `repository_owner`, `ref`, `environment`, `actor` |
| Condition | this repo (by numeric ID) **and** `ref_type == 'tag'` **and** `ref` starts with `refs/tags/v` **and** `environment == 'chrome-web-store-production'` |
| Grant | `roles/iam.workloadIdentityUser` on the service account, to `principalSet://.../attribute.repository/SergVro/Lexin-dictionary-Chrome-Extension` |

Two choices in there are deliberate. The condition matches on the numeric
`repository_id` and `repository_owner_id` rather than the string names,
because names are reusable after a rename and the numeric IDs are not. And the
grant is bound to `attribute.repository` rather than to the subject, because a
job that declares an environment gets a `sub` of
`repo:OWNER/REPO:environment:NAME` instead of the ref form - a subject-based
binding would be needlessly brittle.

Google requires an attribute condition for shared issuers like GitHub. Without
one it refuses to create the provider, since otherwise any repository on GitHub
could mint tokens against this project.

### Verifying the setup

```bash
gcloud iam workload-identity-pools providers describe github-actions \
  --location=global --workload-identity-pool=github \
  --project="$GCP_PROJECT_ID" \
  --format='yaml(state,attributeCondition,attributeMapping)'

gcloud iam service-accounts get-iam-policy "$GCP_SERVICE_ACCOUNT"

gh variable list --env chrome-web-store-production
```

Section 10 of the script prints all three at the end of a run. Note that the
attribute condition itself is only truly exercised by a real tag push, so the
first release doubles as the test of the OIDC path.

## What the workflow does

1. Calls `ci.yml` (lint, unit tests, build) and `test.yml` (Docker-based
   Playwright E2E suite) as reusable workflow jobs - the exact same gates as
   ordinary CI, defined once and shared rather than duplicated. Only once both
   succeed does the `publish` job start.
2. Waits for the maintainer's approval at the `chrome-web-store-production`
   environment gate, then rebuilds `dist/` with the tag's version stamped in
   (needed locally to package it).
3. Packages `dist/` into `lexin-extension-<version>.zip` with `manifest.json`
   at the root (`scripts/webstore/package.js`), plus a `.sha256` checksum.
   Two builds from the same commit and tag produce byte-identical ZIPs.
4. Inspects the ZIP (`scripts/webstore/inspect-zip.js`) to confirm the
   expected top-level files are present and the manifest version matches the
   tag.
5. Uploads the ZIP and checksum as a workflow artifact for audit/debugging.
6. Authenticates to Google Cloud via `google-github-actions/auth`, requesting
   a short-lived `chromewebstore`-scoped access token (`token_format:
   access_token`, `create_credentials_file: false`) - no JSON key ever touches
   the runner.
7. Runs a Chrome Web Store preflight (`scripts/webstore/chrome-web-store.js`'s
   `fetchStatus` / `assertReleasable`) that blocks the release if the item has
   been taken down, is under an active policy warning, already has a submission
   awaiting review, or the target version does not increment the published one.
8. Uploads the package via the v2 `media.upload` endpoint, polling with a
   bounded number of attempts if the API reports `UPLOAD_IN_PROGRESS`.
9. Submits the item for publication via the v2 `publish` endpoint
   (`publishType: DEFAULT_PUBLISH`, `blockOnWarnings: true`). Google publishes
   it automatically once review succeeds - the workflow's job succeeding means
   "accepted and submitted for review", not "live in the store".
10. Writes a job summary with the version, checksum, extension ID, and
    returned submission state. Credentials are never printed.
11. In a separate `github-release` job, downloads that artifact and attaches
    the ZIP and its checksum to the release - the one the maintainer published
    - so the exact submitted package outlives the 90-day artifact retention.
    It prepends the "Submitted to the Chrome Web Store" line to the notes, but
    only if no such line is there yet, so a re-run does not add a second. If
    the release does not exist (a tag pushed some other way), it creates one
    with generated notes, the store line and the assets.

    It is a distinct job on purpose. The store submission is not repeatable -
    the preflight in step 7 blocks a second upload while the first still awaits
    review - so if release creation were a step on the publish job, a transient
    GitHub API failure would be unrecoverable: GitHub re-runs whole jobs, and
    the retry would fail at the store step before ever reaching it. Split out,
    "Re-run failed jobs" replays only this job, and the assets are uploaded
    with `--clobber`.

The release job runs under the `chrome-web-store-production` environment with
a non-cancelling concurrency group, so two tag pushes can't race each other
into overlapping submissions.
