/**
 * A see-through, blurred window. Each desktop does it its own way:
 *
 * - macOS: vibrancy, the system's blur under the window. It turns on and off at any time, but only in a window made
 *   with vibrancy (`windowOptions`).
 * - Windows 11 (22H2 and newer): a backdrop material, acrylic or mica. It turns on and off at any time.
 * - Windows 10, and Windows 11 before 22H2: the system's blur-behind (src/main/window/windows-blur.ts). Electron
 *   makes the window's compositor see-through only for a window made so, so turning it on takes a restart, as on
 *   Linux; off works at once.
 * - Linux: a window is see-through only when it is made so, so turning it on takes a restart. The compositor blurs
 *   it with its own settings (Hyprland's `decoration:blur`, KWin's Blur effect); GNOME shows it see-through only.
 *
 * The window's own color and the views' backgrounds turn see-through, and the server's page gets a few lines of CSS
 * that let its grounds through. That CSS reads Pi Pocket's theme tokens (docs/extensions/reference/theme-surface.md
 * there): when a release renames them, the page only stays solid.
 */
import type { BaseWindow, BaseWindowConstructorOptions, WebContents, WebContentsView } from "electron";
import type { Settings, TranslucencySupport } from "../../shared/types";
import { diagnose } from "../diagnostics/stall-watchdog";
import { windowsBlur, type SetBlur } from "./windows-blur";

const CLEAR = "#00000000";

/** Windows 11 22H2, the first build with backdrop materials for apps. */
const FIRST_MATERIAL_BUILD = 22621;

/** Windows 10's first build. */
const FIRST_WINDOWS_10_BUILD = 10240;

/** The note when Windows refuses the blur. */
export const BLUR_FAILED = "Transparency could not be turned on on this version of Windows.";

/** The note when the last start went down just after the blur turned on (src/main/window/blur-guard.ts). */
export const BLUR_CRASHED = "Pi Pocket closed just after transparency turned on, so it started without it. Turn it on to try again.";

/**
 * How Windows makes the window see-through: a backdrop material (Windows 11 22H2 and newer), the blur-behind accent
 * (Windows 10, and Windows 11 before 22H2), or not at all.
 */
export type WindowsPath = "material" | "blur-behind" | "none";

export function windowsPath(systemVersion: string): WindowsPath {
    const build = Number(systemVersion.split(".")[2] ?? 0);

    if (build >= FIRST_MATERIAL_BUILD) {
        return "material";
    }

    return build >= FIRST_WINDOWS_10_BUILD ? "blur-behind" : "none";
}

/** Whether the window is see-through only when it is made so: then turning it on takes a restart. */
export function translucentWhenMade(platform: string, systemVersion: string): boolean {
    return platform === "linux" || (platform === "win32" && windowsPath(systemVersion) === "blur-behind");
}

/** What this desktop can do. `atStart`: the window was made see-through when it was made (Linux and Windows 10). */
export function translucencySupport(platform: string, systemVersion: string, atStart: boolean): TranslucencySupport {
    switch (platform) {
        case "darwin":
            return { kind: "live", blur: "system" };
        case "win32":
            switch (windowsPath(systemVersion)) {
                case "material":
                    return { kind: "live", blur: "system" };
                case "blur-behind":
                    return atStart ? { kind: "live", blur: "system" } : { kind: "restart" };
                default:
                    return { kind: "unsupported", message: "Needs Windows 10 or newer." };
            }
        case "linux":
            return atStart ? { kind: "live", blur: "compositor" } : { kind: "restart" };
        default:
            return { kind: "unsupported", message: "This system cannot show a see-through window." };
    }
}

/**
 * What the window needs when it is made, so that it can turn see-through later. `appearance.translucent` here is
 * whether the window is made see-through (Linux, Windows 10): the setting at start, unless the start keeps it off.
 *
 * - macOS: Electron makes the window's compositor see-through only when the window is made with vibrancy (or
 *   `transparent`); `setVibrancy` later adds the blur but leaves the compositor opaque. An opaque compositor redraws a
 *   changed area without clearing it first, so over the see-through views each redraw adds a coat to the last: hovered
 *   buttons stay lit, and a part that moves leaves its old place behind (electron/electron#42335, #46352). So the
 *   window is always made with vibrancy; the settings take it off at once while the window is still hidden, and the
 *   views paint it solid then.
 * - Windows 10, and Windows 11 before 22H2: Electron draws the window see-through only when it is made with a
 *   backdrop material or `transparent` (its IsTranslucent). A material there does nothing else: Electron's
 *   setBackgroundMaterial stops before 22H2. `transparent` would take away the resizable frame and maximize. So the
 *   window is made with a material, and the blur-behind accent does the rest.
 * - Linux: only a window made `transparent` can be see-through, so the setting takes a restart.
 */
export function windowOptions(
    platform: string,
    appearance: Settings["appearance"],
    systemVersion = "",
): Pick<BaseWindowConstructorOptions, "vibrancy" | "transparent" | "backgroundMaterial"> {
    switch (platform) {
        case "darwin":
            return { vibrancy: appearance.macMaterial };
        case "win32":
            return appearance.translucent && windowsPath(systemVersion) === "blur-behind" ? { backgroundMaterial: "acrylic" } : {};
        case "linux":
            return appearance.translucent ? { transparent: true } : {};
        default:
            return {};
    }
}

/**
 * The CSS for the server's page. Unlayered, it wins over Pi Pocket's layered styles (`@layer pocket, palette,
 * theme`) and over a theme's. The grounds (`--bg`, `--panel`, the desk behind tiled windows) let the desktop through;
 * what floats over them (sheets, menus, the launcher) stays solid, and so do cards and text colors, which Pi Pocket
 * mixes on `:root` from the solid ground.
 */
export function pageCss(opacity: number): string {
    const ground = clamp(opacity);
    // The desk, in the gaps between tiled windows, lets more through than the windows do.
    const desk = Math.max(0, ground - 35);

    return `
:root {
    --gui-bg: var(--bg);
    --gui-panel: var(--panel);
    --gui-desk: var(--desk);
}
html {
    background: color-mix(in srgb, var(--gui-desk) ${String(desk)}%, transparent);
}
body {
    background: transparent;
    --bg: color-mix(in srgb, var(--gui-bg) ${String(ground)}%, transparent);
    --panel: color-mix(in srgb, var(--gui-panel) ${String(ground)}%, transparent);
}
.layout,
.boot {
    background-color: transparent;
}
.sheet,
.drawer,
.pop-menu,
.launcher,
.reaction-picker,
.mention-list,
.branch-picker,
.notice {
    --bg: var(--gui-bg);
    --panel: var(--gui-panel);
}
`;
}

function clamp(opacity: number): number {
    return Math.min(100, Math.max(0, Math.round(opacity)));
}

export interface AppearanceHost {
    platform: string;
    systemVersion: string;
    window: BaseWindow;
    views: WebContentsView[];
    /** The server's page, and whether it shows the server's own origin now (not a sign-in page in front of it). */
    server: WebContents;
    onServerOrigin: () => boolean;
    /** Linux and Windows 10: whether the window was made see-through at start. */
    translucentAtStart: boolean;
    /** The window's color when solid: Pi Pocket's ground in its theme now, so nothing flashes another color. */
    solid: () => string;
    /** Windows 10: the blur, shared by all windows (the tests give a fake). */
    blur?: WindowsBlur;
    /** Windows 10: called just before the blur turns on (the start's crash guard, src/main/window/blur-guard.ts). */
    blurStarting?: () => void;
    /** Windows 10: the blur failed outside a change of settings; the settings screen must say so. */
    blurFailed?: () => void;
}

export interface WindowsBlur {
    set: SetBlur;
    /** Why the blur failed in this run, if it did. Then it stays off for the run. */
    failure: () => string | undefined;
}

let sharedBlur: WindowsBlur | undefined;

/** One blur for the whole app: koffi loads at most once, and a failure in one window turns it off in all. */
function appBlur(): WindowsBlur {
    sharedBlur ??= windowsBlur();

    return sharedBlur;
}

export function setUpAppearance(host: AppearanceHost): {
    support: () => TranslucencySupport;
    /** Apply the settings to the window and the views. */
    apply: (settings: Settings) => void;
    /** The server's page loaded: give it the CSS again (a load drops what was inserted). */
    pageLoaded: () => void;
    /** The theme's ground changed: the solid window takes it. */
    themeChanged: () => void;
} {
    const path = host.platform === "win32" ? windowsPath(host.systemVersion) : "none";
    // Loaded only where it is used: Windows 10, and only for a window made see-through.
    const blur = path === "blur-behind" && host.translucentAtStart ? (host.blur ?? appBlur()) : undefined;
    const support = (): TranslucencySupport =>
        blur?.failure() !== undefined
            ? { kind: "unsupported", message: BLUR_FAILED }
            : translucencySupport(host.platform, host.systemVersion, host.translucentAtStart);
    let current: Settings["appearance"] | undefined;
    let inserted: { key: string; css: string } | undefined;
    /** Inserting and removing CSS are asynchronous: one at a time, so a quick second change never inserts twice. */
    let queue: Promise<void> = Promise.resolve();
    /** Windows 10: whether the blur is on now, and whether the log says it worked. */
    let blurred = false;
    let told = false;

    const on = () => current?.translucent === true && support().kind === "live";

    /** Windows 10: the blur on or off. False when Windows refused it: the window then stays solid. */
    function setBlur(next: boolean, again = false): boolean {
        if (blur === undefined || (next === blurred && !again)) {
            return true;
        }

        if (next) {
            host.blurStarting?.();
        }

        if (blur.set(host.window.getNativeWindowHandle(), next)) {
            if (next && !again && !told) {
                told = true;
                diagnose(`transparency: blur-behind on (Windows ${host.systemVersion})`);
            }

            blurred = next;

            return true;
        }

        blurred = false;
        diagnose(`transparency: ${blur.failure() ?? "the blur failed"}; the window stays solid for this run`);

        return false;
    }

    function applyWindow(): void {
        let translucent = on();

        if (host.platform === "darwin") {
            host.window.setVibrancy(translucent ? (current?.macMaterial ?? "under-window") : null);
        } else if (path === "material") {
            host.window.setBackgroundMaterial(translucent ? (current?.windowsMaterial ?? "acrylic") : "none");
        } else if (!setBlur(translucent)) {
            translucent = false;
        }

        const color = translucent ? CLEAR : host.solid();

        host.window.setBackgroundColor(color);

        for (const view of host.views) {
            view.setBackgroundColor(color);
        }
    }

    if (blur !== undefined) {
        // A hidden window can lose its accent: give it again each time the window shows.
        host.window.on("show", () => {
            if (blurred && !setBlur(true, true)) {
                applyWindow();
                applyPage();
                host.blurFailed?.();
            }
        });
    }

    function applyPage(): void {
        queue = queue.then(syncPage, () => undefined);
    }

    async function syncPage(): Promise<void> {
        const contents = host.server;

        if (contents.isDestroyed()) {
            return;
        }

        const css = on() && host.onServerOrigin() ? pageCss(current?.opacity ?? 100) : undefined;

        if (inserted?.css === css) {
            return;
        }

        const old = inserted;

        inserted = undefined;

        try {
            // Insert the new before removing the old, so the page never flashes solid between two opacities.
            if (css !== undefined) {
                inserted = { key: await contents.insertCSS(css), css };
            }

            if (old !== undefined) {
                await contents.removeInsertedCSS(old.key);
            }
        } catch {
            // The page went away meanwhile; the next load applies it again.
        }
    }

    return {
        support,
        apply: (settings) => {
            current = settings.appearance;
            applyWindow();
            applyPage();
        },
        themeChanged: applyWindow,
        pageLoaded: () => {
            // A new document has none of what was inserted into the last one.
            queue = queue.then(() => {
                inserted = undefined;
            });
            applyPage();
        },
    };
}
