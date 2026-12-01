'use strict';

const assert = require('assert');
const {
  resolveSettings,
  shouldAutoOffTitleBar,
  scrollButtonAction,
  floatingButtonsVisibility,
  floatingTopOffset,
  tabToggleRightOffset,
  scaleButtonRightOffset,
  effectiveUiScale,
  parseViewTypeList,
  clampUiScale,
  clampFontScale,
  effectiveFontPercent,
  buildCustomCss,
  DEFAULT_SETTINGS,
} = require('../main.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

test('端末ローカルの値があればそれが優先される', () => {
  const s = resolveSettings({ threshold: 50 }, { threshold: 99 });
  assert.strictEqual(s.threshold, 50);
});

test('ローカルが無ければ旧 data.json の値を引き継ぐ', () => {
  const s = resolveSettings(null, { threshold: 99 });
  assert.strictEqual(s.threshold, 99);
});

test('どちらも無ければ既定値になる', () => {
  const s = resolveSettings(null, null);
  assert.deepStrictEqual(s, DEFAULT_SETTINGS);
});

test('足りないキーは既定値で補われる', () => {
  const s = resolveSettings({ threshold: 50 }, null);
  assert.strictEqual(s.enabled, DEFAULT_SETTINGS.enabled);
  assert.strictEqual(s.hideTabBarOnTablet, false);
  assert.strictEqual(s.layoutGuard, true);
});

test('タブタイトルバーの自動オフは、有効かつモバイルかつ現在オンのときだけ働く', () => {
  assert.strictEqual(
    shouldAutoOffTitleBar({ enabled: true, isMobile: true, current: true }),
    true
  );
  assert.strictEqual(
    shouldAutoOffTitleBar({ enabled: false, isMobile: true, current: true }),
    false
  );
  assert.strictEqual(
    shouldAutoOffTitleBar({ enabled: true, isMobile: false, current: true }),
    false
  );
  assert.strictEqual(
    shouldAutoOffTitleBar({ enabled: true, isMobile: true, current: false }),
    false
  );
  // 現在値が読めないときは触らない
  assert.strictEqual(
    shouldAutoOffTitleBar({ enabled: true, isMobile: true, current: undefined }),
    false
  );
});

test('スクロールでボタンを出し隠しする判定', () => {
  // 初回は判定しない
  assert.strictEqual(scrollButtonAction(undefined, 100), 'keep');
  // 下へスクロールしたら隠す
  assert.strictEqual(scrollButtonAction(0, 100), 'hide');
  assert.strictEqual(scrollButtonAction(100, 300), 'hide');
  // 上へスクロールしたら出す
  assert.strictEqual(scrollButtonAction(300, 100), 'show');
  // 一番上に戻ったら必ず出す
  assert.strictEqual(scrollButtonAction(300, 0), 'show');
  assert.strictEqual(scrollButtonAction(300, 4), 'show');
  // 微小な動きでは変えない
  assert.strictEqual(scrollButtonAction(100, 101), 'keep');
  assert.strictEqual(scrollButtonAction(100, 99), 'keep');
});

test('フローティングボタンの出し分け', () => {
  // タブレット表示でタブバーが出ている間は、切替ボタンとスケールボタンだけ
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: false, showToggle: true, showSidebar: true, showScale: true }),
    { toggle: true, left: false, right: false, scale: true }
  );
  // タブバーを隠したら、サイドバーの代替ボタンも出る
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: true, showSidebar: true, showScale: true }),
    { toggle: true, left: true, right: true, scale: true }
  );
  // フォーン表示では何も出ない
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: false, tabBarHidden: true, showToggle: true, showSidebar: true, showScale: true }),
    { toggle: false, left: false, right: false, scale: false }
  );
  // 設定で切替ボタンを消したら、サイドバーだけ残る
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: false, showSidebar: true, showScale: true }),
    { toggle: false, left: true, right: true, scale: true }
  );
  // サイドバーの代替ボタンを消す設定も効く
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: true, showSidebar: false, showScale: true }),
    { toggle: true, left: false, right: false, scale: true }
  );
  // スケールボタンを消す設定も効く
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: true, showSidebar: true, showScale: false }),
    { toggle: true, left: true, right: true, scale: false }
  );
});

test('フローティングボタンの上端オフセット', () => {
  // タブバーが出ている間はその下
  assert.strictEqual(floatingTopOffset({ tabBarHidden: false, titleBarOff: true }), 46);
  assert.strictEqual(floatingTopOffset({ tabBarHidden: false, titleBarOff: false }), 46);
  // 隠して、タイトルバーもオフなら隅
  assert.strictEqual(floatingTopOffset({ tabBarHidden: true, titleBarOff: true }), 6);
  // 隠しても、タイトルバーがオンならその下
  assert.strictEqual(floatingTopOffset({ tabBarHidden: true, titleBarOff: false }), 46);
});

test('切替ボタンの右端オフセットは、サイドバーボタンと並ぶときだけ内側にずれる', () => {
  assert.strictEqual(tabToggleRightOffset({ tabBarHidden: true, sidebarButtons: true }), 44);
  assert.strictEqual(tabToggleRightOffset({ tabBarHidden: true, sidebarButtons: false }), 6);
  assert.strictEqual(tabToggleRightOffset({ tabBarHidden: false, sidebarButtons: true }), 6);
});

test('スケールボタンの右端オフセット: 切替ボタンと横並び、非表示中も同じ列', () => {
  // タブバー表示中も、タブ切替ボタン（右オフセット+36）の左隣に並べる
  assert.strictEqual(
    scaleButtonRightOffset({ tabBarHidden: false, toggleVisible: true, toggleRight: 6, sidebarVisible: false }),
    42
  );
  // 切替ボタンが無くても同じ位置（42）に置く
  assert.strictEqual(
    scaleButtonRightOffset({ tabBarHidden: false, toggleVisible: false, toggleRight: 6, sidebarVisible: false }),
    42
  );
  // タブバー非表示中は、タブ切替ボタン（右オフセット+36）の左隣
  assert.strictEqual(
    scaleButtonRightOffset({ tabBarHidden: true, toggleVisible: true, toggleRight: 44, sidebarVisible: true }),
    80
  );
  assert.strictEqual(
    scaleButtonRightOffset({ tabBarHidden: true, toggleVisible: true, toggleRight: 6, sidebarVisible: false }),
    42
  );
  // 切替ボタンが無ければ右サイドバーボタンの左隣、どちらも無ければ隅
  assert.strictEqual(
    scaleButtonRightOffset({ tabBarHidden: true, toggleVisible: false, toggleRight: 6, sidebarVisible: true }),
    44
  );
  assert.strictEqual(
    scaleButtonRightOffset({ tabBarHidden: true, toggleVisible: false, toggleRight: 6, sidebarVisible: false }),
    6
  );
});

test('実効スケール: 折りたたみ中と対象ビューでは 100% に止まり、それ以外は選択値どおり', () => {
  const list = ['excalidraw'];
  // 通常は選択値どおり（クランプも効く）
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: false, activeViewType: 'markdown', unscaledViewTypes: list }), 0.8);
  assert.strictEqual(effectiveUiScale({ uiScale: 2, phoneLayout: false, activeViewType: 'markdown', unscaledViewTypes: list }), 1.1);
  // 折りたたみ中は止まる
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: true, activeViewType: 'markdown', unscaledViewTypes: list }), 1);
  // 対象ビュー（excalidraw）では止まる
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: false, activeViewType: 'excalidraw', unscaledViewTypes: list }), 1);
  // ビュー不明・リスト不正でも選択値どおり
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: false, activeViewType: null, unscaledViewTypes: list }), 0.8);
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: false, activeViewType: 'excalidraw', unscaledViewTypes: null }), 0.8);
  // 既定リストに excalidraw が入っている
  assert.deepStrictEqual(DEFAULT_SETTINGS.unscaledViewTypes, ['excalidraw']);
});

test('ビュータイプ一覧のパース: カンマ区切り、前後の空白と重複を落とす', () => {
  assert.deepStrictEqual(parseViewTypeList('excalidraw, kanban'), ['excalidraw', 'kanban']);
  assert.deepStrictEqual(parseViewTypeList(' excalidraw ,excalidraw,,'), ['excalidraw']);
  assert.deepStrictEqual(parseViewTypeList(''), []);
  assert.deepStrictEqual(parseViewTypeList(null), []);
});

test('サイドバーの代替ボタンは既定でオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.showSidebarButtons, true);
});

test('新しい既定値: 自動オフはオン、切替ボタンはオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.autoOffTabTitleBar, true);
  assert.strictEqual(DEFAULT_SETTINGS.showTabToggleButton, true);
});

test('表示スケールの既定値: どちらも等倍、ボタンはオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.uiScale, 1);
  assert.strictEqual(DEFAULT_SETTINGS.fontScale, 1);
  assert.strictEqual(DEFAULT_SETTINGS.showScaleButton, true);
});

test('UIスケールのクランプは 0.6〜1.1（縮小中心）', () => {
  assert.strictEqual(clampUiScale(1), 1);
  assert.strictEqual(clampUiScale(0.8), 0.8);
  assert.strictEqual(clampUiScale(0.2), 0.6);
  assert.strictEqual(clampUiScale(1.1), 1.1);
  assert.strictEqual(clampUiScale(2), 1.1);
  assert.strictEqual(clampUiScale(0.876), 0.88);
  // 不正な値は等倍に戻す
  assert.strictEqual(clampUiScale(NaN), 1);
  assert.strictEqual(clampUiScale('0.8'), 1);
  assert.strictEqual(clampUiScale(undefined), 1);
});

test('フォントスケールのクランプは 0.8〜1.2', () => {
  assert.strictEqual(clampFontScale(1), 1);
  assert.strictEqual(clampFontScale(1.1), 1.1);
  assert.strictEqual(clampFontScale(0.5), 0.8);
  assert.strictEqual(clampFontScale(1.5), 1.2);
  assert.strictEqual(clampFontScale(NaN), 1);
});

test('実効フォントサイズは UIスケール × フォントスケール', () => {
  // 要素を縮めるとフォントも自動で追随する
  assert.strictEqual(effectiveFontPercent(0.8, 1), 80);
  assert.strictEqual(effectiveFontPercent(1, 1), 100);
  assert.strictEqual(effectiveFontPercent(1.1, 1), 110);
  // フォント側は相対の微調整
  assert.strictEqual(effectiveFontPercent(0.8, 1.1), 88);
  assert.strictEqual(effectiveFontPercent(0.8, 0.9), 72);
  // 範囲外はクランプしてから掛ける
  assert.strictEqual(effectiveFontPercent(2, 2), 132);
});

test('スケール救済のリセットマーカーは既定で空', () => {
  assert.strictEqual(DEFAULT_SETTINGS.scaleResetFor, '');
});

test('カスタムCSS: タブバー非表示のルール', () => {
  const css = buildCustomCss({ hideTabBar: true, fontBases: {}, fontScale: 1 });
  assert.ok(css.includes('.workspace-tab-header-container'));
  assert.ok(css.includes('display: none !important'));
  const off = buildCustomCss({ hideTabBar: false, fontBases: {}, fontScale: 1 });
  assert.ok(!off.includes('.workspace-tab-header-container'));
});

test('カスタムCSS: フォントスケールは実測ベースを倍率で書き直す', () => {
  const css = buildCustomCss({
    hideTabBar: false,
    fontBases: { '--font-ui-medium': 15, '--font-text-size': 16 },
    fontScale: 1.2,
  });
  assert.ok(css.includes('--font-ui-medium: 18px !important;'));
  assert.ok(css.includes('--font-text-size: 19.2px !important;'));
  // 等倍ならフォントの上書きは出さない
  const none = buildCustomCss({
    hideTabBar: false,
    fontBases: { '--font-ui-medium': 15 },
    fontScale: 1,
  });
  assert.ok(!none.includes('--font-ui-medium'));
  // ベースが無い変数は出さない
  const partial = buildCustomCss({
    hideTabBar: false,
    fontBases: { '--font-ui-medium': 15 },
    fontScale: 0.9,
  });
  assert.ok(partial.includes('--font-ui-medium: 13.5px !important;'));
  assert.ok(!partial.includes('--font-text-size'));
});

test('カスタムCSS: ノート幅拡張（マージン維持）は常時入り、モバイル限定', () => {
  const css = buildCustomCss({ hideTabBar: false, fontBases: {}, fontScale: 1 });
  assert.ok(css.includes('body.is-mobile .app-container { --file-line-width: 100%; }'));
  assert.ok(css.includes('.markdown-preview-sizer'));
  assert.ok(css.includes('.cm-sizer'));
  assert.ok(css.includes('max-width: none !important'));
  // マージン変数には触らない（元の余白を維持する）
  assert.ok(!css.includes('--file-margins'));
});

test('カスタムCSS: 高さ補正はスタイル要素には入れない（インライン !important で行う）', () => {
  const css = buildCustomCss({ hideTabBar: false, fontBases: {}, fontScale: 1 });
  assert.ok(!css.includes('100dvh'));
  assert.ok(!css.includes('.app-container { height'));
});

console.log(`\n${passed} tests passed`);
