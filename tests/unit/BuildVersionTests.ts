import { stampManifest } from "../../scripts/build-version.js";

/**
 * The build stamps the version into dist/manifest.json from the Release Tag or from
 * `git describe`, never from the version committed in src/manifest.json - which is
 * what lets source hold a placeholder. See GitHub issues #87 and #88.
 */
describe("stampManifest", () => {

    const source = {
        manifest_version: 3,
        name: "Lexin",
        version: "9.9.9",
        description: "Swedish dictionary"
    };

    // Local time, as the stamp is: 2 August 2026, 13:45:10.
    const builtAt = new Date(2026, 7, 2, 13, 45, 10);

    it("stamps the Release Tag's version and no version_name in a release build", () => {
        const manifest = stampManifest(source, { releaseTag: "v3.4.0" }, builtAt);

        expect(manifest.version).toBe("3.4.0");
        expect(manifest).not.toHaveProperty("version_name");
    });

    it("stamps the nearest Release Tag, its distance and the short sha in a dev build after commits", () => {
        const manifest = stampManifest(source, { describe: "v3.3.2-8-g60e390a" }, builtAt);

        expect(manifest.version).toBe("3.3.2");
        expect(manifest.version_name).toBe("3.3.2+8 60e390a (dev build 2026-08-02 13:45:10)");
    });

    it("leaves out the distance and sha in a dev build exactly at a tag", () => {
        const manifest = stampManifest(source, { describe: "v3.3.2" }, builtAt);

        expect(manifest.version).toBe("3.3.2");
        expect(manifest.version_name).toBe("3.3.2 (dev build 2026-08-02 13:45:10)");
    });

    it("falls back to 0.0.0 and a plain dev version_name when no tag is available", () => {
        // A shallow CI checkout, or the E2E image, which copies no .git at all.
        const manifest = stampManifest(source, {}, builtAt);

        expect(manifest.version).toBe("0.0.0");
        expect(manifest.version_name).toBe("dev (dev build 2026-08-02 13:45:10)");
    });

    it.each([
        ["a pre-release tag", "v3.4.0-beta"],
        ["a pre-release tag after commits", "v3.4.0-beta-3-g60e390a"],
        ["a tag that is not a version", "vnext"],
        ["an all-zero tag", "v0.0.0-2-g60e390a"],
        ["output that is not a describe at all", "fatal: something odd"]
    ])("falls back to the no-tag stamp, with a warning, for %s", (_case, describe) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        try {
            const manifest = stampManifest(source, { describe }, builtAt);

            expect(manifest.version).toBe("0.0.0");
            expect(manifest.version_name).toBe("dev (dev build 2026-08-02 13:45:10)");
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(describe));
        } finally {
            warn.mockRestore();
        }
    });

    it("keeps every other manifest key, with version_name right after version", () => {
        const manifest = stampManifest(source, { describe: "v3.3.2-8-g60e390a" }, builtAt);

        expect(Object.keys(manifest)).toEqual(
            ["manifest_version", "name", "version", "version_name", "description"]);
        expect(manifest.description).toBe("Swedish dictionary");
    });
});
