# Duo Optimize

Fixes for using Obsidian Mobile on a foldable phone (developed and tested on an iPhone Duo; the same issues exist on Android foldables such as Galaxy Fold and Pixel Fold).

## Features

- **Tap protection (touch slop)**: On mobile, the sidebar drawer follows your finger even for short taps and small movements, which makes the screen twitch and gets in the way of plugin UI on the left side. This plugin holds back move events until the horizontal travel passes a threshold (default 36 px), so deliberate swipes still open the sidebars while taps stay calm. There is no stock setting to disable the sidebar swipe; this is the middle ground.
- **Layout guard**: Obsidian picks the phone or tablet layout from the shortest screen dimension, and on foldables the choice can land wrong after opening or closing the device, leaving a mixed layout. The guard checks the body classes against the screen size after a resize and repairs them when they disagree (rate-limited so it never fights the app). A manual command, "Check and repair layout", is also available. An experimental option can lock the expectation to the phone layout.
- **Hideable tab bar + floating buttons**: The top tab bar can be hidden in the unfolded (tablet) layout for a cleaner reading view. A small button in the top-right toggles it: just below the tab bar while it is shown, and in the corner (inward of the sidebar button) while it is hidden, so it never overlaps the built-in buttons. Because hiding the tab bar also hides the built-in sidebar buttons, replacement sidebar buttons appear in the top-left and top-right corners while it is hidden. All floating buttons fade out while scrolling down and reappear on scroll up or back at the very top.
- **Tab title bar auto-off**: Optionally turns off the core "Show tab title bar" appearance setting at startup. If you turn it back on in the core settings, it stays on for that session; turning the plugin option off does not restore it.
- **Display scale**: A floating button in the top-right corner, next to the tab toggle button, opens a small panel with two sliders. The UI scale (60-110%, focused on shrinking) scales the whole interface — buttons, sidebars and text together, with the layout reflowing so more content fits on screen — unlike the core font size setting, which only changes text. Menus, modals and the floating buttons stay at stock size, so the controls are always reachable. The font scale then trims text only, relative to the UI scale: at UI 80% and font 100%, text ends up at 80% too, and the font slider adjusts it from there. The scale suspends itself while the device is folded, and for views whose touch handling breaks under scaling (canvas views such as Excalidraw, included by default; the panel can add the current view with one tap), and restores itself afterwards. The "Adjust display scale" command opens the same panel, and "Reset display scale" returns both sliders to 100% from the command palette.
- **Wide notes, margins kept**: On mobile, notes always use the full width of the screen in the editor and reading view, while keeping the original side margins — like turning the core "Readable line length" setting off, but with margins, and without affecting the desktop layout.
- **Per-device settings**: All settings are stored in per-device local storage and are never synced, so each device keeps its own values and your PC is never affected.

## Installation

Install from the Obsidian Community Plugins directory (Settings -> Community plugins -> Browse), or manually: copy `main.js` and `manifest.json` into `<your vault>/.obsidian/plugins/duo-optimize/` and enable the plugin.

## Known limits

- The layout guard works at the CSS class level. The workspace scaffolding that Obsidian builds at startup cannot be rebuilt by a plugin, so a mixed layout can occasionally need an app restart anyway.
- Canvas-based views (for example Excalidraw) convert touch positions in a way that breaks under any display scaling, so the display scale suspends itself for those view types instead of trying to correct their coordinates.
- The replacement sidebar buttons use the workspace API with a fallback to the core toggle commands.
- Tap protection is designed for one-finger touch gestures. Multi-touch and pen input are left untouched.

## Development

Plain JavaScript, no build step. The decision logic (gesture gate, layout checks, settings resolution, button visibility) is kept DOM-free and covered by small tests:

```
node tests/run.js
node tests/layout-tests.js
node tests/settings-tests.js
```

## License

MIT
