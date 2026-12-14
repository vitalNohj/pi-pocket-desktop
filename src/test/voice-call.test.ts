import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { defaultSettings } from "../main/core/settings";
import {
    FOLDER,
    MODULE,
    VOICE_CALL_PIN,
    checkPin,
    fileUrl,
    remoteCommand,
    setUpVoiceCall,
    sourcePage,
    type VoiceCallHost,
    type VoiceCallPin,
} from "../main/voice-call/voice-call";

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** A package of `files`, pinned at `commit`. */
function makePin(files: Record<string, string>, commit = "a".repeat(40)): { pin: VoiceCallPin; content: Map<string, string> } {
    const content = new Map(Object.entries(files));

    return {
        pin: {
            repo: "owner/voice",
            commit,
            path: "",
            version: "0.1.0",
            minPocket: "0.34.0",
            files: [...content].map(([name, data]) => ({ name, sha256: sha(data), size: Buffer.byteLength(data) })),
        },
        content,
    };
}

const V1 = makePin({ [MODULE]: "export default function () {}\n", [`${FOLDER}/index.js`]: "one\n", [`${FOLDER}/sub/a.js`]: "a\n" });
const V2 = makePin({ [MODULE]: "export default function () { /* 2 */ }\n", [`${FOLDER}/index.js`]: "two\n" }, "b".repeat(40));

interface World {
    data: string;
    extensions: string;
    home: string;
    host: VoiceCallHost;
    /** Each call to Pi Pocket's API, and, for a POST, what was at voice-call.ts when it came. */
    calls: { path: string; body?: unknown; moduleThen?: string }[];
    fetched: string[];
    enabled: Map<string, boolean>;
    settings: ReturnType<typeof defaultSettings>;
    local: { installed: boolean; version: string | undefined; url: string | undefined };
    /** Served by the fake GitHub, by raw URL. */
    served: Map<string, string>;
    changed: () => number;
}

function world(pin: VoiceCallPin, content: Map<string, string>): World {
    const root = mkdtempSync(join(tmpdir(), "vc-"));
    const data = join(root, "data");
    const extensions = join(data, "extensions");
    const served = new Map([...content].map(([name, text]) => [fileUrl(pin, name), text]));
    const enabled = new Map<string, boolean>();
    const calls: World["calls"] = [];
    const fetched: string[] = [];
    const settings = defaultSettings();
    let changes = 0;

    mkdirSync(extensions, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({ ownerToken: "owner-token" }));
    settings.server.mode = "local";

    const local = { installed: true, version: "0.35.0" as string | undefined, url: "http://127.0.0.1:9" as string | undefined };
    const listed = () => {
        // Like Pi Pocket: a module is listed while its file is in the folder; a new one is on until set off.
        const files = existsSync(join(extensions, MODULE)) ? [MODULE] : [];

        return { modules: files.map((file) => ({ file, enabled: enabled.get(file) ?? true })) };
    };

    const host: VoiceCallHost = {
        home: join(root, "app"),
        settings: () => settings,
        dataFolder: () => data,
        local: () => local,
        fetch: async (url, init) => {
            fetched.push(url);
            assert.equal(init.redirect, "error");
            assert.equal(init.credentials, "omit");

            const text = served.get(url);

            return text === undefined ? new Response("missing", { status: 404 }) : new Response(text);
        },
        request: async (url, init) => {
            const path = url.replace(local.url ?? "", "");

            assert.equal((init.headers as Record<string, string>).authorization, "Bearer owner-token");

            if (init.method === "POST") {
                const body = JSON.parse(String(init.body)) as { enabled: boolean };
                const file = decodeURIComponent(path.replace("/api/extensions/", ""));
                const moduleThen = existsSync(join(extensions, MODULE)) ? readFileSync(join(extensions, MODULE), "utf8") : undefined;

                calls.push({ path, body, ...(moduleThen === undefined ? {} : { moduleThen }) });
                enabled.set(file, body.enabled);
            } else {
                calls.push({ path });
            }

            return Response.json(listed());
        },
        changed: () => {
            changes++;
        },
        pin,
    };

    return { data, extensions, home: host.home, host, calls, fetched, enabled, settings, local, served, changed: () => changes };
}

/** Every file under the drop-in folder, as relative paths, with its text. */
function tree(folder: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (dir: string, prefix: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;

            if (entry.isSymbolicLink()) {
                out[path] = "(link)";
            } else if (entry.isDirectory()) {
                walk(join(dir, entry.name), path);
            } else {
                out[path] = readFileSync(join(dir, entry.name), "utf8");
            }
        }
    };

    walk(folder, "");

    return out;
}

const expected = (content: Map<string, string>) => Object.fromEntries([...content].sort(([a], [b]) => a.localeCompare(b)));

test("the shipped pin is the gallery's package: its repository, commit, and nine SHA-256 hashes", () => {
    checkPin(VOICE_CALL_PIN);
    assert.equal(VOICE_CALL_PIN.repo, "vitalNohj/pi-pocket-voice-call");
    assert.equal(VOICE_CALL_PIN.commit, "daf73d4d2290a9c86c164eaf84ea725aca83695f");
    assert.equal(VOICE_CALL_PIN.path, "");
    assert.equal(VOICE_CALL_PIN.minPocket, "0.34.0");
    assert.equal(VOICE_CALL_PIN.files.length, 9);
    assert.equal(VOICE_CALL_PIN.files.reduce((sum, file) => sum + file.size, 0), 102_775);
    assert.equal(VOICE_CALL_PIN.files.find((file) => file.name === MODULE)?.sha256, "1da49246feaadbacc0e0f433b57c5dde4787189a3b11d422a98cf0014e9b0a32");
    assert.equal(fileUrl(VOICE_CALL_PIN, "voice-call/index.js"), "https://raw.githubusercontent.com/vitalNohj/pi-pocket-voice-call/daf73d4d2290a9c86c164eaf84ea725aca83695f/voice-call/index.js");
    assert.equal(sourcePage(VOICE_CALL_PIN), "https://github.com/vitalNohj/pi-pocket-voice-call/tree/daf73d4d2290a9c86c164eaf84ea725aca83695f");
});

test("a pin that could write outside Voice Call's names, or checks nothing, is refused", () => {
    const good = V1.pin;

    for (const bad of [
        { ...good, commit: "main" },
        { ...good, commit: "0".repeat(40) },
        { ...good, repo: "owner/voice/../x" },
        { ...good, path: "../x" },
        { ...good, files: good.files.filter((file) => file.name !== MODULE) },
        { ...good, files: [...good.files, { name: "other.ts", sha256: "0".repeat(64), size: 1 }] },
        { ...good, files: [...good.files, { name: `${FOLDER}/../x.js`, sha256: "0".repeat(64), size: 1 }] },
        { ...good, files: [...good.files, { name: `${FOLDER}/.hidden`, sha256: "0".repeat(64), size: 1 }] },
        { ...good, files: [...good.files, { name: `${FOLDER}/x.js`, sha256: "short", size: 1 }] },
        { ...good, files: [...good.files, good.files[0]!] },
    ]) {
        assert.throws(() => checkPin(bad), /Voice Call pin/);
    }
});

test("Download checks every file, then puts the package in turned off: Pi Pocket turns it off while only a no-op holds the name", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);

    await voice.refresh();
    assert.equal(voice.state().present, "none");
    await voice.install();

    assert.deepEqual(tree(w.extensions), expected(V1.content));
    assert.deepEqual(w.fetched.sort(), [...V1.content.keys()].map((name) => fileUrl(V1.pin, name)).sort());

    const off = w.calls.filter((call) => call.body !== undefined);

    assert.equal(off.length, 1);
    assert.deepEqual(off[0]!.body, { enabled: false });
    assert.match(off[0]!.moduleThen ?? "", /Voice Call is being installed/);
    assert.equal(w.enabled.get(MODULE), false);

    const state = voice.state();

    assert.equal(state.present, "desktop");
    assert.equal(state.commit, V1.pin.commit);
    assert.equal(state.enabled, false);
    assert.equal(state.updateAvailable, false);
    assert.equal(state.message, undefined);
    // Nothing but the package itself: no speech engines, no data folder of its own, no staging left.
    assert.equal(existsSync(join(w.data, "voice-call")), false);
    assert.deepEqual(readdirSync(w.extensions).sort(), [FOLDER, MODULE]);
});

test("a file that does not match its hash or size installs nothing and leaves nothing behind", async () => {
    for (const [name, text] of [[`${FOLDER}/index.js`, "tampered\n"], [`${FOLDER}/index.js`, "one\nand more than pinned\n"], [MODULE, ""]] as const) {
        const w = world(V1.pin, V1.content);

        w.served.set(fileUrl(V1.pin, name), text);

        const voice = setUpVoiceCall(w.host);

        await assert.rejects(voice.install(), new RegExp(`${name.replace(/[./]/g, "\\$&")} failed verification. Nothing was installed.`));
        assert.deepEqual(readdirSync(w.extensions), []);
        assert.equal(w.calls.some((call) => call.body !== undefined), false);
        assert.match(voice.state().message ?? "", /failed verification/);
        assert.equal(voice.state().present, "none");
    }
});

test("a missing file on GitHub installs nothing", async () => {
    const w = world(V1.pin, V1.content);

    w.served.delete(fileUrl(V1.pin, `${FOLDER}/sub/a.js`));

    const voice = setUpVoiceCall(w.host);

    await assert.rejects(voice.install(), /HTTP 404\)\. Nothing was installed/);
    assert.deepEqual(readdirSync(w.extensions), []);
});

test("a gallery or hand-made install is never replaced or removed, and the card says why", async () => {
    const cases: [string, (extensions: string) => void, RegExp, "gallery" | "other"][] = [
        ["gallery", (e) => {
            mkdirSync(join(e, FOLDER));
            writeFileSync(join(e, MODULE), "gallery copy");
            writeFileSync(join(e, "voice-call.gallery.json"), "{}");
        }, /from the extension gallery/, "gallery"],
        ["module by hand", (e) => writeFileSync(join(e, MODULE), "mine"), /has voice-call\.ts already, and this app did not install it/, "other"],
        ["folder by hand", (e) => mkdirSync(join(e, FOLDER)), /has voice-call already/, "other"],
        ["js module", (e) => writeFileSync(join(e, "voice-call.js"), "mine"), /has voice-call\.js already/, "other"],
        ["mjs module", (e) => writeFileSync(join(e, "voice-call.mjs"), "mine"), /has voice-call\.mjs already/, "other"],
        ["a link", (e) => symlinkSync(tmpdir(), join(e, FOLDER)), /has voice-call already/, "other"],
    ];

    for (const [label, make, refusal, kind] of cases) {
        const w = world(V1.pin, V1.content);

        make(w.extensions);

        const before = tree(w.extensions);
        const voice = setUpVoiceCall(w.host);

        await voice.refresh();
        assert.equal(voice.state().present, kind, label);
        await assert.rejects(voice.install(), refusal, label);
        await voice.remove().catch(() => {});
        assert.deepEqual(tree(w.extensions), before, label);
        assert.equal(w.fetched.length, 0, label);
        assert.equal(w.calls.some((call) => call.body !== undefined), false, label);
        assert.match(voice.state().message ?? "", refusal, label);
    }
});

test("the app's own copy, edited since, counts as another install: never replaced or removed", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);

    await voice.install();
    writeFileSync(join(w.extensions, FOLDER, "index.js"), "my edit\n");
    await voice.refresh();

    const state = voice.state();

    assert.equal(state.present, "other");
    assert.equal(state.edited, true);
    await assert.rejects(voice.remove(), /changed since this app downloaded them/);
    assert.equal(readFileSync(join(w.extensions, FOLDER, "index.js"), "utf8"), "my edit\n");

    // An added file is an edit too.
    writeFileSync(join(w.extensions, FOLDER, "index.js"), "one\n");
    writeFileSync(join(w.extensions, FOLDER, "extra.js"), "x");
    await voice.refresh();
    assert.equal(voice.state().present, "other");
});

test("Download refuses where it must not act: another server, no Pi Pocket, a stopped one, or one too old", async () => {
    const cases: [string, (w: World) => void, RegExp][] = [
        ["remote", (w) => { w.settings.server.mode = "remote"; }, /Install Voice Call on the other server itself/],
        ["absent", (w) => { w.local.installed = false; w.local.url = undefined; }, /install Pi Pocket under This computer/],
        ["stopped", (w) => { w.local.url = undefined; }, /Start Pi Pocket before downloading Voice Call/],
        ["too old", (w) => { w.local.version = "0.33.9"; }, /needs Pi Pocket 0\.34\.0 or later/],
    ];

    for (const [label, change, refusal] of cases) {
        const w = world(V1.pin, V1.content);

        change(w);

        const voice = setUpVoiceCall(w.host);

        await assert.rejects(voice.install(), refusal, label);
        assert.deepEqual(readdirSync(w.extensions), [], label);
        assert.equal(w.fetched.length, 0, label);
    }
});

test("a server that does not confirm off gets no real code", async () => {
    const w = world(V1.pin, V1.content);
    const request = w.host.request;

    w.host.request = async (url, init) => {
        const response = await request(url, init);

        if (init.method === "POST") {
            w.enabled.set(MODULE, true);

            return Response.json({ modules: [{ file: MODULE, enabled: true }] });
        }

        return response;
    };

    const voice = setUpVoiceCall(w.host);

    await assert.rejects(voice.install(), /did not confirm that Voice Call is off/);
    assert.deepEqual(readdirSync(w.extensions), []);
    assert.equal(voice.state().present, "none");
});

test("a newer pin updates the app's own copy, off, and keeps no old file", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    const updated = world(V2.pin, V2.content);

    // The same data folder and record, with the new pin.
    const voice = setUpVoiceCall({ ...updated.host, home: w.home, dataFolder: () => w.data, request: w.host.request });

    await voice.refresh();
    assert.equal(voice.state().present, "desktop");
    assert.equal(voice.state().updateAvailable, true);
    w.enabled.set(MODULE, true);
    await voice.install();
    assert.deepEqual(tree(w.extensions), expected(V2.content));
    assert.equal(w.enabled.get(MODULE), false);
    assert.equal(voice.state().commit, V2.pin.commit);
    assert.equal(voice.state().updateAvailable, false);
});

test("Remove turns it off, then removes only the app's own files; the speech engines folder stays", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);

    await voice.install();
    mkdirSync(join(w.data, "voice-call", "packs"), { recursive: true });
    writeFileSync(join(w.extensions, "other.ts"), "another extension");
    w.enabled.set(MODULE, true);
    await voice.remove();
    assert.deepEqual(readdirSync(w.extensions), ["other.ts"]);
    assert.equal(w.enabled.get(MODULE), false);
    assert.equal(existsSync(join(w.data, "voice-call", "packs")), true);
    assert.equal(voice.state().present, "none");

    // Once removed, a hand-made copy under the name is not the app's.
    writeFileSync(join(w.extensions, MODULE), "export default function () {}\n");
    mkdirSync(join(w.extensions, FOLDER, "sub"), { recursive: true });
    writeFileSync(join(w.extensions, FOLDER, "index.js"), "one\n");
    writeFileSync(join(w.extensions, FOLDER, "sub", "a.js"), "a\n");
    await voice.refresh();
    assert.equal(voice.state().present, "other");
});

test("a first install cut off before its module was in place is taken back at the next look", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);
    const stage = join(w.extensions, "_voice-call.download-x");

    // As the app left it: a staging folder, the no-op module, the checked folder, and the record of the install.
    await voice.install();
    rmSync(join(w.extensions, MODULE));
    writeFileSync(join(w.extensions, MODULE), "// Pi Pocket Desktop: Voice Call is being installed.\nexport default function (_host, web) { web.onDispose(() => {}); }\n");
    mkdirSync(stage);
    writeFileSync(join(stage, "x"), "x");
    await voice.refresh();
    assert.deepEqual(readdirSync(w.extensions), []);
    assert.equal(voice.state().present, "none");
});

test("an update cut off midway puts the old copy back", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    // The record says the update began; the old copy is aside, and nothing is at the names.
    const record = JSON.parse(readFileSync(join(w.home, "installs.json"), "utf8")) as { installs: Record<string, { current: unknown; previous?: unknown }> };
    const key = Object.keys(record.installs)[0]!;
    const aside = join(w.extensions, "_voice-call.previous-x");

    record.installs[key] = { current: { commit: V2.pin.commit, files: V2.pin.files.map(({ name, sha256 }) => ({ name, sha256 })) }, previous: record.installs[key]!.current };
    writeFileSync(join(w.home, "installs.json"), JSON.stringify(record));
    mkdirSync(aside);
    execFileSync("mv", [join(w.extensions, MODULE), join(w.extensions, FOLDER), aside]);

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.deepEqual(tree(w.extensions), expected(V1.content));
    assert.equal(voice.state().present, "desktop");
    assert.equal(voice.state().commit, V1.pin.commit);
    assert.equal(voice.state().updateAvailable, true);
});

test("the remote command downloads, checks every SHA-256, and refuses an existing Voice Call", () => {
    const { pin, content } = V1;
    const root = mkdtempSync(join(tmpdir(), "vc-remote-"));
    const home = join(root, "home");
    const bin = join(root, "bin");
    const source = join(root, "source");

    mkdirSync(join(home, ".pi-pocket", "extensions"), { recursive: true });
    mkdirSync(bin);

    for (const [name, text] of content) {
        mkdirSync(dirname(join(source, name)), { recursive: true });
        writeFileSync(join(source, name), text);
    }

    // A curl that serves the pinned raw URLs from a folder, and fails any other address.
    const base = fileUrl(pin, "").replace(/\/$/, "");

    writeFileSync(join(bin, "curl"), `#!/bin/sh\nout=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done\ncase "$url" in "${base}/"*) cp "${source}/\${url#${base}/}" "$out";; *) exit 22;; esac\n`, { mode: 0o755 });

    const run = () => execFileSync("sh", ["-c", remoteCommand(pin)], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` }, encoding: "utf8", stdio: "pipe" });

    run();
    assert.deepEqual(tree(join(home, ".pi-pocket", "extensions")), expected(content));

    // There already: refused, and nothing changes.
    assert.throws(run, /voice-call\.ts is there already/);

    // A tampered file: refused, and nothing is installed.
    rmSync(join(home, ".pi-pocket", "extensions"), { recursive: true });
    mkdirSync(join(home, ".pi-pocket", "extensions"));
    writeFileSync(join(source, FOLDER, "index.js"), "tampered\n");
    assert.throws(run);
    assert.deepEqual(readdirSync(join(home, ".pi-pocket", "extensions")), []);
});

test("the shipped remote command names every pinned file and hash", () => {
    const command = remoteCommand(VOICE_CALL_PIN);

    for (const file of VOICE_CALL_PIN.files) {
        assert.ok(command.includes(`${file.sha256}  ${file.name}`), file.name);
    }

    assert.ok(command.includes("https://raw.githubusercontent.com/vitalNohj/pi-pocket-voice-call/daf73d4d2290a9c86c164eaf84ea725aca83695f"));
    assert.ok(command.includes("voice-call.gallery.json"));
});
