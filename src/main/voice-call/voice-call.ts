/**
 * Voice Call in this computer's Pi Pocket: downloads the drop-in extension, at the commit and with the SHA-256 hashes
 * that the extension gallery pins, into Pi Pocket's `extensions` folder, turned off. Only the owner turns it on, in Pi
 * Pocket. The app never starts the microphone, never downloads speech engines, and never touches credentials: the
 * extension does all of that itself, once it is on and the owner sets an engine up in its panel.
 *
 * The app replaces or removes only a copy that it downloaded itself, and whose files are still exactly those it wrote.
 * A copy from the gallery, or one put there by hand, stays as it is.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Settings, VoiceCallState } from "../../shared/types";
import { compareVersions } from "../local-server/local-versions";

/** One file of the pinned package: its path in the drop-in folder, its size, and its SHA-256. */
export interface PinnedFile {
    name: string;
    sha256: string;
    size: number;
}

/** The package: the gallery entry's repository, commit, folder, files, and the oldest Pi Pocket it runs on. */
export interface VoiceCallPin {
    repo: string;
    commit: string;
    /** The folder in the repository that holds the files; "" for its top. */
    path: string;
    /** The author's version, for people. */
    version: string;
    minPocket: string;
    files: readonly PinnedFile[];
}

/** The module's name in the drop-in folder: its file is `voice-call.ts`, and its helpers are in `voice-call/`. */
export const NAME = "voice-call";
export const MODULE = `${NAME}.ts`;
export const FOLDER = NAME;
/** What the gallery keeps beside a drop-in it installed (`src/server/gallery.ts` in Pi Pocket). */
export const GALLERY_SIDECAR = `${NAME}.gallery.json`;
/** Every name that means a Voice Call is there already: the loader's, and the gallery's. */
export const TAKEN = [MODULE, `${NAME}.js`, `${NAME}.mjs`, FOLDER, GALLERY_SIDECAR] as const;
/** The app's own folders in the drop-in folder while it works. The loader skips names that start with "_". */
const STAGE_PREFIX = `_${NAME}.download-`;
const ASIDE_PREFIX = `_${NAME}.previous-`;

/** The same package as the gallery entry `entries/voice-call.json` of vitalNohj/pi-pocket-extensions. */
export const VOICE_CALL_PIN: VoiceCallPin = {
    repo: "vitalNohj/pi-pocket-voice-call",
    commit: "daf73d4d2290a9c86c164eaf84ea725aca83695f",
    path: "",
    version: "0.1.0",
    minPocket: "0.34.0",
    files: [
        { name: "voice-call.ts", sha256: "1da49246feaadbacc0e0f433b57c5dde4787189a3b11d422a98cf0014e9b0a32", size: 15320 },
        { name: "voice-call/capture.js", sha256: "20499d5634461e9383365bee382d4b5b875917722d98e0bc94165690aee7f176", size: 1688 },
        { name: "voice-call/engines.js", sha256: "25d800adb95b5931fd09cacfa13c79b910c71ce7909ff1f0f7dcbd935e749a03", size: 1995 },
        { name: "voice-call/index.js", sha256: "9569421a1125b058bbcb8a44028afc3986de97549455eaa9e329dea39c5f7590", size: 44186 },
        { name: "voice-call/listen-worker.js", sha256: "05787c141d977f461c4e269ac0fac1a5db5ba25da05714fa4e91130aedb7a0c0", size: 8187 },
        { name: "voice-call/manifest.json", sha256: "c1ac73ffcd0eee1e5068392d588e4b0675a1e8f40457e48fe26d71d7c4fb0939", size: 13621 },
        { name: "voice-call/runtime.js", sha256: "a710d9343665fabea92dcd9b82535e304ae6d54d34ff926665fa7ab2e514fcf3", size: 5452 },
        { name: "voice-call/speak-worker.js", sha256: "ca1926534c6e5bb96c9cab80c4857a6f343d17afe04df037f496cdf6bd43a745", size: 11196 },
        { name: "voice-call/style.css", sha256: "787be13a1435d076470c4b44160f1638d86c331f989eedd774bc9612dc45fdea", size: 1130 },
    ],
};

/** A file's path in the pinned folder: the module, or plain parts in its helper folder. */
const SAFE_NAME = new RegExp(`^(?:${NAME}\\.ts|${NAME}/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*)$`);

/** Refuses a pin that could write outside the drop-in's own names, or that checks nothing. */
export function checkPin(pin: VoiceCallPin): void {
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(pin.repo) || !/^[0-9a-f]{40}$/.test(pin.commit) || /^0+$/.test(pin.commit)) {
        throw new Error("The Voice Call pin needs a GitHub repository and a full commit.");
    }

    if (pin.path !== "" && !/^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(pin.path)) {
        throw new Error("The Voice Call pin has a bad folder.");
    }

    if (!pin.files.some((file) => file.name === MODULE)) {
        throw new Error(`The Voice Call pin has no ${MODULE}.`);
    }

    const names = new Set<string>();

    for (const file of pin.files) {
        if (!SAFE_NAME.test(file.name) || names.has(file.name) || !/^[0-9a-f]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0) {
            throw new Error(`The Voice Call pin has a bad entry for ${file.name}.`);
        }

        names.add(file.name);
    }
}

/** Where a pinned file is on GitHub: the commit's raw file, never a branch. */
export function fileUrl(pin: VoiceCallPin, name: string): string {
    const parts = [...(pin.path === "" ? [] : pin.path.split("/")), ...name.split("/")];

    return `https://raw.githubusercontent.com/${pin.repo}/${pin.commit}/${parts.map(encodeURIComponent).join("/")}`;
}

/** The source at the pinned commit, to read before installing. */
export function sourcePage(pin: VoiceCallPin): string {
    return `https://github.com/${pin.repo}/tree/${pin.commit}${pin.path === "" ? "" : `/${pin.path}`}`;
}

/**
 * For another server (Linux or macOS), run there: downloads the pinned files to a temporary folder, checks each
 * SHA-256, and only then moves them into the extensions folder. It refuses when any Voice Call name is there already.
 */
export function remoteCommand(pin: VoiceCallPin): string {
    const folders = [...new Set(pin.files.map((file) => dirname(file.name)).filter((folder) => folder !== "."))];
    const sums = pin.files.map((file) => `${file.sha256}  ${file.name}`).join("\\n");
    const base = fileUrl(pin, "").replace(/\/$/, "");
    const top = [...new Set(pin.files.map((file) => file.name.split("/")[0]!))].sort((a, b) => Number(a.endsWith(".ts")) - Number(b.endsWith(".ts")));

    return (
        `(set -e; cd ~/.pi-pocket/extensions; ` +
        `for n in ${TAKEN.join(" ")}; do if [ -e "$n" ] || [ -L "$n" ]; then echo "$n is there already: Voice Call was not installed." >&2; exit 1; fi; done; ` +
        `t=$(mktemp -d); trap 'rm -rf "$t"' EXIT; ` +
        (folders.length === 0 ? "" : `mkdir -p ${folders.map((folder) => `"$t/${folder}"`).join(" ")}; `) +
        `for f in ${pin.files.map((file) => file.name).join(" ")}; do curl -fsSL --proto '=https' -o "$t/$f" "${base}/$f"; done; ` +
        `if command -v sha256sum >/dev/null; then c="sha256sum -c -"; else c="shasum -a 256 -c -"; fi; ` +
        `(cd "$t" && printf '${sums}\\n' | $c); ` +
        `for f in ${top.join(" ")}; do mv "$t/$f" .; done)`
    );
}

/** What holds the name while the app turns it off: it does nothing, even if an old choice turns it on. */
const PLACEHOLDER = "// Pi Pocket Desktop: Voice Call is being installed.\nexport default function (_host, web) { web.onDispose(() => {}); }\n";
const DOWNLOAD_MS = 60_000;

export interface VoiceCallHost {
    /** The app's own folder for Voice Call: the record of what it installed. */
    home: string;
    settings: () => Settings;
    /** Pi Pocket's data folder on this computer: its drop-in folder and its owner token are in it. */
    dataFolder: () => string;
    /** This computer's Pi Pocket, as the app runs it: whether it is installed, its version, and its address while it runs. */
    local: () => { installed: boolean; version: string | undefined; url: string | undefined };
    /** Requests to GitHub: no redirects, no credentials. */
    fetch: (url: string, init: { signal: AbortSignal; redirect: "error"; credentials: "omit" }) => Promise<Response>;
    /** Requests to this computer's Pi Pocket. */
    request: (url: string, init: RequestInit) => Promise<Response>;
    changed: () => void;
    /** The package to install; tests give their own. */
    pin?: VoiceCallPin;
}

/** What the app downloaded into one data folder: the commit, and each file's hash. */
export interface Install {
    commit: string;
    files: { name: string; sha256: string }[];
}

/** By the real path of Pi Pocket's data folder. While an update is under way, `previous` is the copy it replaces. */
interface InstallRecord {
    version: 1;
    installs: { [data: string]: { current: Install; previous?: Install } };
}

/** What is in the drop-in folder under Voice Call's names. */
type Present =
    | { kind: "none" }
    | { kind: "desktop"; install: Install }
    | { kind: "gallery" }
    | { kind: "other"; name: string; edited: boolean };

interface ModuleInfo {
    file: string;
    enabled: boolean;
    error?: string;
}

const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

/** A path's own kind, without following a link: a link is never taken for a file or a folder. */
function kindOf(path: string): "file" | "folder" | "other" | undefined {
    try {
        const stat = lstatSync(path);

        return stat.isFile() ? "file" : stat.isDirectory() ? "folder" : "other";
    } catch {
        return undefined;
    }
}

/** Every file under a folder, as `/` paths from `prefix`; undefined when an entry is not a plain file or folder. */
function filesIn(folder: string, prefix: string): string[] | undefined {
    const found: string[] = [];

    for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = `${prefix}/${entry.name}`;

        if (entry.isDirectory()) {
            const inner = filesIn(join(folder, entry.name), path);

            if (inner === undefined) {
                return undefined;
            }

            found.push(...inner);
        } else if (entry.isFile()) {
            found.push(path);
        } else {
            return undefined;
        }
    }

    return found;
}

/** Whether `root` holds exactly the helper folder of `install`: the same files, plain, with the same hashes. */
function folderIs(root: string, install: Install): boolean {
    const helpers = install.files.filter((file) => file.name.startsWith(`${FOLDER}/`));

    if (helpers.length === 0) {
        return kindOf(join(root, FOLDER)) === undefined;
    }

    if (kindOf(join(root, FOLDER)) !== "folder") {
        return false;
    }

    const listed = filesIn(join(root, FOLDER), FOLDER);
    const names = new Set(helpers.map((file) => file.name));

    return listed !== undefined && listed.length === names.size && listed.every((name) => names.has(name)) && helpers.every((file) => hashIs(root, file));
}

function hashIs(root: string, file: { name: string; sha256: string }): boolean {
    try {
        return sha256(readFileSync(join(root, ...file.name.split("/")))) === file.sha256;
    } catch {
        return false;
    }
}

/** Whether `root` holds exactly what the app installed: the module and its helper folder, unchanged. */
export function copyIs(root: string, install: Install): boolean {
    const module = install.files.find((file) => file.name === MODULE);

    return module !== undefined && kindOf(join(root, MODULE)) === "file" && hashIs(root, module) && folderIs(root, install);
}

export function setUpVoiceCall(host: VoiceCallHost) {
    const pin = host.pin ?? VOICE_CALL_PIN;
    const recordPath = join(host.home, "installs.json");
    let busy: string | undefined;
    let message: string | undefined;
    let present: Present = { kind: "none" };
    let module: ModuleInfo | undefined;

    const folder = () => join(host.dataFolder(), "extensions");

    const readRecord = (): InstallRecord => {
        try {
            const record = JSON.parse(readFileSync(recordPath, "utf8")) as InstallRecord;

            if (record.version === 1 && typeof record.installs === "object" && record.installs !== null) {
                return record;
            }
        } catch {
            // None yet, or unreadable: the app then owns nothing.
        }

        return { version: 1, installs: {} };
    };

    const dataKey = (): string => {
        try {
            return realpathSync(host.dataFolder());
        } catch {
            return host.dataFolder();
        }
    };

    const saveRecord = async (entry: { current: Install; previous?: Install } | undefined): Promise<void> => {
        const record = readRecord();

        if (entry === undefined) {
            delete record.installs[dataKey()];
        } else {
            record.installs[dataKey()] = entry;
        }

        await mkdir(host.home, { recursive: true });
        await writeFile(`${recordPath}.next`, `${JSON.stringify(record, null, 4)}\n`);
        await rename(`${recordPath}.next`, recordPath);
    };

    const placeholderThere = (): boolean => {
        try {
            return kindOf(join(folder(), MODULE)) === "file" && readFileSync(join(folder(), MODULE), "utf8") === PLACEHOLDER;
        } catch {
            return false;
        }
    };

    const ownFolders = (prefix: string): string[] => {
        try {
            return readdirSync(folder()).filter((name) => name.startsWith(prefix) && kindOf(join(folder(), name)) === "folder");
        } catch {
            return [];
        }
    };

    /**
     * Puts back what an install that stopped in the middle (the app quit, or the computer did) left: the copy it was
     * replacing, or nothing where it was a first install. Only files that are provably the app's own are touched.
     */
    const recover = async (): Promise<void> => {
        const root = folder();
        const entry = readRecord().installs[dataKey()];

        for (const name of ownFolders(STAGE_PREFIX)) {
            await rm(join(root, name), { recursive: true, force: true });
        }

        for (const name of ownFolders(ASIDE_PREFIX)) {
            const aside = join(root, name);

            // The new module is in place: the update ended, all but its record. Else put the old copy back.
            if (entry !== undefined && copyIs(root, entry.current)) {
                await rm(aside, { recursive: true, force: true });
                continue;
            }

            const folderOk =
                kindOf(join(root, FOLDER)) === undefined ||
                (entry !== undefined && (folderIs(root, entry.current) || (entry.previous !== undefined && folderIs(root, entry.previous))));

            if (kindOf(join(root, MODULE)) === undefined && folderOk) {
                for (const each of [FOLDER, MODULE]) {
                    if (kindOf(join(aside, each)) !== undefined) {
                        await rm(join(root, each), { recursive: true, force: true });
                        await rename(join(aside, each), join(root, each));
                    }
                }

                await rm(aside, { recursive: true, force: true });
            }
        }

        // A first install that stopped before its module was in place: only its placeholder, and its checked folder.
        if (placeholderThere()) {
            if (entry !== undefined && entry.previous === undefined && folderIs(root, entry.current)) {
                await rm(join(root, FOLDER), { recursive: true, force: true });
            }

            await rm(join(root, MODULE), { force: true });
        }

        if (entry !== undefined) {
            if (copyIs(root, entry.current)) {
                if (entry.previous !== undefined) {
                    await saveRecord({ current: entry.current });
                }
            } else if (entry.previous !== undefined && copyIs(root, entry.previous)) {
                await saveRecord({ current: entry.previous });
            } else if (kindOf(join(root, MODULE)) === undefined && kindOf(join(root, FOLDER)) === undefined) {
                // Its copy is gone (removed by hand, or a first install put back): the app owns nothing there now.
                await saveRecord(undefined);
            }
        }
    };

    const classify = (): Present => {
        const root = folder();
        const taken = TAKEN.filter((name) => kindOf(join(root, name)) !== undefined);

        if (taken.length === 0) {
            return { kind: "none" };
        }

        if (taken.includes(GALLERY_SIDECAR)) {
            return { kind: "gallery" };
        }

        const entry = readRecord().installs[dataKey()];
        const onlyOurNames = taken.every((name) => name === MODULE || name === FOLDER);

        for (const install of entry === undefined ? [] : [entry.current, ...(entry.previous === undefined ? [] : [entry.previous])]) {
            if (onlyOurNames && copyIs(root, install)) {
                return { kind: "desktop", install };
            }
        }

        return { kind: "other", name: taken[0]!, edited: entry !== undefined && onlyOurNames };
    };

    const ownerToken = (): string => {
        try {
            const config = JSON.parse(readFileSync(join(host.dataFolder(), "config.json"), "utf8")) as { ownerToken?: unknown };

            if (typeof config.ownerToken === "string" && config.ownerToken !== "") {
                return config.ownerToken;
            }
        } catch {
            // Below.
        }

        throw new Error(`Pi Pocket's owner sign-in was not found in ${host.dataFolder()}.`);
    };

    /** Calls Pi Pocket's extension API as its owner, and keeps what it says about Voice Call. */
    const api = async (path: string, body?: unknown): Promise<void> => {
        const url = host.local().url;

        if (url === undefined) {
            throw new Error("Start Pi Pocket first.");
        }

        const response = await host.request(`${url}${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: {
                authorization: `Bearer ${ownerToken()}`,
                "x-pocket": "1",
                ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const answer = (await response.json().catch(() => undefined)) as { error?: string; modules?: ModuleInfo[] } | undefined;

        if (!response.ok) {
            throw new Error(answer?.error ?? `Pi Pocket answered HTTP ${String(response.status)}.`);
        }

        if (!Array.isArray(answer?.modules)) {
            throw new Error("Pi Pocket did not return its extension modules.");
        }

        module = answer.modules.find((each) => each.file === MODULE);
    };

    /** Off, and Pi Pocket says so. A module that cannot be confirmed off is never given real code. */
    const turnOff = async (): Promise<void> => {
        await api(`/api/extensions/${encodeURIComponent(MODULE)}`, { enabled: false });

        if (module === undefined || module.enabled) {
            throw new Error("Pi Pocket did not confirm that Voice Call is off. Nothing was installed.");
        }
    };

    /** One pinned file, checked while it arrives: never more bytes than pinned, and the same hash. */
    const download = async (file: PinnedFile, onBytes: (count: number) => void): Promise<Buffer> => {
        const failed = `${file.name} failed verification. Nothing was installed.`;
        let response: Response;

        try {
            response = await host.fetch(fileUrl(pin, file.name), { signal: AbortSignal.timeout(DOWNLOAD_MS), redirect: "error", credentials: "omit" });
        } catch (error) {
            throw new Error(`The download of ${file.name} failed: ${(error as Error).message}. Nothing was installed.`);
        }

        if (!response.ok || response.body === null) {
            throw new Error(`The download of ${file.name} failed (HTTP ${String(response.status)}). Nothing was installed.`);
        }

        if (Number(response.headers.get("content-length") ?? 0) > file.size) {
            await response.body.cancel().catch(() => {});
            throw new Error(failed);
        }

        const chunks: Uint8Array[] = [];
        const reader = response.body.getReader();
        let received = 0;

        try {
            for (;;) {
                const { done, value } = await reader.read();

                if (done) {
                    break;
                }

                received += value.length;

                if (received > file.size) {
                    await reader.cancel().catch(() => {});
                    throw new Error(failed);
                }

                chunks.push(value);
                onBytes(value.length);
            }
        } catch (error) {
            throw error instanceof Error && error.message === failed
                ? error
                : new Error(`The download of ${file.name} stopped: ${(error as Error).message}. Nothing was installed.`);
        }

        const data = Buffer.concat(chunks);

        if (data.length !== file.size || sha256(data) !== file.sha256) {
            throw new Error(failed);
        }

        return data;
    };

    /** Downloads and checks every file into `stage`, before anything in the drop-in folder changes. */
    const fetchAll = async (stage: string, step: (text: string) => void): Promise<void> => {
        const total = pin.files.reduce((sum, file) => sum + file.size, 0);
        let received = 0;
        let shown = -1;

        step("Downloading…");

        for (const file of pin.files) {
            const data = await download(file, (count) => {
                received += count;

                const percent = total === 0 ? 100 : Math.min(100, Math.floor((received / total) * 100));

                if (percent !== shown) {
                    shown = percent;
                    step(`Downloading… ${String(percent)}%`);
                }
            });
            const to = join(stage, ...file.name.split("/"));

            await mkdir(dirname(to), { recursive: true });
            await writeFile(to, data, { flag: "wx" });
        }
    };

    /** First install: hold the name with a module that does nothing, turn it off, then put the checked files in. */
    const placeNew = async (stage: string): Promise<void> => {
        const root = folder();
        let folderPlaced = false;

        await writeFile(join(root, MODULE), PLACEHOLDER, { flag: "wx" });

        try {
            await turnOff();

            if (kindOf(join(stage, FOLDER)) !== undefined) {
                if (kindOf(join(root, FOLDER)) !== undefined) {
                    throw new Error(`The extensions folder has ${FOLDER} now, which this app did not install. Nothing was installed.`);
                }

                await rename(join(stage, FOLDER), join(root, FOLDER));
                folderPlaced = true;
            }

            if (!placeholderThere()) {
                throw new Error(`${MODULE} changed while the app installed Voice Call. Nothing was installed.`);
            }

            await rename(join(stage, MODULE), join(root, MODULE));
        } catch (error) {
            if (folderPlaced) {
                await rm(join(root, FOLDER), { recursive: true, force: true }).catch(() => {});
            }

            if (placeholderThere()) {
                await rm(join(root, MODULE), { force: true }).catch(() => {});
            }

            throw error;
        }
    };

    /** A newer pin over the app's own copy: off first, the old files kept aside until the new ones are in place. */
    const replaceOwn = async (stage: string): Promise<void> => {
        const root = folder();

        await turnOff();

        const aside = await mkdtemp(join(root, ASIDE_PREFIX));
        const moved: string[] = [];

        try {
            // The module first: without it, the loader has nothing to load while the folder changes.
            for (const name of [MODULE, FOLDER]) {
                if (kindOf(join(root, name)) !== undefined) {
                    await rename(join(root, name), join(aside, name));
                    moved.push(name);
                }
            }

            for (const name of [FOLDER, MODULE]) {
                if (kindOf(join(stage, name)) !== undefined) {
                    await rename(join(stage, name), join(root, name));
                }
            }
        } catch (error) {
            // Only names that were moved aside: what is in their place now is the new copy's, or nothing.
            for (const name of [FOLDER, MODULE].filter((each) => moved.includes(each))) {
                await rm(join(root, name), { recursive: true, force: true }).catch(() => {});
                await rename(join(aside, name), join(root, name)).catch(() => {});
            }

            throw error;
        } finally {
            await rm(aside, { recursive: true, force: true }).catch(() => {});
        }
    };

    const refreshNow = async (): Promise<void> => {
        await recover().catch((error: unknown) => console.error("voice-call recover:", error));
        present = classify();

        if (host.local().url === undefined) {
            module = undefined;
        } else {
            await api("/api/extensions").catch(() => {
                module = undefined;
            });
        }

        host.changed();
    };

    /** One action at a time; its steps and its error show in the card. */
    const act = async (name: string, work: (step: (text: string) => void) => Promise<void>): Promise<void> => {
        if (busy !== undefined) {
            throw new Error("Wait for the current step to end.");
        }

        message = undefined;
        busy = name;
        host.changed();

        try {
            await recover();
            await work((text) => {
                busy = text;
                host.changed();
            });
        } catch (error) {
            message = (error as Error).message;

            throw error;
        } finally {
            busy = undefined;
            await refreshNow();
        }
    };

    const tooOld = (): boolean => {
        const version = host.local().version;

        return version !== undefined && compareVersions(version, pin.minPocket) < 0;
    };

    /** Only for the Pi Pocket the app runs here, and never over a copy that is not the app's own. */
    const refuse = (local: ReturnType<VoiceCallHost["local"]>, now: Present): void => {
        if (host.settings().server.mode === "remote") {
            throw new Error("This works only for the Pi Pocket this app runs on this computer. Install Voice Call on the other server itself.");
        }

        if (!local.installed) {
            throw new Error("First, install Pi Pocket under This computer on Home.");
        }

        if (now.kind === "gallery") {
            throw new Error("Voice Call is installed from the extension gallery. The app leaves that copy as it is: manage it in Pi Pocket, Menu → Extensions.");
        }

        if (now.kind === "other") {
            throw new Error(
                now.edited
                    ? "Voice Call's files changed since this app downloaded them. The app does not replace or remove them: manage them in Menu → Extensions."
                    : `The extensions folder has ${now.name} already, and this app did not install it. The app does not replace it.`,
            );
        }
    };

    const install = (): Promise<void> =>
        act("Checking…", async (step) => {
            checkPin(pin);

            const local = host.local();
            const before = classify();

            refuse(local, before);

            if (local.url === undefined) {
                throw new Error("Start Pi Pocket before downloading Voice Call.");
            }

            if (tooOld()) {
                throw new Error(`Voice Call needs Pi Pocket ${pin.minPocket} or later. Update Pi Pocket on this computer first.`);
            }

            if (before.kind === "desktop" && before.install.commit === pin.commit) {
                return;
            }

            await mkdir(folder(), { recursive: true });

            const stage = await mkdtemp(join(folder(), STAGE_PREFIX));
            const next: Install = { commit: pin.commit, files: pin.files.map((file) => ({ name: file.name, sha256: file.sha256 })) };

            try {
                await fetchAll(stage, step);
                step("Installing…");

                const now = classify();

                if (now.kind !== before.kind || (now.kind === "desktop" && before.kind === "desktop" && now.install.commit !== before.install.commit)) {
                    throw new Error("The extensions folder changed while the app downloaded Voice Call. Nothing was installed.");
                }

                // Recorded first, with the copy it replaces: an install that stops in the middle is put back (recover).
                await saveRecord({ current: next, ...(now.kind === "desktop" ? { previous: now.install } : {}) });

                try {
                    if (now.kind === "none") {
                        await placeNew(stage);
                    } else {
                        await replaceOwn(stage);
                    }
                } catch (error) {
                    await saveRecord(now.kind === "desktop" ? { current: now.install } : undefined).catch(() => {});
                    throw error;
                }

                await saveRecord({ current: next });
            } finally {
                await rm(stage, { recursive: true, force: true }).catch(() => {});
            }
        });

    /** Removes the app's own copy, off first. The speech engines the owner set up stay in `<data>/voice-call/`. */
    const remove = (): Promise<void> =>
        act("Removing…", async () => {
            const local = host.local();
            const now = classify();

            refuse(local, now);

            if (now.kind !== "desktop") {
                return;
            }

            if (local.url !== undefined) {
                await turnOff();
            }

            await rm(join(folder(), MODULE), { force: true });
            await rm(join(folder(), FOLDER), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
            await saveRecord(undefined);
        });

    return {
        state(): VoiceCallState {
            const local = host.local();
            const there = present.kind !== "none";

            return {
                server: host.settings().server.mode === "remote" ? "remote" : !local.installed ? "absent" : local.url === undefined ? "stopped" : "running",
                present: present.kind,
                ...(present.kind === "desktop" ? { commit: present.install.commit } : {}),
                ...(present.kind === "other" ? { taken: present.name, edited: present.edited } : {}),
                updateAvailable: present.kind === "desktop" && present.install.commit !== pin.commit,
                ...(there && module !== undefined ? { enabled: module.enabled } : {}),
                ...(there && module?.error !== undefined ? { error: module.error } : {}),
                ...(tooOld() ? { tooOld: true } : {}),
                ...(busy === undefined ? {} : { busy }),
                ...(message === undefined ? {} : { message }),
                folder: folder(),
                page: sourcePage(pin),
                command: remoteCommand(pin),
                pin: { repo: pin.repo, commit: pin.commit, version: pin.version, minPocket: pin.minPocket, files: pin.files.length, bytes: pin.files.reduce((sum, file) => sum + file.size, 0) },
            };
        },
        install,
        remove,
        /** Look again at the folder and at Pi Pocket: when Settings opens, and when the server starts or stops. */
        refresh: (): Promise<void> => (busy === undefined ? refreshNow() : Promise.resolve()),
    };
}
