import { strict as assert } from "node:assert";
import { test } from "node:test";
import { BLUR_FAILED, pageCss, setUpAppearance, translucencySupport, translucentWhenMade, windowOptions, windowsPath, type AppearanceHost, type WindowsBlur } from "../main/window/appearance";
import { defaultSettings, validateSettings } from "../main/core/settings";

test("macOS and Windows 11 22H2 blur at any time; Linux and Windows 10 need the window made see-through at start", () => {
    assert.deepEqual(translucencySupport("darwin", "15.1.0", false), { kind: "live", blur: "system" });
    assert.deepEqual(translucencySupport("win32", "10.0.22631", false), { kind: "live", blur: "system" });
    assert.deepEqual(translucencySupport("linux", "6.8.0", false), { kind: "restart" });
    assert.deepEqual(translucencySupport("linux", "6.8.0", true), { kind: "live", blur: "compositor" });
});

test("Windows: a backdrop material from 22H2, the blur-behind accent from Windows 10's first build", () => {
    const cases: [string, ReturnType<typeof windowsPath>][] = [
        ["10.0.10240", "blur-behind"], // Windows 10 1507
        ["10.0.17134", "blur-behind"], // Windows 10 1803
        ["10.0.19045", "blur-behind"], // Windows 10 22H2
        ["10.0.20348", "blur-behind"], // Windows Server 2022, the test runner
        ["10.0.22000", "blur-behind"], // Windows 11 21H2
        ["10.0.22621", "material"], // Windows 11 22H2
        ["10.0.26100", "material"],
        ["6.3.9600", "none"], // Windows 8.1
        ["", "none"],
    ];

    for (const [version, path] of cases) {
        assert.equal(windowsPath(version), path, version);
    }

    for (const version of ["10.0.10240", "10.0.17134", "10.0.19045", "10.0.22000"]) {
        assert.deepEqual(translucencySupport("win32", version, false), { kind: "restart" }, version);
        assert.deepEqual(translucencySupport("win32", version, true), { kind: "live", blur: "system" }, version);
        assert.equal(translucentWhenMade("win32", version), true, version);
    }

    assert.deepEqual(translucencySupport("win32", "10.0.22621", false), { kind: "live", blur: "system" });
    assert.deepEqual(translucencySupport("win32", "10.0.22621", true), { kind: "live", blur: "system" });
    assert.equal(translucentWhenMade("win32", "10.0.22621"), false);
    assert.equal(translucencySupport("win32", "6.3.9600", false).kind, "unsupported");
    assert.equal(translucentWhenMade("linux", "6.8.0"), true);
    assert.equal(translucentWhenMade("darwin", "15.1.0"), false);
});

test("a macOS window is always made with vibrancy, so its compositor clears what it redraws", () => {
    const off = { ...defaultSettings().appearance, translucent: false, macMaterial: "hud" as const };

    // Off too: setVibrancy later cannot make an opaque compositor see-through, and see-through views then ghost.
    assert.deepEqual(windowOptions("darwin", off), { vibrancy: "hud" });
    assert.deepEqual(windowOptions("darwin", { ...off, translucent: true }), { vibrancy: "hud" });
    assert.deepEqual(windowOptions("linux", off), {});
    assert.deepEqual(windowOptions("linux", { ...off, translucent: true }), { transparent: true });
    // Windows 11 22H2: the backdrop material sets the compositor's state itself, at any time.
    assert.deepEqual(windowOptions("win32", { ...off, translucent: true }, "10.0.22631"), {});
    // Windows 10: a material only marks the window see-through (never `transparent`, which takes the resizable frame).
    assert.deepEqual(windowOptions("win32", { ...off, translucent: true }, "10.0.19045"), { backgroundMaterial: "acrylic" });
    assert.deepEqual(windowOptions("win32", off, "10.0.19045"), {});
});

/** A window and its views that remember what was set on them. */
function fakeHost(systemVersion: string, translucentAtStart: boolean, blur: WindowsBlur | undefined) {
    const calls: string[] = [];
    const listeners = new Map<string, () => void>();
    const view = { setBackgroundColor: (color: string) => calls.push(`view ${color}`) };
    const window = {
        setBackgroundMaterial: (material: string) => calls.push(`material ${material}`),
        setVibrancy: () => calls.push("vibrancy"),
        setBackgroundColor: (color: string) => calls.push(`window ${color}`),
        getNativeWindowHandle: () => Buffer.from([1, 2, 0, 0, 0, 0, 0, 0]),
        on: (event: string, listener: () => void) => listeners.set(event, listener),
    };
    const inserted: string[] = [];
    const server = {
        isDestroyed: () => false,
        insertCSS: (css: string) => {
            inserted.push(css);

            return Promise.resolve(String(inserted.length));
        },
        removeInsertedCSS: () => Promise.resolve(),
    };
    const failed: string[] = [];
    const host = {
        platform: "win32",
        systemVersion,
        window,
        views: [view],
        server,
        onServerOrigin: () => true,
        translucentAtStart,
        solid: () => "#123456",
        ...(blur === undefined ? {} : { blur }),
        blurStarting: () => calls.push("starting"),
        blurFailed: () => failed.push("failed"),
    } as unknown as AppearanceHost;

    return { host, calls, listeners, inserted, failed };
}

function fakeBlur(answers: boolean[]): WindowsBlur & { seen: [bigint, boolean][] } {
    const seen: [bigint, boolean][] = [];
    let failure: string | undefined;

    return {
        seen,
        set: (handle, on) => {
            seen.push([handle.readBigUInt64LE(0), on]);
            const ok = answers.shift() ?? true;

            if (!ok) failure = "SetWindowCompositionAttribute returned FALSE (on)";

            return ok;
        },
        failure: () => failure,
    };
}

function withAppearance(translucent: boolean, opacity = 60) {
    const settings = defaultSettings();

    settings.appearance.translucent = translucent;
    settings.appearance.opacity = opacity;

    return settings;
}

test("Windows 11 22H2 keeps the backdrop material and never loads the blur", () => {
    const blur = fakeBlur([]);
    const h = fakeHost("10.0.22631", false, blur);
    const appearance = setUpAppearance(h.host);

    appearance.apply(withAppearance(true));
    appearance.apply(withAppearance(false));
    assert.deepEqual(h.calls, ["material acrylic", "window #00000000", "view #00000000", "material none", "window #123456", "view #123456"]);
    assert.equal(blur.seen.length, 0);
});

test("Windows 10: the blur turns on and off with the setting, in a window made see-through", async () => {
    const blur = fakeBlur([]);
    const h = fakeHost("10.0.19045", true, blur);
    const appearance = setUpAppearance(h.host);

    assert.deepEqual(appearance.support(), { kind: "live", blur: "system" });
    appearance.apply(withAppearance(true, 60));
    // The crash guard hears of it first; Electron's material calls are not used below 22H2.
    assert.deepEqual(h.calls, ["starting", "window #00000000", "view #00000000"]);
    assert.deepEqual(blur.seen, [[0x201n, true]]);
    await new Promise((resolve) => setImmediate(resolve));
    // The opacity slider still applies to the page.
    assert.match(h.inserted.at(-1) ?? "", /var\(--gui-bg\) 60%/);

    appearance.apply(withAppearance(true, 70)); // A new opacity does not call Windows again.
    assert.equal(blur.seen.length, 1);
    appearance.apply(withAppearance(false));
    assert.deepEqual(blur.seen.at(-1), [0x201n, false]);
    assert.deepEqual(h.calls.slice(-2), ["window #123456", "view #123456"]);

    // Twenty times on and off.
    for (let i = 0; i < 20; i++) appearance.apply(withAppearance(i % 2 === 0));
    assert.equal(blur.seen.length, 22);

    // Shown again after a hide: the accent is given again.
    appearance.apply(withAppearance(true));
    const before = blur.seen.length;

    h.listeners.get("show")?.();
    assert.equal(blur.seen.length, before + 1);
});

test("Windows 10: a window made solid shows the restart row and never loads the blur", () => {
    const h = fakeHost("10.0.19045", false, undefined);
    const appearance = setUpAppearance(h.host);

    assert.deepEqual(appearance.support(), { kind: "restart" });
    appearance.apply(withAppearance(true));
    assert.deepEqual(h.calls, ["window #123456", "view #123456"]);
});

test("Windows 10: when Windows refuses the blur, the window stays solid and the setting says why", async () => {
    const blur = fakeBlur([false]);
    const h = fakeHost("10.0.19045", true, blur);
    const appearance = setUpAppearance(h.host);

    appearance.apply(withAppearance(true));
    assert.deepEqual(h.calls, ["starting", "window #123456", "view #123456"]);
    assert.deepEqual(appearance.support(), { kind: "unsupported", message: BLUR_FAILED });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.inserted.length, 0);

    // From then on, nothing calls Windows.
    appearance.apply(withAppearance(true));
    assert.equal(blur.seen.length, 1);
});

test("Windows 10: a blur lost on show turns the window solid and tells the settings screen", async () => {
    const blur = fakeBlur([true, false]);
    const h = fakeHost("10.0.19045", true, blur);
    const appearance = setUpAppearance(h.host);

    appearance.apply(withAppearance(true));
    h.listeners.get("show")?.();
    assert.deepEqual(h.calls.slice(-2), ["window #123456", "view #123456"]);
    assert.deepEqual(h.failed, ["failed"]);
    assert.equal(appearance.support().kind, "unsupported");
});

test("the page's grounds take the opacity; what floats over them stays solid", () => {
    const css = pageCss(82);

    assert.match(css, /--bg: color-mix\(in srgb, var\(--gui-bg\) 82%, transparent\)/);
    assert.match(css, /--panel: color-mix\(in srgb, var\(--gui-panel\) 82%, transparent\)/);
    // The desk, between tiled windows, lets more through.
    assert.match(css, /var\(--gui-desk\) 47%/);
    assert.match(css, /\.sheet,[\s\S]*--bg: var\(--gui-bg\);/);
    assert.match(pageCss(20), /var\(--gui-desk\) 0%/);
    assert.match(pageCss(140), /var\(--gui-bg\) 100%/);
});

test("appearance is off by default, and its values are checked", () => {
    assert.equal(defaultSettings().appearance.translucent, false);

    const { settings, problems } = validateSettings({
        appearance: { translucent: true, opacity: 150, macMaterial: "hud", windowsMaterial: "glass" },
    });

    assert.equal(settings.appearance.translucent, true);
    assert.equal(settings.appearance.opacity, 82);
    assert.equal(settings.appearance.macMaterial, "hud");
    assert.equal(settings.appearance.windowsMaterial, "acrylic");
    assert.equal(settings.appearance.trayMenu, "windows");
    assert.deepEqual(problems.map((problem) => problem.path).sort(), ["appearance.opacity", "appearance.windowsMaterial"]);

    assert.equal(validateSettings({ appearance: { trayMenu: "theme" } }).settings.appearance.trayMenu, "theme");
    assert.equal(validateSettings({ appearance: { trayMenu: "fancy" } }).settings.appearance.trayMenu, "windows");
});
