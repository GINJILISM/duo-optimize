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
function floatingButtonsVisibility({ isTablet, tabBarHidden, showToggle, showSidebar }) {
  const base = Boolean(isTablet);
  const sidebar = base && Boolean(tabBarHidden) && Boolean(showSidebar);
  return {
    toggle: base && Boolean(showToggle),
    left: sidebar,
    right: sidebar,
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
    this.buttonObserver = null;
    this.buttonScrollHidden = false;
    this.scrollerPositions = new WeakMap();
    this.scrollHandler = null;
    this.layoutGuard = new LayoutGuard(this);
    this.applyShieldState();
    this.applyLayoutGuardState();
    this.applyTabBarStyle();
    this.applyAutoOffTitleBar();
    this.setupFloatingButtons();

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

    this.addSettingTab(new DuoOptimizeSettingTab(this.app, this));
  }

  onunload() {
    this.detachShield();
    if (this.layoutGuard) this.layoutGuard.detach();
    this.removeTabBarStyle();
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

  // Add or remove the style that hides the tab bar in the tablet layout
  applyTabBarStyle() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    let el = doc.getElementById('duo-optimize-style');
    if (this.settings.hideTabBarOnTablet) {
      if (!el) {
        el = doc.createElement('style');
        el.id = 'duo-optimize-style';
        doc.head.appendChild(el);
      }
      el.textContent =
        'body.is-tablet .workspace-tab-header-container { display: none !important; }';
    } else if (el) {
      el.remove();
    }
    this.updateFloatingButtons();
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
    if (!this.settings.showTabToggleButton && !this.settings.showSidebarButtons) return;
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
    left.style.left = '6px';
    right.style.right = '6px';
    this.floatingButtons = { toggle, left, right };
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
    });
    const titleBarOff = this.readTitleBarConfig() === false;
    const top = floatingTopOffset({ tabBarHidden, titleBarOff });
    const topCss = `calc(env(safe-area-inset-top, 0px) + ${top}px)`;
    const entries = [
      [b.toggle, vis.toggle],
      [b.left, vis.left],
      [b.right, vis.right],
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
    if (b.toggle) {
      if (vis.toggle && !this.buttonScrollHidden && tabBarHidden) {
        b.toggle.style.opacity = '1';
      }
      b.toggle.style.left = 'auto';
      b.toggle.style.transform = '';
      b.toggle.style.right = `${tabToggleRightOffset({ tabBarHidden, sidebarButtons: vis.right })}px`;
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

    containerEl.createEl('p', {
      text: `Diagnostics: ${this.plugin.swallowedCount} move events swallowed, ${this.plugin.layoutRepairCount} layout repairs, last check: "${this.plugin.lastLayoutCheck}". Reopen the settings to refresh.`,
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
