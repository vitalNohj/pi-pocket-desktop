// The main window and application startup.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, BaseWindow, clipboard, globalShortcut, nativeTheme, net, session, WebContentsView } from "electron";
import { CONFIG_URL, serveAppPages } from "../settings-screen/config-protocol";
import { eventCovered, PAGE_CLICK_WAIT_MS, pageClickInfo, readPageClick } from "../window/themed-menu";
import { BLUR_CRASHED, setUpAppearance, translucentWhenMade, windowOptions, windowsPath } from "../window/appearance";
import { blurGuard } from "../window/blur-guard";
import { parseAppsUseLightTheme, setUpTitleBar, titleBarOptions } from "../window/titlebar";
import { keepSystemMenuOffRightClicks } from "../window/system-menu";
import { loadTheme, sameTheme, saveTheme } from "../window/theme";
import { setUpDesktop } from "../bridge/desktop";
import { offerNewSession } from "../bridge/new-session";
import { setUpDictation } from "../dictation/dictation";
import { setUpAnywhere } from "../dictation/anywhere";
import { setUpDictationKey } from "../dictation/dictation-key";
import { setUpPageMic } from "../dictation/page-mic";
import { setUpBillionContext } from "../billion-context/billion-context";
import { setUpVoiceCall } from "../voice-call/voice-call";
import { setUpRunner } from "../runner/runner";
import { setUpLocalServer } from "../local-server/local-server";
import { LocalStopNotice } from "../connection/server-choice";
import { setUpUpdates } from "../updates/updates";
import { startedAtLogin, trayAvailable } from "../core/platform";
import { probe } from "../connection/probe";
import { guardContents, guardSession, type OriginPolicy } from "../core/security";
import { loadSettings, saveSettings } from "../core/settings";
import { loadWindowState, saveWindowState } from "../window/window-state";
import { HangWatch, PageRecovery } from "../connection/page-recovery";
import { diagnose, stopDiagnostics } from "../diagnostics/stall-watchdog";
import { ASSETS, RENDERER, preloadPath } from "../core/paths";
import { SERVER_PARTITION, state as appState } from "./state";
import { pageHangChanged, startHealth, reloadServer, reloadShowing } from "../connection/health";
import { originOf, currentOrigin, checkAddress } from "../connection/address";
import { pushConfigState, lockConfigView, showConfig } from "../settings-screen/screen";
import { openSettings, openSettingsOn, quit, buildMenu, newSession } from "./menu";
import { checkGitBash, localReady, localDown } from "../local-server/use";
import { show, showWindow, toggleWindow, layout } from "../window/views";
import { serverPreferences } from "../window/server-preferences";
import { holdMainClose, lastUsedWindow, otherWindows, serverPages, isServerPage, windowFocused } from "../window/other-windows";
import { newWindow } from "../window/new-window";
import { mainCloseAction } from "../window/window-rules";
import { setUpNavigation } from "../window/navigation";
import { contextMenuEventAt, clipboardHasContent, openContextMenu } from "../window/page-menu";
import { openServerWindow, watchServerView, connect } from "../connection/connect";
import { registerIpc } from "../settings-screen/ipc";
import { applyDesktopSettings } from "../settings-screen/apply";
import { scheduleRetry } from "../connection/retry";

const CONFIG_PARTITION = "gui-config";
/** How long after the window shows macOS is asked for Accessibility: its question must open over the window. */
const ASK_AFTER_SHOW_MS = 1500;

export async function start(): Promise<void> {
    await app.whenReady();

    const configPath = join(app.getPath("userData"), "config.json");
    const firstRun = !existsSync(configPath);
    const loaded = loadSettings(configPath);
    const statePath = join(app.getPath("userData"), "window-state.json");
    const placed = loadWindowState(statePath);
    const systemVersion = process.getSystemVersion();
    // Windows 10: the last start went down just after the blur turned on. Start solid, with the setting off.
    const guard = process.platform === "win32" && windowsPath(systemVersion) === "blur-behind"
        ? blurGuard(join(app.getPath("userData"), "transparency-pending"))
        : undefined;
    let translucencyStopped: string | undefined;

    if (guard?.crashedLastTime() === true && loaded.settings.appearance.translucent) {
        loaded.settings.appearance.translucent = false;
        saveSettings(configPath, loaded.settings);
        translucencyStopped = BLUR_CRASHED;
        diagnose("transparency: the last run stopped just after the blur turned on; it starts off this time");
    }

    // Linux and Windows 10 make a window see-through only when it is made; macOS and Windows 11 change it at any time.
    const translucentAtStart = translucentWhenMade(process.platform, systemVersion) && loaded.settings.appearance.translucent;
    const themePath = join(app.getPath("userData"), "theme.json");
    const theme = loadTheme(themePath);
    const solid = theme.colors.bg;
    const titleBarAtStart = loaded.settings.window.titleBar;

    const window = new BaseWindow({
        title: "Pi Pocket",
        width: placed.bounds.width,
        height: placed.bounds.height,
        ...(placed.placed ? { x: placed.bounds.x, y: placed.bounds.y } : {}),
        minWidth: 360,
        minHeight: 480,
        show: false,
        backgroundColor: solid,
        // macOS: made with vibrancy so that see-through works later; Linux and Windows 10: see-through only when made so.
        ...windowOptions(process.platform, loaded.settings.appearance, systemVersion),
        icon: join(ASSETS, "icon-512.png"),
        autoHideMenuBar: !loaded.settings.window.showMenuBar,
        ...titleBarOptions(process.platform, titleBarAtStart, theme),
    });

    const serverSession = session.fromPartition(SERVER_PARTITION);
    const configSession = session.fromPartition(CONFIG_PARTITION);

    for (const viewSession of [serverSession, configSession]) {
        viewSession.registerPreloadScript({ type: "frame", filePath: preloadPath("navigation") });
    }

    serverSession.setUserAgent(`${serverSession.getUserAgent()} pi-pocket-desktop/${app.getVersion()}`);
    serveAppPages(configSession, RENDERER);
    configSession.setPermissionRequestHandler((_contents, permission, callback) => {
        callback(permission === "clipboard-sanitized-write");
    });

    const server = new WebContentsView({
        webPreferences: serverPreferences(serverSession),
    });
    const config = new WebContentsView({
        webPreferences: {
            session: configSession,
            preload: preloadPath("config"),
            additionalArguments: ["--pocket-gui-navigation"],
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
        },
    });

    server.setBackgroundColor(solid);
    config.setBackgroundColor(solid);
    window.contentView.addChildView(server);
    window.contentView.addChildView(config);

    const tray = await trayAvailable();

    appState.gui = {
        window,
        server,
        config,
        tray: undefined,
        trayAvailable: tray,
        settings: loaded.settings,
        problems: loaded.problems,
        configPath,
        showing: "config",
        reason: { kind: "first-run" },
        navigation: {},
        viewing: loaded.settings.server.mode,
        remoteError: undefined,
        localAsked: false,
        localLogin: undefined,
        localStopNotice: new LocalStopNotice(),
        probe: undefined,
        loadedUrl: undefined,
        unverified: false,
        connectionAttempt: 0,
        retry: undefined,
        retryAttempt: 0,
        health: undefined,
        quitting: false,
        desktop: undefined,
        updates: undefined,
        appearance: undefined,
        translucentAtStart,
        translucencyStopped,
        blurGuard: guard,
        titleBar: undefined,
        titleBarAtStart,
        theme,
        themePath,
        toldNoBridge: false,
        local: undefined,
        dictation: undefined,
        anywhere: undefined,
        dictationKey: undefined,
        billionContext: undefined,
        voiceCall: undefined,
        runner: undefined,
        signingIn: false,
        pageHang: new HangWatch((hung) => pageHangChanged(hung)),
        recovery: new PageRecovery(),
        replacing: undefined,
        reloadCheck: undefined,
        askingHang: false,
        loadFailed: false,
    };

    appState.gui.titleBar = setUpTitleBar({
        platform: process.platform,
        style: titleBarAtStart,
        window,
        server: server.webContents,
        theme,
        nativeTheme,
        systemScheme: () =>
            new Promise((resolve) => {
                execFile(
                    "reg",
                    ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "/v", "AppsUseLightTheme"],
                    { windowsHide: true, timeout: 3000 },
                    (_error, stdout) => resolve(parseAppsUseLightTheme(String(stdout))),
                );
            }),
    });

    // With the system's title bar, Windows' menu on it is the usual one and stays.
    if (process.platform === "win32" && titleBarAtStart === "seamless") {
        keepSystemMenuOffRightClicks(window, [server.webContents, config.webContents]);
    }

    appState.gui.appearance = setUpAppearance({
        platform: process.platform,
        systemVersion,
        window,
        views: [server, config],
        server: server.webContents,
        onServerOrigin: () => originOf(server.webContents.getURL()) === currentOrigin(),
        translucentAtStart,
        solid: () => appState.gui!.theme.colors.bg,
        ...(guard === undefined ? {} : { blurStarting: guard.starting, blurFailed: pushConfigState }),
    });

    if (guard !== undefined) {
        window.once("show", guard.shown);
    }

    appState.gui.updates = setUpUpdates({
        assets: ASSETS,
        window: () => window,
        settings: () => appState.gui!.settings,
        changed: () => {
            pushConfigState();
            appState.gui?.desktop?.refreshTray();
        },
        quitting: () => {
            if (appState.gui !== undefined) {
                appState.gui.quitting = true;
            }
        },
    });

    appState.gui.dictation = setUpDictation({
        home: app.getPath("userData"),
        platform: process.platform,
        arch: process.arch,
        settings: () => appState.gui!.settings,
        choose: (model) => {
            const state = appState.gui!;

            state.settings = { ...state.settings, dictation: { ...state.settings.dictation, model } };
            saveSettings(state.configPath, state.settings);
        },
        fetch: (url) => net.fetch(url, { headers: { "user-agent": `pi-pocket-desktop/${app.getVersion()}` } }),
        fromServerPage: (event) => appState.gui?.desktop?.fromServerPage(event) === true,
        changed: () => {
            pushConfigState();
        },
        recentChanged: () => {
            appState.gui?.desktop?.refreshTray();
        },
        needModel: () => {
            openSettingsOn(undefined, "dictation");
        },
    });

    appState.gui.local = setUpLocalServer({
        home: join(app.getPath("userData"), "server"),
        platform: process.platform,
        arch: process.arch,
        settings: () => appState.gui!.settings,
        fetch: (url) => net.fetch(url, { headers: { "user-agent": `pi-pocket-desktop/${app.getVersion()}` } }),
        probe: (url) =>
            probe(url, (target, init) => serverSession.fetch(target, init), appState.gui!.settings.connection.probeTimeoutMs),
        changed: () => {
            pushConfigState();
            appState.gui?.desktop?.refreshTray();
            void appState.gui?.runner?.runtimeChanged();
        },
        runtimesReplaced: () => appState.gui?.runner?.runtimeChanged() ?? Promise.resolve(),
        checkGitBash,
        ready: (url, loginPath) => {
            void appState.gui?.billionContext?.serverReady();
            void appState.gui?.voiceCall?.refresh();
            localReady(url, loginPath);
        },
        down: (why) => {
            appState.gui?.billionContext?.serverDown();
            void appState.gui?.voiceCall?.refresh();
            localDown(why);
        },
        restarted: () => {
            // Its launcher restarted the server (an update, a crash): the page reconnects by itself, and the health
            // check reloads it if it stays on the boot screen.
            appState.gui?.recovery.serverRestarted(Date.now());

            if (appState.gui !== undefined && appState.gui.settings.server.mode === "local" && appState.gui.loadedUrl !== undefined && appState.gui.health === undefined) {
                startHealth();
            }
        },
    });

    appState.gui.billionContext = setUpBillionContext({
        home: join(app.getPath("userData"), "billion-context"),
        platform: process.platform,
        settings: () => appState.gui!.settings,
        dataFolder: () => appState.gui!.local!.dataFolder(),
        local: () => {
            const local = appState.gui!.local!;

            return { installed: local.installed(), url: local.state().status === "running" ? local.url() : undefined };
        },
        fetch: (url, headers = {}) => net.fetch(url, { headers: { "user-agent": `pi-pocket-desktop/${app.getVersion()}`, ...headers } }),
        request: (url, init) => net.fetch(url, init),
        changed: () => {
            pushConfigState();
        },
    });

    appState.gui.voiceCall = setUpVoiceCall({
        home: join(app.getPath("userData"), "voice-call"),
        settings: () => appState.gui!.settings,
        // The running server's data folder, else the one its next start uses: never a path from the page.
        dataFolder: () => appState.gui!.local!.dataFolder(),
        local: () => {
            const local = appState.gui!.local!;
            const state = local.state();

            return { installed: local.installed(), version: state.installed?.pocket, url: state.status === "running" ? local.url() : undefined };
        },
        // Fixed https addresses only, without the app's cookies, and a redirect fails the download.
        fetch: (url, init) => net.fetch(url, { ...init, headers: { "user-agent": `pi-pocket-desktop/${app.getVersion()}` } }),
        request: (url, init) => net.fetch(url, init),
        changed: () => {
            pushConfigState();
        },
    });

    appState.gui.runner = setUpRunner({
        home: join(app.getPath("userData"), "runner"),
        platform: process.platform,
        enabled: () => appState.gui!.settings.runner.enabled,
        setEnabled: async (enabled) => {
            const state = appState.gui!;

            if (state.settings.runner.enabled !== enabled) {
                state.settings = { ...state.settings, runner: { ...state.settings.runner, enabled } };
                saveSettings(state.configPath, state.settings);
            }
        },
        runtime: () => appState.gui!.local!.runnerRuntime(),
        // Before a link. No Pi Pocket here yet: install it (it starts only in "This computer" mode). One without the
        // runner: update it, whatever the settings say. Else look for a newer one, so the runner that links is the newest.
        prepare: async () => {
            const local = appState.gui!.local!;

            if (!local.installed()) {
                await local.install();
            } else if (local.runnerRuntime() === undefined) {
                await local.checkUpdates();
            } else {
                await local.lookForUpdates();
            }
        },
        newerRunnerHint: () => {
            const state = appState.gui!;
            const update = state.local!.state().update;

            if (update.status === "error") {
                return `The app could not get a newer one: ${update.message ?? "the check failed"} Choose Check now under Updates, then link again.`;
            }

            return state.settings.local.keepUpdated
                ? "Choose Check now under Updates, then link again."
                : "Updates of Pi Pocket on this computer are turned off. Choose Check now under Updates, then link again.";
        },
        environment: () => appState.gui!.local!.environment(),
        changed: () => {
            pushConfigState();
        },
    });

    appState.gui.desktop = setUpDesktop({
        assets: ASSETS,
        window: () => window,
        contents: () => server.webContents,
        pages: serverPages,
        lastUsedWindow,
        newWindow,
        origin: () => currentOrigin(),
        settings: () => appState.gui!.settings,
        showingServer: () => appState.gui?.showing === "server",
        showServer: () => {
            if (appState.gui === undefined || appState.gui.loadedUrl === undefined) {
                return false;
            }

            if (appState.gui.showing !== "server") {
                appState.gui.reason = { kind: "user" };
                appState.gui.viewing = appState.gui.settings.server.mode;
                show("server");
            }

            return true;
        },
        serverLoaded: () => appState.gui?.loadedUrl !== undefined,
        tray: () => appState.gui?.tray,
        showWindow,
        toggleWindow,
        openSettings,
        reloadServer: () => reloadServer(),
        reloadItem: () =>
            appState.gui === undefined || appState.gui.window.isDestroyed()
                ? undefined
                : { label: appState.gui.pageHang.hung ? "Reload (page not responding)" : "Reload", click: reloadShowing },
        quit,
        updateItem: () => appState.gui?.updates?.trayItem() ?? appState.gui?.local?.trayItem(),
        theme: () => appState.gui!.theme,
        dictation: () => appState.gui?.dictation?.state().supported === true,
        dictationKey: () => appState.gui?.dictationKey?.pageKey(),
        dictateItem: () => {
            const anywhere = appState.gui?.anywhere;

            if (anywhere === undefined || !appState.gui!.settings.anywhere.enabled) {
                return undefined;
            }

            return { label: anywhere.recording() ? "Stop dictating" : "Dictate", click: () => anywhere.toggle() };
        },
        copyDictationItem: () => {
            const text = appState.gui?.dictation?.lastText();

            return text === undefined ? undefined : { label: "Copy last dictation", click: () => clipboard.writeText(text) };
        },
        themeChanged: (next) => {
            const state = appState.gui!;

            if (sameTheme(state.theme, next)) {
                return;
            }

            state.theme = next;
            saveTheme(state.themePath, next);
            state.appearance?.themeChanged();
            for (const other of otherWindows()) other.appearance.themeChanged();
            state.titleBar?.themeChanged(next);
            pushConfigState();
        },
        pageRightClick: (contents, input) => {
            const click = readPageClick(input);
            const at = Date.now();

            if (click === undefined) {
                return;
            }

            // Electron's event, where it fires, comes with the spelling: wait a moment for it, and open from the
            // page's report only when it did not come (macOS).
            setTimeout(() => {
                if (contents.isDestroyed() || eventCovered(contextMenuEventAt.get(contents.id), at)) {
                    return;
                }

                void clipboardHasContent().then((pasteable) => {
                    const page = serverPages().find((page) => page.contents === contents);

                    if (page !== undefined && !contents.isDestroyed()) {
                        openContextMenu(page.window, contents, pageClickInfo(click, pasteable), click, { openSettings });
                    }
                });
            }, PAGE_CLICK_WAIT_MS);
        },
    });

    window.on("focus", () => windowFocused(window));

    for (const change of ["show", "hide", "minimize", "restore", "focus", "blur"] as const) {
        window.on(change as "show", () => appState.gui?.desktop?.visibilityChanged());
    }

    const policy: OriginPolicy = {
        server: () => currentOrigin(),
        allowed: () => new Set([currentOrigin(), ...(appState.gui?.settings.server.extraOrigins ?? [])]),
    };

    guardSession(serverSession, policy, {
        isServerPage,
        notify: (message) => appState.gui?.desktop?.notifyDownload(message),
    });
    guardContents(server.webContents, policy, openServerWindow);
    lockConfigView();
    watchServerView();
    setUpNavigation();
    layout();
    window.on("resize", layout);
    window.on("maximize", layout);
    window.on("unmaximize", layout);
    window.on("enter-full-screen", layout);
    window.on("leave-full-screen", layout);

    const remember = () => {
        if (!window.isMinimized() && !window.isMaximized()) {
            saveWindowState(statePath, { bounds: window.getBounds(), maximized: false });
        } else {
            saveWindowState(statePath, { bounds: window.getNormalBounds(), maximized: window.isMaximized() });
        }
    };

    window.on("close", (event) => {
        remember();

        if (appState.gui === undefined || appState.gui.quitting) {
            return;
        }

        const action = mainCloseAction({
            quitting: appState.gui.quitting,
            closeToTray: appState.gui.settings.window.closeToTray,
            otherWindows: otherWindows().length,
            tray: appState.gui.tray !== undefined,
        });

        if (action !== "close") {
            event.preventDefault();
            // The person closed it: once they also close the last other window, the app quits (window-rules.ts).
            holdMainClose(true);
            if (action === "hide") window.hide();
            else window.minimize();
        }
    });
    window.on("show", () => holdMainClose(false));
    window.on("restore", () => holdMainClose(false));
    window.on("closed", () => {
        app.quit();
    });

    app.on("second-instance", () => {
        showWindow();
    });
    let stopped = false;

    app.on("before-quit", (event) => {
        if (appState.gui !== undefined) {
            appState.gui.quitting = true;
        }

        // This computer's Pi Pocket stops with the app: its sessions resume at the next start.
        if (!stopped && appState.gui?.local !== undefined) {
            event.preventDefault();
            stopped = true;
            void Promise.allSettled([appState.gui.local.quit(), appState.gui.runner?.quit()]).finally(() => app.quit());
        }
    });
    app.on("activate", () => {
        // Not while another full window shows: macOS brings that one forward itself. The app's small windows (the tray's
        // menu, the dictation pill) do not count.
        if (!otherWindows().some((other) => other.window.isVisible() && !other.window.isMinimized())) showWindow();
    });

    // Every page and helper process that goes away, for the diagnostics log (docs/settings.md, Diagnostics).
    app.on("render-process-gone", (_event, contents, details) => {
        const which = contents === appState.gui?.server.webContents ? "server page" : contents === appState.gui?.config.webContents ? "settings page" : "a page";

        diagnose(`render-process-gone: ${which}, ${details.reason} (exit code ${String(details.exitCode)})`);
    });
    app.on("child-process-gone", (_event, details) => {
        diagnose(`child-process-gone: ${details.type}${details.name === undefined ? "" : ` (${details.name})`}, ${details.reason} (exit code ${String(details.exitCode)})`);
    });

    // A system shutdown or `kill`: quit the usual way, so this computer's Pi Pocket stops with the app.
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
        process.on(signal, quit);
    }
    app.on("will-quit", () => {
        appState.gui?.blurGuard?.settled();
        diagnose("app quits");
        stopDiagnostics();
        globalShortcut.unregisterAll();
        appState.gui?.anywhere?.quit();
        appState.gui?.dictation?.quit();
    });

    appState.gui.anywhere = setUpAnywhere({
        platform: process.platform,
        renderer: RENDERER,
        assets: ASSETS,
        settings: () => appState.gui!.settings,
        theme: () => appState.gui!.theme,
        dictation: () => appState.gui?.dictation,
        changed: () => {
            pushConfigState();
            appState.gui?.desktop?.refreshTray();
        },
        recording: (on) => {
            appState.gui?.desktop?.setRecording(on);
        },
        needModel: () => {
            openSettingsOn(undefined, "dictation");
        },
        key: (type, code) => appState.gui?.dictationKey?.fromHook(type, code),
        keyHeld: () => appState.gui?.dictationKey?.held() === true,
        ended: () => appState.gui?.dictationKey?.ended(),
        hookChanged: () => appState.gui?.dictationKey?.hookChanged(),
        afterWindow: (then) => {
            // A moment after it shows: the window takes the front as it opens, and would cover macOS's question.
            if (window.isVisible()) {
                setTimeout(then, ASK_AFTER_SHOW_MS);
            } else {
                window.once("show", () => setTimeout(then, ASK_AFTER_SHOW_MS));
            }
        },
    });

    // The dictation key's combination, taken as the app's shortcut while the hook hears it (src/main/dictation/dictation-key.ts).
    let grabbed: string | undefined;
    const grabDictationShortcut = (accelerator: string | undefined, pressed: () => void): void => {
        // After the settings re-registered every shortcut, the window's hotkey may now hold the same keys: not ours.
        const windowSettings = appState.gui?.settings.window;
        const taken = windowSettings?.hotkeyEnabled === true && windowSettings.hotkey === grabbed;

        if (grabbed !== undefined && !taken && globalShortcut.isRegistered(grabbed)) {
            globalShortcut.unregister(grabbed);
        }

        grabbed = undefined;

        if (accelerator !== undefined && accelerator !== appState.gui?.settings.window.hotkey) {
            try {
                if (globalShortcut.register(accelerator, pressed)) {
                    grabbed = accelerator;
                }
            } catch {
                // Not a shortcut this system takes: the app in front sees the key too.
            }
        }
    };

    const focusedPage = () => serverPages().find((page) => page.window.isFocused() &&
        (page.window !== window || (appState.gui?.showing === "server" && appState.gui.loadedUrl !== undefined && !appState.gui.unverified)));
    const pageMic = setUpPageMic(() => focusedPage()?.contents);

    appState.gui.dictationKey = setUpDictationKey({
        platform: process.platform,
        settings: () => appState.gui!.settings,
        pageInFront: () => focusedPage() !== undefined,
        pageMic,
        anywhere: () => appState.gui?.anywhere,
        grab: grabDictationShortcut,
    });

    // The window hears the dictation key itself, so it works with no keyboard hook.
    for (const contents of [server.webContents, config.webContents]) {
        contents.on("before-input-event", (_event, input) => appState.gui?.dictationKey?.fromWindow(input));
    }
    window.on("blur", () => appState.gui?.dictationKey?.windowBlurred());

    registerIpc();
    applyDesktopSettings(undefined);
    buildMenu();
    offerNewSession(newSession, newWindow);
    await config.webContents.loadURL(CONFIG_URL);

    if (placed.maximized) {
        window.maximize();
    }

    const hidden = appState.gui.settings.window.startHidden && startedAtLogin() && appState.gui.tray !== undefined;

    if (!hidden) {
        window.show();
    }

    // This computer as a runner, for whichever server it is linked to.
    appState.gui.runner!.boot();

    // Pi Pocket on this computer is kept current also while another server is in use, linked or not: the runner runs
    // from it, and a runner older than its server cannot link. (In "This computer" mode, its boot looks.)
    if (appState.gui.settings.server.mode !== "local") {
        void appState.gui.local!.lookForUpdates();
    }

    // This computer's Pi Pocket: the window opens it once it is ready, and shows its state until then.
    if (appState.gui.settings.server.mode === "local") {
        appState.gui.viewing = "local";
        showConfig({ kind: "local" });
        void appState.gui.local!.boot();

        return;
    }

    // First run: always show the config screen, with what the check found, so the person confirms the address.
    if (firstRun) {
        showConfig({ kind: "first-run" });

        if ((await checkAddress(appState.gui.settings.server.url)).kind !== "detected") {
            scheduleRetry();
        }

        return;
    }

    const found = await checkAddress(appState.gui.settings.server.url);

    if (found.kind === "detected" && appState.gui.settings.connection.autoConnect) {
        connect(appState.gui.settings.server.url);
    } else if (found.kind === "detected") {
        showConfig({ kind: "user" });
    } else {
        showConfig({ kind: "not-detected", probe: found });
        scheduleRetry();
    }
}
