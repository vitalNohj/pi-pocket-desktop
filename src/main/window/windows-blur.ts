/**
 * Windows 10, and Windows 11 before 22H2: the system's blur behind a window, through user32's
 * SetWindowCompositionAttribute (WCA_ACCENT_POLICY, ACCENT_ENABLE_BLURBEHIND). Electron's backdrop materials need
 * Windows 11 22H2, so it has no way of its own there.
 *
 * The function is not documented, but it has been in user32 since Windows 7, and Windows Terminal,
 * electron-acrylic-window, mica-electron, and Pi Pocket's own Windows app use it the same way. Blur-behind, not the
 * acrylic accent: acrylic lags while the window moves on Windows 10 1903 and newer, and on the test runner it stopped
 * working after it was turned off and on.
 *
 * koffi (a C interface for Node, with its compiled parts for every system in the package) calls it, so the app needs
 * no native build. It is loaded only here, only when it is first needed, and every call is guarded: a failure only
 * means no blur.
 */

const WCA_ACCENT_POLICY = 19;
const ACCENT_DISABLED = 0;
const ACCENT_ENABLE_BLURBEHIND = 3;
/** Draw the blur under all four borders too. */
const ACCENT_FLAGS_ALL_BORDERS = 2;

/** Turns the blur on or off for one window: false when it could not. */
export type SetBlur = (handle: Buffer, on: boolean) => boolean;

/** What loads koffi. A parameter so the tests can give a fake. */
export type LoadKoffi = () => typeof import("koffi");

/**
 * The blur, or the reason there is none. Loads koffi and looks the function up once, at the first call; the result,
 * good or bad, stays for the run.
 */
export function windowsBlur(load: LoadKoffi = () => require("koffi") as typeof import("koffi")): { set: SetBlur; failure: () => string | undefined } {
    let call: ((handle: bigint, on: boolean) => boolean) | undefined;
    let failure: string | undefined;

    function bind(): void {
        if (call !== undefined || failure !== undefined) {
            return;
        }

        try {
            const koffi = load();
            const user32 = koffi.load("user32.dll");
            const policy = koffi.struct("PI_POCKET_ACCENT_POLICY", {
                AccentState: "int",
                AccentFlags: "int",
                GradientColor: "uint32_t",
                AnimationId: "int",
            });
            const data = koffi.struct("PI_POCKET_WINDOWCOMPOSITIONATTRIBDATA", {
                Attrib: "int",
                pvData: koffi.pointer(policy),
                cbData: "size_t",
            });
            const size = koffi.sizeof(policy);
            const set = user32.func("__stdcall", "SetWindowCompositionAttribute", "bool", ["uintptr_t", koffi.pointer(data)]);

            call = (handle, on) =>
                set(handle, {
                    Attrib: WCA_ACCENT_POLICY,
                    pvData: {
                        AccentState: on ? ACCENT_ENABLE_BLURBEHIND : ACCENT_DISABLED,
                        AccentFlags: on ? ACCENT_FLAGS_ALL_BORDERS : 0,
                        GradientColor: 0,
                        AnimationId: 0,
                    },
                    cbData: size,
                }) === true;
        } catch (error) {
            failure = `could not load SetWindowCompositionAttribute: ${message(error)}`;
        }
    }

    return {
        set: (handle, on) => {
            bind();

            if (call === undefined) {
                return false;
            }

            try {
                if (call(windowHandle(handle), on)) {
                    return true;
                }

                failure = `SetWindowCompositionAttribute returned FALSE (${on ? "on" : "off"})`;
            } catch (error) {
                failure = `SetWindowCompositionAttribute failed: ${message(error)}`;
            }

            return false;
        },
        failure: () => failure,
    };
}

/** An HWND from Electron's `getNativeWindowHandle()`: pointer-sized, little-endian. */
export function windowHandle(handle: Buffer): bigint {
    return handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
