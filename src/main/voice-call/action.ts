// Actions for the Voice Call card.
import { join } from "node:path";
import { dialog, shell } from "electron";
import type { VoiceCallAction } from "../../shared/types";
import { MODULE } from "./voice-call";
import { state as appState } from "../app/state";

export const VOICE_CALL_ACTIONS: readonly VoiceCallAction[] = ["install", "remove", "show-folder", "open-page"];

export async function voiceCallAction(action: VoiceCallAction): Promise<void> {
    const state = appState.gui!;
    const extension = state.voiceCall!;

    switch (action) {
        case "install":
            await extension.install();
            break;
        case "show-folder":
            shell.showItemInFolder(join(extension.state().folder, MODULE));
            break;
        case "open-page":
            // The pinned commit's source on GitHub: built in the main process, never a link from the page.
            void shell.openExternal(extension.state().page);
            break;
        case "remove": {
            // Look at the folder now. Not the app's own copy: refused at once, with the reason in the card, and nothing to confirm.
            await extension.refresh();

            // The copy and the data folder that the owner confirms; Remove acts on nothing else.
            const confirmed = extension.removal();

            if (confirmed === undefined) {
                await extension.remove();
                break;
            }

            const { response } = await dialog.showMessageBox(state.window, {
                type: "warning",
                message: "Remove Voice Call?",
                detail: "This turns Voice Call off and removes the files this app downloaded. Speech engines that you set up in its panel stay in Pi Pocket's data folder until you remove them there.",
                buttons: ["Remove", "Cancel"],
                defaultId: 1,
                cancelId: 1,
            });

            if (response === 0) {
                await extension.remove(confirmed);
            }

            break;
        }
    }
}
