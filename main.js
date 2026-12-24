'use strict';

/*
 * Duo, Slightly Better (formerly Duo Optimize)
 *
 * Two things for using Obsidian Mobile on a foldable phone that the
 * app itself still does not do:
 *
 * 1. Display scale
 *    A floating button in the top-right opens a small panel with two
 *    sliders. The UI scale grows the app container's layout box to
 *    the window size divided by the scale (plain pixels, computed in
 *    JS, set inline with !important) and scales the rendered result
 *    back with a transform, so elements and text grow or shrink
 *    together and the layout reflows into the extra room — content
 *    below the fold comes into view (unlike the core font size
 *    setting, which only changes text). CSS zoom was tried first and
 *    abandoned: measured on device, viewport units inside the
 *    zoomed element resolve in zoomed units, so a height
 *    compensation divided by the scale cancelled itself out and the
 *    bottom gap never moved; zooming the body was worse, swinging
 *    the core's JS-driven layout wildly. A transform changes no
 *    JS-visible window metric, so the core stays calm; menus, modals
 *    and this plugin's own button and panel live outside the
 *    container, so they stay at stock size and reachable, and a
 *    "Reset display scale" command offers a way back from the
 *    command palette. The range focuses on shrinking (60-110%).
 *    The font scale then trims text only, on top of the UI scale:
 *    the core font size variables are measured in real pixels with a
 *    probe element and rewritten, multiplied, in a style element
 *    with !important, so the core cannot override them back. At UI
 *    80% and font 100%, the text ends up at 80% too, and the font
 *    slider adjusts it from there. Folded and unfolded keep
 *    separate UI scale values, and the panel edits whichever state
 *    the device is in. The scale suspends itself, without touching
 *    the chosen value, while a view type from the
 *    unscaled list is active — canvas drawing views such as
 *    Excalidraw convert pointer positions assuming the rendered and
 *    layout sizes match, so touches land offset under a transform;
 *    text views convert from the rendered rect and are unaffected.
 *    Excalidraw is on the list by default, and the scale panel can
 *    add the current view's type with one tap.
 *
 * 2. Ribbon menu, back on the left
 *    Since Obsidian 1.16 the app supports the iPhone Duo natively,
 *    with navigation in a vertical bar on the right — and the
 *    ribbon menu that used to sit on the left in the unfolded
 *    layout is gone. Verified on device: the native interface puts
 *    no .workspace-ribbon element in the document at all (body
 *    keeps is-phone and gains is-fold-open); the ribbon object
 *    survives with its buttons, its element connected inside the
 *    left drawer while the drawer is open and detached while it is
 *    closed. So while unfolded, this plugin shows its own 44 px
 *    left strip of buttons built from the core's ribbon items
 *    (icon, title, callback), and the display scale reserves the
 *    strip's width so content shifts right instead of sliding
 *    under it. The strip stays up whether the drawer is open or
 *    closed, and never touches the core's drawer DOM. Folded, the
 *    ribbon stays hidden: there is no room for it.
 *
 * Earlier versions also carried tap protection, a layout guard, a
 * hideable tab bar with floating buttons, tab title bar auto-off
 * and wide notes. Obsidian 1.16's native Duo support covers the
 * ground those features were patching, and the layout guard in
 * particular fought the new interface, so 0.12.0 removed them and
 * kept only the two features above.
 *
 * Folded vs unfolded is judged from the window size (shortest side
 * at or above 600 px counts as unfolded), not from the core's body
 * classes: the native Duo interface no longer marks the unfolded
 * layout the way the old tablet layout did.
 *
 * Settings are stored per device (localStorage) and never synced, so
 * each device keeps its own values and your PC is never affected.
 * On first run, values from the old data.json (synced) are migrated.
 */

// Allow tests to load the pure logic without the Obsidian API present.
let ObsidianApi = {};
try {
  ObsidianApi = require('obsidian');
} catch (e) {
  ObsidianApi = {
    Plugin: class {},
    PluginSettingTab: class {},
    Setting: class {},
    Notice: class {},
    Platform: {},
    setIcon: () => {},
  };
}
const { Plugin, PluginSettingTab, Setting, Notice, Platform, setIcon } = ObsidianApi;

const LOCAL_SETTINGS_KEY = 'duo-optimize:settings';
// Settings key used before the rename from "iPhone Duo Optimize"; read once as a fallback
const LEGACY_LOCAL_SETTINGS_KEY = 'iphone-duo-optimize:settings';
// Body class the plugin toggles to show the ribbon menu (see buildCustomCss)
const RIBBON_BODY_CLASS = 'duo-optimize-ribbon';
// Width (px) of the plugin's own ribbon strip; the display scale
// reserves this much room on the left while the strip is shown
const RIBBON_STRIP_WIDTH = 44;
// Shortest window side (px) at or above which the device counts as unfolded
const UNFOLDED_MIN_DIMENSION = 600;

const DEFAULT_SETTINGS = {
  // Show the ribbon menu on the left while unfolded
  showRibbon: true,
  // Display scale: factor for the whole interface (1 = stock),
  // kept separately for the unfolded and folded layouts
  uiScale: 1,
  uiScaleFolded: 1,
  // Font scale: text-only trim relative to the UI scale (1 = follows the UI scale)
  fontScale: 1,
  // Show the floating button that opens the display scale panel
  showScaleButton: true,
  // View types that always run at 100% while active (their pointer
  // handling misplaces touches under the transform scale)
  unscaledViewTypes: ['excalidraw'],
  // One-time scale reset marker (see loadSettings); '' = not done yet
  scaleResetFor: '',
};

// --- Settings resolution (pure function; verified by tests/settings-tests.js) ---
// Per-device values win; otherwise migrate the old synced data.json once.
function resolveSettings(local, synced) {
  if (local && typeof local === 'object') {
    return Object.assign({}, DEFAULT_SETTINGS, local);
  }
  return Object.assign({}, DEFAULT_SETTINGS, synced || {});
}

// Drop keys from older versions (removed features) so the stored
// settings stay exactly the current shape.
function pruneSettings(settings) {
  const out = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    out[key] = settings[key];
  }
  return out;
}

// Whether the window size counts as unfolded (the wide layout with
// room for the ribbon and the display scale).
function isUnfoldedSize(minDimension) {
  return minDimension >= UNFOLDED_MIN_DIMENSION;
}

// Decide whether the floating scale button shows or hides from scroll
// movement. Always show at the very top; hide on scroll down; show
// on scroll up.
function scrollButtonAction(lastTop, top, topThreshold = 4, delta = 2) {
  if (top <= topThreshold) return 'show';
  if (lastTop == null) return 'keep';
  if (top - lastTop > delta) return 'hide';
  if (lastTop - top > delta) return 'show';
  return 'keep';
}

// --- Display scale helpers (pure functions; verified by tests/settings-tests.js) ---
const UI_SCALE_MIN = 0.6;
// The point of the feature is shrinking the interface to fit more on
// screen; only a little enlargement headroom is kept, so the layout
// cannot spill far off screen.
const UI_SCALE_MAX = 1.1;
const FONT_SCALE_MIN = 0.8;
const FONT_SCALE_MAX = 1.2;

// Core font size variables the font scale multiplies
const FONT_VARIABLES = [
  '--font-ui-smaller',
  '--font-ui-small',
  '--font-ui-medium',
  '--font-ui-large',
  '--font-ui-larger',
  '--font-text-size',
];

function clampScale(value, min, max) {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 1;
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
}

function clampUiScale(value) {
  return clampScale(value, UI_SCALE_MIN, UI_SCALE_MAX);
}

function clampFontScale(value) {
  return clampScale(value, FONT_SCALE_MIN, FONT_SCALE_MAX);
}

// The font size the reader actually sees: the UI scale grows or shrinks
// the text along with everything else, and the font scale trims text
// only, on top of that.
function effectiveFontPercent(uiScale, fontScale) {
  return Math.round(clampUiScale(uiScale) * clampFontScale(fontScale) * 100);
}

// The scale actually applied. Folded and unfolded keep separate
// values; the phone layout uses its own. It suspends to 100% for
// views whose pointer handling assumes the rendered and layout
// sizes match (canvas drawing views such as Excalidraw misplace
// touches under the transform scale), per the unscaled list. The
// user's chosen scales are kept in settings throughout, so leaving
// the view brings the scale back on its own.
function effectiveUiScale({ uiScale, uiScaleFolded, phoneLayout, activeViewType, unscaledViewTypes }) {
  const base = clampUiScale(phoneLayout ? uiScaleFolded : uiScale);
  if (base === 1) return 1;
  if (
    activeViewType &&
    Array.isArray(unscaledViewTypes) &&
    unscaledViewTypes.includes(activeViewType)
  ) {
    return 1;
  }
  return base;
}

// Parse the settings text field for the unscaled view type list:
// comma-separated, trimmed, duplicates dropped.
function parseViewTypeList(text) {
  if (typeof text !== 'string') return [];
  const seen = new Set();
  const out = [];
  for (const part of text.split(',')) {
    const value = part.trim();
    if (value && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

// Compose the plugin's single style element: the ribbon menu rule
// (scoped to the body class the plugin toggles, so it only applies
// while unfolded with the setting on) and the font scale (measured
// base sizes, multiplied, with !important so the core cannot
// override them back). The style element always has content, so it
// exists whenever the plugin is loaded.
function buildCustomCss({ fontBases, fontScale }) {
  const parts = [];
  // The core hides the ribbon in the native Duo interface; the
  // element and its icons are still in the DOM. Force it back into
  // view as the left vertical strip. !important so the core's
  // hiding rule cannot win on specificity.
  // display alone was not enough on the native interface: the
  // ribbon also collapses to zero width / transparent / shifted
  // out, so pin the whole box back to a usable left strip.
  parts.push(
    `body.${RIBBON_BODY_CLASS} .workspace-ribbon { display: flex !important; flex-direction: column; visibility: visible !important; opacity: 1 !important; width: var(--ribbon-width, 44px) !important; min-width: 44px !important; max-width: 44px !important; flex: 0 0 auto !important; transform: none !important; position: relative !important; z-index: 5 !important; pointer-events: auto !important; }`,
    `body.${RIBBON_BODY_CLASS} .workspace-ribbon .side-dock-actions, body.${RIBBON_BODY_CLASS} .workspace-ribbon .side-dock-settings { display: flex !important; flex-direction: column; visibility: visible !important; opacity: 1 !important; }`,
    // The native interface adds view-content padding that also
    // lands inside dashboard cards hosting a plugin view (Hearth
    // leaf cards), leaving dead space inside the card and pushing
    // the hosted view past the card edge. Cards already pad
    // themselves, so strip the hosted chrome padding back to zero.
    `body.${RIBBON_BODY_CLASS} .hearth-leaf-host .workspace-leaf-content, body.${RIBBON_BODY_CLASS} .hearth-leaf-host .view-content { padding: 0 !important; margin: 0 !important; }`
  );
  const scale = clampFontScale(fontScale);
  if (scale !== 1 && fontBases) {
    const decls = [];
    for (const name of FONT_VARIABLES) {
      const base = fontBases[name];
      if (typeof base === 'number' && Number.isFinite(base) && base > 0) {
        decls.push(`${name}: ${Math.round(base * scale * 10) / 10}px !important;`);
      }
    }
    if (decls.length) parts.push(`.app-container { ${decls.join(' ')} }`);
  }
  return parts.join('\n');
}

class DuoOptimizePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.scaleButton = null;
    this.scalePanel = null;
    this.scalePanelTimer = null;
    this.fontBaseValues = null;
    this.uiScaleEffective = null;
    this.activeViewType = null;
    this.suspendedForView = null;
    this.phoneLayout = this.isPhoneLayout();
    this.buttonScrollHidden = false;
    this.scrollerPositions = new WeakMap();
    this.scrollHandler = null;
    this.ribbonStripActive = false;
    this.ribbonStripSignature = '';
    this.diagLog = [];
    this.mainDiag = 'not captured yet';
    this.lastDiagState = '';
    this.refreshStyle();
    this.updateRibbonState();
    this.applyUiScale();
    this.applyFontScale();
    this.setupScaleButton();
    // The scale's layout box is sized from the window in pixels, so
    // re-apply it when the window changes size (fold / unfold,
    // rotation). A transform leaves the window metrics themselves
    // untouched, so this cannot feed back into the core's layout.
    // Folding switches to the folded scale value and hides the
    // ribbon; unfolding switches back, via the context refresh.
    this.registerDomEvent(window, 'resize', () => {
      this.updateRibbonState();
      this.refreshScaleContext();
      this.updateScaleButton();
      this.applyUiScale();
    });
    // Suspend the scale for listed view types (Excalidraw by
    // default) while one is active, and restore it on switching
    // away; folding and unfolding flow through the same refresh.
    // Layout changes also sync the ribbon strip: opening the left
    // drawer reconnects the ribbon host inside it, closing the
    // drawer detaches it again.
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        this.logDiagState('leaf');
        this.updateRibbonState();
        this.refreshScaleContext();
        this.captureMainDiagnostics();
      })
    );
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        this.logDiagState('layout');
        this.updateRibbonState();
        this.refreshScaleContext();
        this.captureMainDiagnostics();
      })
    );
    this.app.workspace.onLayoutReady(() => {
      this.updateRibbonState();
      this.refreshScaleContext();
      this.updateScaleButton();
    });

    this.addCommand({
      id: 'adjust-display-scale',
      name: 'Adjust display scale',
      callback: () => {
        this.toggleScalePanel();
      },
    });

    this.addCommand({
      id: 'reset-display-scale',
      name: 'Reset display scale',
      callback: async () => {
        await this.resetDisplayScale();
      },
    });

    this.addCommand({
      id: 'toggle-ribbon-menu',
      name: 'Toggle ribbon menu (unfolded)',
      callback: async () => {
        this.settings.showRibbon = !this.settings.showRibbon;
        await this.saveSettings();
        this.updateRibbonState();
        new Notice(
          `Duo, Slightly Better: Ribbon menu ${this.settings.showRibbon ? 'on' : 'off'}`
        );
      },
    });

    this.addSettingTab(new DuoOptimizeSettingTab(this.app, this));
  }

  onunload() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    doc.body.classList.remove(RIBBON_BODY_CLASS);
    this.detachRibbonStrip();
    this.removeStyle();
    this.removeUiScale();
    this.teardownScalePanel();
    this.teardownScaleButton();
  }

  async loadSettings() {
    let local = null;
    try {
      local = this.app.loadLocalStorage(LOCAL_SETTINGS_KEY);
      if (!local || typeof local !== 'object') {
        // Migrate settings saved under the pre-rename key
        local = this.app.loadLocalStorage(LEGACY_LOCAL_SETTINGS_KEY);
      }
    } catch (e) {
      local = null;
    }
    // Migrate from the old data.json once, when no per-device value exists yet
    let synced = null;
    if (!local || typeof local !== 'object') {
      try {
        synced = await this.loadData();
      } catch (e) {
        synced = null;
      }
    }
    this.settings = pruneSettings(resolveSettings(local, synced));
    if (!local || typeof local !== 'object') {
      this.persistSettings();
    }
    // One-time rescue for 0.7.1: in 0.7.0 the zoom covered the whole
    // body, so at a large scale the panel and buttons were scaled and
    // pushed off screen too, leaving no way back. Reset the scales
    // once, on the first run of this version, so everyone starts
    // from 100% again.
    if (this.settings.scaleResetFor !== '0.7.1') {
      this.settings.uiScale = 1;
      this.settings.fontScale = 1;
      this.settings.scaleResetFor = '0.7.1';
      this.persistSettings();
    }
  }

  persistSettings() {
    try {
      this.app.saveLocalStorage(LOCAL_SETTINGS_KEY, this.settings);
    } catch (e) {
      // Keep running even if persisting fails
    }
  }

  async saveSettings() {
    this.persistSettings();
  }

  // One style element carries every CSS-level feature (ribbon menu,
  // font scale), composed by buildCustomCss().
  refreshStyle() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    let el = doc.getElementById('duo-optimize-style');
    const css = buildCustomCss({
      fontBases: this.fontBaseValues || {},
      fontScale: this.settings.fontScale,
    });
    if (css) {
      if (!el) {
        el = doc.createElement('style');
        el.id = 'duo-optimize-style';
        doc.head.appendChild(el);
      }
      el.textContent = css;
    } else if (el) {
      el.remove();
    }
  }

  removeStyle() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const el = doc.getElementById('duo-optimize-style');
    if (el) el.remove();
  }

  // Whether the device currently counts as unfolded, judged from
  // the window size. The native Duo interface does not mark the
  // unfolded layout with the old tablet body class, so the core's
  // classes cannot be trusted for this.
  isUnfolded() {
    if (!Platform.isMobile) return false;
    return isUnfoldedSize(Math.min(window.innerWidth, window.innerHeight));
  }

  // Show the ribbon menu while unfolded (setting permitting) by
  // toggling the body class the ribbon CSS rule is scoped to. The
  // core's own layout classes are never touched.
  updateRibbonState() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const show = Boolean(this.settings.showRibbon) && this.isUnfolded();
    doc.body.classList.toggle(RIBBON_BODY_CLASS, show);
    if (show) this.attachRibbonStrip(doc);
    else this.detachRibbonStrip();
  }

  // The native foldable interface does not put a .workspace-ribbon
  // element in the document at all (verified on device: body has
  // is-floating-nav / is-fold-open and no ribbon element), so CSS
  // alone cannot bring it back. The core still keeps the ribbon
  // object with its action buttons; if its element exists but is
  // detached, host it in our own left strip so the original
  // buttons keep their handlers.
  ribbonHostElement() {
    try {
      const lr = this.app && this.app.workspace && this.app.workspace.leftRibbon;
      if (!lr) return null;
      for (const key of ['el', 'ribbonEl', 'containerEl', 'ribbonActionsEl', 'actionsEl']) {
        const el = lr[key];
        if (el && typeof el === 'object' && el.nodeType === 1) return el;
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  // Room the strip takes on the left while it is shown; the
  // display scale subtracts it so content shifts right instead of
  // sliding under the strip.
  ribbonStripWidth() {
    return this.ribbonStripActive ? RIBBON_STRIP_WIDTH : 0;
  }

  // Whether the left drawer is open, as far as the core reports
  // it. The native interface may not map the drawer onto the left
  // split perfectly; diagnostics report this value so a mismatch
  // is visible instead of guessed at.
  isLeftDrawerOpen() {
    try {
      const split = this.app.workspace.leftSplit;
      return Boolean(split) && split.collapsed === false;
    } catch (e) {
      return false;
    }
  }

  // The strip carries our own buttons, built from the core's
  // ribbon items (id, icon, title, callback, hidden — verified on
  // device). An earlier version borrowed the core's ribbon element
  // into the strip instead; that broke drawer view switching,
  // because the core took its element back mid-switch and the
  // reserved room shifted under its layout. Own buttons never
  // touch the core's drawer DOM, so switching views cannot be
  // disturbed, and the strip stays up whether the drawer is open
  // or closed.
  ribbonItems() {
    try {
      const lr = this.app && this.app.workspace && this.app.workspace.leftRibbon;
      if (lr && Array.isArray(lr.items)) {
        return lr.items.filter((item) => item && !item.hidden && item.icon);
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  attachRibbonStrip(doc) {
    if (doc.querySelector('.workspace-ribbon')) {
      // Core ribbon present; the CSS rule handles it, no strip.
      this.setRibbonStripActive(false);
      return;
    }
    const items = this.ribbonItems();
    if (!items || items.length === 0) {
      this.logDiag('no ribbon items; strip not shown');
      this.setRibbonStripActive(false);
      return;
    }
    let strip = doc.getElementById('duo-optimize-ribbon-strip');
    if (!strip) {
      strip = doc.createElement('div');
      strip.id = 'duo-optimize-ribbon-strip';
      strip.style.cssText =
        `position:fixed;left:0;top:0;bottom:0;width:${RIBBON_STRIP_WIDTH}px;z-index:30;` +
        'display:flex;flex-direction:column;align-items:center;gap:2px;' +
        'background:var(--background-secondary);color:var(--text-muted);' +
        'border-right:1px solid var(--background-modifier-border);' +
        'padding-top:calc(env(safe-area-inset-top, 0px) + 8px);' +
        'padding-bottom:calc(env(safe-area-inset-bottom, 0px) + 8px);overflow-y:auto;';
      doc.body.appendChild(strip);
      this.ribbonStripSignature = '';
    }
    // Rebuild only when the item set changes (plugins loading,
    // items hidden or shown), not on every layout change.
    const signature = items.map((item) => item.id || item.icon).join(',');
    if (signature !== this.ribbonStripSignature) {
      this.ribbonStripSignature = signature;
      strip.empty();
      for (const item of items) {
        const btn = doc.createElement('button');
        btn.className = 'duo-optimize-ribbon-button';
        btn.setAttribute('aria-label', item.title || item.id || 'Ribbon action');
        if (item.title) btn.setAttribute('title', item.title);
        btn.style.cssText =
          'width:36px;height:36px;flex:0 0 auto;display:flex;align-items:center;' +
          'justify-content:center;background:transparent;border:none;box-shadow:none;' +
          'border-radius:8px;color:var(--text-muted);padding:0;touch-action:manipulation;';
        try {
          setIcon(btn, item.icon);
        } catch (e) { /* icon missing; button stays tappable */ }
        btn.addEventListener('click', () => {
          try {
            if (typeof item.callback === 'function') item.callback();
          } catch (e) {
            this.logDiag(`ribbon callback failed: ${item.id || item.icon}`);
          }
        });
        strip.appendChild(btn);
      }
      this.logDiag(`ribbon strip rebuilt with ${items.length} buttons`);
    }
    this.setRibbonStripActive(true);
  }

  detachRibbonStrip() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const strip = doc.getElementById('duo-optimize-ribbon-strip');
    if (strip) strip.remove();
    this.ribbonStripSignature = '';
    this.setRibbonStripActive(false);
  }

  // Track whether the strip is shown; on change, re-apply the
  // display scale so the reserved room follows.
  setRibbonStripActive(active) {
    if (this.ribbonStripActive === active) return;
    this.ribbonStripActive = active;
    this.applyUiScale();
  }

  // --- Display scale (UI transform scale + font trim) ---

  // The app container: the element the UI scale applies to, and whose
  // computed style carries the core font size variables for the font
  // probe. Falls back to the body when it cannot be found.
  scaleTarget() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    return doc.querySelector('.app-container') || doc.body;
  }

  // Whether the app is currently in the folded (phone) layout,
  // which has its own UI scale value. On desktop there is no fold,
  // so it never counts as a phone layout.
  isPhoneLayout() {
    if (!Platform.isMobile) return false;
    return !this.isUnfolded();
  }

  // Re-read the scale context (active view type + phone layout) and
  // re-apply when the effective scale may have changed: switching
  // views, folding or unfolding. The chosen scale itself is never
  // touched, so the scale comes back on its own.
  refreshScaleContext() {
    let type = null;
    try {
      const leaf = this.app.workspace.activeLeaf;
      if (leaf && leaf.view && typeof leaf.view.getViewType === 'function') {
        type = leaf.view.getViewType();
      }
    } catch (e) {
      type = null;
    }
    const phone = this.isPhoneLayout();
    if (type === this.activeViewType && phone === this.phoneLayout) {
      this.updateScalePanel();
      return;
    }
    this.activeViewType = type;
    this.phoneLayout = phone;
    this.applyUiScale();
  }

  // UI scale: the app container's layout box is grown to the window
  // size divided by the scale (in plain pixels, computed here), and
  // a transform scales the rendered result back to exactly the
  // window size. The layout inside therefore honestly has the extra
  // room, so views reflow and content below the fold comes into
  // view. CSS zoom was used before and abandoned: measured on
  // device, viewport units inside the zoomed element resolve in
  // zoomed units, so every height compensation divided by the scale
  // cancelled itself out and the bottom gap never moved. A transform
  // also leaves every JS-visible window metric untouched, so the
  // core's own layout code stays calm. Width and height are set
  // inline with !important so the core's own sizing cannot win.
  applyUiScale() {
    const el = this.scaleTarget();
    const userScale = clampUiScale(this.currentUiScale());
    if (this.phoneLayout) this.settings.uiScaleFolded = userScale;
    else this.settings.uiScale = userScale;
    const scale = effectiveUiScale({
      uiScale: this.settings.uiScale,
      uiScaleFolded: this.settings.uiScaleFolded,
      phoneLayout: this.phoneLayout,
      activeViewType: this.activeViewType,
      unscaledViewTypes: this.settings.unscaledViewTypes,
    });
    this.suspendedForView =
      scale !== userScale && this.activeViewType ? this.activeViewType : null;
    // While the ribbon strip is shown, reserve its width on the
    // left: the container shifts right by that much and its layout
    // width shrinks to match, so content never slides under the
    // strip, scaled or not.
    const stripW = this.ribbonStripWidth();
    const availW = Math.max(0, window.innerWidth - stripW);
    if (scale === 1) {
      el.style.removeProperty('transform');
      el.style.removeProperty('transform-origin');
      el.style.removeProperty('height');
      el.style.removeProperty('max-width');
      el.style.removeProperty('max-height');
      el.style.removeProperty('flex-shrink');
      el.style.removeProperty('zoom');
      if (stripW > 0) {
        el.style.setProperty('width', `${availW}px`, 'important');
        el.style.setProperty('margin-left', `${stripW}px`, 'important');
      } else {
        el.style.removeProperty('width');
        el.style.removeProperty('margin-left');
      }
      this.uiScaleEffective = null;
    } else {
      const w = Math.round(availW / scale);
      const h = Math.round(window.innerHeight / scale);
      el.style.removeProperty('zoom');
      el.style.setProperty('width', `${w}px`, 'important');
      el.style.setProperty('height', `${h}px`, 'important');
      if (stripW > 0) {
        el.style.setProperty('margin-left', `${stripW}px`, 'important');
      } else {
        el.style.removeProperty('margin-left');
      }
      // Clamp guards: measured on device, the grown width took
      // effect but the height stayed at the window height, so
      // something in the core's sizing caps the height alone — a
      // max-height and/or the flex shrink of a column parent. Lift
      // both caps so the height above can actually be used.
      el.style.setProperty('max-width', 'none', 'important');
      el.style.setProperty('max-height', 'none', 'important');
      el.style.setProperty('flex-shrink', '0', 'important');
      el.style.setProperty('transform-origin', '0 0');
      el.style.setProperty('transform', `scale(${scale})`);
      // Read back what the engine made of it, for diagnostics
      try {
        const m = /matrix\(([\d.]+)/.exec(window.getComputedStyle(el).transform || '');
        const used = m ? parseFloat(m[1]) : NaN;
        this.uiScaleEffective = Number.isFinite(used) ? Math.abs(used - scale) < 0.01 : null;
      } catch (e) {
        this.uiScaleEffective = null;
      }
    }
    this.updateScalePanel();
    requestAnimationFrame(() => this.captureMainDiagnostics());
  }

  // Measure which element in the height chain comes up short under
  // the UI scale: layout (client) heights vs rendered (rect)
  // heights, for the window, the app container, the workspace and
  // the active leaf / Hearth view. Shown in the settings diagnostics
  // so a remaining bottom gap can be pinned to one element instead
  // of guessed at.
  snapshotLayout() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const fmt = (el) => {
      if (!el) return '-';
      const rect = el.getBoundingClientRect();
      return `${Math.round(el.clientHeight)}/${Math.round(rect.height)}`;
    };
    try {
      const container = doc.querySelector('.app-container');
      const workspace = doc.querySelector('.workspace');
      const leaf = doc.querySelector('.workspace-leaf.mod-active .view-content');
      const hearth = doc.querySelector('.hearth-view');
      const comp =
        container && container.style.getPropertyPriority('width') === 'important'
          ? 'on'
          : 'off';
      const appFmt = container
        ? `${Math.round(container.clientWidth)}x${Math.round(container.clientHeight)}/` +
          `${Math.round(container.getBoundingClientRect().width)}x${Math.round(container.getBoundingClientRect().height)}`
        : '-';
      const mh = container ? window.getComputedStyle(container).maxHeight : '-';
      return (
        `win ${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}, app ${appFmt}, ` +
        `ws ${fmt(workspace)}, leaf ${fmt(leaf)}, hearth ${fmt(hearth)}, comp ${comp}, mh ${mh}`
      );
    } catch (e) {
      return 'unavailable';
    }
  }

  // Short event log for the settings diagnostics: ribbon strip
  // decisions and drawer/host state changes, so a broken layout
  // after switching drawer views can be traced from a screenshot.
  logDiag(msg) {
    const t = new Date();
    const stamp = `${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    this.diagLog.push(`${stamp} ${msg}`);
    if (this.diagLog.length > 14) this.diagLog.splice(0, this.diagLog.length - 14);
  }

  logDiagState(tag) {
    try {
      const host = this.ribbonHostElement();
      const parent = host && host.parentElement
        ? host.parentElement.id || host.parentElement.className
        : 'none';
      const state = `drawer=${this.isLeftDrawerOpen() ? 'open' : 'closed'} hostParent=${parent} strip=${this.ribbonStripActive ? 'on' : 'off'}`;
      if (state !== this.lastDiagState) {
        this.lastDiagState = state;
        this.logDiag(`${tag}: ${state}`);
      }
    } catch (e) { /* diagnostics only */ }
  }

  // Measurements from the main window, cached because the settings
  // sheet lives in its own document where the main UI does not
  // exist. Right edges and right paddings along the chain from the
  // app container to the Hearth cards, plus fixed elements parked
  // at the right edge (the floating navigation bar), so a content
  // edge that sets back from the bar can be pinned to one element.
  captureMainDiagnostics() {
    try {
      const doc = document;
      const container = doc.querySelector('.app-container');
      if (!container) return;
      const right = (el) => (el ? Math.round(el.getBoundingClientRect().right) : '-');
      const padR = (el) => (el ? window.getComputedStyle(el).paddingRight : '-');
      const workspace = doc.querySelector('.workspace');
      const leaf = doc.querySelector('.workspace-leaf.mod-active .view-content');
      const hearth = doc.querySelector('.hearth-view');
      const scroll = doc.querySelector('.hearth-scroll');
      const inner = doc.querySelector('.hearth-inner');
      const grid = doc.querySelector('.hearth-grid');
      const rectOf = (el) => {
        if (!el) return '-';
        const r = el.getBoundingClientRect();
        return `${Math.round(r.left)}-${Math.round(r.right)} w${Math.round(r.width)}`;
      };
      const padL = (el) => (el ? window.getComputedStyle(el).paddingLeft : '-');
      let cardRight = '-';
      const cards = doc.querySelectorAll('.hearth-card');
      if (cards.length) {
        cardRight = Math.round(Math.max(...Array.from(cards).map((c) => c.getBoundingClientRect().right)));
      }
      const fixedRight = [];
      for (const el of doc.body.children) {
        const cs = window.getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.width < 160 && r.right > window.innerWidth - 12) {
          fixedRight.push(`${el.id || el.className} ${Math.round(r.left)}-${Math.round(r.right)}`);
        }
      }
      this.mainDiag =
        `win ${window.innerWidth}x${window.innerHeight} scale ${Math.round(clampUiScale(this.settings.uiScale) * 100)}% strip ${this.ribbonStripWidth()} ` +
        `app right=${right(container)} clientW=${container.clientWidth} padR=${padR(container)} ` +
        `ws right=${right(workspace)} padR=${padR(workspace)} ` +
        `leaf ${rectOf(leaf)} padR=${padR(leaf)} ` +
        `hearth ${rectOf(hearth)} scroll padL=${padL(scroll)} padR=${padR(scroll)} inner ${rectOf(inner)} ` +
        `grid ${rectOf(grid)} clientW=${grid ? grid.clientWidth : '-'} cardRight=${cardRight} ` +
        `fixedRight=[${fixedRight.join('; ')}]`;
    } catch (e) { /* diagnostics only */ }
  }

  // Ribbon diagnostics for the settings page: whether the ribbon
  // element exists, what display it computes to, and which layout
  // classes the core put on the body. If the ribbon does not come
  // back on some future core version, this says why.
  snapshotRibbon() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    try {
      const ribbon = doc.querySelector('.workspace-ribbon');
      const classes = Array.from(doc.body.classList)
        .filter((c) => c.startsWith('is-') || c === RIBBON_BODY_CLASS)
        .join(' ');
      if (!ribbon) {
        let lrInfo = 'leftRibbon: none';
        try {
          const lr = this.app && this.app.workspace && this.app.workspace.leftRibbon;
          if (lr) {
            const host = this.ribbonHostElement();
            const strip = doc.getElementById('duo-optimize-ribbon-strip');
            const stripRect = strip ? strip.getBoundingClientRect() : null;
            const hostRect = host ? host.getBoundingClientRect() : null;
            const items = lr.ribbonItemsEl;
            const split = this.app.workspace.leftSplit;
            const lrItems = lr.items;
            const itemsInfo = Array.isArray(lrItems)
              ? `array(${lrItems.length})${lrItems[0] ? ` keys:${Object.keys(lrItems[0]).join(',')}` : ''}`
              : typeof lrItems;
            lrInfo =
              `leftRibbon keys: ${Object.keys(lr).join(',')}; ` +
              `host: ${host ? `${host.className || host.tagName} connected=${host.isConnected} children=${host.childElementCount} parent=${host.parentElement ? host.parentElement.id || host.parentElement.className : 'none'} rect=${hostRect ? `${Math.round(hostRect.width)}x${Math.round(hostRect.height)}@${Math.round(hostRect.x)},${Math.round(hostRect.y)}` : '-'}` : 'none'}; ` +
              `itemsEl children: ${items ? items.childElementCount : '-'}; items: ${itemsInfo}; ` +
              `strip: ${strip ? `${Math.round(stripRect.width)}x${Math.round(stripRect.height)}@${Math.round(stripRect.x)}` : 'no'}; ` +
              `drawerOpen: ${this.isLeftDrawerOpen()}; leftSplit collapsed: ${split ? split.collapsed : '-'}`;
          }
        } catch (e) { lrInfo = 'leftRibbon: error'; }
        return `ribbon element not found; ${lrInfo}; body: ${classes || '(none)'}`;
      }
      const display = window.getComputedStyle(ribbon).display;
      const rect = ribbon.getBoundingClientRect();
      return (
        `ribbon display ${display}, ${Math.round(rect.width)}x${Math.round(rect.height)} ` +
        `at x=${Math.round(rect.x)}; body: ${classes || '(none)'}`
      );
    } catch (e) {
      return 'unavailable';
    }
  }

  removeUiScale() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    // Clear both possible targets, in case the target differed before
    for (const target of [doc.body, doc.querySelector('.app-container')]) {
      if (!target) continue;
      target.style.removeProperty('zoom');
      target.style.removeProperty('transform');
      target.style.removeProperty('transform-origin');
      target.style.removeProperty('width');
      target.style.removeProperty('height');
      target.style.removeProperty('max-width');
      target.style.removeProperty('max-height');
      target.style.removeProperty('flex-shrink');
      target.style.removeProperty('margin-left');
    }
  }

  // Font scale: a text-only trim on top of the UI scale. The core
  // font size variables are measured once in real pixels (see
  // measureFontBases), then rewritten multiplied in the style
  // element with !important, so the core cannot override them back.
  measureFontBases() {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const target = this.scaleTarget();
    const cs = window.getComputedStyle(target);
    const probe = doc.createElement('div');
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.pointerEvents = 'none';
    target.appendChild(probe);
    const bases = {};
    for (const name of FONT_VARIABLES) {
      // Skip variables the core does not define at all; a probe would
      // otherwise just inherit some unrelated size
      if (!cs.getPropertyValue(name)) continue;
      probe.style.fontSize = `var(${name})`;
      const px = parseFloat(window.getComputedStyle(probe).fontSize);
      if (Number.isFinite(px) && px > 0) bases[name] = px;
    }
    probe.remove();
    return bases;
  }

  applyFontScale() {
    const scale = clampFontScale(this.settings.fontScale);
    this.settings.fontScale = scale;
    if (scale !== 1 && !this.fontBaseValues) {
      try {
        this.fontBaseValues = this.measureFontBases();
      } catch (e) {
        this.fontBaseValues = {};
      }
    }
    this.refreshStyle();
    this.updateScalePanel();
  }

  // The UI scale value for the layout the device is in right now.
  currentUiScale() {
    return this.phoneLayout ? this.settings.uiScaleFolded : this.settings.uiScale;
  }

  async setUiScale(value, folded) {
    const target = folded === undefined ? this.phoneLayout : folded;
    if (target) this.settings.uiScaleFolded = clampUiScale(value);
    else this.settings.uiScale = clampUiScale(value);
    await this.saveSettings();
    this.applyUiScale();
    this.updateScalePanel();
  }

  async setFontScale(value) {
    this.settings.fontScale = clampFontScale(value);
    await this.saveSettings();
    this.applyFontScale();
  }

  // Add or remove the active view's type from the unscaled list.
  async toggleCurrentViewUnscaled() {
    const type = this.activeViewType;
    if (!type) return;
    const list = Array.isArray(this.settings.unscaledViewTypes)
      ? this.settings.unscaledViewTypes
      : [];
    this.settings.unscaledViewTypes = list.includes(type)
      ? list.filter((value) => value !== type)
      : list.concat(type);
    await this.saveSettings();
    this.applyUiScale();
    this.updateScalePanel();
  }

  // Back to stock size; reachable from the command palette even when
  // the panel itself is hard to reach.
  async resetDisplayScale() {
    await this.setUiScale(1, false);
    await this.setUiScale(1, true);
    await this.setFontScale(1);
    new Notice('Duo, Slightly Better: Display scale reset to 100%');
  }

  // --- Display scale panel (opened from the floating button) ---

  buildScalePanel() {
    if (this.scalePanel) return this.scalePanel;
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const panel = doc.createElement('div');
    panel.className = 'duo-optimize-scale-panel';
    panel.style.position = 'fixed';
    panel.style.zIndex = '51';
    panel.style.display = 'none';
    panel.style.background = 'var(--background-secondary)';
    panel.style.border = '1px solid var(--background-modifier-border)';
    panel.style.borderRadius = '12px';
    panel.style.padding = '12px 14px';
    panel.style.width = '228px';
    panel.style.boxShadow = '0 4px 16px rgba(0, 0, 0, 0.25)';
    panel.style.color = 'var(--text-normal)';

    const header = doc.createElement('div');
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.marginBottom = '10px';
    const title = doc.createElement('span');
    title.textContent = 'Display scale';
    title.style.fontSize = '13px';
    title.style.fontWeight = '600';
    const closeBtn = doc.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.style.background = 'transparent';
    closeBtn.style.border = 'none';
    closeBtn.style.boxShadow = 'none';
    closeBtn.style.fontSize = '16px';
    closeBtn.style.lineHeight = '1';
    closeBtn.style.height = 'auto';
    closeBtn.style.padding = '2px 6px';
    closeBtn.style.color = 'var(--text-muted)';
    closeBtn.addEventListener('click', () => this.closeScalePanel());
    header.appendChild(title);
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const makeRow = (labelText) => {
      const row = doc.createElement('div');
      row.style.marginBottom = '8px';
      const label = doc.createElement('div');
      label.textContent = labelText;
      label.style.fontSize = '11px';
      label.style.color = 'var(--text-muted)';
      label.style.marginBottom = '2px';
      row.appendChild(label);
      const control = doc.createElement('div');
      control.style.display = 'flex';
      control.style.alignItems = 'center';
      control.style.gap = '8px';
      const input = doc.createElement('input');
      input.type = 'range';
      input.style.flex = '1';
      input.style.minWidth = '0';
      const value = doc.createElement('span');
      value.style.fontSize = '12px';
      value.style.minWidth = '38px';
      value.style.textAlign = 'right';
      control.appendChild(input);
      control.appendChild(value);
      row.appendChild(control);
      panel.appendChild(row);
      return { input, value, label };
    };

    const ui = makeRow('UI scale (elements + text)');
    ui.input.min = String(Math.round(UI_SCALE_MIN * 100));
    ui.input.max = String(Math.round(UI_SCALE_MAX * 100));
    ui.input.step = '1';
    ui.input.addEventListener('input', () => {
      this.setUiScale(Number(ui.input.value) / 100);
    });

    const font = makeRow('Font scale (text only, relative)');
    font.input.min = String(Math.round(FONT_SCALE_MIN * 100));
    font.input.max = String(Math.round(FONT_SCALE_MAX * 100));
    font.input.step = '1';
    font.input.addEventListener('input', () => {
      this.setFontScale(Number(font.input.value) / 100);
    });

    // Per-view opt-out: one tap adds the current view's type to (or
    // removes it from) the unscaled list, no need to know its id.
    const viewRow = doc.createElement('div');
    viewRow.style.display = 'flex';
    viewRow.style.justifyContent = 'space-between';
    viewRow.style.alignItems = 'center';
    viewRow.style.gap = '8px';
    viewRow.style.marginBottom = '8px';
    const viewLabel = doc.createElement('span');
    viewLabel.style.fontSize = '11px';
    viewLabel.style.color = 'var(--text-muted)';
    viewLabel.style.flex = '1';
    viewLabel.style.minWidth = '0';
    viewLabel.style.overflow = 'hidden';
    viewLabel.style.textOverflow = 'ellipsis';
    viewLabel.style.whiteSpace = 'nowrap';
    const viewToggle = doc.createElement('button');
    viewToggle.style.fontSize = '11px';
    viewToggle.style.whiteSpace = 'nowrap';
    viewToggle.style.flexShrink = '0';
    viewToggle.style.height = 'auto';
    viewToggle.style.padding = '4px 10px';
    viewToggle.style.borderRadius = '8px';
    viewToggle.addEventListener('click', async () => {
      await this.toggleCurrentViewUnscaled();
    });
    viewRow.appendChild(viewLabel);
    viewRow.appendChild(viewToggle);
    panel.appendChild(viewRow);

    const foot = doc.createElement('div');
    foot.style.display = 'flex';
    foot.style.justifyContent = 'space-between';
    foot.style.alignItems = 'center';
    const eff = doc.createElement('span');
    eff.style.fontSize = '11px';
    eff.style.color = 'var(--text-muted)';
    const reset = doc.createElement('button');
    reset.textContent = 'Reset';
    reset.style.fontSize = '11px';
    reset.style.height = 'auto';
    reset.style.padding = '4px 10px';
    reset.style.borderRadius = '8px';
    reset.addEventListener('click', async () => {
      await this.setUiScale(1);
      await this.setFontScale(1);
    });
    foot.appendChild(eff);
    foot.appendChild(reset);
    panel.appendChild(foot);

    doc.body.appendChild(panel);
    this.scalePanel = {
      el: panel,
      uiLabel: ui.label,
      uiInput: ui.input,
      uiValue: ui.value,
      fontInput: font.input,
      fontValue: font.value,
      viewLabel,
      viewToggle,
      eff,
    };
    this.updateScalePanel();
    return this.scalePanel;
  }

  updateScalePanel() {
    const p = this.scalePanel;
    if (!p) return;
    const uiPct = Math.round(clampUiScale(this.currentUiScale()) * 100);
    p.uiLabel.textContent = this.phoneLayout
      ? 'UI scale — folded (elements + text)'
      : 'UI scale — unfolded (elements + text)';
    const fontPct = Math.round(clampFontScale(this.settings.fontScale) * 100);
    p.uiInput.value = String(uiPct);
    p.uiValue.textContent = `${uiPct}%`;
    p.fontInput.value = String(fontPct);
    p.fontValue.textContent = `${fontPct}%`;
    const type = this.activeViewType;
    p.viewLabel.textContent = type ? `View: ${type}` : 'View: —';
    const listed =
      Boolean(type) &&
      Array.isArray(this.settings.unscaledViewTypes) &&
      this.settings.unscaledViewTypes.includes(type);
    p.viewToggle.textContent = listed ? 'Always 100%: on' : 'Always 100%: off';
    p.viewToggle.disabled = !type;
    // Any operation on the panel counts as activity: restart the
    // auto-close countdown while the panel is open
    if (p.el.style.display !== 'none') this.armScalePanelTimer();
    p.eff.textContent = this.suspendedForView
      ? `Scaling suspended (${this.suspendedForView})`
      : `Text ends up at ${effectiveFontPercent(this.currentUiScale(), this.settings.fontScale)}%`;
  }

  toggleScalePanel() {
    const p = this.buildScalePanel();
    const show = p.el.style.display === 'none';
    p.el.style.display = show ? 'block' : 'none';
    if (show) {
      this.positionScalePanel();
      this.armScalePanelTimer();
    } else {
      this.clearScalePanelTimer();
    }
  }

  // The panel closes itself after 10 s without a scale operation;
  // every operation (slider, reset, view toggle) re-arms it.
  armScalePanelTimer() {
    this.clearScalePanelTimer();
    this.scalePanelTimer = setTimeout(() => {
      this.scalePanelTimer = null;
      this.closeScalePanel();
    }, 10000);
  }

  clearScalePanelTimer() {
    if (this.scalePanelTimer) {
      clearTimeout(this.scalePanelTimer);
      this.scalePanelTimer = null;
    }
  }

  closeScalePanel() {
    this.clearScalePanelTimer();
    if (this.scalePanel) this.scalePanel.el.style.display = 'none';
  }

  teardownScalePanel() {
    this.clearScalePanelTimer();
    if (this.scalePanel) {
      this.scalePanel.el.remove();
      this.scalePanel = null;
    }
  }

  // Under the scale button in the top-right, right edges aligned.
  // The button parks left of the native vertical navigation bar, so
  // the panel does too. Outside the unfolded mobile layout (the
  // command can open the panel anywhere), fall back to the corner.
  positionScalePanel() {
    const p = this.scalePanel;
    if (!p) return;
    p.el.style.left = 'auto';
    // The native vertical navigation bar is on the right in both
    // layouts, so the panel parks left of it either way.
    p.el.style.right = '84px';
    p.el.style.top = 'calc(env(safe-area-inset-top, 0px) + 44px)';
  }

  // --- Floating scale button ---

  setupScaleButton() {
    this.teardownScaleButton();
    if (!Platform.isMobile) return;
    if (!this.settings.showScaleButton) return;
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const el = doc.createElement('button');
    el.className = 'duo-optimize-scale-toggle';
    el.setAttribute('aria-label', 'Adjust display scale');
    try {
      setIcon(el, 'scaling');
    } catch (e) {
      // Fall back to text when the icon is unavailable
    }
    if (!el.querySelector('svg')) {
      el.textContent = 'Size';
      el.style.fontSize = '10px';
    }
    el.style.position = 'fixed';
    el.style.width = '30px';
    el.style.height = '30px';
    el.style.borderRadius = '50%';
    el.style.border = '1px solid var(--background-modifier-border)';
    el.style.background = 'var(--background-secondary)';
    el.style.color = 'var(--text-muted)';
    el.style.display = 'none';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'center';
    el.style.zIndex = '50';
    el.style.padding = '0';
    el.style.touchAction = 'manipulation';
    el.style.transition = 'opacity 0.25s ease';
    // Top-right, parked left of the native vertical navigation bar
    el.style.right = '84px';
    el.style.top = 'calc(env(safe-area-inset-top, 0px) + 6px)';
    el.addEventListener('click', () => {
      this.toggleScalePanel();
    });
    doc.body.appendChild(el);
    this.scaleButton = el;
    // Watch scrolling to fade the button in and out
    this.scrollHandler = (e) => this.handleScrollForButton(e);
    doc.addEventListener('scroll', this.scrollHandler, { capture: true, passive: true });
    this.updateScaleButton();
  }

  teardownScaleButton() {
    if (this.scrollHandler) {
      const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
      doc.removeEventListener('scroll', this.scrollHandler, { capture: true });
      this.scrollHandler = null;
    }
    if (this.scaleButton) {
      this.scaleButton.remove();
      this.scaleButton = null;
    }
  }

  // The button shows in both layouts; each has its own scale value.
  updateScaleButton() {
    const el = this.scaleButton;
    if (!el) return;
    el.style.display = 'flex';
    if (this.buttonScrollHidden) {
      el.style.opacity = '0';
      el.style.pointerEvents = 'none';
    } else {
      el.style.pointerEvents = 'auto';
      el.style.opacity = '0.55';
    }
    if (this.scalePanel && this.scalePanel.el.style.display !== 'none') {
      this.positionScalePanel();
    }
  }

  // Show or hide the button based on scroll direction
  handleScrollForButton(e) {
    const doc = document; // main window only; the settings sheet is a separate document and must never be scaled or styled
    const target = e.target;
    if (!target) return;
    let top;
    if (target === doc) {
      top = doc.documentElement ? doc.documentElement.scrollTop : 0;
    } else if (typeof target.scrollTop === 'number') {
      top = target.scrollTop;
    } else {
      return;
    }
    const last = this.scrollerPositions.get(target);
    const action = scrollButtonAction(last, top);
    this.scrollerPositions.set(target, top);
    if (action === 'keep') return;
    const hidden = action === 'hide';
    if (hidden !== this.buttonScrollHidden) {
      this.buttonScrollHidden = hidden;
      this.updateScaleButton();
    }
  }
}

class DuoOptimizeSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('p', {
      text: 'Settings for this plugin are stored per device and are not synced, so they never affect your PC or other devices.',
    });

    containerEl.createEl('h3', { text: 'Ribbon menu' });
    containerEl.createEl('p', {
      text: 'The native foldable interface puts navigation in a vertical bar on the right and hides the ribbon menu. This brings the ribbon back on the left while the device is unfolded. Folded, it stays hidden.',
    });

    new Setting(containerEl)
      .setName('Show the ribbon menu when unfolded')
      .setDesc('The "Toggle ribbon menu (unfolded)" command does the same.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showRibbon).onChange(async (value) => {
          this.plugin.settings.showRibbon = value;
          await this.plugin.saveSettings();
          this.plugin.updateRibbonState();
        })
      );

    containerEl.createEl('h3', { text: 'Display scale' });
    containerEl.createEl('p', {
      text: 'The UI scale zooms the whole interface: buttons, sidebars and text grow or shrink together and the layout reflows. Menus, modals and the floating button stay at stock size, so the controls are always reachable. The font scale then trims text only, relative to the UI scale, so at UI 80% and font 100% the text ends up at 80% as well. While the font scale is not at 100%, it overrides the core font size variables for UI and note text.',
    });

    new Setting(containerEl)
      .setName('UI scale, unfolded (%)')
      .setDesc('60-110%. 100% is the stock size. The range focuses on shrinking, to fit more on screen.')
      .addSlider((slider) =>
        slider
          .setLimits(60, 110, 1)
          .setValue(Math.round(this.plugin.settings.uiScale * 100))
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.plugin.setUiScale(value / 100, false);
          })
      );

    new Setting(containerEl)
      .setName('UI scale, folded (%)')
      .setDesc('The folded layout keeps its own value. The floating button and its panel work folded too, and edit whichever state the device is in.')
      .addSlider((slider) =>
        slider
          .setLimits(60, 110, 1)
          .setValue(Math.round((this.plugin.settings.uiScaleFolded || 1) * 100))
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.plugin.setUiScale(value / 100, true);
          })
      );

    new Setting(containerEl)
      .setName('Font scale (%, relative to the UI scale)')
      .setDesc('80-120%. 100% means the text simply follows the UI scale.')
      .addSlider((slider) =>
        slider
          .setLimits(80, 120, 1)
          .setValue(Math.round(this.plugin.settings.fontScale * 100))
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.plugin.setFontScale(value / 100);
          })
      );

    new Setting(containerEl)
      .setName('Show the display scale button')
      .setDesc(
        'Shows a small button in the top-right, folded and unfolded, left of the vertical navigation bar. Tapping it opens a small panel with the two sliders above; the panel closes itself after 10 seconds without an operation. The "Adjust display scale" command does the same, and "Reset display scale" returns both sliders to 100% from the command palette.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showScaleButton).onChange(async (value) => {
          this.plugin.settings.showScaleButton = value;
          await this.plugin.saveSettings();
          this.plugin.setupScaleButton();
        })
      );

    new Setting(containerEl)
      .setName('View types that always run at 100%')
      .setDesc(
        'Comma-separated view type ids (excalidraw is included by default). These views misplace touches while the display scale is on, so the scale is suspended while one of them is active and restored when you switch away. The scale panel can add the current view with one tap.'
      )
      .addText((text) =>
        text
          .setValue((this.plugin.settings.unscaledViewTypes || []).join(', '))
          .onChange(async (value) => {
            this.plugin.settings.unscaledViewTypes = parseViewTypeList(value);
            await this.plugin.saveSettings();
            this.plugin.applyUiScale();
          })
      );

    containerEl.createEl('p', {
      text: `Diagnostics: ${this.plugin.snapshotRibbon()}. UI scale: ${Math.round(this.plugin.settings.uiScale * 100)}% unfolded / ${Math.round((this.plugin.settings.uiScaleFolded || 1) * 100)}% folded (applied: ${this.plugin.uiScaleEffective === null ? 'unknown' : this.plugin.uiScaleEffective ? 'yes' : 'no'}${this.plugin.suspendedForView ? `, suspended for view: ${this.plugin.suspendedForView}` : ''}), font scale: ${Math.round(this.plugin.settings.fontScale * 100)}% (font sizes measured: ${this.plugin.fontBaseValues ? `${Object.keys(this.plugin.fontBaseValues).length}/6` : 'n/a'}). Main window: ${this.plugin.mainDiag}. Log: ${this.plugin.diagLog.join(' | ') || '(empty)'}. Reopen the settings to refresh.`,
    });
  }
}

module.exports = DuoOptimizePlugin;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
module.exports.resolveSettings = resolveSettings;
module.exports.pruneSettings = pruneSettings;
module.exports.isUnfoldedSize = isUnfoldedSize;
module.exports.scrollButtonAction = scrollButtonAction;
module.exports.effectiveUiScale = effectiveUiScale;
module.exports.parseViewTypeList = parseViewTypeList;
module.exports.clampUiScale = clampUiScale;
module.exports.clampFontScale = clampFontScale;
module.exports.effectiveFontPercent = effectiveFontPercent;
module.exports.buildCustomCss = buildCustomCss;
module.exports.RIBBON_BODY_CLASS = RIBBON_BODY_CLASS;
module.exports.UNFOLDED_MIN_DIMENSION = UNFOLDED_MIN_DIMENSION;
module.exports.UI_SCALE_MIN = UI_SCALE_MIN;
module.exports.UI_SCALE_MAX = UI_SCALE_MAX;
module.exports.FONT_SCALE_MIN = FONT_SCALE_MIN;
module.exports.FONT_SCALE_MAX = FONT_SCALE_MAX;
module.exports.FONT_VARIABLES = FONT_VARIABLES;
