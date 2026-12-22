import manifest from "../../src/manifest.json";
import lock from "../../package-lock.json";
import pkg from "../../package.json";
import { PLACEHOLDER_VERSION as PLACEHOLDER } from "../../scripts/webstore/version.js";

/**
 * Guards the permission surface the extension ships to the Chrome Web Store.
 *
 * A submission was rejected for requesting "tabs", which none of the
 * chrome.tabs calls in ChromeMessageBus need: tabs.create never required it,
 * and tabs.query/tabs.sendMessage only lose the url/title/favIconUrl fields
 * without it - fields this extension does not read.
 *
 * A failure here means the permission surface grew. Fix it by removing the
 * permission, not by widening the expectation - unless the code genuinely
 * cannot work without it, in which case the store will want a justification.
 */
describe("manifest permissions", () => {

    it("should request only the storage and offscreen permissions", () => {
        // offscreen buys the one thing nothing else can: a document that is an
        // extension page, so a pronunciation clip loads under the extension's CSP
        // rather than under the CSP of whichever site the reader is on. Neither
        // permission shows the user a warning at install.
        // See docs/adr/0004-offscreen-audio-playback.md.
        expect(manifest.permissions).toEqual(["storage", "offscreen"]);
    });

    it("should not request the tabs permission", () => {
        expect(manifest.permissions).not.toContain("tabs");
    });

    it("should declare the translate-selection keyboard shortcut", () => {
        // A command is a manifest key, not a permission: it adds nothing to the list
        // above and shows the reader no warning at install. Nobody should "fix" the
        // permissions to match this.
        //
        // The shortcut is the one trigger no desktop can take for itself, which is
        // why it exists - ChromeOS and GNOME both intercept Alt+click before the page
        // is sent anything. Chrome owns the binding, at chrome://extensions/shortcuts.
        expect(Object.keys(manifest.commands)).toEqual(["translate-selection"]);

        const command = manifest.commands["translate-selection"];
        // Without a description Chrome shows a blank row in its shortcuts UI, and
        // the reader has no way to tell what they are rebinding.
        expect(command.description).toBeTruthy();
        // Not global: the shortcut should only fire while Chrome is focused. A global
        // one would be competing with the whole desktop for a chord, which is the
        // class of problem this feature exists to get out of.
        expect(command).not.toHaveProperty("global");
    });

    it("should not request any host permission", () => {
        // host_permissions buys an extension one thing here: a CORS bypass for the
        // dictionary lookups. Neither service needs it - both answer with
        // `Access-Control-Allow-Origin: *`, so the fetch in FetchLoader succeeds on
        // its own. Every fetch runs from the service worker or an extension page,
        // never from a content script, so none of them inherits a web page's origin;
        // and the content scripts are injected by content_scripts.matches, which is
        // independent of this field.
        //
        // If lookups ever start failing with a CORS error, check whether the service
        // dropped that header before re-adding the hosts here. The trade-offs, the
        // risks and the steps to restore are in
        // docs/adr/0003-no-host-permissions.md.
        expect(manifest).not.toHaveProperty("host_permissions");
    });

    it("should require the Chrome that has every API it calls", () => {
        // 116 is where chrome.runtime.getContexts arrives, and OffscreenAudioPlayer
        // asks it whether a document is already open. Offscreen documents themselves
        // go back to 109, so on 109-115 the LYSSNA button would throw on every click
        // - including on the pages where it used to work. Declaring the floor is what
        // keeps that from shipping: an older Chrome stays on the last version it can
        // run, silently, rather than updating into a broken button.
        //
        // Raise this only alongside an API that needs it. chrome.action.openPopup is
        // Chrome 127+ and deliberately not counted: BackgroundWorker degrades when it
        // is missing, so it does not set a floor. See
        // docs/adr/0004-offscreen-audio-playback.md.
        expect(manifest.minimum_chrome_version).toBe("116");
    });

    it("should not expose any resource to web pages", () => {
        // Every entry point is bundled into a self-contained IIFE and loaded
        // either as a content script or from an extension page, so no script
        // needs to be fetchable by a web page.
        //
        // This is also why the Translation Card's stylesheet is inlined into the
        // content script bundle rather than linked from its shadow root: a <link>
        // would need the stylesheet exposed here. See
        // docs/adr/0001-shadow-dom-for-translation-card.md.
        expect(manifest).not.toHaveProperty("web_accessible_resources");
    });

    it("should not inject any stylesheet into the pages it runs on", () => {
        // The Translation Card renders in a shadow root, which page-level CSS
        // cannot reach, and its host element is styled inline. A stylesheet
        // declared here would be dead weight on every page load - and worse,
        // silently ineffective, which is how the style leak looked in the
        // first place. Do not re-add one to style the card.
        manifest.content_scripts.forEach((script) => {
            expect(script).not.toHaveProperty("css");
        });
    });
});

/**
 * Guards the placeholder the repo declares in place of a version.
 *
 * The Release Tag is the only version (docs/adr/0008-the-tag-is-the-only-version.md):
 * every build stamps the real one into dist/manifest.json, from the tag for a
 * release and from `git describe` for a dev build. A real version committed here
 * would be a second copy of it, and nothing would keep the two in step - which is
 * how package.json once sat at 1.8.0 through four releases.
 *
 * A failure here means a version crept back into source. Put the placeholder
 * back; to release, publish the Draft Release (see RELEASE.md).
 */
describe("committed version placeholder", () => {

    it("should hold the placeholder in the manifest", () => {
        expect(manifest.version).toBe(PLACEHOLDER);
    });

    it("should hold the placeholder in package.json", () => {
        expect(pkg.version).toBe(PLACEHOLDER);
    });

    it("should hold the placeholder in both of package-lock.json's root entries", () => {
        expect(lock.version).toBe(PLACEHOLDER);
        expect(lock.packages[""].version).toBe(PLACEHOLDER);
    });
});
