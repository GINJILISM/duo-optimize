'use strict';

/*
 * iPhone Duo Optimize
 *
 * Obsidian モバイルでサイドバーを開く横スワイプは、短いタッチや
 * 小さな指のブレでもドロワーが指に追従して動いてしまい、プラグインの
 * 左側の操作（Excalidraw のツールバーやタスクボードの左列など）と
 * 競合する。このプラグインは「タッチの遊び（touch slop）」を入れて、
 * 横移動がしきい値を超えるまでは move イベントを先へ渡さない。
 * スワイプ自体は残るので、しっかり横に引けば今までどおり
 * サイドバーが開く。
 *
 * 仕組みの要点:
 * - document の capture フェーズで touchstart / touchmove を見る。
 * - 1本指のジェスチャーだけを対象にし、開始位置からの移動量を判定する。
 * - 縦方向が優勢ならスクロールとみなして即座に解放する。
 * - 横移動がしきい値に達したら本物のスワイプとみなして解放する。
 * - それまでは stopPropagation で move を止める（preventDefault は
 *   しないので、スクロールやクリックの既定動作には触れない）。
 * - ペン入力は touch イベントを発しないため影響を受けない。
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
  };
}
const { Plugin, PluginSettingTab, Setting, Notice } = ObsidianApi;

const DEFAULT_SETTINGS = {
  enabled: true,
  // 横移動がこの距離（px）を超えるまではドロワーが指に追従しない
  threshold: 36,
  // 実験的: タッチで効かない場合にポインターイベントにも同じ保護をかける
  alsoPointer: false,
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

class IphoneDuoOptimizePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.swallowedCount = 0;
    this.touchGate = new GestureGate();
    this.pointerGate = new GestureGate();
    this.handlers = null;
    this.applyShieldState();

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

    this.addSettingTab(new DuoOptimizeSettingTab(this.app, this));
  }

  onunload() {
    this.detachShield();
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  applyShieldState() {
    if (this.settings.enabled) this.attachShield();
    else this.detachShield();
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

    containerEl.createEl('p', {
      text: `診断: このセッションで止めた move イベントは ${this.plugin.swallowedCount} 件です。設定を開き直すと更新されます。`,
    });
  }
}

module.exports = IphoneDuoOptimizePlugin;
module.exports.GestureGate = GestureGate;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
