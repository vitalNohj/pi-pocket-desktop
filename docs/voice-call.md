# Voice Call (experimental)

This is an experimental feature. It can still change.

**Voice Call**, in **Desktop Settings → Server → Extensions**, downloads [Voice Call](https://github.com/vitalNohj/pi-pocket-voice-call) into the Pi Pocket that the app runs on this computer. Voice Call adds a phone button by the message box. You talk with a fast talker model, which answers aloud. It can send your requests to Pi as your own messages, or stop Pi's run. It does this only in the session that the tab shows, and only while the call is open.

## What Download does

- It downloads the same package as the extension gallery's **Voice Call** entry: the repository `vitalNohj/pi-pocket-voice-call` at commit `daf73d4d2290a9c86c164eaf84ea725aca83695f`. The package has 9 files (102,775 bytes): `voice-call.ts` and the `voice-call/` folder. The app pins each file's size and SHA-256 hash, in `src/main/voice-call/voice-call.ts`. A test checks that the pin is the gallery's.
- Each file comes from `raw.githubusercontent.com` at the pinned commit, never from a branch. The app does not follow redirects and does not send cookies. It stops a file that is larger than its pin. It checks each file against its SHA-256 before anything in Pi Pocket's `extensions` folder changes. If one file fails, nothing is installed.
- It installs Voice Call **off**. First, a module that does nothing holds the name `voice-call.ts`, and the app asks Pi Pocket to turn it off. Pi Pocket must confirm that it is off. Only then does the app put the checked files in place. If Pi Pocket does not confirm, nothing is installed.
- It does not use the microphone, download speech engines, or ask for keys. Voice Call does that itself, only after you turn it on in Pi Pocket. The browser asks for the microphone when you start a call. Speech engines (up to about 294 MB) download only when you tap **Set up** on an engine in the call's panel. They go into Pi Pocket's data folder, in `voice-call/`.
- Voice Call needs Pi Pocket 0.34.0 or later from [vitalNohj/pi-pocket](https://github.com/vitalNohj/pi-pocket). The card does not offer Download for an older Pi Pocket.

To turn it on: in Pi Pocket, open **Menu → Extensions**, read **voice-call**, and turn it on. The desktop app has no on or off button for it.

## Copies the app did not make

The app replaces or removes only a copy that it downloaded itself, and only while each file is exactly as it wrote it. It records the copy's commit and hashes in `voice-call/installs.json` in the app's own data folder, for each Pi Pocket data folder.

- **A copy from the extension gallery** (with `voice-call.gallery.json` beside it): the card says **Installed from the extension gallery**. Manage it in **Menu → Extensions**.
- **A copy put there by hand**, or anything named `voice-call.ts`, `voice-call.js`, `voice-call.mjs`, or `voice-call/`: the card says **Installed outside this app** and names it.
- **The app's own copy, edited since**: the card says that its files changed. The app does not replace or remove it.

In each case, Download and Remove do nothing, and the card says why.

## Update and Remove

- A newer app can pin a newer package. Then the card shows **Update**. An update turns Voice Call off, moves the old files aside, and puts the new ones in place. You turn it on again in Pi Pocket.
- Before an install, an update, or a removal changes anything, the app records it: the exact folders it makes (their names start with `_`, so Pi Pocket does not load them) and the hashes of the copy it puts in. If the action fails, or the app or the computer stops, the app ends or undoes it at once or on its next look: nothing for a first install, the old copy for an update, and nothing for a removal. It touches only the folders it recorded, and only files whose hashes it checks. A folder that only looks like one of its own stays as it is. If it cannot prove the files are its own, it leaves them, and the card says that the earlier action did not end.
- Download keeps the Pi Pocket data folder and server that it started with. If Pi Pocket restarts with another data folder during the download, nothing is installed. While Pi Pocket turns Voice Call off, the app waits, then checks the folder again: a file edited in that time, or another Voice Call that appeared, stops the action, and nothing is replaced or removed.
- **Remove** asks first. It turns Voice Call off and removes `voice-call.ts` and `voice-call/`. Speech engines that you set up stay in Pi Pocket's data folder. Remove them in the call's panel first if you want that space back.

## Another server

The app cannot install on a remote server. With **Another server** chosen in Settings, the card shows two ways to do it on that server:

- In that server's Pi Pocket, open **Menu → Extensions → Find extensions** and install **Voice Call**. This is the same package.
- On Linux or macOS, run the card's command on that server. It downloads the pinned files to a temporary folder, checks each SHA-256, and only then moves them into `~/.pi-pocket/extensions`. It stops if any Voice Call name is there already, both before the download and again before it moves the files in. It makes the `voice-call` folder new and links the module in, so it never replaces or nests into a name that is taken. Change `~/.pi-pocket` if the server uses another data folder.

Then turn on **voice-call** in that server's **Menu → Extensions**.
