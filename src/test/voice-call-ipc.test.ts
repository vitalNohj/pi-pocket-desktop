import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type * as Action from "../main/voice-call/action";
import * as voiceCall from "../main/voice-call/voice-call";

type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** The built action module, with Electron and the app's state replaced. */
function action(response = 0, present = "desktop") {
    const calls: string[] = [];
    const dialogs: { message: string; buttons: string[]; cancelId: number }[] = [];
    const extension = {
        install: async () => { calls.push("install"); },
        remove: async (confirmed?: { key: string; commit: string }) => { calls.push(confirmed === undefined ? "remove" : `remove ${confirmed.commit}`); },
        removal: () => (present === "desktop" ? { key: "/data", commit: "abc" } : undefined),
        refresh: async () => { calls.push("refresh"); },
        state: () => ({ present, folder: "/data/extensions", page: "https://github.com/vitalNohj/pi-pocket-voice-call/tree/abc" }),
    };
    const exports = {} as typeof Action;

    runInNewContext(readFileSync(join(__dirname, "..", "main", "voice-call", "action.js"), "utf8"), {
        exports,
        require: (name: string) => {
            switch (name) {
                case "node:path": return require("node:path");
                case "electron": return {
                    dialog: { showMessageBox: async (_window: unknown, options: (typeof dialogs)[number]) => { dialogs.push(options); return { response }; } },
                    shell: {
                        showItemInFolder: (path: string) => calls.push(`show ${path}`),
                        openExternal: async (url: string) => { calls.push(`open ${url}`); },
                    },
                };
                case "./voice-call": return voiceCall;
                case "../app/state": return { state: { gui: { window: {}, voiceCall: extension } } };
                default: throw new Error(`Unexpected import: ${name}`);
            }
        },
    });

    return { run: exports.voiceCallAction, actions: exports.VOICE_CALL_ACTIONS, calls, dialogs };
}

/** The built IPC module: only the Voice Call channel and its sender check are under test. */
function ipc() {
    const handlers = new Map<string, Handler>();
    const actions: unknown[] = [];
    const config = { webContents: {} };
    const gui = { config };
    const stub = new Proxy({}, { get: () => () => undefined });
    const exports = {} as { registerIpc(): void };

    runInNewContext(readFileSync(join(__dirname, "..", "main", "settings-screen", "ipc.js"), "utf8"), {
        exports,
        require: (name: string) => {
            switch (name) {
                case "electron": return { app: {}, dialog: {}, shell: {}, ipcMain: { handle: (channel: string, listener: Handler) => handlers.set(channel, listener), on() {} } };
                case "../app/state": return { state: { gui } };
                case "./config-protocol": return { isAppPage: (url: string) => url === "pocket-gui://app/" };
                case "../voice-call/action": return {
                    VOICE_CALL_ACTIONS: ["install", "remove", "show-folder", "open-page"],
                    voiceCallAction: async (value: unknown) => { actions.push(value); },
                };
                default: return stub;
            }
        },
    });
    exports.registerIpc();

    const app = { sender: config.webContents, senderFrame: { parent: null, url: "pocket-gui://app/" } };

    return { invoke: (event: unknown, ...args: unknown[]) => handlers.get("config:voice-call")!(event, ...args), app, actions, handlers };
}

test("the settings IPC passes only a named Voice Call action, and only from the settings page", async () => {
    const page = ipc();

    assert.ok(page.handlers.has("config:voice-call"));

    for (const name of ["install", "remove", "show-folder", "open-page"]) {
        await page.invoke(page.app, name);
    }

    assert.deepEqual(page.actions, ["install", "remove", "show-folder", "open-page"]);

    for (const bad of ["uninstall", "turn-on", "", undefined, null, 1, { action: "install" }, ["install"], "install "]) {
        assert.throws(() => page.invoke(page.app, bad), /Not an action/, String(bad));
    }

    // Another page, a child frame, or a page at another address: refused before the action is read.
    for (const event of [
        { ...page.app, sender: {} },
        { ...page.app, senderFrame: { parent: {}, url: "pocket-gui://app/" } },
        { ...page.app, senderFrame: { parent: null, url: "https://example.com/" } },
        { ...page.app, senderFrame: null },
    ]) {
        assert.throws(() => page.invoke(event, "install"), /Not allowed/);
    }

    assert.equal(page.actions.length, 4);
});

test("the action list the IPC accepts is the one the action module handles", () => {
    assert.deepEqual([...action().actions], ["install", "remove", "show-folder", "open-page"]);
});

test("Download installs; Show folder shows the module; the source link is built in the main process", async () => {
    const vc = action();

    await vc.run("install");
    await vc.run("show-folder");
    await vc.run("open-page");
    assert.deepEqual(vc.calls, ["install", `show ${join("/data/extensions", "voice-call.ts")}`, "open https://github.com/vitalNohj/pi-pocket-voice-call/tree/abc"]);
    assert.equal(vc.dialogs.length, 0);
});

test("Remove asks first, with Cancel as the default, and removes only on Remove", async () => {
    const cancelled = action(1);

    await cancelled.run("remove");
    assert.deepEqual(cancelled.calls, ["refresh"]);
    assert.equal(cancelled.dialogs.length, 1);
    assert.equal(cancelled.dialogs[0]!.cancelId, 1);
    assert.deepEqual([...cancelled.dialogs[0]!.buttons], ["Remove", "Cancel"]);

    const confirmed = action(0);

    await confirmed.run("remove");
    // Remove gets the copy that the owner confirmed, and acts on nothing else.
    assert.deepEqual(confirmed.calls, ["refresh", "remove abc"]);
});

test("Remove on a copy the app did not make asks nothing: the extension refuses it, and the card says why", async () => {
    for (const present of ["gallery", "other", "none"]) {
        const vc = action(0, present);

        await vc.run("remove");
        assert.equal(vc.dialogs.length, 0, present);
        assert.deepEqual(vc.calls, ["refresh", "remove"], present);
    }
});
