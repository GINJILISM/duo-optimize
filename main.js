'use strict';

/*
 * Duo Optimize
 *
 * Fixes annoyances when using Obsidian Mobile on a foldable phone.
 *
 * 1. Tap protection (touch slop)
 *    The horizontal swipe that opens a sidebar makes the drawer follow
 *    your finger even for short taps and small finger movements, which
 *    fights with plugin UI placed on the left side of the screen.
 *    By not forwarding move events until the horizontal travel passes a
 *    threshold, deliberate swipes keep working while taps stop twitching.
 *
 * 2. Layout guard
 *    Obsidian switches between phone and tablet layouts based on the
 *    shortest screen dimension, but on foldables the decision can land
 *    wrong after opening or closing the device, leaving a mixed layout
 *    (a known core instability; the official workaround is a restart).
 *    This plugin checks, after a resize, that the body classes
 *    (is-phone / is-tablet) agree with the screen size, and repairs the
 *    classes and re-dispatches a resize event when they do not.
 *    An experimental "lock to phone layout" option is also provided.
 *    The lock only affects classes: the workspace scaffolding that the
 *    core builds at startup cannot be changed by a plugin.
 *
 * 3. Hideable tab bar + floating buttons
 *    Hides the top tab bar in the unfolded (tablet) layout via CSS.
 *    The folded (phone) layout is not affected. A small button in the
 *    top-right toggles the tab bar on the spot. Because the built-in
 *    sidebar buttons disappear together with the tab bar, replacement
 *    sidebar buttons are shown in the top-left and top-right corners
 *    while the bar is hidden (arranged so they never overlap the tab
 *    toggle button). The buttons fade out while scrolling down and
 *    reappear on scroll up or back at the very top.
 *
 * 4. Tab title bar auto-off
 *    Turns off the core "Show tab title bar" appearance setting
 *    (internal key: showViewHeader) at startup, since screen space is
 *    precious on a foldable. If you turn the core setting back on
 *    mid-session, it stays on for that session.
 *
 * 5. Display scale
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
 *    and this plugin's own buttons and panel live outside the
 *    container, so they stay at stock size and reachable, and a
 *    "Reset display scale" command offers a way back from the
 *    command palette. The range focuses on shrinking (60-110%).
 *    The font scale then trims text only, on top of the UI scale:
 *    the core font size variables are measured in real pixels with a
 *    probe element and rewritten, multiplied, in a style element
 *    with !important, so the core cannot override them back. At UI
 *    80% and font 100%, the text ends up at 80% too, and the font
 *    slider adjusts it from there. The scale suspends itself in two
 *    situations and restores itself afterwards, without touching
 *    the chosen value: while the device is folded (the extra room
 *    only exists unfolded), and while a view type from the
 *    unscaled list is active — canvas drawing views such as
 *    Excalidraw convert pointer positions assuming the rendered and
 *    layout sizes match, so touches land offset under a transform;
 *    text views convert from the rendered rect and are unaffected.
 *    Excalidraw is on the list by default, and the scale panel can
 *    add the current view's type with one tap.
 *
 * 6. Wide notes, margins kept (always on, mobile only)
 *    Notes (editor and reading view) use the full width of a wide
 *    screen while keeping the original side margins: the file line
 *    width variable is opened up and the content sizers are
 *    uncapped, but the file margins variable is left untouched.
 *    Scoped to mobile, so the desktop layout is not affected.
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
// Internal key of the core "Show tab title bar" setting (formerly "Show view header")
const TITLE_BAR_CONFIG_KEY = 'showViewHeader';

const DEFAULT_SETTINGS = {
  // Tap protection
  enabled: true,
  // Horizontal travel (px) required before the drawer starts following the finger
  threshold: 36,
  // Experimental: apply the same protection to pointer events if touch events are not enough
  alsoPointer: false,
  // Layout guard
  layoutGuard: true,
  // Experimental: always expect the phone layout regardless of screen size (class level only)
  lockPhone: false,
  // Shortest dimension (px) at or above which the tablet layout is expected (core uses ~600)
  layoutThreshold: 600,
  // Hide the top tab bar when unfolded (tablet layout)
  hideTabBarOnTablet: false,
  // Show the top-right button that toggles the tab bar
  showTabToggleButton: true,
  // Show corner sidebar buttons while the tab bar is hidden
  showSidebarButtons: true,
  // Turn the core tab title bar setting off at startup
  autoOffTabTitleBar: true,
  // Display scale: factor for the whole interface (1 = stock)
  uiScale: 1,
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

// --- Gesture state machine (DOM-free; verified by tests/run.js) ---
class GestureGate {
  constructor() {
    this.tracking = false;
    this.released = false;
    this.startX = 0;
    this.startY = 0;
  }

  start(x, y, touchCount) {
    if (touchCount !== 1) {
      // Two or more fingers: leave pinch etc. alone
      this.tracking = false;
      this.released = true;
      return;
    }
    this.tracking = true;
    this.released = false;
    this.startX = x;
    this.startY = y;
  }

  // Returns true when this move event should be swallowed
  move(x, y, threshold) {
    if (!this.tracking || this.released) return false;
    const adx = Math.abs(x - this.startX);
    const ady = Math.abs(y - this.startY);
    if (ady >= 10 && ady > adx) {
      // Vertical-dominant: treat as scroll and release
      this.released = true;
      return false;
    }
    if (adx >= threshold && adx >= ady) {
      // A real horizontal swipe: release
      this.released = true;
      return false;
    }
    return true;
  }

  end() {
    this.tracking = false;
    this.released = false;
  }
}

// --- Layout decisions (pure functions; verified by tests/layout-tests.js) ---

// Expected mode from the shortest screen dimension
function classifyLayout(minDimension, threshold) {
  return minDimension >= threshold ? 'tablet' : 'phone';
}

// Current mode from body classes. Both present means a mixed layout.
function bodyModeFromClasses(hasPhone, hasTablet) {
  if (hasPhone && hasTablet) return 'mixed';
  if (hasPhone) return 'phone';
  if (hasTablet) return 'tablet';
  return 'unknown';
}

// The mode that should be active, given settings and screen size
function resolveExpectedMode({ lockPhone, minDimension, threshold }) {
  if (lockPhone) return 'phone';
  return classifyLayout(minDimension, threshold);
}

// A repair is needed when expected and actual modes disagree
function needsRepair(expected, actual) {
  return expected !== actual;
}

// --- Settings resolution (pure function; verified by tests/settings-tests.js) ---
// Per-device values win; otherwise migrate the old synced data.json once.
function resolveSettings(local, synced) {
  if (local && typeof local === 'object') {
    return Object.assign({}, DEFAULT_SETTINGS, local);
  }
  return Object.assign({}, DEFAULT_SETTINGS, synced || {});
}

// Whether the tab title bar should be turned off automatically.
// When the current value cannot be read (undefined), the key may have
// changed upstream, so do not touch anything.
function shouldAutoOffTitleBar({ enabled, isMobile, current }) {
  return Boolean(enabled) && Boolean(isMobile) && current === true;
}

// Decide whether the floating buttons show or hide from scroll movement.
// Always show at the very top; hide on scroll down; show on scroll up.
function scrollButtonAction(lastTop, top, topThreshold = 4, delta = 2) {
  if (top <= topThreshold) return 'show';
  if (lastTop == null) return 'keep';
  if (top - lastTop > delta) return 'hide';
  if (lastTop - top > delta) return 'show';
  return 'keep';
}

// Which floating buttons to show.
// The replacement sidebar buttons only appear while the tab bar is
// hidden (while it is shown, the built-in buttons are available).
function floatingButtonsVisibility({ isTablet, tabBarHidden, showToggle, showSidebar, showScale }) {
  const base = Boolean(isTablet);
  const sidebar = base && Boolean(tabBarHidden) && Boolean(showSidebar);
  return {
    toggle: base && Boolean(showToggle),
    left: sidebar,
    right: sidebar,
    scale: base && Boolean(showScale),
  };
}

// Top offset (px) for the floating buttons; the safe-area inset is added separately.
// Below the tab bar while it is shown. When hidden: in the corner if the
// tab title bar is off too, otherwise below the title bar.
function floatingTopOffset({ tabBarHidden, titleBarOff }) {
  if (!tabBarHidden) return 46;
  return titleBarOff ? 6 : 46;
}

// Right offset (px) for the tab toggle button.
// Shifts inward when it sits next to the right sidebar button.
function tabToggleRightOffset({ tabBarHidden, sidebarButtons }) {
  return tabBarHidden && sidebarButtons ? 44 : 6;
}

// Right offset (px) for the display scale button, which sits in the
// top-right in a row with the tab toggle button: just left of the
// toggle when it is shown, and at the same spot when it is not, so
// the pair always lines up the same way. While the tab bar is
// hidden and there is no toggle either, it parks just left of the
// right sidebar button, or in the corner when it is alone.
function scaleButtonRightOffset({ tabBarHidden, toggleVisible, toggleRight, sidebarVisible }) {
  if (!tabBarHidden) return toggleVisible ? toggleRight + 36 : 42;
  if (toggleVisible) return toggleRight + 36;
  if (sidebarVisible) return 44;
  return 6;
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

// The scale actually applied. It suspends to 100% in the folded
// (phone) layout — the extra room only exists unfolded — and for
// views whose pointer handling assumes the rendered and layout
// sizes match (canvas drawing views such as Excalidraw misplace
// touches under the transform scale), per the unscaled list. The
// user's chosen scale is kept in settings throughout, so leaving
// the phone layout or the view brings the scale back on its own.
function effectiveUiScale({ uiScale, phoneLayout, activeViewType, unscaledViewTypes }) {
  const base = clampUiScale(uiScale);
  if (base === 1) return 1;
  if (phoneLayout) return 1;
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



// Compose the plugin's single style element: tab bar hiding, the
// font scale (measured base sizes, multiplied, with !important so
// the core cannot override them back), and wide notes with margins
// kept (always on, mobile only). The style element always has
// content, so it exists whenever the plugin is loaded.
function buildCustomCss({ hideTabBar, fontBases, fontScale }) {
  const parts = [];
  if (hideTabBar) {
    parts.push(
      'body.is-tablet .workspace-tab-header-container { display: none !important; }'
    );
  }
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
  // Wide notes: open the line width up, but keep --file-margins as
  // the core defines it, so the note keeps its usual side margins
  parts.push('body.is-mobile .app-container { --file-line-width: 100%; }');
  parts.push(
    'body.is-mobile .markdown-preview-view .markdown-preview-sizer { max-width: none !important; }'
  );
  parts.push(
    'body.is-mobile .markdown-source-view .cm-sizer { max-width: none !important; }'
  );
  return parts.join('\n');
}

// --- Layout guard (DOM wiring) ---
class LayoutGuard {
  constructor(plugin) {
    this.plugin = plugin;
    this.timer = null;
    this.handlers = null;
    this.repairTimes = [];
  }

  attach() {
    if (this.handlers) return;
    const win = typeof activeWindow !== 'undefined' ? activeWindow : window;
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    const onResize = () => this.scheduleCheck(600);
    const onVisibility = () => {
      if (!doc.hidden) this.scheduleCheck(600);
    };
    win.addEventListener('resize', onResize);
    doc.addEventListener('visibilitychange', onVisibility);
    this.handlers = { win, doc, onResize, onVisibility };
    // Check once shortly after startup as well
    this.scheduleCheck(1500);
  }

  detach() {
    if (!this.handlers) return;
    const { win, doc, onResize, onVisibility } = this.handlers;
    win.removeEventListener('resize', onResize);
    doc.removeEventListener('visibilitychange', onVisibility);
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.handlers = null;
  }

  scheduleCheck(delay) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.checkAndRepair();
    }, delay);
  }

  currentBodyMode() {
    const cl = document.body.classList;
    return bodyModeFromClasses(cl.contains('is-phone'), cl.contains('is-tablet'));
  }

  expectedMode() {
    const s = this.plugin.settings;
    const minDimension = Math.min(window.innerWidth, window.innerHeight);
    return resolveExpectedMode({
      lockPhone: s.lockPhone,
      minDimension,
      threshold: s.layoutThreshold,
    });
  }

  // Cap repairs per time window so the plugin never fights the app
  repairAllowed(now) {
    this.repairTimes = this.repairTimes.filter((t) => now - t < 10000);
    return this.repairTimes.length < 3;
  }

  // Returns { expected, actual, repaired }
  checkAndRepair() {
    const expected = this.expectedMode();
    const actual = this.currentBodyMode();
    const plugin = this.plugin;
    plugin.lastLayoutCheck = `expected ${expected} / actual ${actual}`;
    if (!needsRepair(expected, actual)) {
      return { expected, actual, repaired: false };
    }
    const now = Date.now();
    if (!this.repairAllowed(now)) {
      plugin.lastLayoutCheck += ' (repair deferred to avoid fighting the app)';
      return { expected, actual, repaired: false };
    }
    this.repairTimes.push(now);
    const body = document.body;
    if (expected === 'phone') {
      body.classList.add('is-phone');
      body.classList.remove('is-tablet');
    } else {
      body.classList.add('is-tablet');
      body.classList.remove('is-phone');
    }
    // Let the core layout code re-evaluate as well
    window.dispatchEvent(new Event('resize'));
    plugin.layoutRepairCount++;
    plugin.lastLayoutCheck += ' -> repaired';
    return { expected, actual, repaired: true };
  }
}

class DuoOptimizePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.swallowedCount = 0;
    this.layoutRepairCount = 0;
    this.lastLayoutCheck = 'not yet';
    this.touchGate = new GestureGate();
    this.pointerGate = new GestureGate();
    this.handlers = null;
    this.floatingButtons = null;
    this.scalePanel = null;
    this.scalePanelTimer = null;
    this.fontBaseValues = null;
    this.uiScaleEffective = null;
    this.activeViewType = null;
    this.suspendedForView = null;
    this.phoneLayout = false;
    this.buttonObserver = null;
    this.buttonScrollHidden = false;
    this.scrollerPositions = new WeakMap();
    this.scrollHandler = null;
    this.layoutGuard = new LayoutGuard(this);
    this.applyShieldState();
    this.applyLayoutGuardState();
    this.applyTabBarStyle();
    this.applyAutoOffTitleBar();
    this.applyUiScale();
    this.applyFontScale();
    this.setupFloatingButtons();
    // The scale's layout box is sized from the window in pixels, so
    // re-apply it when the window changes size (fold / unfold,
    // rotation). A transform leaves the window metrics themselves
    // untouched, so this cannot feed back into the core's layout.
    // Folding also suspends the scale and unfolding restores it, via
    // the scale context refresh.
    this.registerDomEvent(window, 'resize', () => {
      this.refreshScaleContext();
      if (clampUiScale(this.settings.uiScale) !== 1) this.applyUiScale();
    });
    // Suspend the scale for listed view types (Excalidraw by
    // default) while one is active, and restore it on switching
    // away; folding and unfolding flow through the same refresh.
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => this.refreshScaleContext())
    );
    this.registerEvent(
      this.app.workspace.on('layout-change', () => this.refreshScaleContext())
    );
    this.app.workspace.onLayoutReady(() => this.refreshScaleContext());

    this.addCommand({
      id: 'toggle-tap-shield',
      name: 'Toggle tap protection',
      callback: async () => {
        this.settings.enabled = !this.settings.enabled;
        await this.saveSettings();
        this.applyShieldState();
        new Notice(
          `Duo Optimize: Tap protection ${this.settings.enabled ? 'on' : 'off'}`
        );
      },
    });

    this.addCommand({
      id: 'repair-layout',
      name: 'Check and repair layout',
      callback: () => {
        const { expected, actual, repaired } = this.layoutGuard.checkAndRepair();
        new Notice(
          repaired
            ? `Duo Optimize: Layout repaired (${actual} -> ${expected})`
            : `Duo Optimize: Layout looks fine (${actual})`
        );
      },
    });

    this.addCommand({
      id: 'toggle-tab-bar',
      name: 'Toggle tab bar visibility',
      callback: async () => {
        await this.toggleTabBar();
      },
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


    this.addSettingTab(new DuoOptimizeSettingTab(this.app, this));
  }

  onunload() {
    this.detachShield();
    if (this.layoutGuard) this.layoutGuard.detach();
    this.removeTabBarStyle();
    this.removeUiScale();
    this.teardownScalePanel();
    this.teardownFloatingButtons();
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
    this.settings = resolveSettings(local, synced);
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

  applyShieldState() {
    if (this.settings.enabled) this.attachShield();
    else this.detachShield();
  }

  applyLayoutGuardState() {
    if (!this.layoutGuard) return;
    // The layout guard is only needed on mobile
    if (this.settings.layoutGuard && Platform.isMobile) this.layoutGuard.attach();
    else this.layoutGuard.detach();
  }

  // One style element carries every CSS-level feature (tab bar,
  // font scale, full-width notes), composed by buildCustomCss().
  applyTabBarStyle() {
    this.refreshStyle();
    this.updateFloatingButtons();
  }

  refreshStyle() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    let el = doc.getElementById('duo-optimize-style');
    const css = buildCustomCss({
      hideTabBar: this.settings.hideTabBarOnTablet,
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

  removeTabBarStyle() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    const el = doc.getElementById('duo-optimize-style');
    if (el) el.remove();
  }

  // Shared by the floating button and the command
  async toggleTabBar() {
    this.settings.hideTabBarOnTablet = !this.settings.hideTabBarOnTablet;
    await this.saveSettings();
    this.applyTabBarStyle();
    new Notice(
      `Duo Optimize: Tab bar ${this.settings.hideTabBarOnTablet ? 'hidden' : 'shown'}`
    );
  }

  // Toggle a sidebar via the workspace API, falling back to the core command
  toggleSidebar(side) {
    const ws = this.app.workspace;
    const split = side === 'left' ? ws.leftSplit : ws.rightSplit;
    let done = false;
    try {
      if (split && typeof split.collapsed === 'boolean') {
        if (split.collapsed) split.expand();
        else split.collapse();
        done = true;
      }
    } catch (e) {
      done = false;
    }
    if (!done) {
      try {
        this.app.commands.executeCommandById(
          side === 'left' ? 'app:toggle-left-sidebar' : 'app:toggle-right-sidebar'
        );
      } catch (e) {
        // Nothing more we can do in this environment
      }
    }
  }

  // --- Display scale (UI transform scale + font trim) ---

  // The app container: the element the UI scale applies to, and whose
  // computed style carries the core font size variables for the font
  // probe. Falls back to the body when it cannot be found.
  scaleTarget() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    return doc.querySelector('.app-container') || doc.body;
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
  // Whether the app is currently in the folded (phone) layout. The
  // display scale only applies unfolded (tablet) on mobile; on
  // desktop there is no fold, so it never counts as a phone layout.
  isPhoneLayout() {
    if (!Platform.isMobile) return false;
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    return !doc.body.classList.contains('is-tablet');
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
    // Folded shut, the panel has no business staying open either.
    if (phone) this.closeScalePanel();
    if (type === this.activeViewType && phone === this.phoneLayout) {
      this.updateScalePanel();
      return;
    }
    this.activeViewType = type;
    this.phoneLayout = phone;
    this.applyUiScale();
  }

  applyUiScale() {
    const el = this.scaleTarget();
    const userScale = clampUiScale(this.settings.uiScale);
    this.settings.uiScale = userScale;
    const scale = effectiveUiScale({
      uiScale: userScale,
      phoneLayout: this.phoneLayout,
      activeViewType: this.activeViewType,
      unscaledViewTypes: this.settings.unscaledViewTypes,
    });
    this.suspendedForView =
      scale !== userScale && this.activeViewType ? this.activeViewType : null;
    if (scale === 1) {
      el.style.removeProperty('transform');
      el.style.removeProperty('transform-origin');
      el.style.removeProperty('width');
      el.style.removeProperty('height');
      el.style.removeProperty('max-width');
      el.style.removeProperty('max-height');
      el.style.removeProperty('flex-shrink');
      el.style.removeProperty('zoom');
      this.uiScaleEffective = null;
    } else {
      const w = Math.round(window.innerWidth / scale);
      const h = Math.round(window.innerHeight / scale);
      el.style.removeProperty('zoom');
      el.style.setProperty('width', `${w}px`, 'important');
      el.style.setProperty('height', `${h}px`, 'important');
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
  }

  // Measure which element in the height chain comes up short under
  // the UI scale: layout (client) heights vs rendered (rect)
  // heights, for the window, the app container, the workspace and
  // the active leaf / Hearth view. Shown in the settings diagnostics
  // so a remaining bottom gap can be pinned to one element instead
  // of guessed at.
  snapshotLayout() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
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

  removeUiScale() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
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
    }
  }

  // Font scale: a text-only trim on top of the UI scale. The core
  // font size variables are measured once in real pixels (see
  // measureFontBases), then rewritten multiplied in the style
  // element with !important, so the core cannot override them back.
  measureFontBases() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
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


  async setUiScale(value) {
    this.settings.uiScale = clampUiScale(value);
    await this.saveSettings();
    this.applyUiScale();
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
    await this.setUiScale(1);
    await this.setFontScale(1);
    new Notice('Duo Optimize: Display scale reset to 100%');
  }

  // --- Display scale panel (opened from the floating button) ---

  buildScalePanel() {
    if (this.scalePanel) return this.scalePanel;
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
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
      return { input, value };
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
    const uiPct = Math.round(clampUiScale(this.settings.uiScale) * 100);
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
      : `Text ends up at ${effectiveFontPercent(this.settings.uiScale, this.settings.fontScale)}%`;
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
  // every operation (slider, reset, full-width toggle) re-arms it.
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

  positionScalePanel() {
    const p = this.scalePanel;
    if (!p) return;
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    const isTablet = doc.body.classList.contains('is-tablet');
    if (!isTablet) {
      p.el.style.left = '6px';
      p.el.style.right = 'auto';
      p.el.style.top = 'calc(env(safe-area-inset-top, 0px) + 56px)';
      return;
    }
    const tabBarHidden = this.settings.hideTabBarOnTablet;
    const titleBarOff = this.readTitleBarConfig() === false;
    const vis = floatingButtonsVisibility({
      isTablet,
      tabBarHidden,
      showToggle: this.settings.showTabToggleButton,
      showSidebar: this.settings.showSidebarButtons,
      showScale: this.settings.showScaleButton,
    });
    // Under the scale button in the top-right, right edges aligned
    const scaleRight = scaleButtonRightOffset({
      tabBarHidden,
      toggleVisible: vis.toggle,
      toggleRight: tabToggleRightOffset({ tabBarHidden, sidebarButtons: vis.right }),
      sidebarVisible: vis.right,
    });
    const top = floatingTopOffset({ tabBarHidden, titleBarOff }) + 38;
    p.el.style.left = 'auto';
    p.el.style.right = `${scaleRight}px`;
    p.el.style.top = `calc(env(safe-area-inset-top, 0px) + ${top}px)`;
  }

  makeFloatingButton(className, icon, fallbackText, label, onClick) {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    const el = doc.createElement('button');
    el.className = className;
    el.setAttribute('aria-label', label);
    try {
      setIcon(el, icon);
    } catch (e) {
      // Fall back to text when the icon is unavailable
    }
    if (!el.querySelector('svg')) {
      el.textContent = fallbackText;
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
    el.addEventListener('click', onClick);
    doc.body.appendChild(el);
    return el;
  }

  // Set up the floating buttons (tab toggle + left/right sidebar)
  setupFloatingButtons() {
    this.teardownFloatingButtons();
    if (!Platform.isMobile) return;
    if (
      !this.settings.showTabToggleButton &&
      !this.settings.showSidebarButtons &&
      !this.settings.showScaleButton
    )
      return;
    const toggle = this.makeFloatingButton(
      'duo-optimize-tab-toggle',
      'panel-top',
      'Tab',
      'Toggle tab bar',
      () => {
        this.toggleTabBar();
      }
    );
    const left = this.makeFloatingButton(
      'duo-optimize-left-toggle',
      'panel-left',
      'Left',
      'Toggle left sidebar',
      () => {
        this.toggleSidebar('left');
      }
    );
    const right = this.makeFloatingButton(
      'duo-optimize-right-toggle',
      'panel-right',
      'Right',
      'Toggle right sidebar',
      () => {
        this.toggleSidebar('right');
      }
    );
    const scale = this.makeFloatingButton(
      'duo-optimize-scale-toggle',
      'scaling',
      'Size',
      'Adjust display scale',
      () => {
        this.toggleScalePanel();
      }
    );
    left.style.left = '6px';
    right.style.right = '6px';
    this.floatingButtons = { toggle, left, right, scale };
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    // Watch scrolling to fade the buttons in and out
    this.scrollHandler = (e) => this.handleScrollForButton(e);
    doc.addEventListener('scroll', this.scrollHandler, { capture: true, passive: true });
    // Follow body class changes (phone <-> tablet layout switches)
    this.buttonObserver = new MutationObserver(() => this.updateFloatingButtons());
    this.buttonObserver.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    this.updateFloatingButtons();
  }

  teardownFloatingButtons() {
    if (this.scrollHandler) {
      const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
      doc.removeEventListener('scroll', this.scrollHandler, { capture: true });
      this.scrollHandler = null;
    }
    if (this.buttonObserver) {
      this.buttonObserver.disconnect();
      this.buttonObserver = null;
    }
    if (this.floatingButtons) {
      for (const el of Object.values(this.floatingButtons)) {
        if (el) el.remove();
      }
      this.floatingButtons = null;
    }
  }

  updateFloatingButtons() {
    const b = this.floatingButtons;
    if (!b) return;
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    const isTablet = doc.body.classList.contains('is-tablet');
    const tabBarHidden = this.settings.hideTabBarOnTablet;
    const vis = floatingButtonsVisibility({
      isTablet,
      tabBarHidden,
      showToggle: this.settings.showTabToggleButton,
      showSidebar: this.settings.showSidebarButtons,
      showScale: this.settings.showScaleButton,
    });
    const titleBarOff = this.readTitleBarConfig() === false;
    const top = floatingTopOffset({ tabBarHidden, titleBarOff });
    const topCss = `calc(env(safe-area-inset-top, 0px) + ${top}px)`;
    const entries = [
      [b.toggle, vis.toggle],
      [b.left, vis.left],
      [b.right, vis.right],
      [b.scale, vis.scale],
    ];
    for (const [el, show] of entries) {
      if (!el) continue;
      el.style.top = topCss;
      el.style.display = show ? 'flex' : 'none';

      if (this.buttonScrollHidden) {
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
      } else {
        el.style.pointerEvents = 'auto';
        el.style.opacity = '0.55';
      }
    }
    // Make the toggle button fully opaque while the tab bar is hidden,
    // and shift it inward when it sits next to the right sidebar button
    const rightOffset = tabToggleRightOffset({ tabBarHidden, sidebarButtons: vis.right });
    if (b.toggle) {
      if (vis.toggle && !this.buttonScrollHidden && tabBarHidden) {
        b.toggle.style.opacity = '1';
      }
      b.toggle.style.left = 'auto';
      b.toggle.style.transform = '';
      b.toggle.style.right = `${rightOffset}px`;
    }
    // The scale button lives in the top-right, next to the tab bar's
    // own right-side controls (or next to the tab toggle button
    // while the tab bar is hidden), on the same row as the others.
    if (b.scale) {
      const scaleRight = scaleButtonRightOffset({
        tabBarHidden,
        toggleVisible: vis.toggle,
        toggleRight: rightOffset,
        sidebarVisible: vis.right,
      });
      b.scale.style.left = 'auto';
      b.scale.style.right = `${scaleRight}px`;
      b.scale.style.transform = '';
    }
    if (this.scalePanel && this.scalePanel.el.style.display !== 'none') {
      this.positionScalePanel();
    }
  }

  // Show or hide the buttons based on scroll direction
  handleScrollForButton(e) {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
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
      this.updateFloatingButtons();
    }
  }

  // Read the core tab title bar setting; undefined when unreadable
  readTitleBarConfig() {
    try {
      return this.app.vault.getConfig(TITLE_BAR_CONFIG_KEY);
    } catch (e) {
      return undefined;
    }
  }

  // Turn the core setting off only when every condition holds
  applyAutoOffTitleBar() {
    const current = this.readTitleBarConfig();
    const should = shouldAutoOffTitleBar({
      enabled: this.settings.autoOffTabTitleBar,
      isMobile: Boolean(Platform.isMobile),
      current,
    });
    if (!should) return false;
    try {
      this.app.vault.setConfig(TITLE_BAR_CONFIG_KEY, false);
      return true;
    } catch (e) {
      return false;
    }
  }

  attachShield() {
    if (this.handlers) return;
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;

    const onTouchStart = (e) => {
      if (!e.touches || e.touches.length === 0) return;
      const t = e.touches[0];
      this.touchGate.start(t.clientX, t.clientY, e.touches.length);
    };
    const onTouchMove = (e) => {
      if (!e.touches || e.touches.length === 0) return;
      const t = e.touches[0];
      if (this.touchGate.move(t.clientX, t.clientY, this.settings.threshold)) {
        e.stopPropagation();
        this.swallowedCount++;
      }
    };
    const onTouchEnd = () => this.touchGate.end();

    doc.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    doc.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    doc.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
    doc.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });

    const handlers = { doc, onTouchStart, onTouchMove, onTouchEnd, pointer: null };

    if (this.settings.alsoPointer) {
      const activePointers = new Set();
      const onPointerDown = (e) => {
        if (e.pointerType !== 'touch') return;
        activePointers.add(e.pointerId);
        this.pointerGate.start(e.clientX, e.clientY, activePointers.size);
      };
      const onPointerMove = (e) => {
        if (e.pointerType !== 'touch') return;
        if (this.pointerGate.move(e.clientX, e.clientY, this.settings.threshold)) {
          e.stopPropagation();
          this.swallowedCount++;
        }
      };
      const onPointerUp = (e) => {
        activePointers.delete(e.pointerId);
        if (activePointers.size === 0) this.pointerGate.end();
      };
      doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
      doc.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
      doc.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
      doc.addEventListener('pointercancel', onPointerUp, { capture: true, passive: true });
      handlers.pointer = { onPointerDown, onPointerMove, onPointerUp };
    }

    this.handlers = handlers;
  }

  detachShield() {
    if (!this.handlers) return;
    const { doc, onTouchStart, onTouchMove, onTouchEnd, pointer } = this.handlers;
    doc.removeEventListener('touchstart', onTouchStart, { capture: true });
    doc.removeEventListener('touchmove', onTouchMove, { capture: true });
    doc.removeEventListener('touchend', onTouchEnd, { capture: true });
    doc.removeEventListener('touchcancel', onTouchEnd, { capture: true });
    if (pointer) {
      doc.removeEventListener('pointerdown', pointer.onPointerDown, { capture: true });
      doc.removeEventListener('pointermove', pointer.onPointerMove, { capture: true });
      doc.removeEventListener('pointerup', pointer.onPointerUp, { capture: true });
      doc.removeEventListener('pointercancel', pointer.onPointerUp, { capture: true });
    }
    this.handlers = null;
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

    containerEl.createEl('h3', { text: 'Tap protection' });
    containerEl.createEl('p', {
      text: 'Keeps the sidebar swipe gesture intact, while stopping the drawer from twitching under taps and small finger movements.',
    });

    new Setting(containerEl)
      .setName('Enable tap protection')
      .setDesc('Turn this off to return to the stock Obsidian behavior.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enabled).onChange(async (value) => {
          this.plugin.settings.enabled = value;
          await this.plugin.saveSettings();
          this.plugin.applyShieldState();
        })
      );

    new Setting(containerEl)
      .setName('Threshold (px)')
      .setDesc(
        'The sidebar does not follow your finger until the horizontal movement passes this distance. Larger values make taps steadier but swipes feel heavier at the start.'
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 120, 4)
          .setValue(this.plugin.settings.threshold)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.threshold = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Also protect pointer events (experimental)')
      .setDesc(
        'Try this if touch events alone are not enough. Drawing plugins that use pointer events (such as Excalidraw) may appear to start strokes late by the threshold amount. Pen input is not affected.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.alsoPointer).onChange(async (value) => {
          this.plugin.settings.alsoPointer = value;
          await this.plugin.saveSettings();
          this.plugin.detachShield();
          this.plugin.applyShieldState();
        })
      );

    containerEl.createEl('h3', { text: 'Layout guard' });
    containerEl.createEl('p', {
      text: 'After folding or unfolding, the phone and tablet layouts can end up mixed. The guard checks that the layout mode agrees with the screen size and repairs it when it does not.',
    });

    new Setting(containerEl)
      .setName('Enable layout guard')
      .setDesc('Checks consistency shortly after the screen size changes.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.layoutGuard).onChange(async (value) => {
          this.plugin.settings.layoutGuard = value;
          await this.plugin.saveSettings();
          this.plugin.applyLayoutGuardState();
        })
      );

    new Setting(containerEl)
      .setName('Lock to phone layout (experimental)')
      .setDesc(
        'Expects the phone layout even on a wide screen. Only the layout classes can be changed; the scaffolding the core builds at startup stays as it is. Turn this off if the unfolded layout breaks.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.lockPhone).onChange(async (value) => {
          this.plugin.settings.lockPhone = value;
          await this.plugin.saveSettings();
          if (this.plugin.layoutGuard) this.plugin.layoutGuard.scheduleCheck(300);
        })
      );

    new Setting(containerEl)
      .setName('Tablet threshold (shortest side, px)')
      .setDesc(
        'At or above this shortest-side size, the tablet layout is considered correct. The core decision is believed to be around 600.'
      )
      .addSlider((slider) =>
        slider
          .setLimits(480, 800, 10)
          .setValue(this.plugin.settings.layoutThreshold)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.layoutThreshold = value;
            await this.plugin.saveSettings();
            if (this.plugin.layoutGuard) this.plugin.layoutGuard.scheduleCheck(300);
          })
      );

    containerEl.createEl('h3', { text: 'Appearance' });

    new Setting(containerEl)
      .setName('Hide the top tab bar when unfolded')
      .setDesc('Hides the top tab bar in the tablet layout only. The folded layout is not affected.')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.hideTabBarOnTablet).onChange(async (value) => {
          this.plugin.settings.hideTabBarOnTablet = value;
          await this.plugin.saveSettings();
          this.plugin.applyTabBarStyle();
        })
      );

    new Setting(containerEl)
      .setName('Show the tab bar toggle button')
      .setDesc(
        'Shows a small button in the top-right in the tablet layout. Each tap toggles the tab bar. While the bar is shown, the button sits just below it; while hidden, it moves into the top-right corner (inward of the sidebar button), so it never overlaps the built-in buttons. The "Toggle tab bar visibility" command does the same.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showTabToggleButton).onChange(async (value) => {
          this.plugin.settings.showTabToggleButton = value;
          await this.plugin.saveSettings();
          this.plugin.setupFloatingButtons();
        })
      );

    new Setting(containerEl)
      .setName('Show sidebar buttons in the corners while the tab bar is hidden')
      .setDesc(
        'Hiding the tab bar also hides the built-in sidebar buttons, so small replacement buttons appear in the top-left and top-right corners while it is hidden. The buttons fade out while scrolling down and reappear on scroll up or back at the very top.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showSidebarButtons).onChange(async (value) => {
          this.plugin.settings.showSidebarButtons = value;
          await this.plugin.saveSettings();
          this.plugin.setupFloatingButtons();
        })
      );

    new Setting(containerEl)
      .setName('Turn the tab title bar off automatically')
      .setDesc(
        'Turns off the core "Appearance -> Show tab title bar" setting at app startup. If you turn the core setting back on, it stays on for that session. Turning this auto-off setting off does not restore the title bar; use the core setting to bring it back.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoOffTabTitleBar).onChange(async (value) => {
          this.plugin.settings.autoOffTabTitleBar = value;
          await this.plugin.saveSettings();
          if (value) this.plugin.applyAutoOffTitleBar();
        })
      );

    containerEl.createEl('h3', { text: 'Display scale' });
    containerEl.createEl('p', {
      text: 'The UI scale zooms the whole interface: buttons, sidebars and text grow or shrink together and the layout reflows. Menus, modals and the floating buttons stay at stock size, so the controls are always reachable. The font scale then trims text only, relative to the UI scale, so at UI 80% and font 100% the text ends up at 80% as well. While the font scale is not at 100%, it overrides the core font size variables for UI and note text.',
    });

    new Setting(containerEl)
      .setName('UI scale (%)')
      .setDesc('60-110%. 100% is the stock size. The range focuses on shrinking, to fit more on screen.')
      .addSlider((slider) =>
        slider
          .setLimits(60, 110, 1)
          .setValue(Math.round(this.plugin.settings.uiScale * 100))
          .setDynamicTooltip()
          .onChange(async (value) => {
            await this.plugin.setUiScale(value / 100);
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
        'Shows a small button in the top-right corner in the tablet layout, next to the tab bar\'s right-side controls (next to the tab toggle button while the tab bar is hidden). Tapping it opens a small panel with the two sliders above; the panel closes itself after 10 seconds without an operation. The "Adjust display scale" command does the same, and "Reset display scale" returns both sliders to 100% from the command palette.'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showScaleButton).onChange(async (value) => {
          this.plugin.settings.showScaleButton = value;
          await this.plugin.saveSettings();
          this.plugin.setupFloatingButtons();
        })
      );

    new Setting(containerEl)
      .setName('View types that always run at 100%')
      .setDesc(
        'Comma-separated view type ids (excalidraw is included by default). These views misplace touches while the display scale is on, so the scale is suspended while one of them is active and restored when you switch away. The scale is also suspended while the device is folded, and restored when unfolded. The scale panel can add the current view with one tap.'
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
      text: `Diagnostics: ${this.plugin.swallowedCount} move events swallowed, ${this.plugin.layoutRepairCount} layout repairs, last check: "${this.plugin.lastLayoutCheck}". UI scale: ${Math.round(this.plugin.settings.uiScale * 100)}% (applied: ${this.plugin.uiScaleEffective === null ? 'unknown' : this.plugin.uiScaleEffective ? 'yes' : 'no'}${this.plugin.suspendedForView ? `, suspended for view: ${this.plugin.suspendedForView}` : ''}), font scale: ${Math.round(this.plugin.settings.fontScale * 100)}% (font sizes measured: ${this.plugin.fontBaseValues ? `${Object.keys(this.plugin.fontBaseValues).length}/6` : 'n/a'}). Layout (client/rendered px): ${this.plugin.snapshotLayout()}. Reopen the settings to refresh.`,
    });
  }
}

module.exports = DuoOptimizePlugin;
module.exports.GestureGate = GestureGate;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
module.exports.classifyLayout = classifyLayout;
module.exports.bodyModeFromClasses = bodyModeFromClasses;
module.exports.resolveExpectedMode = resolveExpectedMode;
module.exports.needsRepair = needsRepair;
module.exports.resolveSettings = resolveSettings;
module.exports.shouldAutoOffTitleBar = shouldAutoOffTitleBar;
module.exports.scrollButtonAction = scrollButtonAction;
module.exports.floatingButtonsVisibility = floatingButtonsVisibility;
module.exports.floatingTopOffset = floatingTopOffset;
module.exports.tabToggleRightOffset = tabToggleRightOffset;
module.exports.scaleButtonRightOffset = scaleButtonRightOffset;
module.exports.effectiveUiScale = effectiveUiScale;
module.exports.parseViewTypeList = parseViewTypeList;
module.exports.clampUiScale = clampUiScale;
module.exports.clampFontScale = clampFontScale;
module.exports.effectiveFontPercent = effectiveFontPercent;
module.exports.buildCustomCss = buildCustomCss;
module.exports.UI_SCALE_MIN = UI_SCALE_MIN;
module.exports.UI_SCALE_MAX = UI_SCALE_MAX;
module.exports.FONT_SCALE_MIN = FONT_SCALE_MIN;
module.exports.FONT_SCALE_MAX = FONT_SCALE_MAX;
module.exports.FONT_VARIABLES = FONT_VARIABLES;
