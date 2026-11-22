'use strict';

const assert = require('assert');
const {
  resolveSettings,
  shouldAutoOffTitleBar,
  scrollButtonAction,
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

test('切替ボタンの既定位置は中央', () => {
  assert.strictEqual(DEFAULT_SETTINGS.tabButtonPosition, 'center');
});

test('新しい既定値: 自動オフはオン、切替ボタンはオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.autoOffTabTitleBar, true);
  assert.strictEqual(DEFAULT_SETTINGS.showTabToggleButton, true);
});

console.log(`\n${passed} tests passed`);
