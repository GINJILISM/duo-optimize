'use strict';

const assert = require('assert');
const { GestureGate } = require('../main.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

test('タップの小さなブレは全部止める', () => {
  const g = new GestureGate();
  g.start(100, 200, 1);
  assert.strictEqual(g.move(103, 201, 36), true);
  assert.strictEqual(g.move(108, 199, 36), true);
  assert.strictEqual(g.move(95, 204, 36), true);
  g.end();
});

test('しっかりした横スワイプはしきい値で解放される', () => {
  const g = new GestureGate();
  g.start(50, 200, 1);
  assert.strictEqual(g.move(70, 202, 36), true); // 20px: まだ止める
  assert.strictEqual(g.move(90, 203, 36), false); // 40px: 解放
  assert.strictEqual(g.move(140, 203, 36), false); // 解放後は止めない
  g.end();
});

test('縦スクロールは早めに解放される', () => {
  const g = new GestureGate();
  g.start(100, 100, 1);
  assert.strictEqual(g.move(102, 115, 36), false); // dy=15 が優勢
  g.end();
});

test('2本指は干渉しない', () => {
  const g = new GestureGate();
  g.start(100, 100, 2);
  assert.strictEqual(g.move(160, 100, 36), false);
  g.end();
});

test('end のあとは次のジェスチャーを新たに判定する', () => {
  const g = new GestureGate();
  g.start(50, 200, 1);
  g.move(120, 200, 36); // 解放まで進める
  g.end();
  g.start(50, 200, 1);
  assert.strictEqual(g.move(60, 200, 36), true); // 新しいタップはまた止める
  g.end();
});

test('しきい値を変えると解放タイミングが変わる', () => {
  const g = new GestureGate();
  g.start(0, 0, 1);
  assert.strictEqual(g.move(50, 0, 80), true); // 50px < 80px
  assert.strictEqual(g.move(90, 0, 80), false); // 90px >= 80px で解放
  g.end();
});

console.log(`\n${passed} tests passed`);
