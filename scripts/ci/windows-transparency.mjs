// Drives Desktop Settings in the installed app for windows-transparency.ps1, over the CI launch's DevTools port.
//   node windows-transparency.mjs <port> state          prints the Appearance card's state as JSON
//   node windows-transparency.mjs <port> toggle <count>  clicks Transparency <count> times, each saved and applied
//   node windows-transparency.mjs <port> scroll          shows the Appearance card
import { setTimeout as wait } from "node:timers/promises";

const [port, command, arg] = process.argv.slice(2);
const devTools = `http://127.0.0.1:${port}`;
const config = "pocket-gui://app/config/index.html";

async function evaluate(expression) {
    const response = await fetch(`${devTools}/json/list`, { signal: AbortSignal.timeout(5000) });
    const target = (await response.json()).find((each) => each.type === "page" && each.url === config);
    if (!target?.webSocketDebuggerUrl) throw new Error("no Desktop Settings page");

    // Only attach to the runner's loopback DevTools server.
    const { pathname } = new URL(target.webSocketDebuggerUrl);
    const socket = new WebSocket(`ws://127.0.0.1:${port}${pathname}`);
    let timer;
    try {
        return await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("DevTools did not answer")), 10000);
            socket.addEventListener("error", () => reject(new Error("DevTools connection failed")), { once: true });
            socket.addEventListener("open", () => {
                socket.send(JSON.stringify({
                    id: 1,
                    method: "Runtime.evaluate",
                    params: { expression, awaitPromise: true, returnByValue: true },
                }));
            }, { once: true });
            socket.addEventListener("message", ({ data }) => {
                const reply = JSON.parse(data);
                if (reply.id !== 1) return;
                if (reply.result?.exceptionDetails) reject(new Error(reply.result.exceptionDetails.text));
                else resolve(reply.result?.result?.value);
            });
        });
    } finally {
        clearTimeout(timer);
        socket.close();
    }
}

const STATE = `(async () => {
    const state = await window.gui.state();
    const row = (id) => { const el = document.getElementById(id); return el ? !el.hidden && !el.closest('[hidden]') : false; };
    const toggle = document.querySelector('[data-key="appearance.translucent"]');
    return {
        ready: document.documentElement.dataset.ready === '',
        setting: state.settings.appearance.translucent,
        checked: toggle.checked,
        disabled: toggle.disabled,
        label: toggle.closest('label').querySelector('strong').textContent,
        note: document.getElementById('translucent-note').textContent,
        support: state.translucency,
        windowsPath: state.windowsPath ?? null,
        stopped: state.translucencyStopped ?? null,
        live: document.documentElement.dataset.translucent,
        restartRow: row('translucent-restart'),
        materialRow: row('windows-material-row'),
    };
})()`;

async function state() {
    const end = Date.now() + 60000;
    for (;;) {
        try {
            const value = await evaluate(STATE);
            if (value?.ready) return value;
        } catch (error) {
            if (Date.now() > end) throw error;
        }
        if (Date.now() > end) throw new Error("Desktop Settings did not get ready");
        await wait(1000);
    }
}

if (command === "state") {
    console.log(JSON.stringify(await state()));
} else if (command === "scroll") {
    await state();
    // The Appearance page, the way a person opens it: its item in the side bar.
    await evaluate(`(async () => {
        document.querySelector('.nav-item[data-go="appearance"]').click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        document.getElementById('sec-appearance').scrollIntoView({ block: 'start' });
        return true;
    })()`);
    console.log("Showed the Appearance card.");
} else if (command === "toggle") {
    const count = Number(arg);
    let expected = (await state()).setting;
    for (let i = 0; i < count; i++) {
        expected = !expected;
        await evaluate(`(() => { document.querySelector('[data-key="appearance.translucent"]').click(); return true; })()`);
        // Saved (the page waits 300 ms for more changes), then applied to the page. In a window made solid, on
        // waits for a restart: the page stays solid and shows the restart row.
        const end = Date.now() + 10000;
        for (;;) {
            const now = await state();
            const applied = expected && now.support.kind === "restart" ? now.live === "off" && now.restartRow : now.live === (expected ? "on" : "off");
            if (now.setting === expected && applied) break;
            if (Date.now() > end) throw new Error(`Toggle ${i + 1} did not apply: ${JSON.stringify(now)}`);
            await wait(100);
        }
    }
    console.log(`Toggled Transparency ${count} times; the setting is ${expected ? "on" : "off"}.`);
} else {
    throw new Error(`Unknown command ${command}`);
}
