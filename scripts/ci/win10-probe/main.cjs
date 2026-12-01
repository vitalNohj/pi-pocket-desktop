// Temporary probe (removed before review): which window options let the desktop show through on Windows < 22621.
const { app, BaseWindow, BrowserWindow, WebContentsView, desktopCapturer, screen } = require("electron");
const { writeFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const os = require("node:os");
const koffi = require("koffi");

const variant = (process.argv.find((a) => a.startsWith("--variant=")) ?? "--variant=B").slice(10);
const out = process.env.PROBE_OUT ?? join(os.tmpdir(), "probe");
mkdirSync(out, { recursive: true });
const log = (...a) => console.log(`[${variant}]`, ...a);

const user32 = koffi.load("user32.dll");
const dwmapi = koffi.load("dwmapi.dll");
const ACCENT_POLICY = koffi.struct("ACCENT_POLICY", { AccentState: "int", AccentFlags: "int", GradientColor: "uint32_t", AnimationId: "int" });
const WCAD = koffi.struct("WINDOWCOMPOSITIONATTRIBDATA", { Attrib: "int", pvData: koffi.pointer(ACCENT_POLICY), cbData: "size_t" });
const MARGINS = koffi.struct("MARGINS", { l: "int", r: "int", t: "int", b: "int" });
const swca = user32.func("__stdcall", "SetWindowCompositionAttribute", "bool", ["uintptr_t", koffi.pointer(WCAD)]);
const getLong = user32.func("__stdcall", "GetWindowLongPtrW", "intptr_t", ["uintptr_t", "int"]);
const extend = dwmapi.func("__stdcall", "DwmExtendFrameIntoClientArea", "long", ["uintptr_t", koffi.pointer(MARGINS)]);

const hwndOf = (w) => w.getNativeWindowHandle().readBigUInt64LE();
const accent = (w, state, color = 0) =>
    swca(hwndOf(w), { Attrib: 19, pvData: { AccentState: state, AccentFlags: 2, GradientColor: color, AnimationId: 0 }, cbData: koffi.sizeof(ACCENT_POLICY) });

const STRIPES = `data:text/html,<body style="margin:0;background:repeating-linear-gradient(90deg,%23000 0 6px,%23fff 6px 12px)"></body>`;
const PAGE = `data:text/html,<body style="margin:0;background:transparent"><div style="position:fixed;left:20px;top:60px;width:120px;height:60px;background:%23208020"></div></body>`;

async function capture(name, bounds) {
    const display = screen.getPrimaryDisplay();
    const size = { width: display.size.width * display.scaleFactor, height: display.size.height * display.scaleFactor };
    const [source] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
    const image = source.thumbnail;
    writeFileSync(join(out, `${variant}-${name}.png`), image.toPNG());
    const bitmap = image.toBitmap(); // BGRA
    const width = image.getSize().width;
    const s = display.scaleFactor;
    // Sample a row band in the empty middle of the window (away from the green box and the title strip).
    const y = Math.round((bounds.y + bounds.height * 0.7) * s);
    const values = [];
    for (let x = Math.round((bounds.x + 200) * s); x < Math.round((bounds.x + bounds.width - 40) * s); x += 1) {
        const i = (y * width + x) * 4;
        values.push([bitmap[i + 2], bitmap[i + 1], bitmap[i]]);
    }
    const lum = values.map(([r, g, b]) => (r + g + b) / 3);
    const min = Math.min(...lum), max = Math.max(...lum);
    const mid = lum.filter((v) => v > 40 && v < 215).length / lum.length;
    log(name, JSON.stringify({ min, max, midShare: Number(mid.toFixed(2)), first: values.slice(0, 14) }));
    return { min, max, mid };
}

app.whenReady().then(async () => {
    log("os", os.release(), "electron", process.versions.electron, "gpu", JSON.stringify(app.getGPUFeatureStatus()));
    const display = screen.getPrimaryDisplay().workArea;
    const behind = new BrowserWindow({ ...display, frame: false, show: false, backgroundColor: "#ffffff" });
    await behind.loadURL(STRIPES);
    behind.show();

    const options = {
        width: 700, height: 500, x: display.x + 100, y: display.y + 100, show: false, backgroundColor: "#00000000",
        titleBarStyle: "hidden", titleBarOverlay: { color: "#00000000", symbolColor: "#ff0000", height: 36 },
    };
    if (variant === "A") options.transparent = true;
    if (["B", "B0", "B4", "Bx"].includes(variant)) options.backgroundMaterial = "acrylic";
    if (variant === "D") { options.backgroundMaterial = "acrylic"; delete options.titleBarStyle; delete options.titleBarOverlay; }
    const win = new BaseWindow(options);
    const view = new WebContentsView();
    view.setBackgroundColor("#00000000");
    win.contentView.addChildView(view);
    const layout = () => { const b = win.getContentBounds(); view.setBounds({ x: 0, y: 0, width: b.width, height: b.height }); };
    win.on("resize", layout);
    layout();
    await view.webContents.loadURL(PAGE);
    win.show();
    win.focus();
    await new Promise((r) => setTimeout(r, 1000));

    const state = variant === "B4" ? 4 : 3;
    if (variant === "Bx") extend(hwndOf(win), { l: -1, r: -1, t: -1, b: -1 });
    if (variant !== "B0") log("accent", accent(win, state, variant === "B4" ? 0x01000000 : 0));
    const style = Number(getLong(hwndOf(win), -16)), ex = Number(getLong(hwndOf(win), -20));
    log("style", style.toString(16), "thickframe", Boolean(style & 0x40000), "exstyle", ex.toString(16), "layered", Boolean(ex & 0x80000));
    await new Promise((r) => setTimeout(r, 1500));
    await capture("on", win.getBounds());

    // Off: no accent and a solid view.
    if (variant !== "B0") accent(win, 0);
    view.setBackgroundColor("#202030");
    win.setBackgroundColor("#202030");
    await new Promise((r) => setTimeout(r, 800));
    await capture("off", win.getBounds());

    // Stress: toggle 20 times, resize, maximize, minimize and restore.
    for (let i = 0; i < 20; i++) {
        accent(win, i % 2 ? 0 : state);
        view.setBackgroundColor(i % 2 ? "#202030" : "#00000000");
        await new Promise((r) => setTimeout(r, 50));
    }
    accent(win, state);
    view.setBackgroundColor("#00000000");
    win.setBackgroundColor("#00000000");
    win.setBounds({ width: 800, height: 560 });
    win.maximize();
    await new Promise((r) => setTimeout(r, 500));
    log("maximized", win.isMaximized());
    win.unmaximize();
    win.minimize();
    await new Promise((r) => setTimeout(r, 500));
    win.restore();
    await new Promise((r) => setTimeout(r, 1500));
    log("resizable", win.isResizable(), "bounds", JSON.stringify(win.getBounds()));
    await capture("after", win.getBounds());
    app.exit(0);
}).catch((error) => {
    console.error(error);
    app.exit(1);
});
