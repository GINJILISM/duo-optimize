'use strict';

const assert = require('assert');
const {
  classifyLayout,
  bodyModeFromClasses,
  resolveExpectedMode,
  needsRepair,
} = require('../main.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

test('短辺がしきい値未満なら phone、以上なら tablet', () => {
  assert.strictEqual(classifyLayout(320, 600), 'phone');
  assert.strictEqual(classifyLayout(599, 600), 'phone');
  assert.strictEqual(classifyLayout(600, 600), 'tablet');
  assert.strictEqual(classifyLayout(692, 600), 'tablet');
});

test('body クラスから現在のモードを読む', () => {
  assert.strictEqual(bodyModeFromClasses(true, false), 'phone');
  assert.strictEqual(bodyModeFromClasses(false, true), 'tablet');
  assert.strictEqual(bodyModeFromClasses(true, true), 'mixed');
  assert.strictEqual(bodyModeFromClasses(false, false), 'unknown');
});

test('モバイル固定がオンなら常に phone が期待値', () => {
  assert.strictEqual(
    resolveExpectedMode({ lockPhone: true, minDimension: 1000, threshold: 600 }),
    'phone'
  );
  assert.strictEqual(
    resolveExpectedMode({ lockPhone: false, minDimension: 1000, threshold: 600 }),
    'tablet'
  );
  assert.strictEqual(
    resolveExpectedMode({ lockPhone: false, minDimension: 390, threshold: 600 }),
    'phone'
  );
});

test('期待と現在が違えば修復が必要', () => {
  assert.strictEqual(needsRepair('phone', 'tablet'), true);
  assert.strictEqual(needsRepair('tablet', 'phone'), true);
  assert.strictEqual(needsRepair('phone', 'mixed'), true);
  assert.strictEqual(needsRepair('tablet', 'unknown'), true);
  assert.strictEqual(needsRepair('phone', 'phone'), false);
  assert.strictEqual(needsRepair('tablet', 'tablet'), false);
});

console.log(`\n${passed} tests passed`);
