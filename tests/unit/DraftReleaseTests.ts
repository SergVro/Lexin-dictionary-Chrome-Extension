import { syncDraftRelease } from "../../scripts/webstore/draft-release.js";

/**
 * After every push to master the Draft Release is brought up to date: its tag is
 * the next version computed from the commits since the Release Tag, and its
 * notes are GitHub's generated notes since that tag. Publishing it is what
 * releases, so these tests are about which draft ends up on the Releases page.
 */

interface FakeRelease {
    id: number;
    tagName: string;
    name: string;
    body: string;
    draft: boolean;
    target: string;
    createdAt: string;
    notesSince?: string | null;
}

/** A git history: the Release Tag (or none) and the commits made since it. */
function fakeGit(latestTag: string | null, messages: string[]) {
    return {
        latestTag: async () => latestTag,
        commitMessagesSince: async (tag: string | null) => {
            if (tag !== latestTag) {
                throw new Error(`asked for commits since ${tag}, latest tag is ${latestTag}`);
            }
            return messages;
        }
    };
}

/**
 * An in-memory Releases page. Notes are generated the way GitHub does it - a
 * body naming both refs - so a test can tell which base the notes came from.
 */
function fakeReleases(initial: Partial<FakeRelease>[] = []) {
    let nextId = 100;
    const releases: FakeRelease[] = initial.map((release, index) => ({
        id: index + 1,
        tagName: "v0.0.1",
        name: "",
        body: "",
        draft: false,
        target: "master",
        createdAt: `2026-01-0${index + 1}T00:00:00Z`,
        ...release
    }));

    const find = (id: number) => {
        const release = releases.find((candidate) => candidate.id === id);
        if (!release) {
            throw new Error(`no release ${id}`);
        }
        return release;
    };

    return {
        releases,
        drafts: () => releases.filter((release) => release.draft),
        list: async () => releases.map((release) => ({ ...release })),
        get: async (id: number) => ({ ...find(id) }),
        generateNotes: async ({ tagName, previousTagName }: { tagName: string; previousTagName: string | null }) =>
            `notes for ${tagName} since ${previousTagName ?? "the beginning"}`,
        createDraft: async ({ tagName, name, body, target }: Pick<FakeRelease, "tagName" | "name" | "body" | "target">) => {
            releases.push({
                id: nextId++, tagName, name, body, target, draft: true, createdAt: "2026-12-22T00:00:00Z"
            });
        },
        updateDraft: async (id: number, { tagName, name, body, target }: Pick<FakeRelease, "tagName" | "name" | "body" | "target">) => {
            const release = find(id);
            if (!release.draft) {
                throw new Error(`release ${id} is published`);
            }
            Object.assign(release, { tagName, name, body, target });
        }
    };
}

async function sync(git: ReturnType<typeof fakeGit>, releases = fakeReleases()) {
    await syncDraftRelease({ git, releases, log: () => { } });
    return releases;
}

describe("syncDraftRelease", () => {

    it("creates a patch-bump draft targeting master when none exists", async () => {
        const releases = await sync(fakeGit("v3.3.2", ["docs: add a glossary"]));

        expect(releases.drafts()).toEqual([expect.objectContaining({
            tagName: "v3.3.3",
            name: "v3.3.3",
            body: "notes for v3.3.3 since v3.3.2",
            target: "master"
        })]);
    });

    describe("bump size", () => {

        async function draftTagAfter(messages: string[], latestTag = "v3.3.2") {
            const releases = await sync(fakeGit(latestTag, messages));
            return releases.drafts().map((draft) => draft.tagName);
        }

        it.each([
            ["fix: handle an empty lookup"],
            ["chore(deps): bump vite from 8.3.4 to 8.4.4 (#86)"],
            ["docs: add GLOSSARY"],
            ["Update README"],
            [""]
        ])("gives a patch bump for %j", async (message) => {
            expect(await draftTagAfter([message])).toEqual(["v3.3.3"]);
        });

        it.each([
            ["feat: pronunciation audio"],
            ["Feat: pronunciation audio"],
            ["FEAT: pronunciation audio"],
            ["feat(card): pronunciation audio"]
        ])("gives a minor bump for %j, resetting the patch", async (message) => {
            expect(await draftTagAfter([message])).toEqual(["v3.4.0"]);
        });

        it.each([
            ["feat!: drop the legacy popup"],
            ["refactor(api)!: rename the message bus"],
            ["Fix!: change the storage format"]
        ])("gives a major bump for %j, resetting minor and patch", async (message) => {
            expect(await draftTagAfter([message])).toEqual(["v4.0.0"]);
        });

        it.each([
            ["BREAKING CHANGE: history is stored per direction"],
            ["BREAKING-CHANGE: history is stored per direction"]
        ])("gives a major bump for a %j footer", async (footer) => {
            const message = `fix: store history per direction\n\nLonger explanation.\n\n${footer}`;
            expect(await draftTagAfter([message])).toEqual(["v4.0.0"]);
        });

        it("lets the highest bump across the commits win", async () => {
            expect(await draftTagAfter([
                "fix: one",
                "feat: two",
                "chore(deps): three"
            ])).toEqual(["v3.4.0"]);

            expect(await draftTagAfter([
                "feat: one",
                "fix!: two",
                "docs: three"
            ])).toEqual(["v4.0.0"]);
        });

        it("ignores feat: bullets in the body of a squashed fix", async () => {
            const squash = [
                "fix: card position on narrow viewports (#80)",
                "",
                "* feat: wip flip the card",
                "* fix: clamp to the viewport",
                "feat: another wip commit"
            ].join("\n");

            expect(await draftTagAfter([squash])).toEqual(["v3.3.3"]);
        });

        it("does not read a bang in the subject as a breaking change", async () => {
            expect(await draftTagAfter(["fix: say hello!: properly"])).toEqual(["v3.3.3"]);
        });
    });

    describe("base version", () => {

        it("bumps from 0.0.0 when there is no Release Tag, with notes from the beginning", async () => {
            const releases = await sync(fakeGit(null, ["Initial commit", "fix: something"]));

            expect(releases.drafts()).toEqual([expect.objectContaining({
                tagName: "v0.0.1",
                body: "notes for v0.0.1 since the beginning"
            })]);
        });

        it("gives a minor bump from 0.0.0 too", async () => {
            const releases = await sync(fakeGit(null, ["feat: first feature"]));
            expect(releases.drafts().map((draft) => draft.tagName)).toEqual(["v0.1.0"]);
        });

        it("drops the fourth component of a four-part base tag before bumping", async () => {
            const patch = await sync(fakeGit("v3.3.2.7", ["fix: one"]));
            expect(patch.drafts().map((draft) => draft.tagName)).toEqual(["v3.3.3"]);

            const minor = await sync(fakeGit("v3.3.2.7", ["feat: one"]));
            expect(minor.drafts()).toEqual([expect.objectContaining({
                tagName: "v3.4.0",
                body: "notes for v3.4.0 since v3.3.2.7"
            })]);
        });

        it("creates no draft when nothing was committed since the Release Tag", async () => {
            const releases = await sync(fakeGit("v3.3.2", []));
            expect(releases.releases).toEqual([]);
        });

        it("leaves an existing draft alone when nothing was committed since the Release Tag", async () => {
            const existing = { id: 7, tagName: "v3.3.3", name: "v3.3.3", body: "old notes", draft: true };
            const releases = await sync(fakeGit("v3.3.2", []), fakeReleases([existing]));

            expect(releases.drafts()).toEqual([expect.objectContaining(existing)]);
        });
    });

    describe("an existing draft", () => {

        const git = () => fakeGit("v3.3.2", ["fix: one", "fix: two"]);

        it("is updated in place rather than joined by a second one", async () => {
            const releases = await sync(git(), fakeReleases([
                { id: 7, tagName: "v3.3.3", name: "v3.3.3", body: "stale notes", draft: true }
            ]));

            expect(releases.drafts()).toEqual([expect.objectContaining({
                id: 7,
                tagName: "v3.3.3",
                name: "v3.3.3",
                body: "notes for v3.3.3 since v3.3.2",
                target: "master"
            })]);
        });

        it("has its notes regenerated against the previous tag on every run", async () => {
            const releases = fakeReleases([
                { id: 7, tagName: "v3.3.3", name: "v3.3.3", body: "", draft: true }
            ]);

            await sync(fakeGit("v3.3.2", ["fix: one"]), releases);
            releases.drafts()[0].body = "edited by hand";
            await sync(fakeGit("v3.3.2", ["fix: one", "fix: two"]), releases);

            expect(releases.drafts()[0].body).toBe("notes for v3.3.3 since v3.3.2");
        });

        it("keeps a hand-set tag that is higher than the computed version", async () => {
            const releases = await sync(git(), fakeReleases([
                { id: 7, tagName: "v4.0.0", name: "Big one", body: "", draft: true }
            ]));

            expect(releases.drafts()).toEqual([expect.objectContaining({
                id: 7,
                tagName: "v4.0.0",
                name: "v4.0.0",
                body: "notes for v4.0.0 since v3.3.2"
            })]);
        });

        it("keeps a higher hand-set four-part tag", async () => {
            const releases = await sync(git(), fakeReleases([
                { id: 7, tagName: "v3.3.3.1", draft: true }
            ]));

            expect(releases.drafts().map((draft) => draft.tagName)).toEqual(["v3.3.3.1"]);
        });

        it.each([
            ["lower", "v3.3.2.9"],
            ["equal", "v3.3.3"],
            ["equal but written differently", "v3.3.3.0"],
            ["not a valid version", "v3.3.x"],
            ["all zero", "v0.0.0"]
        ])("has a hand-set tag that is %s replaced by the computed version", async (_case, tagName) => {
            // A fix since v3.3.2 computes v3.3.3, so the "equal" rows really are equal.
            const releases = await sync(fakeGit("v3.3.2", ["fix: one"]), fakeReleases([
                { id: 7, tagName, name: tagName, draft: true }
            ]));

            expect(releases.drafts()).toEqual([expect.objectContaining({
                id: 7, tagName: "v3.3.3", name: "v3.3.3"
            })]);
        });

        it("updates only the newest when there are several, and leaves the rest alone", async () => {
            const older = { id: 1, tagName: "v3.3.3", name: "v3.3.3", body: "older", draft: true, createdAt: "2026-01-01T00:00:00Z" };
            const newer = { id: 2, tagName: "v3.3.4", name: "v3.3.4", body: "newer", draft: true, createdAt: "2026-02-01T00:00:00Z" };
            const releases = await sync(git(), fakeReleases([newer, older]));

            expect(releases.drafts()).toEqual([
                expect.objectContaining({ id: 2, tagName: "v3.3.4", body: "notes for v3.3.4 since v3.3.2" }),
                expect.objectContaining(older)
            ]);
        });

        it("logs the drafts it leaves alone", async () => {
            const lines: string[] = [];
            await syncDraftRelease({
                git: git(),
                releases: fakeReleases([
                    { id: 1, tagName: "v3.9.0", draft: true, createdAt: "2026-01-01T00:00:00Z" },
                    { id: 2, tagName: "v3.3.4", draft: true, createdAt: "2026-02-01T00:00:00Z" }
                ]),
                log: (line: string) => { lines.push(line); }
            });

            expect(lines.join("\n")).toMatch(/v3\.9\.0/);
        });

        it("is not one the automation owns unless its tag starts with v", async () => {
            const foreign = { id: 7, tagName: "notes-draft", name: "Scratch", body: "mine", draft: true };
            const releases = await sync(git(), fakeReleases([foreign]));

            expect(releases.drafts()).toEqual([
                expect.objectContaining(foreign),
                expect.objectContaining({ tagName: "v3.3.3", body: "notes for v3.3.3 since v3.3.2" })
            ]);
        });
    });

    describe("published releases", () => {

        it("are not edited when the draft was published after it was listed", async () => {
            const releases = fakeReleases([
                { id: 7, tagName: "v3.3.3", name: "v3.3.3", body: "published notes", draft: true }
            ]);
            // The maintainer publishes the draft from the web UI while the sync runs.
            const list = releases.list;
            releases.list = async () => {
                const listed = await list();
                releases.releases[0].draft = false;
                return listed;
            };
            const lines: string[] = [];

            const result = await syncDraftRelease({
                git: fakeGit("v3.3.2", ["fix: one"]), releases, log: (line: string) => { lines.push(line); }
            });

            expect(result).toEqual({ action: "skipped", tagName: "v3.3.3" });
            expect(releases.releases).toEqual([expect.objectContaining({
                id: 7, tagName: "v3.3.3", body: "published notes", draft: false
            })]);
            expect(lines.join("\n")).toMatch(/v3\.3\.3.*published/);
        });

        it("are never modified, even when one carries the computed tag", async () => {
            const published = [
                { id: 1, tagName: "v3.3.2", name: "v3.3.2", body: "shipped", draft: false },
                { id: 2, tagName: "v3.3.3", name: "v3.3.3", body: "odd but published", draft: false }
            ];
            const releases = await sync(fakeGit("v3.3.2", ["fix: one"]), fakeReleases(published));

            expect(releases.releases.filter((release) => !release.draft))
                .toEqual(published.map((release) => expect.objectContaining(release)));
            expect(releases.drafts()).toHaveLength(1);
        });
    });
});
