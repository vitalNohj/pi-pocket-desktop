import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

const PLACEHOLDER_TEXT = "// Pi Pocket Desktop: Voice Call is being installed.\nexport default function (_host, web) { web.onDispose(() => {}); }\n";
const installOf = (pin: VoiceCallPin) => ({ commit: pin.commit, files: pin.files.map(({ name, sha256 }) => ({ name, sha256 })) });

/** Writes the app's record for the world's data folder, as an action left it. */
function setRecord(w: World, entry: unknown): void {
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, "installs.json"), JSON.stringify({ version: 1, installs: { [realpathSync(w.data)]: entry } }));
}

function readEntry(w: World): { pending?: unknown } | undefined {
    return (JSON.parse(readFileSync(join(w.home, "installs.json"), "utf8")) as { installs: Record<string, { pending?: unknown }> }).installs[realpathSync(w.data)];
}

/** Runs `during` while Pi Pocket handles the request that turns Voice Call off. */
function duringOff(w: World, during: () => void): void {
    const request = w.host.request;

    w.host.request = async (url, init) => {
        if (init.method === "POST") {
            during();
        }

        return request(url, init);
    };
}

test("folders that only look like the app's, with no record of them, are never deleted or put back", async () => {
    const w = world(V1.pin, V1.content);
    const stage = join(w.extensions, "_voice-call.download-mine");
    const aside = join(w.extensions, "_voice-call.previous-mine");

    mkdirSync(stage);
    writeFileSync(join(stage, "keep.txt"), "mine");
    mkdirSync(aside);
    writeFileSync(join(aside, MODULE), "export default function () { /* not checked */ }\n");

    const before = tree(w.extensions);
    const voice = setUpVoiceCall(w.host);

    await voice.refresh();
    assert.deepEqual(tree(w.extensions), before);
    assert.equal(voice.state().present, "none");

    // An install works beside them, and still leaves them as they are.
    await voice.install();
    assert.deepEqual(tree(w.extensions), { ...before, ...expected(V1.content) });
});

test("a first install cut off at its placeholder is taken back at the next look, with its own staging folder", async () => {
    const w = world(V1.pin, V1.content);
    const stage = join(realpathSync(w.extensions), "_voice-call.download-x");

    mkdirSync(stage);
    writeFileSync(join(stage, "x"), "x");
    writeFileSync(join(w.extensions, MODULE), PLACEHOLDER_TEXT);
    setRecord(w, { pending: { action: "install", stage, next: installOf(V1.pin), placed: true } });

    const voice = setUpVoiceCall(w.host);

    await voice.refresh();
    assert.deepEqual(readdirSync(w.extensions), []);
    assert.equal(voice.state().present, "none");
    assert.equal(readEntry(w), undefined);
});

test("a first install cut off while its files went in takes back only its checked files; a copy made by hand stays", async () => {
    const w = world(V1.pin, V1.content);

    // Part of the helper folder is in, with the placeholder.
    mkdirSync(join(w.extensions, FOLDER));
    writeFileSync(join(w.extensions, FOLDER, "index.js"), V1.content.get(`${FOLDER}/index.js`)!);
    writeFileSync(join(w.extensions, MODULE), PLACEHOLDER_TEXT);
    setRecord(w, { pending: { action: "install", next: installOf(V1.pin), placed: true, published: true, folder: true } });
    await setUpVoiceCall(w.host).refresh();
    assert.deepEqual(readdirSync(w.extensions), []);

    // Not yet published: a helper folder is someone else's, even with the same files.
    writeFileSync(join(w.extensions, MODULE), PLACEHOLDER_TEXT);
    mkdirSync(join(w.extensions, FOLDER));
    writeFileSync(join(w.extensions, FOLDER, "index.js"), V1.content.get(`${FOLDER}/index.js`)!);
    setRecord(w, { pending: { action: "install", next: installOf(V1.pin), placed: true } });
    await setUpVoiceCall(w.host).refresh();
    assert.deepEqual(readdirSync(w.extensions), [FOLDER]);
});

test("an update cut off midway puts the old copy back, over the new copy's files only", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    // The old copy is aside; part of the new one is in place.
    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
    mkdirSync(join(w.extensions, FOLDER));
    writeFileSync(join(w.extensions, FOLDER, "index.js"), V2.content.get(`${FOLDER}/index.js`)!);
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.deepEqual(tree(w.extensions), expected(V1.content));
    assert.equal(voice.state().present, "desktop");
    assert.equal(voice.state().commit, V1.pin.commit);
    assert.equal(voice.state().updateAvailable, true);
    assert.deepEqual(readEntry(w), { current: installOf(V1.pin) });
    assert.equal(voice.state().unfinished, undefined);
});

test("an update cut off where a name is not free keeps the old copy aside, and Download says why", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
    // Someone's own module took the name: it is not the new copy's, so the old one cannot go back over it.
    writeFileSync(join(w.extensions, MODULE), "mine\n");
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), "mine\n");
    assert.equal(readFileSync(join(aside, MODULE), "utf8"), V1.content.get(MODULE));
    // The helper folder's name was free: it went back. The module waits aside, with the record.
    assert.deepEqual(readdirSync(aside), [MODULE]);
    assert.equal(readFileSync(join(w.extensions, FOLDER, "index.js"), "utf8"), V1.content.get(`${FOLDER}/index.js`));
    assert.equal(voice.state().unfinished, aside);
    await assert.rejects(voice.install(), /did not end/);
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), "mine\n");
    assert.equal(existsSync(join(aside, MODULE)), true);
});

test("a removal cut off midway ends at the next look, and the card is not stuck on an outside copy", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    // The module is aside; the helper folder is still in place.
    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    setRecord(w, { current: installOf(V1.pin), pending: { action: "remove", aside } });

    const voice = setUpVoiceCall(w.host);

    await voice.refresh();
    assert.deepEqual(readdirSync(w.extensions), []);
    assert.equal(voice.state().present, "none");
    assert.equal(readEntry(w), undefined);
});

test("an edit saved while Pi Pocket turns Voice Call off is never removed or replaced", async () => {
    for (const action of ["remove", "update"] as const) {
        const w = world(V1.pin, V1.content);

        await setUpVoiceCall(w.host).install();
        duringOff(w, () => writeFileSync(join(w.extensions, FOLDER, "index.js"), "my edit\n"));

        const voice = setUpVoiceCall(action === "update" ? { ...w.host, pin: V2.pin, request: w.host.request } : w.host);

        if (action === "update") {
            w.served.clear();

            for (const [name, text] of V2.content) {
                w.served.set(fileUrl(V2.pin, name), text);
            }
        }

        await assert.rejects(action === "remove" ? voice.remove() : voice.install(), /changed while the app/, action);
        assert.equal(readFileSync(join(w.extensions, FOLDER, "index.js"), "utf8"), "my edit\n", action);
        assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), V1.content.get(MODULE), action);
        assert.deepEqual(readdirSync(w.extensions).sort(), [FOLDER, MODULE], action);
        assert.equal(voice.state().present, "other", action);
    }
});

test("a first install stops when another Voice Call appears while Pi Pocket turns the placeholder off", async () => {
    for (const name of ["voice-call.js", "voice-call.mjs", "voice-call.gallery.json", FOLDER]) {
        const w = world(V1.pin, V1.content);

        duringOff(w, () => (name === FOLDER ? mkdirSync(join(w.extensions, FOLDER)) : writeFileSync(join(w.extensions, name), "mine")));

        const voice = setUpVoiceCall(w.host);

        await assert.rejects(voice.install(), /changed while the app downloaded Voice Call/, name);
        assert.deepEqual(readdirSync(w.extensions), [name], name);
        assert.equal(readEntry(w), undefined, name);
    }
});

test("Download stops when Pi Pocket's data folder or server changes during the download", async () => {
    for (const change of ["data", "server"] as const) {
        const w = world(V1.pin, V1.content);
        const other = mkdtempSync(join(tmpdir(), "vc-other-"));
        const fetch = w.host.fetch;
        let data = w.data;

        mkdirSync(join(other, "extensions"));
        writeFileSync(join(other, "config.json"), JSON.stringify({ ownerToken: "owner-token" }));
        w.host.dataFolder = () => data;
        w.host.fetch = async (url, init) => {
            if (change === "data") {
                data = other;
            } else {
                w.local.url = "http://127.0.0.1:10";
            }

            return fetch(url, init);
        };

        const voice = setUpVoiceCall(w.host);

        await assert.rejects(voice.install(), /Pi Pocket changed while the app downloaded Voice Call/, change);
        assert.deepEqual(readdirSync(w.extensions), [], change);
        assert.deepEqual(readdirSync(join(other, "extensions")), [], change);
        assert.equal(w.calls.some((call) => call.body !== undefined), false, change);
    }
});

test("Remove acts only on the copy and the data folder that the owner confirmed", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);

    await voice.install();

    const confirmed = voice.removal();

    assert.equal(confirmed?.commit, V1.pin.commit);

    // The data folder changed while the dialog was open: nothing is removed.
    await assert.rejects(voice.remove({ ...confirmed!, key: "/another/data" }), /changed while you confirmed/);
    assert.deepEqual(tree(w.extensions), expected(V1.content));
    await voice.remove(confirmed);
    assert.deepEqual(readdirSync(w.extensions), []);
    assert.equal(voice.removal(), undefined);
});

test("an update cut off after it put in helpers that the old copy did not have takes them out again", async () => {
    const OLD = makePin({ [MODULE]: "export default function () { /* module only */ }\n" }, "c".repeat(40));
    const w = world(OLD.pin, OLD.content);

    await setUpVoiceCall(w.host).install();

    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    mkdirSync(join(w.extensions, FOLDER));
    writeFileSync(join(w.extensions, FOLDER, "index.js"), V2.content.get(`${FOLDER}/index.js`)!);
    setRecord(w, { current: installOf(OLD.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.deepEqual(tree(w.extensions), expected(OLD.content));
    assert.equal(voice.state().present, "desktop");
    assert.equal(voice.state().updateAvailable, true);
});

test("an update cut off before it made the helper folder never deletes one found there", async () => {
    const OLD = makePin({ [MODULE]: "export default function () { /* module only */ }\n" }, "c".repeat(40));
    const w = world(OLD.pin, OLD.content);

    await setUpVoiceCall(w.host).install();

    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    // The old module went aside; then someone else's folder, empty folders only, took the helper name.
    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    mkdirSync(join(w.extensions, FOLDER, "inner"), { recursive: true });
    setRecord(w, { current: installOf(OLD.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.equal(statSync(join(w.extensions, FOLDER, "inner")).isDirectory(), true);
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), OLD.content.get(MODULE));
    // The record stays, and the card says so.
    assert.notEqual(readEntry(w)?.pending, undefined);
    assert.equal(voice.state().unfinished, realpathSync(w.extensions));
});

test("an update cut off before it recorded the helper folder keeps the old module aside with its helpers", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    // The old copy went aside, and a helper folder (not recorded as the app's) took the name.
    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
    mkdirSync(join(w.extensions, FOLDER));
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    // No module goes back without its helpers: Pi Pocket loads nothing, and the card shows where the old copy waits.
    assert.equal(existsSync(join(w.extensions, MODULE)), false);
    assert.deepEqual(tree(aside), expected(V1.content));
    assert.notEqual(readEntry(w)?.pending, undefined);
    assert.equal(voice.state().unfinished, aside);

    // Once the name is free, the next look puts the whole old copy back.
    rmSync(join(w.extensions, FOLDER), { recursive: true });
    await voice.refresh();
    assert.deepEqual(tree(w.extensions), expected(V1.content));
    assert.equal(voice.state().present, "desktop");
});

test("an update cut off after its new module went in, with helpers edited since, takes the new module out", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    // The update put in all of the new copy; then a helper changed, so recovery cannot take the folder back.
    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
    mkdirSync(join(w.extensions, FOLDER));

    for (const [name, text] of V2.content) {
        mkdirSync(dirname(join(w.extensions, ...name.split("/"))), { recursive: true });
        writeFileSync(join(w.extensions, ...name.split("/")), text);
    }

    writeFileSync(join(w.extensions, FOLDER, "index.js"), "changed\n");
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.equal(existsSync(join(w.extensions, MODULE)), false);
    assert.equal(readFileSync(join(w.extensions, FOLDER, "index.js"), "utf8"), "changed\n");
    assert.deepEqual(tree(aside), expected(V1.content));
    assert.equal(voice.state().unfinished, aside);

    // The owner puts the same new module back: a later look leaves it, since the app took its own out already.
    writeFileSync(join(w.extensions, MODULE), V2.content.get(MODULE)!);
    await voice.refresh();
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), V2.content.get(MODULE));
    assert.deepEqual(tree(aside), expected(V1.content));
});

test("a rollback cut off after it moved a module out checks it then: the update's goes, any other goes back", async () => {
    for (const [text, kept] of [[V2.content.get(MODULE)!, false], ["mine\n", true]] as const) {
        const w = world(V1.pin, V1.content);

        await setUpVoiceCall(w.host).install();

        const root = realpathSync(w.extensions);
        const aside = join(root, "_voice-call.previous-x");
        const withdraw = join(root, "_voice-call.withdrawn-x");

        mkdirSync(aside);
        renameSync(join(w.extensions, MODULE), join(aside, MODULE));
        renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
        mkdirSync(join(w.extensions, FOLDER));
        writeFileSync(join(w.extensions, FOLDER, "index.js"), "changed\n");
        mkdirSync(withdraw);
        writeFileSync(join(withdraw, MODULE), text);
        setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, withdraw, next: installOf(V2.pin), placed: true, published: true, folder: true } });

        const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

        await voice.refresh();
        assert.equal(existsSync(withdraw), false);
        assert.equal(existsSync(join(w.extensions, MODULE)), kept);
        assert.deepEqual(tree(aside), expected(V1.content));

        if (kept) {
            assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), "mine\n");
        } else {
            assert.equal((readEntry(w)?.pending as { withdrawn?: boolean }).withdrawn, true);
        }
    }
});

test("a rollback never puts a module back over a taken name, nor deletes other files in its withdraw folder", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    const root = realpathSync(w.extensions);
    const aside = join(root, "_voice-call.previous-x");
    const withdraw = join(root, "_voice-call.withdrawn-x");

    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
    mkdirSync(join(w.extensions, FOLDER));
    writeFileSync(join(w.extensions, FOLDER, "index.js"), "changed\n");
    mkdirSync(withdraw);
    writeFileSync(join(withdraw, MODULE), "mine\n");
    writeFileSync(join(w.extensions, MODULE), "theirs\n");
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, withdraw, next: installOf(V2.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    // The name is taken: both modules stay, and so does the record.
    await voice.refresh();
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), "theirs\n");
    assert.equal(readFileSync(join(withdraw, MODULE), "utf8"), "mine\n");
    assert.notEqual(readEntry(w)?.pending, undefined);

    // Once the name is free, the moved module goes back; a file someone added to the folder stays.
    rmSync(join(w.extensions, MODULE));
    writeFileSync(join(withdraw, "note.txt"), "keep\n");
    await voice.refresh();
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), "mine\n");
    assert.deepEqual(readdirSync(withdraw), ["note.txt"]);
});

test("a rollback cut off after it linked a module back ends next time, and does not take its own link for a conflict", async () => {
    const w = world(V1.pin, V1.content);

    await setUpVoiceCall(w.host).install();

    const root = realpathSync(w.extensions);
    const aside = join(root, "_voice-call.previous-x");
    const withdraw = join(root, "_voice-call.withdrawn-x");

    mkdirSync(aside);
    renameSync(join(w.extensions, MODULE), join(aside, MODULE));
    renameSync(join(w.extensions, FOLDER), join(aside, FOLDER));
    mkdirSync(join(w.extensions, FOLDER));
    writeFileSync(join(w.extensions, FOLDER, "index.js"), "changed\n");
    mkdirSync(withdraw);
    writeFileSync(join(withdraw, MODULE), "mine\n");
    linkSync(join(withdraw, MODULE), join(w.extensions, MODULE));
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, withdraw, next: installOf(V2.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall({ ...w.host, pin: V2.pin });

    await voice.refresh();
    assert.equal(readFileSync(join(w.extensions, MODULE), "utf8"), "mine\n");
    assert.equal(existsSync(withdraw), false);
});

test("recovery keeps the record of a first download whose helper folder holds a changed file", async () => {
    const w = world(V1.pin, V1.content);

    mkdirSync(join(w.extensions, FOLDER), { recursive: true });
    writeFileSync(join(w.extensions, FOLDER, "index.js"), "changed\n");
    setRecord(w, { pending: { action: "install", next: installOf(V1.pin), placed: true, published: true, folder: true } });

    const voice = setUpVoiceCall(w.host);

    await voice.refresh();
    assert.equal(readFileSync(join(w.extensions, FOLDER, "index.js"), "utf8"), "changed\n");
    assert.notEqual(readEntry(w)?.pending, undefined);
    assert.equal(voice.state().unfinished, realpathSync(w.extensions));

    // Once the owner deletes it, the record ends.
    rmSync(join(w.extensions, FOLDER), { recursive: true });
    await voice.refresh();
    assert.equal(readEntry(w), undefined);
    assert.equal(voice.state().unfinished, undefined);
});

test("a staged file changed after its check is never put in place", async () => {
    const w = world(V1.pin, V1.content);
    const request = w.host.request;

    // While Pi Pocket turns the placeholder off, a staged helper changes.
    w.host.request = async (url, init) => {
        if (init.method === "POST") {
            const stage = readdirSync(w.extensions).find((name) => name.startsWith("_voice-call.download-"))!;

            writeFileSync(join(w.extensions, stage, FOLDER, "index.js"), "changed\n");
        }

        return request(url, init);
    };

    const voice = setUpVoiceCall(w.host);

    await assert.rejects(voice.install(), /changed while the app downloaded Voice Call/);
    assert.deepEqual(readdirSync(w.extensions), []);
    assert.equal(readEntry(w), undefined);
});

test("a file of another size is not read to check its hash", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);

    await voice.install();
    writeFileSync(join(w.extensions, FOLDER, "index.js"), Buffer.alloc(9 * 1024 * 1024));
    await voice.refresh();
    assert.equal(voice.state().present, "other");
    assert.equal(voice.state().edited, true);
});

test("the warning about an earlier step shows only for its own data folder", async () => {
    const w = world(V1.pin, V1.content);
    const aside = join(realpathSync(w.extensions), "_voice-call.previous-x");

    mkdirSync(aside);
    writeFileSync(join(aside, MODULE), V1.content.get(MODULE)!);
    writeFileSync(join(w.extensions, MODULE), "mine\n");
    setRecord(w, { current: installOf(V1.pin), pending: { action: "update", aside, next: installOf(V2.pin), placed: true, published: true } });

    const other = mkdtempSync(join(tmpdir(), "vc-other-"));
    let data = w.data;

    w.host.dataFolder = () => data;

    const voice = setUpVoiceCall(w.host);

    await voice.refresh();
    assert.equal(voice.state().unfinished, aside);
    data = other;
    assert.equal(voice.state().unfinished, undefined);
});

test("a refresh while an action runs waits for it: recovery never takes the folders of an install under way", async () => {
    const w = world(V1.pin, V1.content);
    const voice = setUpVoiceCall(w.host);
    const fetch = w.host.fetch;
    const refreshes: Promise<void>[] = [];

    w.host.fetch = async (url, init) => {
        refreshes.push(voice.refresh());

        return fetch(url, init);
    };

    const first = voice.install();

    await first;
    await Promise.all(refreshes);
    assert.deepEqual(tree(w.extensions), expected(V1.content));
    assert.equal(voice.state().present, "desktop");
});

// The command is for Linux and macOS servers; on Windows the card points to the source instead.
test("the remote command downloads, checks every SHA-256, and refuses an existing Voice Call", { skip: process.platform === "win32" && "the command is for Linux and macOS" }, () => {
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

    // A name that appears during the download: refused before anything moves in; nothing is replaced or nested.
    rmSync(join(home, ".pi-pocket", "extensions"), { recursive: true });
    mkdirSync(join(home, ".pi-pocket", "extensions"));
    writeFileSync(join(bin, "curl-real"), readFileSync(join(bin, "curl")));
    writeFileSync(join(bin, "curl"), `#!/bin/sh\nmkdir -p "$HOME/.pi-pocket/extensions/${FOLDER}"\nexec "${join(bin, "curl-real")}" "$@"\n`, { mode: 0o755 });
    execFileSync("chmod", ["+x", join(bin, "curl-real")]);
    assert.throws(run, /voice-call is there already/);
    assert.deepEqual(readdirSync(join(home, ".pi-pocket", "extensions")), [FOLDER]);
    assert.deepEqual(readdirSync(join(home, ".pi-pocket", "extensions", FOLDER)), []);
    renameSync(join(bin, "curl-real"), join(bin, "curl"));

    // A module name that turns into a folder at the last moment: link fails, and nothing goes inside it.
    rmSync(join(home, ".pi-pocket", "extensions"), { recursive: true });
    mkdirSync(join(home, ".pi-pocket", "extensions"));
    const link = execFileSync("sh", ["-c", "command -v link"], { encoding: "utf8" }).trim();

    writeFileSync(join(bin, "link"), `#!/bin/sh\nmkdir "$2"\nexec "${link}" "$@"\n`, { mode: 0o755 });
    assert.throws(run);
    assert.deepEqual(readdirSync(join(home, ".pi-pocket", "extensions")), [MODULE]);
    assert.deepEqual(readdirSync(join(home, ".pi-pocket", "extensions", MODULE)), []);
    rmSync(join(bin, "link"));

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
