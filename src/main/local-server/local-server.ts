/**
 * Pi Pocket on this computer: the app downloads a Node.js and installs Pi Pocket in it (a "runtime"), starts Pi
 * Pocket's launcher with it while the app runs, and builds a new runtime when either has a newer version. See
 * docs/local-server.md.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LocalState, LocalStatus, LocalUpdate, ProbeResult, Settings } from "../../shared/types";
import { downloadChecked } from "../core/download";
import { withPath } from "../core/env-path";
import type { LocalDown } from "../connection/server-choice";
import { activity, diagnose } from "../diagnostics/stall-watchdog";
import {
    cleanLine,
    compareVersions,
    pickNode,
    runtimePaths,
    satisfies,
    shasumFor,
    shasumsUrl,
    signInLine,
    type NodeDownload,
    type NodeRelease,
} from "./local-versions";

const REGISTRY = "https://registry.npmjs.org/pi-pocket/latest";
/**
 * Where Pi Pocket comes from. For now the fork's `live` branch, which has the app bridge; npm's official release later,
 * once it has the app bridge (set this to "npm": that path is kept as it is).
 */
const SOURCE: "fork" | "npm" = "fork";
const FORK = { repo: "vitalNohj/pi-pocket", branch: "live" };
/** The fork's branch as an npm install spec, for another computer's runner. */
export const FORK_PACKAGE = `https://codeload.github.com/${FORK.repo}/tar.gz/${FORK.branch}`;
const NODE_INDEX = "https://nodejs.org/dist/index.json";
/** Pi Pocket's exit code for a problem in how it was started (a port in use, a held data folder): retrying won't help. */
const CONFIG_ERROR = 78;
/** A new runtime that is not ready by then goes back to the one before. */
const NEW_RUNTIME_LIMIT_MS = 120_000;
const STOP_LIMIT_MS = 15_000;
/** The launcher's lines when it restarts its server by itself (src/launcher/main.ts in Pi Pocket). */
const LAUNCHER_RESTART = /Restarting the server|Server restarted|The server stopped/;
/** The launcher's line once its server answers again after such a restart. */
const LAUNCHER_RESTARTED = /Server restarted/;
const LOG_LINES = 200;
const LOG_FILE_LIMIT = 2 * 1024 * 1024;

export interface LocalHost {
    /** Where the runtimes, downloads, and log go. */
    home: string;
    platform: NodeJS.Platform;
    arch: string;
    settings: () => Settings;
    fetch: (url: string) => Promise<Response>;
    /** Checks an address the way the config screen does. */
    probe: (url: string) => Promise<ProbeResult>;
    /** Anything in the state changed: show it. */
    changed: () => void;
    /** Check for Git Bash in the background when installing or starting this computer's server. */
    checkGitBash?: () => Promise<void>;
    /** The server is ready: open the login link (a path with its token) at the address. */
    ready: (url: string, loginPath: string) => void;
    /** It stopped, failed, or was found running outside the app: the window cannot show it. Why, for the window. */
    down: (why: LocalDown) => void;
    /** The launcher restarted its server by itself (no new sign-in): a page that waited for it may need a reload. */
    restarted: () => void;
    /**
     * An update built a newer runtime, and older ones are about to be removed: what else runs from one (the runner)
     * moves to the newest. Ends once nothing of it runs from an older one.
     */
    runtimesReplaced: () => Promise<void>;
}

/** One runtime, as current.json keeps it. */
interface Runtime {
    id: string;
    node: string;
    /** The fork's commit it was installed from (fork builds only). */
    commit?: string;
}

/** What to install: a Pi Pocket version, the npm spec to install it by, and the fork's commit for a fork build. */
interface PocketBuild {
    version: string;
    spec: string;
    commit?: string;
}

interface Current {
    current?: Runtime;
    /** The runtime before an update, until the new one has started once. */
    previous?: Runtime;
    /** A runtime built by the app's update, waiting for the next start. */
    next?: Runtime;
}

export function setUpLocalServer(host: LocalHost) {
    const runtimes = join(host.home, "runtimes");
    const downloads = join(host.home, "downloads");
    const currentFile = join(host.home, "current.json");
    const logFile = join(host.home, "server.log");
    const pidFile = join(host.home, "launcher.pid");

    let status: LocalStatus = "stopped";
    let message: string | undefined;
    /** It stopped on its own: why, in a few words, until it runs or is stopped again. */
    let crash: string | undefined;
    let progress: LocalState["progress"];
    let url: string | undefined;
    let lines: string[] = [];
    let child: ChildProcess | undefined;
    /** The settings it was started with: a change shows "restart needed". */
    let startedWith: string | undefined;
    /** The data folder the running Pi Pocket uses, which a changed setting does not move until the restart. */
    let runningData: string | undefined;
    let update: LocalUpdate = { status: "idle" };
    let restartTimer: NodeJS.Timeout | undefined;
    /** Starts that ended on their own in a row, for the wait before the next. */
    let failures = 0;
    /** One install or update build at a time. */
    let building: Promise<unknown> | undefined;
    let environment: Promise<NodeJS.ProcessEnv> | undefined;
    let quitting = false;
    /**
     * It should run: the person started it, or it ran. It starts by itself (at the app's start, after an install, or
     * again after a crash) only in "This computer" mode or while wanted, so an install for the runner alone does not
     * start it, and one the person started keeps running while another server is in use.
     */
    let wanted = false;
    /** A restart (the person's, or for an update) stops it on the way: the window is not told it went down. */
    let restarting = false;

    const readCurrent = (): Current => {
        try {
            return JSON.parse(readFileSync(currentFile, "utf8")) as Current;
        } catch {
            return {};
        }
    };

    const writeCurrent = async (next: Current): Promise<void> => {
        await mkdir(host.home, { recursive: true });
        await writeFile(`${currentFile}.tmp`, `${JSON.stringify(next, null, 4)}\n`);
        await rename(`${currentFile}.tmp`, currentFile);
    };

    const paths = (runtime: Runtime) => runtimePaths(join(runtimes, runtime.id), host.platform);

    /** The Pi Pocket version in a runtime, as it is now: Pi Pocket may have updated itself in it. */
    const pocketVersion = (runtime: Runtime): string | undefined => {
        try {
            const manifest = JSON.parse(readFileSync(join(paths(runtime).pocket, "package.json"), "utf8")) as { version?: string };

            return manifest.version;
        } catch {
            return undefined;
        }
    };

    const usable = (runtime: Runtime | undefined): runtime is Runtime =>
        runtime !== undefined && existsSync(paths(runtime).node) && existsSync(paths(runtime).launcher);

    const changed = () => host.changed();

    const set = (next: LocalStatus, text?: string) => {
        status = next;
        message = text;

        if (next !== "failed") {
            crash = undefined;
        }

        if (next !== "installing") {
            progress = undefined;
        }

        changed();
    };

    const log = (line: string) => {
        const clean = cleanLine(line);

        lines.push(clean);

        if (lines.length > LOG_LINES) {
            lines = lines.slice(-LOG_LINES);
        }

        void appendFile(logFile, `${clean}\n`).catch(() => {});
    };

    const trimLog = async () => {
        const size = await stat(logFile).then((info) => info.size).catch(() => 0);

        if (size > LOG_FILE_LIMIT) {
            const text = await readFile(logFile, "utf8").catch(() => "");

            await writeFile(logFile, text.slice(-LOG_FILE_LIMIT / 2)).catch(() => {});
        }
    };

    const settingsKey = () => JSON.stringify(host.settings().local);

    // ——— Downloading and installing ———

    const fetchJson = async <T>(address: string): Promise<T> => {
        const response = await host.fetch(address);

        if (!response.ok) {
            throw new Error(`${address} answered HTTP ${String(response.status)}.`);
        }

        return (await response.json()) as T;
    };

    /** The newest Pi Pocket, and the newest Node.js LTS it runs on, for this computer. */
    /** The fork branch's newest commit, and its package.json. */
    const forkLatest = async (): Promise<{ manifest: { version: string; engines?: { node?: string } }; build: PocketBuild }> => {
        const head = await fetchJson<{ sha: string }>(`https://api.github.com/repos/${FORK.repo}/commits/${FORK.branch}`);
        const manifest = await fetchJson<{ version: string; engines?: { node?: string } }>(
            `https://raw.githubusercontent.com/${FORK.repo}/${head.sha}/package.json`,
        );

        return {
            manifest,
            build: { version: manifest.version, spec: `https://codeload.github.com/${FORK.repo}/tar.gz/${head.sha}`, commit: head.sha },
        };
    };

    const latest = async (): Promise<{ pocket: string; build: PocketBuild; node: NodeDownload }> => {
        const fork = SOURCE === "fork" ? await forkLatest() : undefined;
        const manifest = fork?.manifest ?? (await fetchJson<{ version: string; engines?: { node?: string } }>(REGISTRY));
        const releases = await fetchJson<NodeRelease[]>(NODE_INDEX);
        const engines = manifest.engines?.node ?? ">=22.19";
        const node = pickNode(releases, engines, host.platform, host.arch);

        if (node === undefined) {
            throw new Error(`No Node.js release for ${host.platform} ${host.arch} meets Pi Pocket's need (${engines}).`);
        }

        return { pocket: manifest.version, build: fork?.build ?? { version: manifest.version, spec: `pi-pocket@${manifest.version}` }, node };
    };

    /** Runs a command to its end; its last lines of output are the error when it fails. */
    const run = (file: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }): Promise<void> =>
        new Promise((done, fail) => {
            const proc = spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
            let tail = "";
            const keep = (chunk: Buffer) => {
                tail = `${tail}${chunk.toString("utf8")}`.slice(-4000);
            };

            proc.stdout.on("data", keep);
            proc.stderr.on("data", keep);
            proc.on("error", fail);
            proc.on("close", (code) => {
                if (code === 0) {
                    done();
                } else {
                    const last = tail.trim().split("\n").slice(-6).map(cleanLine).join("\n");

                    fail(new Error(`${file.split(/[\\/]/).pop() ?? file} stopped with code ${String(code)}${last ? `:\n${last}` : "."}`));
                }
            });
        });

    const extract = async (archive: string, into: string): Promise<void> => {
        await mkdir(into, { recursive: true });
        // Windows 10 and later have bsdtar, which reads zip files too.
        const tar = host.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

        await run(tar, ["-xf", archive, "-C", into], {});
    };

    /** Builds a runtime with these versions, in a folder of its own that takes its name only once whole. */
    const build = async (versions: { pocket: string; build: PocketBuild; node: NodeDownload }, step: (text: string, percent?: number) => void): Promise<Runtime> => {
        await mkdir(downloads, { recursive: true });
        await mkdir(runtimes, { recursive: true });

        const archive = join(downloads, versions.node.file);

        if (!existsSync(archive)) {
            step(`Downloading Node.js ${versions.node.version}…`, 0);
            const sums = await host.fetch(shasumsUrl(versions.node.version)).then((response) => {
                if (!response.ok) {
                    throw new Error(`nodejs.org answered HTTP ${String(response.status)} for the checksums.`);
                }

                return response.text();
            });
            const sha256 = shasumFor(sums, versions.node.file);

            if (sha256 === undefined) {
                throw new Error(`nodejs.org lists no checksum for ${versions.node.file}.`);
            }

            await downloadChecked({
                url: versions.node.url,
                name: versions.node.file,
                folder: downloads,
                sha256,
                fetch: host.fetch,
                onProgress: (percent) => step(`Downloading Node.js ${versions.node.version}…`, percent),
            });
        }

        const id = `pi-pocket-${versions.pocket}-node-${versions.node.version}-${Date.now().toString(36)}`;
        const partial = join(runtimes, `${id}.partial`);

        await rm(partial, { recursive: true, force: true });

        try {
            step("Unpacking Node.js…");
            await extract(archive, partial);

            const unpacked = join(partial, versions.node.folder);
            const runtime: Runtime = { id, node: versions.node.version, ...(versions.build.commit === undefined ? {} : { commit: versions.build.commit }) };
            const where = runtimePaths(unpacked, host.platform);

            step(`Installing Pi Pocket ${versions.pocket}…`);
            await run(
                where.node,
                [
                    where.npm,
                    "install",
                    "--global",
                    `--prefix=${unpacked}`,
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--loglevel=error",
                    // A download that stalls fails and is tried again, rather than hanging the install.
                    "--fetch-timeout=60000",
                    "--fetch-retries=3",
                    versions.build.spec,
                ],
                {
                    cwd: unpacked,
                    env: {
                        ...withPath(await loginEnvironment(), where.bin, "first", host.platform),
                        npm_config_update_notifier: "false",
                    },
                },
            );

            if (!existsSync(where.launcher)) {
                throw new Error("npm finished, but Pi Pocket's launcher is not where it should be.");
            }

            await pinNpm(unpacked, join(runtimes, id));

            await renameRetrying(unpacked, join(runtimes, id));

            return runtime;
        } finally {
            await rm(partial, { recursive: true, force: true });
        }
    };

    /**
     * Pi Pocket's own updater runs the npm beside its Node and asks it for the global folder: it must be this runtime's
     * own. On macOS and Linux `bin/npm` is a script that runs whichever `node` comes first on PATH (the person's), whose
     * global folder is elsewhere. So `bin/npm` and `bin/npx` run this runtime's Node, and npm's own config pins its
     * prefix to the runtime's final folder. Windows's npm.cmd already prefers the node.exe beside it.
     */
    const pinNpm = async (folder: string, final: string): Promise<void> => {
        const windows = host.platform === "win32";
        const npmFolder = windows ? join(folder, "node_modules", "npm") : join(folder, "lib", "node_modules", "npm");

        await writeFile(join(npmFolder, "npmrc"), `prefix=${final}\n`);

        if (windows) {
            return;
        }

        for (const tool of ["npm", "npx"]) {
            const file = join(folder, "bin", tool);

            await rm(file, { force: true });
            await writeFile(
                file,
                `#!/bin/sh\n# This runtime's ${tool}, always with this runtime's Node (the app wrote this).\nhere=$(dirname "$0")\nexec "$here/node" "$here/../lib/node_modules/npm/bin/${tool}-cli.js" "$@"\n`,
                { mode: 0o755 },
            );
        }
    };

    /** Removes the runtimes and downloads nothing points at any more. */
    const prune = async (): Promise<void> => {
        const keep = readCurrent();
        const ids = new Set([keep.current?.id, keep.previous?.id, keep.next?.id].filter((id) => id !== undefined));
        const nodes = new Set([keep.current?.node, keep.previous?.node, keep.next?.node].filter((node) => node !== undefined));

        for (const name of existsSync(runtimes) ? readdirSync(runtimes) : []) {
            if (!ids.has(name)) {
                await rm(join(runtimes, name), { recursive: true, force: true }).catch(() => {});
            }
        }

        for (const name of existsSync(downloads) ? readdirSync(downloads) : []) {
            if (![...nodes].some((node) => name.startsWith(`node-v${node}-`)) || name.endsWith(".part")) {
                await rm(join(downloads, name), { force: true }).catch(() => {});
            }
        }
    };

    const install = async (): Promise<void> => {
        if (building !== undefined) {
            await building;

            return;
        }

        building = (async () => {
            set("installing", "Looking for the newest Pi Pocket…");
            progress = { step: "Looking for the newest Pi Pocket…" };
            changed();

            if (wanted || host.settings().server.mode === "local") {
                void host.checkGitBash?.();
            }

            let installed = false;

            try {
                const versions = await latest();
                const runtime = await build(versions, (text, percent) => {
                    progress = percent === undefined ? { step: text } : { step: text, percent };
                    message = text;
                    changed();
                });
                const before = readCurrent();

                await writeCurrent({ current: runtime, ...(before.current === undefined ? {} : { previous: before.current }) });
                set("stopped");
                installed = true;
            } catch (error) {
                set("failed", `The install failed: ${(error as Error).message}`);
                host.down({ kind: "unavailable" });
            }

            return installed;
        })()
            .finally(() => {
                building = undefined;
            })
            // Started once the install is done: a start waits while one is under way.
            .then((installed) => (installed ? start() : undefined));

        await building;
    };

    // ——— The app's own update check ———

    // When: at the app's start, each time the person opens Settings, before a runner link, and on Check now. On every
    // computer with a runtime, in either mode and linked or not: the runner runs from it too (src/main/runner/runner.ts),
    // and a runner older than its server cannot link. No timer: an app that stays open for days checks when Settings
    // opens. All but Check now do nothing when the settings turn the checks off (`keepUpdated`).
    //
    // One check at a time: two at once could both build a runtime, and each one's prune would remove the other's. A check
    // asked for while one runs (Settings opened again, Check now, a link) joins it.
    let checking: Promise<void> | undefined;

    const checkUpdates = (force: boolean): Promise<void> => {
        checking ??= checkOnce(force).finally(() => {
            checking = undefined;
        });

        return checking;
    };

    const checkOnce = async (force: boolean): Promise<void> => {
        const settings = host.settings();

        if (quitting || (!force && !settings.local.keepUpdated) || building !== undefined || update.status === "building") {
            return;
        }

        const current = readCurrent();

        if (!usable(current.current)) {
            return;
        }

        update = { status: "checking" };
        changed();

        try {
            const versions = await latest();
            const installed = current.next ?? current.current;
            const pocket = (current.next === undefined ? pocketVersion(current.current) : pocketVersion(current.next)) ?? "0.0.0";
            // A fork build is new when its commit is; an npm release when its version is higher.
            const newerPocket =
                versions.build.commit !== undefined ? versions.build.commit !== installed.commit : compareVersions(versions.pocket, pocket) > 0;
            const newerNode = compareVersions(versions.node.version, installed.node) > 0;

            if (!newerPocket && !newerNode) {
                update = current.next === undefined
                    ? { status: "current", checkedAt: Date.now() }
                    : { status: "ready", pocket, node: installed.node, ...(installed.commit === undefined ? {} : { commit: installed.commit }), checkedAt: Date.now() };
                changed();

                return;
            }

            const found = { pocket: versions.pocket, node: versions.node.version, ...(versions.build.commit === undefined ? {} : { commit: versions.build.commit }) };

            update = { status: "building", ...found };
            changed();

            const runtime = await build(versions, (text, percent) => {
                update = { ...update, message: text, ...(percent === undefined ? {} : { percent }) };
                changed();
            });

            await writeCurrent({ ...readCurrent(), next: runtime });
            // The runner may run from a runtime that now goes away (one built before, that this one replaces).
            await host.runtimesReplaced();
            await prune();
            update = { status: "ready", ...found, checkedAt: Date.now() };

            // No server runs here: the new versions can take over now.
            if (child === undefined) {
                await adoptNext();
            }

            changed();
        } catch (error) {
            update = { status: "error", message: (error as Error).message, checkedAt: Date.now() };
            changed();
        }
    };

    /** The runtime an update built becomes the current one; the one before stays until the new one has started. */
    const adoptNext = async (): Promise<boolean> => {
        const current = readCurrent();

        if (!usable(current.next)) {
            return false;
        }

        await writeCurrent({ current: current.next, ...(current.current === undefined ? {} : { previous: current.current }) });
        update = { status: "current", checkedAt: Date.now() };

        return true;
    };

    // ——— Running ———

    /**
     * The person's own environment, as a terminal has it: an app started from the Dock or a menu gets a bare PATH,
     * and the agent should find the same tools as in a terminal.
     */
    const loginEnvironment = (): Promise<NodeJS.ProcessEnv> => {
        environment ??= (async () => {
            const base: NodeJS.ProcessEnv = { ...process.env };

            for (const key of Object.keys(base)) {
                if (key.startsWith("ELECTRON_") || key === "CHROME_DESKTOP" || key === "GOOGLE_API_KEY") {
                    delete base[key];
                }
            }

            if (host.platform === "win32") {
                return base;
            }

            const shell = process.env.SHELL ?? (host.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
            const marker = "__PI_POCKET_ENV__";

            return new Promise<NodeJS.ProcessEnv>((done) => {
                const proc = spawn(shell, ["-ilc", `printf '${marker}'; env -0`], {
                    stdio: ["ignore", "pipe", "ignore"],
                    env: base,
                    detached: false,
                });
                let output = "";
                const timer = setTimeout(() => proc.kill("SIGKILL"), 8000);

                proc.stdout.on("data", (chunk: Buffer) => {
                    output += chunk.toString("utf8");
                });
                proc.on("error", () => done(base));
                proc.on("close", () => {
                    clearTimeout(timer);
                    const start = output.indexOf(marker);

                    if (start === -1) {
                        done(base);

                        return;
                    }

                    const found: NodeJS.ProcessEnv = {};

                    for (const entry of output.slice(start + marker.length).split("\0")) {
                        const equals = entry.indexOf("=");

                        if (equals > 0) {
                            found[entry.slice(0, equals)] = entry.slice(equals + 1);
                        }
                    }

                    // Keep what only the app's process has (the display, the session bus), then the shell's own.
                    done(found.PATH === undefined ? base : { ...base, ...found });
                });
            });
        })();

        return environment;
    };

    const defaults = () => ({ folder: homedir(), data: join(homedir(), ".pi-pocket") });

    /** The address the window opens: this computer, except where Pi Pocket listens on the Tailscale address only. */
    const localUrl = (printed: string): string => {
        const settings = host.settings().local;

        return settings.access === "tailscale" ? new URL(printed).origin : `http://127.0.0.1:${String(settings.port)}`;
    };

    /** A launcher the app started and lost (the app crashed): stop it, so its port and data folder are free. */
    const stopLeftover = async (): Promise<void> => {
        const pid = Number(await readFile(pidFile, "utf8").catch(() => ""));

        if (!Number.isInteger(pid) || pid <= 0) {
            return;
        }

        const windows = host.platform === "win32";
        const command = await new Promise<string>((done) => {
            const proc = windows
                ? spawn(
                      "powershell.exe",
                      ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${String(pid)}').CommandLine`],
                      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
                  )
                : spawn("ps", ["-p", String(pid), "-o", "command="], { stdio: ["ignore", "pipe", "ignore"] });
            let output = "";

            proc.stdout.on("data", (chunk: Buffer) => {
                output += chunk.toString("utf8");
            });
            proc.on("error", () => done(""));
            proc.on("close", () => done(output));
        });

        if (command.includes(runtimes) && command.includes("pi-pocket.js")) {
            if (windows) {
                // No SIGTERM there: end the launcher and what it started (the server, a tunnel). Sessions resume at start.
                spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
            } else {
                process.kill(pid, "SIGTERM");
            }

            for (let waited = 0; waited < STOP_LIMIT_MS; waited += 250) {
                await new Promise((resolve) => setTimeout(resolve, 250));

                try {
                    process.kill(pid, 0);
                } catch {
                    break;
                }
            }
        }

        await rm(pidFile, { force: true });
    };

    const start = async (): Promise<void> => {
        clearTimeout(restartTimer);

        if (child !== undefined || building !== undefined || quitting) {
            return;
        }

        const settings = host.settings();

        if (settings.server.mode !== "local" && !wanted) {
            return;
        }

        if (readCurrent().next !== undefined) {
            activity("local server: update switch");
            diagnose("local server: switching to the new version");
            await adoptNext();
        }

        const current = readCurrent();

        if (!usable(current.current)) {
            if (usable(current.previous)) {
                await writeCurrent({ current: current.previous });
            } else {
                set("absent");
                host.down({ kind: "unavailable" });

                return;
            }
        }

        const runtime = readCurrent().current!;
        const where = paths(runtime);
        const local = settings.local;

        set("starting", "Starting Pi Pocket…");
        activity("local server: stop leftover");
        await stopLeftover();
        activity("local server: start");

        // A Pi Pocket the app did not start already answers there: open that one rather than fight it for the port.
        const found = await host.probe(`http://127.0.0.1:${String(local.port)}`);

        if (found.kind === "detected") {
            url = found.url;
            set("external", `Pi Pocket already runs at ${found.url}, started outside this app.`);
            host.down({ kind: "unavailable" });

            return;
        }

        void host.checkGitBash?.();
        const env = await loginEnvironment();
        const args = [
            where.launcher,
            "--access",
            local.access,
            "--yes",
            "--port",
            String(local.port),
            "--cwd",
            expand(local.folder) || defaults().folder,
            ...(local.data === "" ? [] : ["--data", expand(local.data)]),
        ];

        await trimLog();
        log(`— ${new Date().toISOString()} Pi Pocket ${pocketVersion(runtime) ?? "?"}, Node.js ${runtime.node}`);

        const proc = spawn(where.node, args, {
            cwd: expand(local.folder) || defaults().folder,
            env: {
                // Its own Node and npm last: the person's come first, and Pi Pocket's updater finds one either way.
                ...withPath(env, where.bin, "last", host.platform),
                NO_COLOR: "1",
                PI_POCKET_DESKTOP_APP: "1",
                // What Computers tells another computer to install for its runner: this same Pi Pocket.
                ...(SOURCE === "fork" ? { PI_POCKET_RUNNER_PACKAGE: FORK_PACKAGE } : {}),
            },
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        const isNew = current.previous !== undefined;
        let ready = false;
        const watchdog = isNew
            ? setTimeout(() => {
                  if (!ready && child === proc) {
                      log("The new version did not get ready in 2 minutes: going back to the one before.");
                      diagnose("local server: the new version did not get ready in 2 minutes; going back");
                      proc.kill("SIGKILL");
                  }
              }, NEW_RUNTIME_LIMIT_MS)
            : undefined;

        child = proc;
        wanted = true;
        startedWith = settingsKey();
        runningData = dataFolderOf(local, defaults().data);

        if (proc.pid !== undefined) {
            void writeFile(pidFile, String(proc.pid)).catch(() => {});
        }

        const onLine = (line: string) => {
            log(line);

            // The launcher restarts its server by itself (an update, a crash): the app gets no new sign-in line then.
            if (LAUNCHER_RESTART.test(line)) {
                diagnose(`local server: ${line.trim()}`);

                if (LAUNCHER_RESTARTED.test(line) && child === proc && ready) {
                    host.restarted();
                }
            }

            const signIn = signInLine(line);

            if (signIn !== undefined && child === proc) {
                ready = true;
                clearTimeout(watchdog);
                failures = 0;
                url = localUrl(signIn.url);
                diagnose(`local server: ready at ${url}${isNew ? " (new version)" : ""}`);
                set("running");
                host.ready(url, signIn.loginPath);

                // The new runtime started: the one before is no longer needed.
                if (isNew) {
                    void writeCurrent({ current: runtime }).then(prune);
                }
            }
        };

        readLines(proc.stdout, onLine);
        readLines(proc.stderr, onLine);
        proc.on("error", (error) => {
            log(`Could not start: ${error.message}`);
        });
        proc.on("close", (code, signal) => {
            clearTimeout(watchdog);

            if (child !== proc) {
                return;
            }

            child = undefined;
            url = undefined;
            runningData = undefined;
            void rm(pidFile, { force: true });
            diagnose(`local server: stopped (${signal ?? `code ${String(code)}`})${quitting || status === "stopping" ? ", as asked" : ""}`);

            if (quitting || status === "stopping") {
                set("stopped");

                // Stopped by the person: the window cannot show it any more. Not when the app quits.
                if (!quitting && !restarting) {
                    host.down({ kind: "stopped" });
                }

                return;
            }

            // A new runtime that never got ready: back to the one before.
            if (!ready && isNew) {
                const before = readCurrent();

                if (usable(before.previous)) {
                    host.down({ kind: "update-failed" });
                    void writeCurrent({ current: before.previous }).then(async () => {
                        update = { status: "error", message: "The new version did not start, so the one before runs again.", checkedAt: Date.now() };
                        set("stopped");
                        await start();
                    });

                    return;
                }
            }

            const last = cause(lines);
            const how = signal ?? `code ${String(code)}`;
            const failed = (text: string): void => {
                crash = last || (code === CONFIG_ERROR ? "it could not start with these settings." : `it exited (${how}).`);
                set("failed", text);
                host.down({ kind: "crashed", message: crash });
            };

            if (code === CONFIG_ERROR) {
                failed(last || "Pi Pocket could not start with these settings.");

                return;
            }

            failures += 1;

            if (failures > 5) {
                failed(`Pi Pocket stopped ${String(failures)} times in a row (${how}). ${last}`);

                return;
            }

            const wait = Math.min(60, 2 ** failures);

            failed(`Pi Pocket stopped (${how}). Starting it again in ${String(wait)} s. ${last}`);
            restartTimer = setTimeout(() => void start(), wait * 1000);
        });
    };

    const stop = async (): Promise<void> => {
        clearTimeout(restartTimer);
        wanted = false;
        const proc = child;

        if (proc === undefined || proc.exitCode !== null) {
            if (status !== "absent" && status !== "installing") {
                set("stopped");
            }

            return;
        }

        set("stopping", "Stopping Pi Pocket…");
        activity("local server: stop");
        diagnose("local server: stopping");

        // The launcher stops the server (sessions resume at the next start) and its tunnel. Windows has no SIGTERM:
        // the server notices its launcher is gone and stops by itself.
        proc.kill("SIGTERM");

        const timer = setTimeout(() => proc.kill("SIGKILL"), STOP_LIMIT_MS);

        await new Promise<void>((resolve) => {
            if (proc.exitCode !== null || proc.signalCode !== null) {
                resolve();
            } else {
                proc.once("close", () => resolve());
            }
        });
        clearTimeout(timer);
    };

    const restart = async (): Promise<void> => {
        restarting = true;

        try {
            await stop();
        } finally {
            restarting = false;
        }

        // It ran, so it runs again, also while another server is in use.
        wanted = true;
        await start();
    };

    // Not installed: say so from the start, also while another server is in use (boot runs only for This computer).
    if (!usable(readCurrent().current)) {
        status = "absent";
    }

    return {
        state(): LocalState {
            const current = readCurrent();
            const runtime = current.current;
            const pocket = runtime === undefined ? undefined : pocketVersion(runtime);

            return {
                status,
                ...(message === undefined ? {} : { message }),
                ...(crash === undefined ? {} : { crash }),
                ...(progress === undefined ? {} : { progress }),
                ...(runtime !== undefined && pocket !== undefined
                    ? { installed: { pocket, node: runtime.node, ...(runtime.commit === undefined ? {} : { commit: runtime.commit }) } }
                    : {}),
                ...(url === undefined ? {} : { url }),
                log: lines.slice(-40),
                restartNeeded: child !== undefined && startedWith !== undefined && startedWith !== settingsKey(),
                update,
                defaults: defaults(),
                home: host.home,
            };
        },
        installed: () => usable(readCurrent().current),
        /**
         * The runtime to run `pi-pocket runner` from (src/main/runner/runner.ts): the newest on this computer that has the
         * runner. That is the one an update built, also while the server here still runs the one before and waits for
         * its restart: the runner's server may be another computer's, and a runner older than its server cannot link.
         * Undefined when none has the runner.
         */
        runnerRuntime: (): { node: string; launcher: string; bin: string } | undefined => {
            const current = readCurrent();

            for (const runtime of [current.next, current.current]) {
                if (usable(runtime) && existsSync(join(paths(runtime).pocket, "src", "runner", "main.ts"))) {
                    const where = paths(runtime);

                    return { node: where.node, launcher: where.launcher, bin: where.bin };
                }
            }

            return undefined;
        },
        /** The person's own environment, as a terminal has it, for what the app starts. */
        environment: loginEnvironment,
        /**
         * Look for newer versions, unless the settings turn the checks off: at the app's start while another server is
         * in use, and before a runner link. Ends once the check has ended, with the new runtime built when there is one.
         */
        lookForUpdates: () => checkUpdates(false),
        /** Pi Pocket's data folder: the running one's while it runs, else the one the settings name for its next start. */
        dataFolder: (): string => runningData ?? dataFolderOf(host.settings().local, defaults().data),
        url: () => url,
        /** At the app's start, in local mode: start it when installed, and look for updates. */
        boot: async (): Promise<void> => {
            await prune().catch(() => {});

            if (!usable(readCurrent().current)) {
                set("absent");
                host.down({ kind: "unavailable" });
            } else {
                await start();
            }

            void checkUpdates(false);
        },
        /** Installs it; `run` (the person asked here): then starts it, in either mode. */
        install: async (run = false): Promise<void> => {
            wanted ||= run;
            await install();
        },
        /** The person starts it: in either mode. */
        start: async (): Promise<void> => {
            wanted = true;
            await start();
        },
        stop,
        restart,
        /** Check now: also when the settings turn the checks off. */
        checkUpdates: () => checkUpdates(true),
        /**
         * Removes what the app installed (the runtimes with Node.js and Pi Pocket, the downloads, the log): stops it
         * first. Pi Pocket's data folder (sessions, settings, sign-in) stays.
         */
        uninstall: async (): Promise<void> => {
            if (building !== undefined) {
                throw new Error("An install is under way. Wait for it to end.");
            }

            await stop();
            child = undefined;
            await rm(runtimes, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
            await rm(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
            await rm(currentFile, { force: true });
            await rm(pidFile, { force: true });
            await rm(logFile, { force: true });
            lines = [];
            url = undefined;
            update = { status: "idle" };
            set("absent");
            host.down({ kind: "unavailable" });
        },
        /** The person opened Settings: look for newer versions, so what it shows, and the runner, are current. */
        settingsOpened: (): void => {
            void checkUpdates(false);
        },
        /** The tray's line for a new version waiting for a restart. */
        trayItem: (): { label: string; click: () => void } | undefined =>
            update.status === "ready" && child !== undefined
                ? { label: `Restart Pi Pocket to update to ${update.pocket ?? "the new version"}`, click: () => void restart() }
                : undefined,
        logFile,
        /** At the app's quit: stop it, and wait. */
        quit: async (): Promise<void> => {
            quitting = true;
            await stop();
        },
    };
}

/**
 * Renames a folder, trying again for a few seconds: on Windows an antivirus scan of the files just written holds them
 * open, and the rename fails with EPERM, EACCES, or EBUSY until it is done.
 */
async function renameRetrying(from: string, to: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try {
            await rename(from, to);

            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;

            if (attempt >= 20 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) {
                throw error;
            }

            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }
}

/** Lines the launcher prints around a failure that say nothing about its cause. */
const NOISE = /^(Pi Pocket could not start|Stopping Pi Pocket|Starting Pi Pocket|— \d{4}-|The server stopped .* trying again|Press q)/;

/** Why the last start failed, from what the launcher printed in it, in the app's words. */
export function cause(lines: string[]): string {
    const since = lines.findLastIndex((line) => line.startsWith("— "));
    const own = lines
        .slice(since + 1)
        .map((line) => line.trim())
        .filter((line) => line !== "" && !NOISE.test(line));
    const text = own.slice(-2).join(" ");

    return text
        .replace("Pick another with --port.", "Pick another port below.")
        .replace("Fix the problem above, or pick another access mode with --access.", "Fix it, or pick another choice in Who can connect.");
}

/** The data folder these settings start Pi Pocket with: the one set, or Pi Pocket's own default. */
export function dataFolderOf(local: { data: string }, fallback: string): string {
    return expand(local.data) || fallback;
}

/** `~` at the start of a path is the home folder. */
export function expand(path: string): string {
    return path === "~" ? homedir() : path.startsWith("~/") || path.startsWith("~\\") ? join(homedir(), path.slice(2)) : path;
}

function readLines(stream: NodeJS.ReadableStream, listener: (line: string) => void): void {
    let buffer = "";

    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
        buffer += chunk;
        let newline = buffer.indexOf("\n");

        while (newline !== -1) {
            listener(buffer.slice(0, newline).replace(/\r$/, ""));
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
        }
    });
    stream.on("end", () => {
        if (buffer !== "") {
            listener(buffer);
        }
    });
}

export { satisfies };
