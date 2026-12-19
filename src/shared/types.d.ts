/**
 * Types shared by the main process, the preloads, and the config page. Types only: a sandboxed preload cannot load a
 * module of its own, so nothing here may exist at run time.
 */

/** When a notification about an approval offers Allow. Deny is always offered. */
export type AllowFromNotification = "whenFullyShown" | "always" | "never";

/** Where a link to the server's own pages that asks for a new window opens: a plain window of this app (signed in), or the system browser. */
export type SameOriginLinks = "appWindow" | "browser";

/** The blur macOS draws under a see-through window (Electron's vibrancy types). */
export type MacMaterial = "under-window" | "sidebar" | "hud" | "fullscreen-ui";

/** The blur Windows 11 (22H2 and newer) draws under a see-through window. */
export type WindowsMaterial = "acrylic" | "mica";

/**
 * How the tray menu looks on Windows. "windows" follows the Windows app theme; "theme" follows Pi Pocket, like its
 * session menu. Other desktops keep their native menu and ignore this.
 */
export type TrayMenuStyle = "windows" | "theme";

/** Whether this desktop can make the window see-through now, and what it blurs with. */
export type TranslucencySupport =
    | { kind: "live"; blur: "system" | "compositor" }
    /** Linux and Windows 10: a window is see-through only when made so, so turning it on needs a restart. */
    | { kind: "restart" }
    | { kind: "unsupported"; message: string };

/** Where Pi Pocket runs: on this computer, started by the app, or elsewhere, opened by its address. */
export type ServerMode = "local" | "remote";

/** Who can reach this computer's Pi Pocket: Pi Pocket's own `--access` choices. */
export type LocalAccess = "local" | "lan" | "tailscale" | "cloudflare";

/** Every setting, as stored in config.json. */
export interface Settings {
    server: {
        mode: ServerMode;
        /** Another server's address: scheme, host, port, and an optional path. */
        url: string;
        /** Other origins the window may load, e.g. a sign-in page in front of the server (Cloudflare Access). */
        extraOrigins: string[];
    };
    connection: {
        /** Open the server at start when it answers, instead of the config screen. */
        autoConnect: boolean;
        /** How long one check of the server may take. */
        probeTimeoutMs: number;
        /** The longest wait between two tries while the server cannot be reached. */
        retryMaxSeconds: number;
        /** While connected, how often the server is checked. 0 turns the checks off. */
        healthIntervalSeconds: number;
        /** Failed checks in a row before the config screen shows the outage. */
        failuresBeforeOutage: number;
    };
    window: {
        /** Closing the window hides it in the tray (minimizes it when there is no tray). */
        closeToTray: boolean;
        /** Start the app when you sign in to the computer. */
        launchAtLogin: boolean;
        /** Start hidden in the tray. */
        startHidden: boolean;
        /** Always show the menu bar (Linux and Windows); otherwise Alt shows it. */
        showMenuBar: boolean;
        /** Seamless: no title bar, Pi Pocket up to the top edge under the window's controls. Takes a restart. */
        titleBar: TitleBarStyle;
        /** A global shortcut that shows or hides the window. */
        hotkeyEnabled: boolean;
        /** Electron accelerator syntax, e.g. "CommandOrControl+Shift+P". */
        hotkey: string;
        sameOriginLinks: SameOriginLinks;
    };
    notifications: {
        enabled: boolean;
        /** Play the system's sound. */
        sound: boolean;
        allowFromNotification: AllowFromNotification;
        /** The longest call text an approval notification shows; longer ones are cut and marked. */
        maxCallLength: number;
    };
    /** This computer's Pi Pocket (src/main/local-server/local-server.ts). A change takes a restart of it. */
    local: {
        /** The folder new sessions start in; empty: the home folder. */
        folder: string;
        port: number;
        access: LocalAccess;
        /** Pi Pocket's data (sessions, people, settings); empty: ~/.pi-pocket, as Pi Pocket in a terminal. */
        data: string;
        /** The app installs new versions of Pi Pocket and Node.js for it, for its next start. */
        keepUpdated: boolean;
    };
    appearance: {
        /** A see-through window, blurred where the desktop can: the page's grounds let the desktop show. */
        translucent: boolean;
        /** How solid the page's grounds stay, in percent: 100 hides the desktop, 40 shows it most. */
        opacity: number;
        macMaterial: MacMaterial;
        windowsMaterial: WindowsMaterial;
        /**
         * The tray menu on Windows: the Windows look, or Pi Pocket's theme. macOS and Linux keep their native menu and
         * ignore this.
         */
        trayMenu: TrayMenuStyle;
    };
    dictation: {
        /** The speech model Pi Pocket's mic button uses, by id (src/main/dictation/dictation-catalog.ts); empty: none downloaded. */
        model: string;
        /** Show the words while a phrase is spoken (recognises it more than once: more CPU). */
        live: boolean;
        /** Names and terms to prefer, one per entry. Only models that take them use them (Parakeet). */
        words: string[];
        /**
         * The dictation key: in Pi Pocket's window it turns the mic on; with Dictate anywhere, it dictates in other apps
         * too. "auto": Right Option on macOS, Right Ctrl elsewhere. Else a key alone, modifiers alone, or modifiers with a key.
         */
        key: DictationKey;
        /** Hold the key while you talk, tap it to start and stop, or both (a short press taps). */
        keyMode: "both" | "hold" | "toggle";
    };
    /** Dictate anywhere: a key starts dictation in any app, and the words go where the cursor is (src/main/dictation/anywhere.ts). */
    anywhere: {
        /** The dictation key works in every app, not only in Pi Pocket's window. */
        enabled: boolean;
        /** Paste the words where the cursor is, or only copy them. */
        output: "paste" | "copy";
        /** A short sound when dictation starts and stops. */
        sound: boolean;
    };
    billionContext: {
        /** Install billion-context-pi-pocket once per data folder, and apply newer versions without asking. */
        autoUpdate: boolean;
    };
    /** This computer as a runner for a Pi Pocket server (src/main/runner/runner.ts). */
    runner: {
        /** Run `pi-pocket runner` while the app runs, once this computer is linked. */
        enabled: boolean;
        /**
         * The link form's switch, remembered: allow plain HTTP to a server that is not this computer or a device on the
         * person's tailnet. A link takes the switch's value from its own request (`RunnerLinkRequest.allowHttp`).
         */
        allowHttp: boolean;
    };
}

/**
 * This computer as a runner (src/main/runner/runner.ts). Who may use it, its folders, and its approvals are the server's
 * (its Menu → Runners): the app shows none of them.
 */
export interface RunnerState {
    /**
     * unlinked: no link yet. off: linked, turned off. connecting: started, not connected yet (or reconnecting).
     * connected: the server can run sessions' tools here. failed: it stopped and starts again. ended: the link no
     * longer works (the server ended it, or an older Pi Pocket made it): link again. stopping: on its way off.
     */
    status: "unlinked" | "off" | "connecting" | "connected" | "failed" | "ended" | "stopping";
    message?: string;
    /** The server this computer is linked to, and its name there. */
    link?: { server: string; id: string; name: string };
    /** A step under way (installing Pi Pocket for it, linking). */
    busy?: string;
    /** A link waits for the newest runner: the check of Pi Pocket on this computer, and the install of a newer one. */
    preparing?: boolean;
    enabled: boolean;
    /** An installed Pi Pocket on this computer has the runner. */
    available: boolean;
    /** The server the app uses now, to fill in the link form's address. */
    suggestedServer?: string;
    log: string[];
}

export type RunnerAction = "unlink" | "restart";

/** The Runner card's link form: the server's address and the one-time code from its Menu → Runners. */
export interface RunnerLinkRequest {
    server: string;
    code: string;
    /**
     * Allow plain HTTP for this link, as the form's switch says at the click. It goes with the request: the setting
     * `runner.allowHttp` only remembers the switch, and is saved a moment after a change.
     */
    allowHttp: boolean;
}

/** One speech model, as the settings show it. */
export interface DictationModelState {
    id: string;
    name: string;
    languages: string;
    note: string;
    license: string;
    /** Bytes to download. */
    size: number;
    recommended: boolean;
    installed: boolean;
    chosen: boolean;
    /** While it downloads. */
    download?: { step: string; percent: number };
}

/**
 * The dictation key: "auto" picks one for this computer, "off" has none, else a combination of KeyboardEvent.code names
 * (src/main/dictation/key-combo.ts): "AltRight", "ControlLeft+AltLeft", "Control+Shift+KeyD".
 */
export type DictationKey = string;

/** Dictate anywhere's state, for the settings (src/main/dictation/anywhere.ts). */
export interface AnywhereState {
    /** "off", listening for the key, recording, or recognising the last words. */
    status: "off" | "ready" | "recording" | "working" | "error";
    /** Why it cannot run, or what to do (such as a permission to give). */
    message?: string;
    /** macOS refuses Accessibility: Desktop Settings offers to remove its entry and ask again. */
    permission?: boolean;
    /** The words go on the clipboard only: this desktop does not let apps type into others (Wayland). */
    copyOnly: boolean;
}

/** Offline dictation (src/main/dictation/dictation.ts). */
export interface DictationState {
    /** The speech engine exists for this computer's system and processor. */
    supported: boolean;
    status: "idle" | "loading" | "ready" | "listening" | "error";
    message?: string;
    /** The engine downloads with the first model and goes with the last. */
    engine: { installed: boolean; size: number };
    /** Where the engine and models are kept. */
    folder: string;
    models: DictationModelState[];
    downloading: boolean;
    /** The last dictations that heard words, newest first (src/main/dictation/dictation-recent.ts). Memory only. */
    recent: RecentDictation[];
}

/** One dictation's words, kept to copy again. */
export interface RecentDictation {
    /** Counts up from 1 while the app runs. */
    id: number;
    text: string;
    /** When it ended, in ms since the epoch. */
    at: number;
    /** Pi Pocket's mic (the page), or Dictate anywhere. */
    where: "pi-pocket" | "anywhere";
    /** It ended with an error: the words are those recognised before it. */
    error?: string;
    /** Dropped with Esc: not pasted. */
    dropped?: true;
}

/** State returned by the installed extension's owner API. Older versions omit extension and updates. */
export interface ExtensionStatus {
    runtime: {
        state: "absent" | "uninstalled" | "installed" | "legacy" | "error";
        installed: boolean;
        managed: boolean;
        version?: string;
        busy: boolean;
        error?: string;
        availableVersion: string;
        updateAvailable: boolean;
        downloadBytes?: number;
        diskBytes?: number;
        host: string;
    };
    extension?: { version: string; source: "desktop" | "gallery" | "manual"; commit?: string };
    updates?: {
        checkedAt?: number;
        latest?: { commit: string; version?: string };
        available: boolean;
        error?: string;
        /** An update requested in the extension page, acknowledged by the desktop app. */
        requested?: number;
    };
    defaultOffBehavior: string;
}

/** billion-context-pi-pocket in this computer's Pi Pocket (src/main/billion-context/billion-context.ts). */
export interface BillionContextState {
    /** Where Pi Pocket runs: another server (instructions only), or this computer's, not installed, stopped, or running. */
    server: "remote" | "absent" | "stopped" | "running";
    /** The extension in Pi Pocket's drop-in folder, including its legacy module name. */
    installed?: {
        file: string;
        /** billion-context-pi's version. */
        version: string;
        /** A route-free helper that contains its runtime, without runtime-lock.json. */
        bundled?: boolean;
        /** The integration's commit, when the app installed it. */
        commit?: string;
        /** On in Pi Pocket; unknown while Pi Pocket is not running. */
        enabled?: boolean;
        /** Pi Pocket could not load it. */
        error?: string;
    };
    /** The running extension's runtime and update state, when its routes are available. */
    extension?: ExtensionStatus;
    /** A helper folder is there, installed outside the app (under another module name). */
    foreign: boolean;
    /** The newest commit on the integration's main branch, once looked up. */
    latest?: { commit: string; version?: string };
    checkedAt?: number;
    updateAvailable: boolean;
    /** The step under way. */
    busy?: string;
    /** What went wrong last. */
    message?: string;
    /** Pi Pocket's drop-in folder on this computer. */
    folder: string;
    /** The integration's page, and the command that installs it on another server. */
    page: string;
    command: string;
}

export type BillionContextAction = "install" | "uninstall" | "check" | "show-folder" | "open-page";

/** Voice Call in this computer's Pi Pocket (src/main/voice-call/voice-call.ts). */
export interface VoiceCallState {
    /** Where Pi Pocket runs: another server (instructions only), or this computer's, not installed, stopped, or running. */
    server: "remote" | "absent" | "stopped" | "running";
    /**
     * What has Voice Call's names in Pi Pocket's drop-in folder: nothing, the copy this app downloaded (unchanged), a
     * copy from the extension gallery, or another copy (by hand, or the app's own copy edited since).
     */
    present: "none" | "desktop" | "gallery" | "other";
    /** The commit of the app's own copy. */
    commit?: string;
    /** For another copy: the first of Voice Call's names that it has, and whether it is the app's own copy, edited. */
    taken?: string;
    edited?: boolean;
    /** The app's own copy is an older pin than this app's. */
    updateAvailable: boolean;
    /** On in Pi Pocket; unknown while Pi Pocket is not running. */
    enabled?: boolean;
    /** Pi Pocket could not load it. */
    error?: string;
    /** This computer's Pi Pocket is older than the package needs. */
    tooOld?: boolean;
    /** The step under way. */
    busy?: string;
    /** What went wrong last. */
    message?: string;
    /**
     * An earlier install, update, or removal did not end, and the app could not prove the files are its own: the folder
     * where it keeps the old copy, else the drop-in folder. Download and Remove refuse until it ends.
     */
    unfinished?: string;
    /** Pi Pocket's drop-in folder on this computer. */
    folder: string;
    /** The source at the pinned commit, and the command that installs it on another server. */
    page: string;
    command: string;
    /** The pinned package: the same as the extension gallery's entry. */
    pin: { repo: string; commit: string; version: string; minPocket: string; files: number; bytes: number };
}

export type VoiceCallAction = "install" | "remove" | "show-folder" | "open-page";

export interface DictationAction {
    type: "download" | "cancel" | "remove" | "use";
    id: string;
}

/** One value in config.json that was not valid and fell back to its default. */
export interface SettingsProblem {
    path: string;
    message: string;
}

/** What a check of an address found. */
export type ProbeResult =
    | { kind: "detected"; url: string; bridge: number; via: "info" | "manifest" }
    | { kind: "other"; url: string; status: number; message: string; canOpen: boolean }
    | { kind: "unreachable"; url: string; message: string }
    | { kind: "invalid"; url: string; message: string };

/** Why the config screen is open. */
export type ConfigReason =
    | { kind: "first-run" }
    | { kind: "user"; section?: "dictation" }
    | { kind: "not-detected"; probe: ProbeResult }
    | { kind: "load-failed"; url: string; message: string }
    | { kind: "outage"; url: string; message: string }
    | { kind: "crashed"; message: string }
    /** Pi Pocket on this computer is not running yet, or stopped: the screen shows its state. */
    | { kind: "local" };

/** A side of Connection: This computer, or Another server. */
export type Side = "local" | "remote";

/** The small status on a side's choice at the top of Connection, in the colors of the cards' pills. */
export interface ChoiceStatus {
    label: string;
    state: "connected" | "detected" | "checking" | "other" | "not-detected";
    /** On an error: one short line under the choice; the card has the whole text. */
    detail?: string;
}

/** Where this computer's Pi Pocket stands. */
export type LocalStatus =
    /** Not installed yet. */
    | "absent"
    | "installing"
    | "stopped"
    | "starting"
    | "running"
    /** A Pi Pocket the app did not start answers at the port (one started in a terminal): the app opens that one. */
    | "external"
    | "stopping"
    | "failed";

/** The app's own check for newer Pi Pocket and Node.js versions. */
export interface LocalUpdate {
    status: "idle" | "checking" | "current" | "building" | "ready" | "error";
    /** The versions found (checking, building) or built and waiting for a restart (ready). */
    pocket?: string;
    node?: string;
    /** The commit of that Pi Pocket, when it comes from a branch: its version alone does not tell two builds apart. */
    commit?: string;
    message?: string;
    percent?: number;
    checkedAt?: number;
}

export interface LocalState {
    status: LocalStatus;
    /** What is happening, or what went wrong, in words. */
    message?: string;
    /** It stopped on its own: why, in a few words (cleared once it runs, or is stopped, again). */
    crash?: string;
    /** While installing: the step, and how far a download is. */
    progress?: { step: string; percent?: number };
    /** The versions in use, and the commit of that Pi Pocket when it comes from a branch. */
    installed?: { pocket: string; node: string; commit?: string };
    /** The address it is open at, while it runs. */
    url?: string;
    /** The launcher's last lines, without login tokens. */
    log: string[];
    /** Settings changed since it started: they take a restart of it. */
    restartNeeded: boolean;
    update: LocalUpdate;
    /** What an empty folder setting means here. */
    defaults: { folder: string; data: string };
    /** Where the app keeps the runtimes and the log. */
    home: string;
}

/** Where the app's own update stands (src/main/updates/updates.ts). */
export interface UpdateState {
    /** How an update reaches this copy: installed by the app, a disk image to drag over, the release page, or git. */
    method: "install" | "download" | "page" | "source";
    status: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error";
    /** The newer version, once one is found. */
    version?: string;
    /** 0 to 100 while downloading. */
    percent?: number;
    message?: string;
    /** When the last check ended (ms since the epoch). */
    checkedAt?: number;
}

/** What the config page shows. */
export interface ConfigState {
    update: UpdateState;
    settings: Settings;
    defaults: Settings;
    problems: SettingsProblem[];
    configPath: string;
    reason: ConfigReason;
    /** The last check of the configured address, once there is one. */
    probe?: ProbeResult;
    /** When the next automatic try is, while the server cannot be reached (ms since the epoch). */
    nextRetryAt?: number;
    /** The other server Pi Pocket is open at in the app, while it is (the server's page loaded or loading). */
    connectedUrl?: string;
    /** The side the screen shows. Choosing a side only shows it: it connects, starts, or stops nothing. */
    viewing: Side;
    /** The side of the server the window uses (`settings.server.mode`), the one the app opens at its start. */
    inUse: Side;
    /** The status on each choice. */
    choices: Record<Side, ChoiceStatus>;
    /** The window's connection to another server dropped (it stopped answering, or its page did not load). */
    disconnected?: { url: string; line: string };
    /** The server the window uses is loaded, and the screen shows its side: the page offers to go back. */
    canReturn: boolean;
    /** Show the app-owned way back while an unverified webpage (such as a sign-in gateway) is open. */
    recovery: boolean;
    /** The desktop has a tray. Without one, close minimizes. */
    trayAvailable: boolean;
    translucency: TranslucencySupport;
    /** Linux and Windows 10: the window was made see-through at start (turning it on takes a restart; off works at once). */
    translucentAtStart: boolean;
    /** Windows 10: why this start turned transparency off, while it stays off. */
    translucencyStopped?: string;
    /** Windows: how the window turns see-through (src/main/window/appearance.ts). */
    windowsPath?: "material" | "blur-behind" | "none";
    /** The title bar the window was made with: a change takes a restart. */
    titleBarAtStart: TitleBarStyle;
    /** Pi Pocket's colors, the last the server's page showed (or the default before any). */
    theme: ThemeColors;
    platform: string;
    appVersion: string;
    local: LocalState;
    dictation: DictationState;
    anywhere: AnywhereState;
    /** The dictation key as this computer's keyboard prints it ("Right Option", "⌃⇧D"); empty when none. */
    dictationKeyLabel: string;
    billionContext: BillionContextState;
    voiceCall: VoiceCallState;
    runner: RunnerState;
}

/** What the config page can ask of this computer's Pi Pocket. */
export type LocalAction =
    | "install"
    | "start"
    | "stop"
    | "restart"
    | "open"
    | "check-updates"
    | "show-log"
    | "uninstall";

/** A pinned session's state, as the square in Pi Pocket's session list shows it (`data-state`). */
export type PinState = "waiting" | "limited" | "working" | "failed" | "fresh" | "seen";

/** One pinned session, for the tray menu. */
export interface PinnedSession {
    id: number;
    title: string;
    state: PinState;
    /** The state in words. */
    label: string;
    /** The path to open on the server, such as "/s/12". */
    url: string;
}

/** A notification the server sent this app's page (docs/embedders.md in Pi Pocket). */
export interface HostNotification {
    title: string;
    body: string;
    /** The path a click opens: "/s/12", "/?pip=1", or "/". */
    url: string;
    /** One notification per tag: a newer one replaces it. */
    tag: string;
    urgency: "normal" | "high";
    approval?: {
        id: string;
        /** The whole call, never cut. */
        call: string;
        /** The person may allow it. */
        may: boolean;
        /** Web Push's rule: may, and the call fits on one short line. */
        allow: boolean;
    };
}

/** An event the app sends the server's page (`pocketHost.subscribe`). */
export type HostEvent =
    | { type: "visibility"; visible: boolean }
    | { type: "open"; url: string }
    | { type: "approve"; id: string; allow: boolean }
    /** Open the New session sheet: only for a page that named "newSession" as it subscribed. */
    | { type: "newSession" };

/** Pi Pocket's theme tokens the app takes (src/main/window/theme.ts). */
/** How the window's top looks: Pi Pocket up to the edge, or the system's own title bar. */
export type TitleBarStyle = "seamless" | "system";

export type ThemeToken =
    | "desk"
    | "bg"
    | "card"
    | "text"
    | "body"
    | "muted"
    | "accent"
    | "accent-fill"
    | "accent-ink"
    | "brand"
    | "ok"
    | "warn"
    | "err"
    | "code-bg";

/** Pi Pocket's colors as its page shows them: each token as #rrggbb (or #rrggbbaa), and dark or light. */
export interface ThemeColors {
    mode: "dark" | "light";
    colors: Record<ThemeToken, string>;
}

/** What the server page's preload learns when it starts: whether it may offer the bridge, and the window's state. */
export interface HostHello {
    visible: boolean;
    /** Offline dictation can run here: the page's mic button uses it (src/main/dictation/dictation.ts). */
    dictation: boolean;
    /** The dictation key (KeyboardEvent.code), which the preload keeps from Pi Pocket's own shortcuts; null: none. */
    dictationKey: string | null;
}

/** What the config page can ask of the main process. */
export interface GuiConfigApi {
    state(): Promise<ConfigState>;
    probe(url: string): Promise<ProbeResult>;
    /** Saves the settings, and returns the stored (checked) state. */
    save(settings: Settings): Promise<ConfigState>;
    /** Checks before saving/opening. An unverified HTML page needs explicit permission; API/error pages never open. */
    connect(url: string, allowUnverified?: boolean): Promise<ProbeResult>;
    openSettings(): Promise<void>;
    /** Goes back to the server without changing anything. */
    back(): Promise<void>;
    retryNow(): Promise<void>;
    openExternal(target: "github" | "docs" | "releases"): Promise<void>;
    showConfigFile(): Promise<void>;
    checkUpdates(): Promise<void>;
    /** The next step of an update found: download it, install it, or open its page. */
    updateAction(): Promise<void>;
    /** Quits and starts the app again (a setting that needs a new window). */
    relaunch(): Promise<void>;
    local(action: LocalAction): Promise<void>;
    /** Shows a side of Connection. Only that: it connects, starts, or stops nothing. */
    view(side: Side): Promise<void>;
    /** A folder picked in the system's dialog, or undefined when cancelled. */
    chooseFolder(start: string): Promise<string | undefined>;
    dictation(action: DictationAction): Promise<void>;
    /** Forgets the recent dictations. */
    clearRecentDictations(): Promise<void>;
    showDictationFolder(): Promise<void>;
    /** macOS: removes Pi Pocket's Accessibility entry and asks again. False when it could not be removed. */
    resetAccessibility(): Promise<boolean>;
    /**
     * Records a new dictation key: while on, the current key does nothing, so pressing it can be recorded too. `check`
     * checks a combination and names it: the key as the settings write it and its label, or why it cannot be used.
     */
    recordKey(on: boolean): Promise<void>;
    checkKey(keys: string): Promise<{ ok: true; key: string; label: string } | { ok: false; problem: string }>;
    billionContext(action: BillionContextAction): Promise<void>;
    voiceCall(action: VoiceCallAction): Promise<void>;
    runner(action: RunnerAction): Promise<void>;
    /** Link this computer with a code from the server's Menu → Runners; rejects with the runner's message. */
    linkRunner(request: RunnerLinkRequest): Promise<void>;
    /** The main process asks to show a section of the settings, such as "dictation". */
    onFocus(listener: (section: string) => void): () => void;
    onState(listener: (state: ConfigState) => void): () => void;
}
