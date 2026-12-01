import { strict as assert } from "node:assert";
import { test } from "node:test";
import { windowHandle, windowsBlur, type LoadKoffi } from "../main/window/windows-blur";
import { blurGuard, SETTLE_MS, type GuardFs } from "../main/window/blur-guard";

/** A koffi that records the one call the blur makes, and answers as told. */
function fakeKoffi(answer: () => unknown, missing = false) {
    const calls: { convention: string; name: string; handle: bigint; data: unknown }[] = [];
    let loads = 0;
    const koffi = {
        load: (name: string) => {
            loads++;
            assert.equal(name, "user32.dll");

            return {
                func: (convention: string, name: string, result: string, args: unknown[]) => {
                    if (missing) throw new Error(`Cannot find function '${name}' in shared library`);
                    assert.equal(result, "bool");
                    assert.equal(args.length, 2);

                    return (handle: bigint, data: unknown) => {
                        calls.push({ convention, name, handle, data });

                        return answer();
                    };
                },
            };
        },
        struct: (name: string, members: object) => ({ name, members }),
        pointer: (type: unknown) => ({ pointer: type }),
        sizeof: () => 16,
    };

    return { load: (() => koffi) as unknown as LoadKoffi, calls, loads: () => loads };
}

const HANDLE = Buffer.from([0x34, 0x12, 0, 0, 0, 0, 0, 0]);

test("blur-behind: accent 3 with all borders on, accent 0 off, through WCA_ACCENT_POLICY", () => {
    const koffi = fakeKoffi(() => true);
    const blur = windowsBlur(koffi.load);

    assert.equal(blur.set(HANDLE, true), true);
    assert.equal(blur.set(HANDLE, false), true);
    assert.equal(blur.failure(), undefined);
    assert.equal(koffi.loads(), 1);
    assert.deepEqual(koffi.calls.map((call) => [call.convention, call.name, call.handle]), [
        ["__stdcall", "SetWindowCompositionAttribute", 0x1234n],
        ["__stdcall", "SetWindowCompositionAttribute", 0x1234n],
    ]);
    assert.deepEqual(koffi.calls[0]!.data, {
        Attrib: 19,
        pvData: { AccentState: 3, AccentFlags: 2, GradientColor: 0, AnimationId: 0 },
        cbData: 16,
    });
    assert.deepEqual(koffi.calls[1]!.data, {
        Attrib: 19,
        pvData: { AccentState: 0, AccentFlags: 0, GradientColor: 0, AnimationId: 0 },
        cbData: 16,
    });
});

test("koffi loads only at the first call", () => {
    const koffi = fakeKoffi(() => true);
    const blur = windowsBlur(koffi.load);

    assert.equal(koffi.loads(), 0);
    blur.set(HANDLE, true);
    assert.equal(koffi.loads(), 1);
});

test("a koffi that cannot load, a missing function, FALSE, or a throw: false and a reason, never a throw", () => {
    const unloadable = windowsBlur(() => {
        throw new Error("Cannot find module 'koffi'");
    });

    assert.equal(unloadable.set(HANDLE, true), false);
    assert.match(unloadable.failure() ?? "", /could not load SetWindowCompositionAttribute: Cannot find module 'koffi'/);

    const missing = windowsBlur(fakeKoffi(() => true, true).load);

    assert.equal(missing.set(HANDLE, true), false);
    assert.match(missing.failure() ?? "", /Cannot find function/);

    const refused = windowsBlur(fakeKoffi(() => false).load);

    assert.equal(refused.set(HANDLE, true), false);
    assert.equal(refused.failure(), "SetWindowCompositionAttribute returned FALSE (on)");

    const thrown = windowsBlur(fakeKoffi(() => {
        throw new TypeError("Unexpected value");
    }).load);

    assert.equal(thrown.set(HANDLE, true), false);
    assert.equal(thrown.failure(), "SetWindowCompositionAttribute failed: Unexpected value");
});

test("an HWND from a pointer-sized buffer", () => {
    assert.equal(windowHandle(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0x80])), 0x8000000000000001n);
    assert.equal(windowHandle(Buffer.from([0x78, 0x56, 0x34, 0x12])), 0x12345678n);
});

function fakeFs(present = false) {
    const files = new Set<string>(present ? ["/data/transparency-pending"] : []);
    const fs: GuardFs = {
        exists: (file) => files.has(file),
        write: (file) => void files.add(file),
        remove: (file) => void files.delete(file),
    };

    return { fs, files };
}

function fakeTimers() {
    const pending = new Map<number, { run: () => void; ms: number }>();
    let next = 0;

    return {
        timers: {
            set: (run: () => void, ms: number) => {
                pending.set(++next, { run, ms });

                return next;
            },
            clear: (timer: unknown) => void pending.delete(timer as number),
        },
        fire: () => {
            for (const [id, { run }] of [...pending]) {
                pending.delete(id);
                run();
            }
        },
        pending,
    };
}

test("the crash guard: the file is there while the blur is new, and goes once the window showed with it", () => {
    const { fs, files } = fakeFs();
    const time = fakeTimers();
    const guard = blurGuard("/data/transparency-pending", fs, time.timers);

    assert.equal(guard.crashedLastTime(), false);
    guard.starting(); // The settings apply while the window is still hidden.
    assert.equal(files.has("/data/transparency-pending"), true);
    assert.equal(time.pending.size, 0);
    guard.shown();
    assert.deepEqual([...time.pending.values()].map((each) => each.ms), [SETTLE_MS]);
    time.fire();
    assert.equal(files.size, 0);

    // Turned on again later: the same again.
    guard.starting();
    assert.equal(files.size, 1);
    time.fire();
    assert.equal(files.size, 0);
});

test("the crash guard: a file left by the last run means it went down; a usual quit leaves none", () => {
    const left = fakeFs(true);
    const guard = blurGuard("/data/transparency-pending", left.fs, fakeTimers().timers);

    assert.equal(guard.crashedLastTime(), true);
    assert.equal(left.files.size, 0);
    assert.equal(guard.crashedLastTime(), false);

    const quit = fakeFs();
    const quitting = blurGuard("/data/transparency-pending", quit.fs, fakeTimers().timers);

    quitting.starting();
    quitting.settled();
    assert.equal(quit.files.size, 0);
});

test("the crash guard never throws when the file cannot be written", () => {
    const broken: GuardFs = {
        exists: () => {
            throw new Error("EACCES");
        },
        write: () => {
            throw new Error("EACCES");
        },
        remove: () => {
            throw new Error("EACCES");
        },
    };
    const guard = blurGuard("/data/transparency-pending", broken, fakeTimers().timers);

    assert.equal(guard.crashedLastTime(), false);
    guard.starting();
    guard.shown();
    guard.settled();
});
