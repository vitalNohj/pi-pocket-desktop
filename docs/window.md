# The window

## No title bar

Pi Pocket runs to the window's top edge, and only what sits under the window's buttons makes room for them: on macOS
the sidebar starts a little lower and the conversation keeps its whole height. On Windows and Linux the buttons sit at
the top right instead, and the tiled window under them is notched around them: its border goes down and around the
buttons rather than under them.

The app tells the page where the buttons are through the
[Window Controls Overlay](https://developer.mozilla.org/en-US/docs/Web/API/Window_Controls_Overlay_API), the web's own
standard for it. An older Pi Pocket gets a plain band as tall as the buttons. Drag the window by the bar beside them.
**Desktop Settings → Window → Title bar → System** brings back the normal title bar, after a restart. On Windows and
Linux, **Show menu bar** keeps the menu bar showing; when it is hidden, press Alt to show it.

### On macOS

The window's buttons sit over the sidebar, so the panels on the right need no room for them.

|                                                                                                                  |                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| <img src="images/mac-menu.png" alt="On macOS, the session menu against the window's right edge" width="100%" />  | <img src="images/mac-people.png" alt="On macOS, the People panel beside the conversation" width="100%" />        |
| The session menu.                                                                                                | The People panel (Discuss opens it).                                                                            |
| <img src="images/mac-files.png" alt="On macOS, the Files and Changes panel beside the conversation" width="100%" /> |                                                                                                              |
| Files and Changes beside the conversation.                                                                       |                                                                                                                 |

### On Windows

The same window on Windows 11, taken in the app there against the demo server.

A right-click on a bar opens the app's own menu, as it does anywhere else in Pi Pocket. Windows' own window menu
(Restore, Move, Size, Minimize, Maximize, Close) opens with Alt+Space.

<img src="images/windows.png" alt="Pi Pocket on Windows 11: minimize, maximize, and close at the top right, with the conversation's border notched around them" width="100%" />

|                                                                                                                                                       |                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="images/win-menu.png" alt="On Windows, the session menu opens against the window's right edge, below the window's buttons" width="100%" />   | <img src="images/win-people.png" alt="On Windows, the People panel beside the conversation, its close button clear of the window's buttons" width="100%" /> |
| The session menu opens against the right edge, below the buttons.                                                                                     | The People panel (Discuss opens it): its close button keeps clear of the buttons.                                                                       |
| <img src="images/win-files.png" alt="On Windows, the Files and Changes panel beside the conversation" width="100%" />                                 | <img src="images/win-settings.png" alt="Desktop Settings on Windows, with the window's buttons at the top right" width="100%" />                          |
| Files and Changes beside the conversation.                                                                                                            | Desktop Settings.                                                                                                                                       |

On Windows the tray menu is drawn by the app, in the Windows look or in your Pi Pocket theme (**Desktop Settings →
Appearance → Tray menu style**).

### On Linux

The same window on Linux (X11), where the buttons also sit at the top right.

<img src="images/linux.png" alt="Pi Pocket on Linux: the session list on the left, a conversation on the right, and the conversation's border notched around minimize, maximize, and close" width="100%" />

|                                                                                                                                                     |                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="images/linux-menu.png" alt="On Linux, the session menu opens against the window's right edge, below the window's buttons" width="100%" />   | <img src="images/linux-people.png" alt="On Linux, the People panel beside the conversation, its close button clear of the window's buttons" width="100%" /> |
| The session menu opens against the right edge, below the buttons.                                                                                   | The People panel (Discuss opens it): its close button keeps clear of the buttons.                                                                     |
| <img src="images/linux-files.png" alt="On Linux, the Files and Changes panel beside the conversation" width="100%" />                               | <img src="images/linux-settings.png" alt="Desktop Settings on Linux, with the window's buttons at the top right" width="100%" />                        |
| Files and Changes beside the conversation.                                                                                                          | Desktop Settings.                                                                                                                                     |

## More than one window

Open **New Window** from the File menu, the tray, the macOS Dock menu, or with **Ctrl+Shift+N** (**⌘⇧N** on macOS).
It opens the session list on the same server, with the same sign-in. Open a session in each window to keep them side
by side. **Ctrl+N** (**⌘N**) starts a session in the window you used last.

In the View menu, **Reload** and **Developer tools** act on the window in front. Desktop Settings always opens in the main window. The global shortcut and **Open Pi Pocket** in the tray still show
or hide that window. Connection checks and recovery notices stay there too. Other windows have the same title bar,
background, theme, downloads, and dictation.

An extra window closes when you close it. Closing the main window hides it while another window is open, or minimizes
it if there is no tray. With **Close to tray** off, the app quits once you have closed every window: the main window,
then the last extra one. A main window that you only minimized, or hid with the shortcut, keeps the app running. With
**Close to tray** on, the app stays in the tray. **Quit** closes every window. Extra windows do not save their size or place.

A network drop leaves extra windows open. Their pages reconnect when the server returns. A page that failed to load
reloads when the main window finds the server again. Switching to another server, or between **This computer** and
**Another server**, closes extra windows from the previous server. If this computer's server stops and will not
restart by itself, its extra windows close too.

## Transparency

Turn on **Transparency** in **Desktop Settings → Appearance** for a see-through background, and set the **Opacity**
from 0% to 100%. Menus, sheets, and cards stay solid, so text stays readable.

- **macOS:** the system's blur (vibrancy). **Blur** picks its material.
- **Windows 11 (22H2 or newer):** Acrylic or Mica.
- **Windows 10, and Windows 11 before 22H2:** the Windows blur, with no choice of material. Turning it on takes a
  restart (the settings screen offers one); turning it off works at once. If Windows refuses it, the setting says
  so and the window stays solid. If the app closes within 10 seconds of turning it on, the next start turns it off
  and says why.
- **Linux:** turning it on takes a restart (the settings screen offers one). Your compositor does the blur: on
  Hyprland, `decoration:blur`; on KDE, the Blur effect. GNOME shows it see-through, without blur.

<img src="images/win-see-through.png" alt="Pi Pocket on Windows 11 with Transparency on (Acrylic): the desktop's colors show through, blurred" width="100%" />

On Windows 11, with Acrylic.

## It follows your theme

Change the theme in Pi Pocket and the app follows: the settings screen, the window's own background, the right-click
menu, and the tray's π. It remembers the colors, so the next start looks right before the server answers.

## Links, spelling, and files

- **Session links stay in the window.** A link to another session opens it in the same window; ⌘-click, Ctrl-click, or
  Shift-click opens a new window. Other websites open in your browser. **Desktop Settings → Window → Links to Pi Pocket
  pages** chooses whether the server's other pages, such as artifacts, open in an app window or in your browser.
- **Spell check** in every text box, with suggestions in the right-click menu.
- **Download to this computer:** a file of a session on the server can be saved here from the file viewer's
  **Download** button, or with Cmd+click (Ctrl+click) on its path in a reply when the existing file-manager action is
  not offered. Its plain download link goes straight to **Downloads**, without a save dialog, and shows in Finder,
  Explorer, or the Linux file manager. Existing files are not replaced. This works without a file-saving bridge
  capability; older servers fall back to the same download link. Downloads from other pages or frames keep their save
  dialog. Sessions on runners keep their existing actions.
- **Back and Forward:** mouse Back and Forward, Alt+Left and Alt+Right (Cmd+[ and Cmd+] on a Mac), and macOS swipes
  move back and forward in Pi Pocket, and between Pi Pocket and Desktop Settings.
