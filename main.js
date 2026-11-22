'use strict';

/*
 * iPhone Duo Optimize
 *
 * 折りたたみスマホで Obsidian モバイルを使うときの困りごとを直す。
 *
 * 1. タップ保護（touch slop）
 *    サイドバーを開く横スワイプは、短いタッチや小さな指のブレでも
 *    ドロワーが指に追従して動き、プラグインの左側の操作と競合する。
 *    横移動がしきい値を超えるまでは move イベントを先へ渡さないことで、
 *    スワイプ自体は残したままタップのピクつきだけを止める。
 *
 * 2. レイアウト監視
 *    Obsidian は画面の短辺の大きさでフォーン表示とタブレット表示を
 *    切り替えるが、折りたたみ端末では開閉のたびに判定がずれて、
 *    両方が混ざった表示になることがある（本体側の既知の不安定さで、
 *    直すには再起動が要るとされる）。このプラグインは resize の後に
 *    body の is-phone / is-tablet クラスと画面サイズの整合をチェックし、
 *    ずれていたらクラスを期待モードに直して resize を再送する。
 *    あわせて「モバイル表示に固定（実験的）」も用意する。ただし固定は
 *    クラス単位の見た目までで、本体が起動時に組み立てる土台
 *    （ワークスペースの構成そのもの）はプラグインからは変えられない。
 *
 * 3. タブバーを隠す＋フローティングボタン
 *    開いたとき（タブレット表示）の上のタブバーを CSS で隠す。
 *    閉じたとき（フォーン表示）には影響しない。右上の小さなボタンから
 *    表示と非表示をその場で切り替えられる。タブバーを隠すと本体の
 *    サイドバーボタンも一緒に消えるため、隠している間は左上と右上に
 *    代わりのサイドバーボタンを出す（右上の切替ボタンとは重ならない
 *    並びにする）。ボタン類は下スクロールで隠れ、上スクロールと
 *    一番上で再び見える。
 *
 * 4. タブタイトルバーの自動オフ
 *    本体の「外観 → タブタイトルバーを表示」（内部キー showViewHeader）を、
 *    起動時にオフへ寄せる。折りたたみでは画面を広く使うほうが快適なため。
 *    途中で本体設定をオンに戻した場合は、そのセッションでは触らない。
 *
 * 設定は端末ごとの保存領域（localStorage）に置き、同期しない。
 * 端末ごとに違う値を保てるので、PC など他の端末に影響しない。
 * 初回だけ、旧バージョンの data.json（同期対象）があれば引き継ぐ。
 */

// テストから判定ロジックだけ読み込めるよう、require の失敗を許容する。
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

const LOCAL_SETTINGS_KEY = 'iphone-duo-optimize:settings';
// 本体設定「タブタイトルバーを表示」の内部キー（旧名 Show view header）
const TITLE_BAR_CONFIG_KEY = 'showViewHeader';

const DEFAULT_SETTINGS = {
  // タップ保護
  enabled: true,
  // 横移動がこの距離（px）を超えるまではドロワーが指に追従しない
  threshold: 36,
  // 実験的: タッチで効かない場合にポインターイベントにも同じ保護をかける
  alsoPointer: false,
  // レイアウト監視
  layoutGuard: true,
  // 実験的: 画面サイズによらずフォーン表示に固定する（クラス単位）
  lockPhone: false,
  // 短辺がこの px 以上ならタブレット表示が期待値（本体の判定は 600 前後）
  layoutThreshold: 600,
  // 開いたとき（タブレット表示）の上のタブバーを隠す
  hideTabBarOnTablet: false,
  // タブバーの表示を切り替える右上ボタンを出す
  showTabToggleButton: true,
  // タブバーを隠したとき、隅にサイドバーを開くボタンを出す
  showSidebarButtons: true,
  // 本体のタブタイトルバーを起動時に自動でオフにする
  autoOffTabTitleBar: true,
};

// --- ジェスチャー判定（DOM から切り離した状態機械。tests/run.js で検証する） ---
class GestureGate {
  constructor() {
    this.tracking = false;
    this.released = false;
    this.startX = 0;
    this.startY = 0;
  }

  start(x, y, touchCount) {
    if (touchCount !== 1) {
      // 2本指以上はピンチ等に任せて干渉しない
      this.tracking = false;
      this.released = true;
      return;
    }
    this.tracking = true;
    this.released = false;
    this.startX = x;
    this.startY = y;
  }

  // この move を止めるべきなら true を返す
  move(x, y, threshold) {
    if (!this.tracking || this.released) return false;
    const adx = Math.abs(x - this.startX);
    const ady = Math.abs(y - this.startY);
    if (ady >= 10 && ady > adx) {
      // 縦方向が優勢 = スクロールとみなして解放
      this.released = true;
      return false;
    }
    if (adx >= threshold && adx >= ady) {
      // 本物の横スワイプとみなして解放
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

// --- レイアウト判定（純粋関数。tests/layout-tests.js で検証する） ---

// 画面の短辺から期待されるモードを返す
function classifyLayout(minDimension, threshold) {
  return minDimension >= threshold ? 'tablet' : 'phone';
}

// body クラスの状態から現在のモードを読む。両方ある場合は混在（mixed）
function bodyModeFromClasses(hasPhone, hasTablet) {
  if (hasPhone && hasTablet) return 'mixed';
  if (hasPhone) return 'phone';
  if (hasTablet) return 'tablet';
  return 'unknown';
}

// 設定と画面サイズから、あるべきモードを決める
function resolveExpectedMode({ lockPhone, minDimension, threshold }) {
  if (lockPhone) return 'phone';
  return classifyLayout(minDimension, threshold);
}

// 期待モードと現在モードが食い違っていれば修復が必要
function needsRepair(expected, actual) {
  return expected !== actual;
}

// --- 設定の解決（純粋関数。tests/settings-tests.js で検証する） ---
// 端末ローカルの値があればそれを使い、無ければ旧 data.json の値を引き継ぐ
function resolveSettings(local, synced) {
  if (local && typeof local === 'object') {
    return Object.assign({}, DEFAULT_SETTINGS, local);
  }
  return Object.assign({}, DEFAULT_SETTINGS, synced || {});
}

// タブタイトルバーを自動でオフにすべきか。
// 本体側の現在値が読み取れない（undefined）ときは、キーが変わった
// 可能性があるので触らない。
function shouldAutoOffTitleBar({ enabled, isMobile, current }) {
  return Boolean(enabled) && Boolean(isMobile) && current === true;
}

// スクロール位置の変化から、フローティングボタンを出すか隠すかを決める。
// 一番上では常に出す。下へのスクロールで隠し、上へのスクロールで出す。
function scrollButtonAction(lastTop, top, topThreshold = 4, delta = 2) {
  if (top <= topThreshold) return 'show';
  if (lastTop == null) return 'keep';
  if (top - lastTop > delta) return 'hide';
  if (lastTop - top > delta) return 'show';
  return 'keep';
}

// フローティングボタンの出し分け。
// サイドバーの代替ボタンは、タブバーを隠している間だけ出す
// （出ている間は本体のボタンがあるため）。
function floatingButtonsVisibility({ isTablet, tabBarHidden, showToggle, showSidebar }) {
  const base = Boolean(isTablet);
  const sidebar = base && Boolean(tabBarHidden) && Boolean(showSidebar);
  return {
    toggle: base && Boolean(showToggle),
    left: sidebar,
    right: sidebar,
  };
}

// フローティングボタンの上端オフセット（px、セーフエリアは別に足す）。
// タブバーが出ている間はその下に置く。隠したときは、タブタイトルバーも
// オフなら隅に、オンならその下に置く。
function floatingTopOffset({ tabBarHidden, titleBarOff }) {
  if (!tabBarHidden) return 46;
  return titleBarOff ? 6 : 46;
}

// 切替ボタンの右端オフセット（px）。
// 右サイドバーの代替ボタンと並ぶときは、その分だけ内側にずらす。
function tabToggleRightOffset({ tabBarHidden, sidebarButtons }) {
  return tabBarHidden && sidebarButtons ? 44 : 6;
}

// --- レイアウト監視（DOM 側の配線） ---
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
    // 起動直後にも1回だけ確認する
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

  // 本体と競合して直し合いにならないよう、短時間の修復回数に上限を付ける
  repairAllowed(now) {
    this.repairTimes = this.repairTimes.filter((t) => now - t < 10000);
    return this.repairTimes.length < 3;
  }

  // 戻り値: { expected, actual, repaired }
  checkAndRepair() {
    const expected = this.expectedMode();
    const actual = this.currentBodyMode();
    const plugin = this.plugin;
    plugin.lastLayoutCheck = `期待 ${expected} / 現在 ${actual}`;
    if (!needsRepair(expected, actual)) {
      return { expected, actual, repaired: false };
    }
    const now = Date.now();
    if (!this.repairAllowed(now)) {
      plugin.lastLayoutCheck += '（競合のため修復を保留）';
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
    // 本体側のレイアウト処理にも再判定させる
    window.dispatchEvent(new Event('resize'));
    plugin.layoutRepairCount++;
    plugin.lastLayoutCheck += ' → 修復した';
    return { expected, actual, repaired: true };
  }
}

class IphoneDuoOptimizePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.swallowedCount = 0;
    this.layoutRepairCount = 0;
    this.lastLayoutCheck = 'まだ';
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
      name: 'タップ保護のオン/オフを切り替え',
      callback: async () => {
        this.settings.enabled = !this.settings.enabled;
        await this.saveSettings();
        this.applyShieldState();
        new Notice(
          `iPhone Duo Optimize: タップ保護を${this.settings.enabled ? 'オン' : 'オフ'}にしました`
        );
      },
    });

    this.addCommand({
      id: 'repair-layout',
      name: 'レイアウトの整合性をチェックして直す',
      callback: () => {
        const { expected, actual, repaired } = this.layoutGuard.checkAndRepair();
        new Notice(
          repaired
            ? `iPhone Duo Optimize: レイアウトを直しました（${actual} → ${expected}）`
            : `iPhone Duo Optimize: レイアウトは正常です（${actual}）`
        );
      },
    });

    this.addCommand({
      id: 'toggle-tab-bar',
      name: 'タブバーの表示/非表示を切り替え',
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
    } catch (e) {
      local = null;
    }
    // 端末ローカルに値が無ければ、旧バージョンの data.json から一度だけ引き継ぐ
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
      // 保存に失敗しても動作は続ける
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
    // デスクトップではレイアウト監視は不要
    if (this.settings.layoutGuard && Platform.isMobile) this.layoutGuard.attach();
    else this.layoutGuard.detach();
  }

  // 開いたとき（タブレット表示）のタブバーを隠すスタイルを出し入れする
  applyTabBarStyle() {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    let el = doc.getElementById('iphone-duo-optimize-style');
    if (this.settings.hideTabBarOnTablet) {
      if (!el) {
        el = doc.createElement('style');
        el.id = 'iphone-duo-optimize-style';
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
    const el = doc.getElementById('iphone-duo-optimize-style');
    if (el) el.remove();
  }

  // タブバーの表示状態を切り替える（ボタンとコマンドの共通処理）
  async toggleTabBar() {
    this.settings.hideTabBarOnTablet = !this.settings.hideTabBarOnTablet;
    await this.saveSettings();
    this.applyTabBarStyle();
    new Notice(
      `iPhone Duo Optimize: タブバーを${this.settings.hideTabBarOnTablet ? '隠しました' : '表示しました'}`
    );
  }

  // サイドバーの開閉。本体の split API を使い、駄目ならコマンドで代替する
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
        // どちらも使えない環境では何もしない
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
      // アイコンが無い環境では文字で代用する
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

  // フローティングボタン一式（切替＋左右サイドバー）を用意する
  setupFloatingButtons() {
    this.teardownFloatingButtons();
    if (!Platform.isMobile) return;
    if (!this.settings.showTabToggleButton && !this.settings.showSidebarButtons) return;
    const toggle = this.makeFloatingButton(
      'iphone-duo-optimize-tab-toggle',
      'panel-top',
      'タブ',
      'タブバーの表示を切り替え',
      () => {
        this.toggleTabBar();
      }
    );
    const left = this.makeFloatingButton(
      'iphone-duo-optimize-left-toggle',
      'panel-left',
      '左',
      '左サイドバーを開閉',
      () => {
        this.toggleSidebar('left');
      }
    );
    const right = this.makeFloatingButton(
      'iphone-duo-optimize-right-toggle',
      'panel-right',
      '右',
      '右サイドバーを開閉',
      () => {
        this.toggleSidebar('right');
      }
    );
    left.style.left = '6px';
    right.style.right = '6px';
    this.floatingButtons = { toggle, left, right };
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    // スクロールでボタンを出し隠しするための監視
    this.scrollHandler = (e) => this.handleScrollForButton(e);
    doc.addEventListener('scroll', this.scrollHandler, { capture: true, passive: true });
    // body のクラス変化（フォーン⇔タブレット切替）に追随する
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
    // 切替ボタンは、タブバーを隠している間は濃くして状態を示す。
    // 右サイドバーの代替ボタンと並ぶときは、その分だけ内側にずらす
    if (b.toggle) {
      if (vis.toggle && !this.buttonScrollHidden && tabBarHidden) {
        b.toggle.style.opacity = '1';
      }
      b.toggle.style.left = 'auto';
      b.toggle.style.transform = '';
      b.toggle.style.right = `${tabToggleRightOffset({ tabBarHidden, sidebarButtons: vis.right })}px`;
    }
  }

  // スクロール方向を見て、ボタンの出し隠しを切り替える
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

  // 本体のタブタイトルバー設定を読む。読めなければ undefined
  readTitleBarConfig() {
    try {
      return this.app.vault.getConfig(TITLE_BAR_CONFIG_KEY);
    } catch (e) {
      return undefined;
    }
  }

  // 自動オフの条件を満たすときだけ、本体設定をオフへ寄せる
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
      text: 'このプラグインの設定は端末ごとに保存され、同期されません。PC など他の端末には影響しません。',
    });

    containerEl.createEl('h3', { text: 'タップ保護' });
    containerEl.createEl('p', {
      text: '横スワイプでサイドバーを開く操作はそのままに、タップや小さな指のブレでドロワーがピクピク動くのを防ぎます。',
    });

    new Setting(containerEl)
      .setName('タップ保護を有効にする')
      .setDesc('オフにすると Obsidian 標準の動きに戻ります。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enabled).onChange(async (value) => {
          this.plugin.settings.enabled = value;
          await this.plugin.saveSettings();
          this.plugin.applyShieldState();
        })
      );

    new Setting(containerEl)
      .setName('しきい値（px）')
      .setDesc(
        '横移動がこの距離を超えるまでは、サイドバーが指に追従しません。大きくするとタップは安定しますが、スワイプの出だしが重く感じます。'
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
      .setName('ポインターイベントにも保護をかける（実験的）')
      .setDesc(
        'タッチイベントだけで効かない場合に試してください。Excalidraw などポインターで描くプラグインの書き始めが、しきい値の分だけ遅れて見えることがあります。ペンの入力には影響しません。'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.alsoPointer).onChange(async (value) => {
          this.plugin.settings.alsoPointer = value;
          await this.plugin.saveSettings();
          this.plugin.detachShield();
          this.plugin.applyShieldState();
        })
      );

    containerEl.createEl('h3', { text: 'レイアウト監視' });
    containerEl.createEl('p', {
      text: '開閉のあとにフォーン表示とタブレット表示が混ざることがあるため、画面サイズと表示モードの整合をチェックして、ずれていたら直します。',
    });

    new Setting(containerEl)
      .setName('レイアウト監視を有効にする')
      .setDesc('画面サイズが変わったあと、少し待ってから整合性をチェックします。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.layoutGuard).onChange(async (value) => {
          this.plugin.settings.layoutGuard = value;
          await this.plugin.saveSettings();
          this.plugin.applyLayoutGuardState();
        })
      );

    new Setting(containerEl)
      .setName('モバイル表示に固定する（実験的）')
      .setDesc(
        '画面が広くてもフォーン表示に寄せます。直せるのは表示クラスまでで、本体が起動時に組む土台は変わりません。開いた状態で表示が崩れる場合はオフにしてください。'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.lockPhone).onChange(async (value) => {
          this.plugin.settings.lockPhone = value;
          await this.plugin.saveSettings();
          if (this.plugin.layoutGuard) this.plugin.layoutGuard.scheduleCheck(300);
        })
      );

    new Setting(containerEl)
      .setName('タブレット判定のしきい値（短辺 px）')
      .setDesc(
        '画面の短辺がこの値以上ならタブレット表示が正しいとみなします。本体の判定は 600 前後とされています。'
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

    containerEl.createEl('h3', { text: '表示' });

    new Setting(containerEl)
      .setName('開いたとき上のタブバーを隠す')
      .setDesc(
        'タブレット表示のときだけ、上のタブバーを隠します。閉じたときの表示には影響しません。'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.hideTabBarOnTablet).onChange(async (value) => {
          this.plugin.settings.hideTabBarOnTablet = value;
          await this.plugin.saveSettings();
          this.plugin.applyTabBarStyle();
        })
      );

    new Setting(containerEl)
      .setName('タブバーの切替ボタンを出す')
      .setDesc(
        'タブレット表示のとき、画面の右上に小さなボタンを出します。押すたびにタブバーの表示と非表示が切り替わります。タブバーが出ている間はそのすぐ下に、隠している間は右上の隅に（サイドバーのボタンの内側に）置くので、本体のボタンとは重なりません。コマンドパレットの「タブバーの表示/非表示を切り替え」からも切り替えられます。'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showTabToggleButton).onChange(async (value) => {
          this.plugin.settings.showTabToggleButton = value;
          await this.plugin.saveSettings();
          this.plugin.setupFloatingButtons();
        })
      );

    new Setting(containerEl)
      .setName('タブバーを隠したとき隅にサイドバーのボタンを出す')
      .setDesc(
        'タブバーを隠すと、本体のサイドバーを開くボタンも一緒に消えます。その間の代わりとして、左上と右上に小さなボタンを出します。下へスクロールするとボタン類は透明になり、上へスクロールするか一番上まで戻ると再び見えます。'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showSidebarButtons).onChange(async (value) => {
          this.plugin.settings.showSidebarButtons = value;
          await this.plugin.saveSettings();
          this.plugin.setupFloatingButtons();
        })
      );

    new Setting(containerEl)
      .setName('タブタイトルバーを自動でオフにする')
      .setDesc(
        '本体の「外観 → タブタイトルバーを表示」を、アプリ起動時にオフへ寄せます。途中で本体の設定をオンに戻した場合は、そのセッションではそのままになります。この自動オフを切ってもタイトルバーは戻らないので、戻すときは本体の設定からどうぞ。'
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoOffTabTitleBar).onChange(async (value) => {
          this.plugin.settings.autoOffTabTitleBar = value;
          await this.plugin.saveSettings();
          if (value) this.plugin.applyAutoOffTitleBar();
        })
      );

    containerEl.createEl('p', {
      text: `診断: 止めた move イベントは ${this.plugin.swallowedCount} 件、レイアウト修復は ${this.plugin.layoutRepairCount} 件、最後のチェックは「${this.plugin.lastLayoutCheck}」です。設定を開き直すと更新されます。`,
    });
  }
}

module.exports = IphoneDuoOptimizePlugin;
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
