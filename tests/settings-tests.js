'use strict';

const assert = require('assert');
const {
  resolveSettings,
  shouldAutoOffTitleBar,
  scrollButtonAction,
  floatingButtonsVisibility,
  floatingTopOffset,
  tabToggleRightOffset,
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
  // タブレット表示でタブバーが出ている間は、切替ボタンだけ
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: false, showToggle: true, showSidebar: true }),
    { toggle: true, left: false, right: false }
  );
  // タブバーを隠したら、サイドバーの代替ボタンも出る
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: true, showSidebar: true }),
    { toggle: true, left: true, right: true }
  );
  // フォーン表示では何も出ない
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: false, tabBarHidden: true, showToggle: true, showSidebar: true }),
    { toggle: false, left: false, right: false }
  );
  // 設定で切替ボタンを消したら、サイドバーだけ残る
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: false, showSidebar: true }),
    { toggle: false, left: true, right: true }
  );
  // サイドバーの代替ボタンを消す設定も効く
  assert.deepStrictEqual(
    floatingButtonsVisibility({ isTablet: true, tabBarHidden: true, showToggle: true, showSidebar: false }),
    { toggle: true, left: false, right: false }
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

test('サイドバーの代替ボタンは既定でオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.showSidebarButtons, true);
});

test('新しい既定値: 自動オフはオン、切替ボタンはオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.autoOffTabTitleBar, true);
  assert.strictEqual(DEFAULT_SETTINGS.showTabToggleButton, true);
});

console.log(`\n${passed} tests passed`);
