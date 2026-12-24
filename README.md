# Duo, Slightly Better

Formerly Duo Optimize. The plugin id is unchanged, so installs and settings carry over.

Two things for using Obsidian Mobile on a foldable phone (developed and tested on an iPhone Duo) that the app itself still does not do.

Since Obsidian 1.16, the app supports the iPhone Duo natively, with navigation in a vertical bar on the right. Earlier versions of this plugin patched the pre-1.16 experience (tap protection, a layout guard, a hideable tab bar with floating buttons, tab title bar auto-off, wide notes); 0.12.0 removed those and kept only the features below.

## Features

- **Display scale**: A floating button in the top-right, left of the vertical navigation bar, opens a small panel with two sliders. The UI scale (60-110%, focused on shrinking) scales the whole interface — buttons, sidebars and text together, with the layout reflowing so more content fits on screen — unlike the core font size setting, which only changes text. Menus, modals and the floating button stay at stock size, so the controls are always reachable. The font scale then trims text only, relative to the UI scale: at UI 80% and font 100%, text ends up at 80% too, and the font slider adjusts it from there. Folded and unfolded keep separate UI scale values, and the button and panel work in both layouts, editing whichever state the device is in. The scale suspends itself for views whose touch handling breaks under scaling (canvas views such as Excalidraw, included by default; the panel can add the current view with one tap), and restores itself afterwards. The "Adjust display scale" command opens the same panel, and "Reset display scale" returns every slider to 100% from the command palette.
- **Ribbon menu, back on the left**: The native foldable interface hides the ribbon menu that used to sit on the left in the unfolded layout. The native interface puts no ribbon element in the document at all, but the core still keeps the ribbon items (icon, title, callback). While unfolded, this plugin shows its own 44 px strip of buttons built from those items on the left, and the display scale reserves the strip's width so content shifts right instead of sliding under it. The strip stays up whether the left drawer is open or closed, and never touches the core's drawer layout. Folded, the ribbon stays hidden. The "Toggle ribbon menu (unfolded)" command switches it on the spot.
- **Per-device settings**: All settings are stored in per-device local storage and are never synced, so each device keeps its own values and your PC is never affected.

## Installation

Install from the Obsidian Community Plugins directory (Settings -> Community plugins -> Browse), or manually: copy `main.js` and `manifest.json` into `<your vault>/.obsidian/plugins/duo-optimize/` and enable the plugin.

## Known limits

- Canvas-based views (for example Excalidraw) convert touch positions in a way that breaks under any display scaling, so the display scale suspends itself for those view types instead of trying to correct their coordinates.
- The ribbon strip buttons are rebuilt from the core's ribbon items, so they carry the same icon, title and action, but not the original buttons' context menu or active-state styling. If a future core version removes the ribbon items entirely, the settings page diagnostics will say so, but the plugin cannot rebuild them.

## Development

Plain JavaScript, no build step. The decision logic (settings resolution, scale suspension, button fade, CSS composition) is kept DOM-free and covered by small tests:

```
node tests/settings-tests.js
```

## License

MIT
