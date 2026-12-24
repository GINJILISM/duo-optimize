'use strict';

const assert = require('assert');
const {
  resolveSettings,
  pruneSettings,
  isUnfoldedSize,
  scrollButtonAction,
  effectiveUiScale,
  parseViewTypeList,
  clampUiScale,
  clampFontScale,
  effectiveFontPercent,
  buildCustomCss,
  DEFAULT_SETTINGS,
  RIBBON_BODY_CLASS,
} = require('../main.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

test('端末ローカルの値があればそれが優先される', () => {
  const s = resolveSettings({ uiScale: 0.8 }, { uiScale: 0.9 });
  assert.strictEqual(s.uiScale, 0.8);
});

test('ローカルが無ければ旧 data.json の値を引き継ぐ', () => {
  const s = resolveSettings(null, { uiScale: 0.9 });
  assert.strictEqual(s.uiScale, 0.9);
});

test('どちらも無ければ既定値になる', () => {
  const s = resolveSettings(null, null);
  assert.deepStrictEqual(s, DEFAULT_SETTINGS);
});

test('足りないキーは既定値で補われる', () => {
  const s = resolveSettings({ uiScale: 0.8 }, null);
  assert.strictEqual(s.showRibbon, true);
  assert.strictEqual(s.showScaleButton, true);
  assert.strictEqual(s.fontScale, 1);
});

test('旧バージョンの設定キーは取り除かれる', () => {
  const s = pruneSettings(
    resolveSettings(
      { uiScale: 0.8, enabled: true, threshold: 36, layoutGuard: true, hideTabBarOnTablet: true },
      null
    )
  );
  assert.deepStrictEqual(Object.keys(s).sort(), Object.keys(DEFAULT_SETTINGS).sort());
  assert.strictEqual(s.uiScale, 0.8);
});

test('開いた状態の判定は短辺 600px 以上', () => {
  assert.strictEqual(isUnfoldedSize(320), false);
  assert.strictEqual(isUnfoldedSize(599), false);
  assert.strictEqual(isUnfoldedSize(600), true);
  assert.strictEqual(isUnfoldedSize(669), true);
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

test('実効スケール: 折りたたみ中と対象ビューでは 100% に止まり、それ以外は選択値どおり', () => {
  const list = ['excalidraw'];
  // 通常は選択値どおり（クランプも効く）
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: false, activeViewType: 'markdown', unscaledViewTypes: list }), 0.8);
  assert.strictEqual(effectiveUiScale({ uiScale: 2, phoneLayout: false, activeViewType: 'markdown', unscaledViewTypes: list }), 1.1);
  // 折りたたみ中は止まる
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, phoneLayout: true, activeViewType: 'markdown', unscaledViewTypes: list }), 1);
  // Folded uses its own value, independent of the unfolded one
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, uiScaleFolded: 0.7, phoneLayout: true, activeViewType: 'markdown', unscaledViewTypes: list }), 0.7);
  assert.strictEqual(effectiveUiScale({ uiScale: 0.8, uiScaleFolded: 0.7, phoneLayout: false, activeViewType: 'markdown', unscaledViewTypes: list }), 0.8);
  assert.strictEqual(effectiveUiScale({ uiScale: 1, uiScaleFolded: 0.7, phoneLayout: true, activeViewType: 'excalidraw', unscaledViewTypes: list }), 1);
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

test('リボンメニューは既定でオン', () => {
  assert.strictEqual(DEFAULT_SETTINGS.showRibbon, true);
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

test('カスタムCSS: リボンメニューのルールはプラグインの body クラス限定', () => {
  const css = buildCustomCss({ fontBases: {}, fontScale: 1 });
  assert.ok(css.includes(`body.${RIBBON_BODY_CLASS} .workspace-ribbon`));
  assert.ok(css.includes('display: flex !important'));
  assert.ok(css.includes('min-width: 44px !important'));
  assert.ok(css.includes('opacity: 1 !important'));
  assert.ok(css.includes('.hearth-leaf-host .view-content'));
  // コアのレイアウトクラスには触らない
  assert.ok(!css.includes('is-tablet'));
  assert.ok(!css.includes('is-phone'));
});

test('カスタムCSS: フォントスケールは実測ベースを倍率で書き直す', () => {
  const css = buildCustomCss({
    fontBases: { '--font-ui-medium': 15, '--font-text-size': 16 },
    fontScale: 1.2,
  });
  assert.ok(css.includes('--font-ui-medium: 18px !important;'));
  assert.ok(css.includes('--font-text-size: 19.2px !important;'));
  // 等倍ならフォントの上書きは出さない
  const none = buildCustomCss({
    fontBases: { '--font-ui-medium': 15 },
    fontScale: 1,
  });
  assert.ok(!none.includes('--font-ui-medium'));
  // ベースが無い変数は出さない
  const partial = buildCustomCss({
    fontBases: { '--font-ui-medium': 15 },
    fontScale: 0.9,
  });
  assert.ok(partial.includes('--font-ui-medium: 13.5px !important;'));
  assert.ok(!partial.includes('--font-text-size'));
});

test('カスタムCSS: 旧機能のルールは入らない', () => {
  const css = buildCustomCss({ fontBases: {}, fontScale: 1 });
  // タブバー非表示・ノート幅拡張は 0.12.0 で削除
  assert.ok(!css.includes('.workspace-tab-header-container'));
  assert.ok(!css.includes('--file-line-width'));
  assert.ok(!css.includes('.markdown-preview-sizer'));
  // 高さ補正はスタイル要素には入れない（インライン !important で行う）
  assert.ok(!css.includes('100dvh'));
  assert.ok(!css.includes('.app-container { height'));
});

console.log(`\n${passed} tests passed`);
