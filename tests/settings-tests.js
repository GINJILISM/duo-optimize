'use strict';

const assert = require('assert');
const { resolveSettings, shouldAutoOffTitleBar, DEFAULT_SETTINGS } = require('../main.js');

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

test('新しい既定値: 自動オフはオン、切替ボタンはオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.autoOffTabTitleBar, true);
  assert.strictEqual(DEFAULT_SETTINGS.showTabToggleButton, true);
});

console.log(`\n${passed} tests passed`);
