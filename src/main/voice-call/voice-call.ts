/**
 * Voice Call in this computer's Pi Pocket: downloads the drop-in extension, at the commit and with the SHA-256 hashes
 * that the extension gallery pins, into Pi Pocket's `extensions` folder, turned off. Only the owner turns it on, in Pi
 * Pocket. The app never starts the microphone, never downloads speech engines, and never touches credentials: the
 * extension does all of that itself, once it is on and the owner sets an engine up in its panel.
 *
 * The app replaces or removes only a copy that it downloaded itself, and whose files are still exactly those it wrote.
 * A copy from the gallery, or one put there by hand, stays as it is.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { copyFile, link, mkdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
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
const WITHDRAW_PREFIX = `_${NAME}.withdrawn-`;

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
 * For another server (Linux or macOS), run there: downloads the pinned files to a temporary folder in the extensions
 * folder, checks each SHA-256, and only then puts them in, with steps that never replace or nest into a name that is
 * taken (`mkdir` for a folder, `link` for a file: both fail on any path that is there, a folder too). It refuses when any Voice Call name is there, before the download and
 * again before it puts the files in; a step that fails removes only what this run made.
 */
export function remoteCommand(pin: VoiceCallPin): string {
    const folders = [...new Set(pin.files.map((file) => dirname(file.name)).filter((folder) => folder !== "."))];
    const sums = pin.files.map((file) => `${file.sha256}  ${file.name}`).join("\\n");
    const base = fileUrl(pin, "").replace(/\/$/, "");
    const top = [...new Set(pin.files.map((file) => file.name.split("/")[0]!))].sort((a, b) => Number(a.endsWith(".ts")) - Number(b.endsWith(".ts")));
    const put = top
        .map((name) => (pin.files.some((file) => file.name === name) ? `link "$t/${name}" ${name}; ` : `mkdir ${name}; m="$m ${name}"; mv "$t/${name}/"* ${name}/; `))
        .join("");

    return (
        `(set -e; cd ~/.pi-pocket/extensions; ` +
        `vc_free() { for n in ${TAKEN.join(" ")}; do if [ -e "$n" ] || [ -L "$n" ]; then echo "$n is there already: Voice Call was not installed." >&2; return 1; fi; done; }; vc_free; ` +
        `t=$(mktemp -d ./${STAGE_PREFIX}XXXXXX); m=""; trap 'rm -rf "$t" $m' EXIT; ` +
        (folders.length === 0 ? "" : `mkdir -p ${folders.map((folder) => `"$t/${folder}"`).join(" ")}; `) +
        `for f in ${pin.files.map((file) => file.name).join(" ")}; do curl -fsSL --proto '=https' -o "$t/$f" "${base}/$f"; done; ` +
        `if command -v sha256sum >/dev/null; then c="sha256sum -c -"; else c="shasum -a 256 -c -"; fi; ` +
        `(cd "$t" && printf '${sums}\\n' | $c); ` +
        `vc_free; ${put}m="")`
    );
}

/** What holds the name while the app turns it off: it does nothing, even if an old choice turns it on. */
const PLACEHOLDER = "// Pi Pocket Desktop: Voice Call is being installed.\nexport default function (_host, web) { web.onDispose(() => {}); }\n";
const DOWNLOAD_MS = 60_000;
const API_MS = 15_000;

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

/** What the app downloaded into one data folder: the commit, and each file's hash and size (records before sizes have none). */
export interface Install {
    commit: string;
    files: { name: string; sha256: string; size?: number }[];
}

/**
 * An action under way, recorded before it changes anything: the exact folders it makes in the drop-in folder (their
 * names start with "_", which the loader skips), the copy it puts in, and how far it got. Recovery touches only these
 * folders, and only files whose hashes it checks.
 */
interface Pending {
    action: "install" | "update" | "remove";
    /** The folder that the checked download goes into. */
    stage?: string;
    /** The folder that holds the old copy while an update or a removal is under way. */
    aside?: string;
    /** The copy that an install or an update puts in. */
    next?: Install;
    /** A first install wrote its placeholder module. */
    placed?: boolean;
    /** The checked files started to go under Voice Call's names. */
    published?: boolean;
    /** The action made the helper folder itself (recorded only once `mkdir` made it): only then may recovery delete it. */
    folder?: boolean;
    /** The folder that a rollback moves the update's new module into, to check it there before it deletes it. */
    withdraw?: string;
    /** Recovery took the update's new module out again: a module found there later is not the action's. */
    withdrawn?: boolean;
}

/** What the app has in one data folder: its copy, and the action under way there. */
interface Entry {
    current?: Install;
    pending?: Pending;
}

/** By the real path of Pi Pocket's data folder. */
interface InstallRecord {
    version: 1;
    installs: { [data: string]: Entry };
}

/** Where an action works, fixed when it starts: Pi Pocket's data folder, its real path (the record's key), its drop-in folder, and the server's address. */
interface Target {
    data: string;
    key: string;
    root: string;
    url: string | undefined;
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

/** A file larger than this is never the app's: it is not read, so a look at the folder stays quick. */
const MAX_FILE = 8 * 1024 * 1024;

function hashIs(root: string, file: { name: string; sha256: string; size?: number }): boolean {
    try {
        const path = join(root, ...file.name.split("/"));
        const size = lstatSync(path).size;

        // The size first: a file of another size is not read at all.
        if (size > MAX_FILE || (file.size !== undefined && size !== file.size)) {
            return false;
        }

        return sha256(readFileSync(path)) === file.sha256;
    } catch {
        return false;
    }
}

/** Whether `dir` holds exactly the part `name` (the module, or the helper folder) of `install`; for no helpers, nothing there. */
function partIs(dir: string, name: string, install: Install): boolean {
    if (name === FOLDER) {
        return folderIs(dir, install);
    }

    const module = install.files.find((file) => file.name === MODULE);

    return module !== undefined && kindOf(join(dir, MODULE)) === "file" && hashIs(dir, module);
}

/**
 * Whether the part `name` in `dir` holds only files of `install`, with their hashes: nothing there, the module, or a
 * helper folder with some or all of its files. Only such a part is the app's to delete.
 */
function partWithin(dir: string, name: string, install: Install): boolean {
    const kind = kindOf(join(dir, name));

    if (kind === undefined) {
        return true;
    }

    if (name === MODULE) {
        return partIs(dir, MODULE, install);
    }

    if (kind !== "folder") {
        return false;
    }

    const listed = filesIn(join(dir, FOLDER), FOLDER);

    return (
        listed !== undefined &&
        listed.every((path) => {
            const file = install.files.find((each) => each.name === path);

            return file !== undefined && hashIs(dir, file);
        })
    );
}

/** Whether `root` holds exactly what the app installed: the module and its helper folder, unchanged. */
export function copyIs(root: string, install: Install): boolean {
    return partIs(root, MODULE, install) && partIs(root, FOLDER, install);
}

/** Whether a folder the app made holds nothing but parts of `install`: then the app may delete it. */
function asideWithin(aside: string, install: Install | undefined): boolean {
    try {
        if (install === undefined) {
            return readdirSync(aside).length === 0;
        }

        return readdirSync(aside).every((name) => (name === MODULE || name === FOLDER) && partWithin(aside, name, install));
    } catch {
        return kindOf(aside) === undefined;
    }
}

/** An error that the card shows as it is. */
const changedWhile = (what: string): Error => new Error(`The extensions folder changed while the app ${what}. Nothing was changed.`);

export function setUpVoiceCall(host: VoiceCallHost) {
    const pin = host.pin ?? VOICE_CALL_PIN;
    const recordPath = join(host.home, "installs.json");
    let busy: string | undefined;
    let message: string | undefined;
    let present: Present = { kind: "none" };
    let module: ModuleInfo | undefined;
    /** An earlier action that did not end, and where the old copy waits, when the app could not put it back. */
    let unfinished: { key: string; path: string } | undefined;
    /** Every look at the folder and every change to it, one at a time. */
    let queue: Promise<unknown> = Promise.resolve();

    const serial = <T>(work: () => Promise<T>): Promise<T> => {
        const run = queue.then(work, work);

        queue = run.catch(() => {});

        return run;
    };

    const realKey = (data: string): string => {
        try {
            return realpathSync(data);
        } catch {
            return data;
        }
    };

    /** Where Pi Pocket is now. An action keeps the target it started with. */
    const target = (): Target => {
        const data = host.dataFolder();

        const key = realKey(data);

        return { data, key, root: join(key, "extensions"), url: host.local().url };
    };

    /** Pi Pocket's data folder and server are still the action's: else it stops before it changes anything more. */
    const sameTarget = (t: Target, what: string): void => {
        if (host.settings().server.mode === "remote" || realKey(host.dataFolder()) !== t.key || host.local().url !== t.url) {
            throw new Error(`Pi Pocket changed while the app ${what}. Nothing was changed.`);
        }
    };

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

    const entryOf = (t: Target): Entry => readRecord().installs[t.key] ?? {};

    const saveEntry = async (t: Target, entry: Entry): Promise<void> => {
        const record = readRecord();

        if (entry.current === undefined && entry.pending === undefined) {
            delete record.installs[t.key];
        } else {
            record.installs[t.key] = entry;
        }

        await mkdir(host.home, { recursive: true });
        await writeFile(`${recordPath}.next`, `${JSON.stringify(record, null, 4)}\n`);
        await rename(`${recordPath}.next`, recordPath);
    };

    const placeholderThere = (root: string): boolean => {
        try {
            return kindOf(join(root, MODULE)) === "file" && readFileSync(join(root, MODULE), "utf8") === PLACEHOLDER;
        } catch {
            return false;
        }
    };

    /** The names that are not the app's own: the loader's other module names, and the gallery's sidecar. */
    const othersFree = (root: string): boolean => TAKEN.every((name) => name === MODULE || name === FOLDER || kindOf(join(root, name)) === undefined);

    /** A new folder of the app's, by an exact name that it records before it makes the folder. */
    const ownFolder = (root: string, prefix: string): string => join(root, `${prefix}${randomBytes(6).toString("hex")}`);

    /** A folder the app recorded: by its exact name, in the drop-in folder, never a link. */
    const recorded = (t: Target, path: string | undefined, prefix: string): path is string =>
        path !== undefined && dirname(path) === t.root && path.slice(t.root.length + 1).startsWith(prefix);

    /** Whether `to` is already `from`: the same file (a link made before a stop), or a full copy of it. */
    const sameFile = (from: string, to: string): boolean => {
        try {
            const a = lstatSync(from);
            const b = lstatSync(to);

            return (a.dev === b.dev && a.ino === b.ino) || (b.isFile() && a.size === b.size && readFileSync(from).equals(readFileSync(to)));
        } catch {
            return false;
        }
    };

    /**
     * Puts a file back under `to` only while that name is free, and replaces nothing: `link` fails on a taken name, and
     * where a volume has no hard links, an exclusive copy does. A stop after the link or the copy is ended next time.
     */
    const putBack = async (from: string, to: string): Promise<boolean> => {
        if (!sameFile(from, to)) {
            try {
                await link(from, to);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "EEXIST") {
                    return false;
                }

                try {
                    await copyFile(from, to, constants.COPYFILE_EXCL);
                } catch {
                    return false;
                }
            }
        }

        await unlink(from);

        return true;
    };

    /** Ends a withdraw folder: only the update's module, checked again there now, then the folder if nothing else is in it. */
    const endWithdraw = async (dir: string, next: Install | undefined): Promise<void> => {
        if (next !== undefined && partIs(dir, MODULE, next)) {
            await rm(join(dir, MODULE), { force: true });
        }

        await rmdir(dir).catch(() => {});
    };

    const removeFolder = async (path: string): Promise<void> => {
        if (kindOf(path) === "folder") {
            await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
        }
    };

    /**
     * Ends what an action left when it stopped in the middle (it failed, or the app or the computer quit): a first
     * install is taken back, an update ends or puts the old copy back, and a removal ends. It touches only the folders
     * that the action recorded, and only files whose hashes it checks. What it cannot prove is the app's own, it leaves
     * as it is, and keeps the record.
     */
    const recover = async (t: Target): Promise<void> => {
        const entry = entryOf(t);
        const pending = entry.pending;
        const root = t.root;

        if (pending === undefined) {
            if (entry.current !== undefined && kindOf(join(root, MODULE)) === undefined && kindOf(join(root, FOLDER)) === undefined) {
                // Its copy is gone (removed by hand): the app owns nothing there now.
                await saveEntry(t, {});
            }

            return;
        }

        if (recorded(t, pending.stage, STAGE_PREFIX)) {
            await removeFolder(pending.stage);
        }

        /** The update's new module is out for good: a module found under its name later is not the action's. */
        let withdrawn = pending.withdrawn === true;

        // A module that a rollback moved out and did not check yet: the update's own is gone for good, else it goes back.
        if (recorded(t, pending.withdraw, WITHDRAW_PREFIX) && kindOf(pending.withdraw) === "folder") {
            const moved = join(pending.withdraw, MODULE);

            if (kindOf(moved) !== undefined && !withdrawn && pending.next !== undefined) {
                if (partIs(pending.withdraw, MODULE, pending.next)) {
                    await saveEntry(t, { ...entry, pending: { ...pending, withdrawn: true } });
                    withdrawn = true;
                } else if (!(await putBack(moved, join(root, MODULE)))) {
                    return;
                }
            }

            await endWithdraw(pending.withdraw, pending.next);
        }

        const aside = recorded(t, pending.aside, ASIDE_PREFIX) ? pending.aside : undefined;
        const next = pending.next;
        const old = entry.current;
        /**
         * A part under Voice Call's names that the action put there: the new copy's files, and no gallery copy beside
         * them. The helper folder only when the action recorded that it made it.
         */
        const published = (name: string): boolean =>
            pending.published === true &&
            (name !== FOLDER || pending.folder === true) &&
            (name !== MODULE || !withdrawn) &&
            next !== undefined &&
            kindOf(join(root, GALLERY_SIDECAR)) === undefined &&
            partWithin(root, name, next);
        /**
         * A helper folder that recovery cannot take back, yet may be the action's: it made it but a file there changed,
         * or it stopped before it could record that it made it. It stays, and so does the record, for the card to show.
         */
        const helpersLeft = (): boolean =>
            pending.published === true && kindOf(join(root, FOLDER)) !== undefined && !partIs(root, FOLDER, old ?? { commit: "", files: [] }) && !published(FOLDER);

        // The new copy is in place: the install or the update ended, all but its record.
        if (pending.action !== "remove" && pending.published === true && next !== undefined && copyIs(root, next) && othersFree(root)) {
            if (aside !== undefined && asideWithin(aside, old)) {
                await removeFolder(aside);
            }

            await saveEntry(t, { current: next });

            return;
        }

        if (pending.action === "install") {
            // A first install takes back only what it put under the names: the placeholder, then the checked files.
            if (kindOf(join(root, FOLDER)) === "folder" && published(FOLDER)) {
                await removeFolder(join(root, FOLDER));
            }

            if (pending.placed === true && (placeholderThere(root) || (kindOf(join(root, MODULE)) !== undefined && published(MODULE)))) {
                await rm(join(root, MODULE), { force: true });
            }

            if (helpersLeft()) {
                return;
            }

            await saveEntry(t, {});

            return;
        }

        const moved = aside !== undefined && kindOf(aside) === "folder" && readdirSync(aside).length > 0;

        if (pending.action === "remove") {
            // Moved aside but not the old copy's own (edited while Pi Pocket turned it off): it goes back, and stays.
            if (moved && !asideWithin(aside, old)) {
                for (const name of [FOLDER, MODULE]) {
                    if (kindOf(join(aside, name)) !== undefined && kindOf(join(root, name)) === undefined) {
                        await rename(join(aside, name), join(root, name));
                    }
                }

                if (readdirSync(aside).length > 0) {
                    return;
                }

                await removeFolder(aside);
                await saveEntry(t, old === undefined ? {} : { current: old });

                return;
            }

            // Nothing moved aside yet: the copy is as it was. Else the owner confirmed it, and Pi Pocket turned it off: it ends.

            if (moved && old !== undefined) {
                for (const name of [MODULE, FOLDER]) {
                    if (kindOf(join(root, name)) !== undefined && partWithin(root, name, old)) {
                        await rm(join(root, name), { recursive: true, force: true });
                    }
                }
            }

            if (aside !== undefined) {
                await removeFolder(aside);
            }

            await saveEntry(t, moved || old === undefined ? {} : { current: old });

            return;
        }

        // An update that did not end: what was moved aside goes back, over nothing or over the new copy's own files.
        if (aside !== undefined && moved) {
            for (const name of [FOLDER, MODULE]) {
                if (kindOf(join(aside, name)) === undefined) {
                    continue;
                }

                const there = kindOf(join(root, name));

                // The old module goes back only after its helpers did: never a module without the files it needs. The
                // update's own new module goes too, so no module stays beside helpers that are not its own.
                if (name === MODULE && kindOf(join(aside, FOLDER)) !== undefined) {
                    if (there !== undefined && published(MODULE)) {
                        // Moved, not deleted: the rename takes the exact file into a folder of the app's, recorded
                        // first, and it is checked there. A file that is not the update's goes back.
                        const withdraw = ownFolder(root, WITHDRAW_PREFIX);

                        await saveEntry(t, { ...entry, pending: { ...pending, withdraw } });
                        await mkdir(withdraw);
                        await rename(join(root, MODULE), join(withdraw, MODULE));

                        if (!partIs(withdraw, MODULE, next!)) {
                            // Not the update's: back under its name, unless a module took the name meanwhile.
                            if (!(await putBack(join(withdraw, MODULE), join(root, MODULE)))) {
                                return;
                            }

                            await endWithdraw(withdraw, undefined);
                            continue;
                        }

                        // Then recorded: if the owner puts a module back later, even the same one, it stays.
                        await saveEntry(t, { ...entry, pending: { ...pending, withdraw, withdrawn: true } });
                        withdrawn = true;
                        await endWithdraw(withdraw, next);
                    }

                    continue;
                }

                if (there !== undefined && !published(name)) {
                    continue;
                }

                await rm(join(root, name), { recursive: true, force: true });
                await rename(join(aside, name), join(root, name));
            }

            // What could not go back stays, with the record, until its name is free again.
            if (readdirSync(aside).length > 0) {
                return;
            }
        }

        // A part the old copy did not have (no helper folder), put in by the update: it goes.
        if (old !== undefined) {
            for (const name of [FOLDER, MODULE]) {
                if (kindOf(join(root, name)) !== undefined && !partIs(root, name, old) && (aside === undefined || kindOf(join(aside, name)) === undefined) && published(name)) {
                    if (name === MODULE ? old.files.some((file) => file.name === MODULE) : old.files.some((file) => file.name.startsWith(`${FOLDER}/`))) {
                        continue;
                    }

                    await rm(join(root, name), { recursive: true, force: true });
                }
            }
        }

        // Empty here: what was aside went back.
        if (aside !== undefined) {
            await removeFolder(aside);
        }

        if (helpersLeft()) {
            return;
        }

        await saveEntry(t, old === undefined ? {} : { current: old });
    };

    const classify = (t: Target): Present => {
        const root = t.root;
        const taken = TAKEN.filter((name) => kindOf(join(root, name)) !== undefined);

        if (taken.length === 0) {
            return { kind: "none" };
        }

        if (taken.includes(GALLERY_SIDECAR)) {
            return { kind: "gallery" };
        }

        const entry = entryOf(t);
        const onlyOurNames = taken.every((name) => name === MODULE || name === FOLDER);

        if (onlyOurNames && entry.current !== undefined && copyIs(root, entry.current)) {
            return { kind: "desktop", install: entry.current };
        }

        return { kind: "other", name: taken[0]!, edited: entry.current !== undefined && onlyOurNames };
    };

    const ownerToken = (data: string): string => {
        try {
            const config = JSON.parse(readFileSync(join(data, "config.json"), "utf8")) as { ownerToken?: unknown };

            if (typeof config.ownerToken === "string" && config.ownerToken !== "") {
                return config.ownerToken;
            }
        } catch {
            // Below.
        }

        throw new Error(`Pi Pocket's owner sign-in was not found in ${data}.`);
    };

    /** Calls Pi Pocket's extension API as its owner, with a deadline, and keeps what it says about Voice Call. */
    const api = async (t: Target, path: string, body?: unknown): Promise<void> => {
        if (t.url === undefined) {
            throw new Error("Start Pi Pocket first.");
        }

        const signal = AbortSignal.timeout(API_MS);
        let answer: { error?: string; modules?: ModuleInfo[] } | undefined;
        let response: Response;

        try {
            response = await host.request(`${t.url}${path}`, {
                signal,
                method: body === undefined ? "GET" : "POST",
                headers: {
                    authorization: `Bearer ${ownerToken(t.data)}`,
                    "x-pocket": "1",
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            answer = (await response.json().catch(() => {
                signal.throwIfAborted();

                return undefined;
            })) as typeof answer;
        } catch (error) {
            throw signal.aborted ? new Error(`Pi Pocket did not answer in ${String(API_MS / 1000)} seconds.`) : error;
        }

        if (!response.ok) {
            throw new Error(answer?.error ?? `Pi Pocket answered HTTP ${String(response.status)}.`);
        }

        if (!Array.isArray(answer?.modules)) {
            throw new Error("Pi Pocket did not return its extension modules.");
        }

        module = answer.modules.find((each) => each.file === MODULE);
    };

    /** Off, and Pi Pocket says so. A module that cannot be confirmed off is never given real code. */
    const turnOff = async (t: Target): Promise<void> => {
        await api(t, `/api/extensions/${encodeURIComponent(MODULE)}`, { enabled: false });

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

    /** Downloads and checks every file into `stage`, before anything under Voice Call's names changes. */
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

    /**
     * Puts the checked files in, under names that are free: the helper folder is made new (`mkdir` fails on a taken
     * name, so nothing is replaced or nested), and the module goes last, once its own name is free or the placeholder.
     */
    const publish = async (
        t: Target,
        stage: string,
        next: Install,
        what: string,
        unpublish: () => Promise<void>,
        madeFolder: () => Promise<void>,
    ): Promise<void> => {
        // The staged files are checked again before any goes in: one changed since its download stops it here.
        if (!copyIs(stage, next)) {
            await unpublish();
            throw changedWhile(what);
        }

        if (kindOf(join(stage, FOLDER)) !== undefined) {
            try {
                await mkdir(join(t.root, FOLDER));
            } catch {
                // Not made by the app: recovery must not take it for the new copy's.
                await unpublish();
                throw changedWhile(what);
            }

            // The evidence that the folder is the app's own, before anything goes into it.
            await madeFolder();

            for (const name of readdirSync(join(stage, FOLDER))) {
                await rename(join(stage, FOLDER, name), join(t.root, FOLDER, name));
            }
        }

        // And again where they are now, the module last: a file changed in between is never loaded (Voice Call is
        // off, the module goes in only after its helpers check, and recovery takes out a module that does not check).
        if (!partIs(t.root, FOLDER, next) || !partIs(stage, MODULE, next)) {
            throw changedWhile(what);
        }

        if (!othersFree(t.root) || (kindOf(join(t.root, MODULE)) !== undefined && !placeholderThere(t.root))) {
            throw changedWhile(what);
        }

        await rename(join(stage, MODULE), join(t.root, MODULE));

        if (!copyIs(t.root, next)) {
            throw changedWhile(what);
        }
    };

    /** Moves the app's own copy into `aside`, and checks there that it is still exactly that copy; else puts it back. */
    const moveAside = async (t: Target, install: Install, aside: string, what: string): Promise<void> => {
        await mkdir(aside);

        // The module first: without it, the loader has nothing to load while the folder moves.
        for (const name of [MODULE, FOLDER]) {
            if (kindOf(join(t.root, name)) !== undefined) {
                await rename(join(t.root, name), join(aside, name));
            }
        }

        if (!partIs(aside, MODULE, install) || !partIs(aside, FOLDER, install)) {
            for (const name of [FOLDER, MODULE]) {
                if (kindOf(join(aside, name)) !== undefined && kindOf(join(t.root, name)) === undefined) {
                    await rename(join(aside, name), join(t.root, name));
                }
            }

            throw changedWhile(what);
        }
    };

    /** The app's own copy, unchanged, and no other Voice Call: checked again after each wait. */
    const stillOwn = (t: Target, install: Install, what: string): void => {
        const now = classify(t);

        if (now.kind !== "desktop" || now.install.commit !== install.commit) {
            throw changedWhile(what);
        }
    };

    const refreshNow = async (): Promise<void> => {
        const t = target();

        await recover(t).catch((error: unknown) => console.error("voice-call recover:", error));
        present = classify(t);

        const pending = entryOf(t).pending;

        unfinished =
            pending === undefined
                ? undefined
                : { key: t.key, path: recorded(t, pending.aside, ASIDE_PREFIX) && kindOf(pending.aside) === "folder" ? pending.aside : t.root };

        if (t.url === undefined) {
            module = undefined;
        } else {
            await api(t, "/api/extensions").catch(() => {
                module = undefined;
            });
        }

        host.changed();
    };

    /**
     * One action at a time, on the target it starts with; its steps and its error show in the card. When it fails,
     * recovery takes back what it began, at once.
     */
    const act = async (name: string, work: (t: Target, step: (text: string) => void) => Promise<void>): Promise<void> => {
        if (busy !== undefined) {
            throw new Error("Wait for the current step to end.");
        }

        message = undefined;
        busy = name;
        host.changed();

        try {
            await serial(async () => {
                const t = target();

                await recover(t);

                if (entryOf(t).pending !== undefined) {
                    throw new Error("An earlier install or removal of Voice Call did not end, and the app cannot prove the files it left are its own. Look in the extensions folder (Show folder).");
                }

                try {
                    await work(t, (text) => {
                        busy = text;
                        host.changed();
                    });
                } catch (error) {
                    await recover(t).catch((failure: unknown) => console.error("voice-call recover:", failure));
                    throw error;
                }
            });
        } catch (error) {
            message = (error as Error).message;

            throw error;
        } finally {
            busy = undefined;
            await serial(refreshNow);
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
        act("Checking…", async (t, step) => {
            checkPin(pin);

            const local = host.local();
            const before = classify(t);

            refuse(local, before);

            if (t.url === undefined) {
                throw new Error("Start Pi Pocket before downloading Voice Call.");
            }

            if (tooOld()) {
                throw new Error(`Voice Call needs Pi Pocket ${pin.minPocket} or later. Update Pi Pocket on this computer first.`);
            }

            if (before.kind === "desktop" && before.install.commit === pin.commit) {
                return;
            }

            const what = "downloaded Voice Call";
            const old = before.kind === "desktop" ? before.install : undefined;
            const next: Install = { commit: pin.commit, files: pin.files.map((file) => ({ name: file.name, sha256: file.sha256, size: file.size })) };
            const stage = ownFolder(t.root, STAGE_PREFIX);
            const aside = old === undefined ? undefined : ownFolder(t.root, ASIDE_PREFIX);

            await mkdir(t.root, { recursive: true });
            // Recorded before anything is made: recovery then knows each folder and each copy by name and hash.
            await saveEntry(t, {
                ...(old === undefined ? {} : { current: old }),
                pending: { action: old === undefined ? "install" : "update", stage, ...(aside === undefined ? {} : { aside }), next },
            });
            await mkdir(stage);
            await fetchAll(stage, step);
            step("Installing…");
            sameTarget(t, what);

            if (old === undefined) {
                if (classify(t).kind !== "none") {
                    throw changedWhile(what);
                }

                // A module that does nothing holds the name while Pi Pocket turns it off.
                await saveEntry(t, { pending: { action: "install", stage, next, placed: true } });
                await writeFile(join(t.root, MODULE), PLACEHOLDER, { flag: "wx" });
                await turnOff(t);
                sameTarget(t, what);

                if (!placeholderThere(t.root) || !othersFree(t.root) || kindOf(join(t.root, FOLDER)) !== undefined) {
                    throw changedWhile(what);
                }
            } else {
                stillOwn(t, old, what);
                await turnOff(t);
                sameTarget(t, what);
                stillOwn(t, old, what);
                await moveAside(t, old, aside!, what);
            }

            const pending = (published: boolean, folder = false): Entry => ({
                ...(old === undefined ? {} : { current: old }),
                pending: {
                    action: old === undefined ? "install" : "update",
                    stage,
                    ...(aside === undefined ? {} : { aside }),
                    next,
                    placed: true,
                    published,
                    ...(folder ? { folder } : {}),
                },
            });

            await saveEntry(t, pending(true));
            await publish(
                t,
                stage,
                next,
                what,
                () => saveEntry(t, pending(false)),
                () => saveEntry(t, pending(true, true)),
            );
            await removeFolder(stage);

            if (aside !== undefined && asideWithin(aside, old!)) {
                await removeFolder(aside);
            }

            await saveEntry(t, { current: next });
        });

    /** Removes the app's own copy, off first. The speech engines the owner set up stay in `<data>/voice-call/`. */
    /** What Remove would remove now: the data folder and the copy, for the owner to confirm. */
    const removal = (): { key: string; commit: string } | undefined => {
        const t = target();
        const now = classify(t);

        return now.kind === "desktop" ? { key: t.key, commit: now.install.commit } : undefined;
    };

    /** With `confirmed`, removes only that copy in that data folder: if Pi Pocket changed while the owner read the dialog, nothing. */
    const remove = (confirmed?: { key: string; commit: string }): Promise<void> =>
        act("Removing…", async (t) => {
            const local = host.local();
            const now = classify(t);

            refuse(local, now);

            if (now.kind !== "desktop") {
                return;
            }

            if (confirmed !== undefined && (confirmed.key !== t.key || confirmed.commit !== now.install.commit)) {
                throw new Error("Pi Pocket's data folder or its Voice Call changed while you confirmed. Nothing was removed.");
            }

            const what = "removed Voice Call";
            const aside = ownFolder(t.root, ASIDE_PREFIX);

            await saveEntry(t, { current: now.install, pending: { action: "remove", aside } });

            if (t.url !== undefined) {
                await turnOff(t);
                sameTarget(t, what);
            }

            stillOwn(t, now.install, what);
            await moveAside(t, now.install, aside, what);
            await removeFolder(aside);
            await saveEntry(t, {});
        });

    return {
        state(): VoiceCallState {
            const local = host.local();
            const there = present.kind !== "none";
            const root = join(host.dataFolder(), "extensions");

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
                // Only for the data folder it was found in: another folder gets its own look.
                ...(unfinished !== undefined && unfinished.key === realKey(host.dataFolder()) ? { unfinished: unfinished.path } : {}),
                folder: root,
                page: sourcePage(pin),
                command: remoteCommand(pin),
                pin: { repo: pin.repo, commit: pin.commit, version: pin.version, minPocket: pin.minPocket, files: pin.files.length, bytes: pin.files.reduce((sum, file) => sum + file.size, 0) },
            };
        },
        install,
        remove,
        removal,
        /** Look again at the folder and at Pi Pocket: when Settings opens, and when the server starts or stops. */
        refresh: (): Promise<void> => (busy === undefined ? serial(refreshNow) : Promise.resolve()),
    };
}
