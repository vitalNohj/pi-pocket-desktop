/**
 * Windows 10: a guard against a start that crashes each time it turns the blur on (src/main/window/windows-blur.ts).
 *
 * Just before the blur turns on, a small file is written next to the settings. Once the window has shown with it for
 * SETTLE_MS, or the app quits the usual way, the file goes. A file still there at the next start means the app went
 * down while the blur was new: that start turns the setting off, keeps the window solid, and says why on the setting.
 * The person can turn it on again.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";

/** How long the window shows with the blur before the blur counts as safe. */
export const SETTLE_MS = 10_000;

export interface GuardFs {
    exists: (file: string) => boolean;
    write: (file: string) => void;
    remove: (file: string) => void;
}

export interface GuardTimers {
    set: (run: () => void, ms: number) => unknown;
    clear: (timer: unknown) => void;
}

const realFs: GuardFs = {
    exists: (file) => existsSync(file),
    write: (file) => writeFileSync(file, `${new Date().toISOString()}\n`),
    remove: (file) => rmSync(file, { force: true }),
};

const realTimers: GuardTimers = {
    set: (run, ms) => setTimeout(run, ms).unref(),
    clear: (timer) => clearTimeout(timer as NodeJS.Timeout | undefined),
};

export interface BlurGuard {
    /** At start: whether the last run went down while the blur was new. Clears the file. */
    crashedLastTime: () => boolean;
    /** The blur turns on now. */
    starting: () => void;
    /** The window shows. */
    shown: () => void;
    /** The app quits the usual way. */
    settled: () => void;
}

export function blurGuard(file: string, fs: GuardFs = realFs, timers: GuardTimers = realTimers): BlurGuard {
    let shown = false;
    let pending = false;
    let timer: unknown;

    // A file that cannot be written or removed only means no guard; it must not take the window down with it.
    const quietly = (run: () => void): void => {
        try {
            run();
        } catch {
            // See above.
        }
    };

    function settled(): void {
        timers.clear(timer);
        timer = undefined;

        if (pending) {
            pending = false;
            quietly(() => fs.remove(file));
        }
    }

    function arm(): void {
        timers.clear(timer);
        timer = timers.set(settled, SETTLE_MS);
    }

    return {
        crashedLastTime: () => {
            let crashed = false;

            quietly(() => {
                crashed = fs.exists(file);

                if (crashed) {
                    fs.remove(file);
                }
            });

            return crashed;
        },
        starting: () => {
            if (!pending) {
                pending = true;
                quietly(() => fs.write(file));
            }

            if (shown) {
                arm();
            }
        },
        shown: () => {
            shown = true;

            if (pending && timer === undefined) {
                arm();
            }
        },
        settled,
    };
}
