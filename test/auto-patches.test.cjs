'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('profiles/plugin-adapters.json registers YEP_KeyNameEntry and Community_Lighting', () => {
  const cfg = JSON.parse(readRepoFile('profiles/plugin-adapters.json'));
  const keyEntry = cfg.adapters.find(a => a.plugins.includes('YEP_KeyNameEntry'));
  const commLight = cfg.adapters.find(a => a.plugins.includes('Community_Lighting'));
  assert.ok(keyEntry, 'YEP_KeyNameEntry adapter missing');
  assert.deepEqual(keyEntry.modules, ['js/pmjs-plugins/yanfly/key-name-entry.js']);
  assert.ok(commLight, 'Community_Lighting adapter missing');
  assert.deepEqual(commLight.modules, ['js/pmjs-plugins/community/lighting.js']);
});

test('YEP_KeyNameEntry adapter switches keyboard mode to gamepad default mode', () => {
  const registered = [];
  function Window_NameInput() {
    this.initialize.apply(this, arguments);
  }
  Window_NameInput.prototype.initialize = function() {
    this._mode = 'keyboard';
    this._selected = -1;
  };
  Window_NameInput.prototype.select = function(index) {
    this._selected = index;
  };

  const sandbox = {
    Window_NameInput,
    PMJS: {
      optimizations: { isEnabled: () => true },
      plugins: {
        installOptimization(plugin, spec) {
          registered.push({ plugin, spec });
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readRepoFile('js/pmjs-plugins/yanfly/key-name-entry.js'), sandbox);

  assert.equal(registered.length, 1);
  assert.equal(registered[0].plugin, 'YEP_KeyNameEntry');
  assert.equal(registered[0].spec.install(), true);

  const win = new Window_NameInput();
  assert.equal(win._mode, 'default');
  assert.equal(win._selected, 0);
});

test('Community_Lighting adapter downscales lightmask 1/4x, pools sprite 4x, and throttles updates', () => {
  const registered = [];
  const transforms = [];

  function Bitmap(w, h) {
    this.width = w;
    this.height = h;
    this._context = {
      setTransform(...args) {
        transforms.push(args);
      }
    };
  }
  function Sprite() {
    this.scale = { x: 1, y: 1 };
    this.visible = true;
  }

  let updateMaskCalls = 0;
  let currentMapId = 1;
  let currentEventCount = 3;

  function Spriteset_Map() {}
  Spriteset_Map.prototype.createLightmask = function() {
    this._lightmask = {
      _maskBitmap: new Bitmap(816, 624),
      _sprites: [],
      children: [],
      addChild(s) { this.children.push(s); },
      _addSprite() {},
      _removeSprite() {},
      _updateMask() {
        updateMaskCalls++;
        this._addSprite(0, 0, this._maskBitmap);
      }
    };
  };

  const sandbox = {
    Bitmap,
    Sprite,
    Graphics: { width: 816, height: 624 },
    Spriteset_Map,
    $gameMap: {
      mapId: () => currentMapId,
      events: () => new Array(currentEventCount)
    },
    PMJS: {
      optimizations: {
        isEnabled: () => true,
        refuse() { throw new Error('unexpected refuse'); }
      },
      plugins: {
        installOptimization(plugin, spec) {
          registered.push({ plugin, spec });
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readRepoFile('js/pmjs-plugins/community/lighting.js'), sandbox);

  assert.equal(registered.length, 1);
  assert.equal(registered[0].spec.install(), true);

  const spriteset = new Spriteset_Map();
  spriteset.createLightmask();
  const lm = spriteset._lightmask;

  assert.equal(lm._maskBitmap.width, 204);
  assert.equal(lm._maskBitmap.height, 156);
  assert.deepEqual(transforms[0], [0.25, 0, 0, 0.25, 0, 0]);

  // First call always runs and creates pooled 4x sprite
  lm._updateMask();
  assert.equal(updateMaskCalls, 1);
  assert.equal(lm.children.length, 1);
  assert.equal(lm.children[0].scale.x, 4);
  assert.equal(lm.children[0].scale.y, 4);

  // Subsequent static calls (no map/camera/player change) are skipped during idle window
  lm._updateMask();
  lm._updateMask();
  assert.equal(updateMaskCalls, 1);

  // Map change triggers immediate redraw even during idle window
  currentMapId = 2;
  lm._updateMask();
  assert.equal(updateMaskCalls, 2);
  assert.equal(lm.children.length, 1);
});

test('document.getElementById lazily populates static elements from index.html', () => {
  const docSource = readRepoFile('js/pmjs-web/document.js');
  function Node() { this.children = []; }
  Node.prototype.appendChild = function(c) { c.parentNode = this; this.children.push(c); return c; };
  function Element(tag) { Node.call(this); this.tagName = String(tag).toUpperCase(); this.style = {}; this.id = ''; }
  Element.prototype = Object.create(Node.prototype);
  Element.prototype.getElementsByTagName = () => [];
  Element.prototype.querySelectorAll = () => [];
  Element.prototype.querySelector = () => null;
  function EventTarget() {}
  EventTarget.prototype.addEventListener = () => {};
  EventTarget.prototype.removeEventListener = () => {};
  EventTarget.prototype.dispatchEvent = () => {};
  EventTarget.defineEventHandlerProperty = () => {};
  function CSSStyleDeclaration() {}
  function CanvasElement() { Element.call(this, 'canvas'); }
  CanvasElement.prototype = Object.create(Element.prototype);

  const sandbox = {
    Node,
    Element,
    GenericElement: Element,
    CanvasElement,
    AudioElement: Element,
    VideoElement: Element,
    ScriptElement: Element,
    InputElement: Element,
    TextNode: Node,
    NativeImage: function() {},
    CanvasContext2D: function() {},
    EventTarget,
    CSSStyleDeclaration,
    nativeWindowState: { focused: true, visible: true },
    PMJS: { config: { title: 'Test' }, web: {} },
    NativeHost: {
      runtime: { setFullscreen() {} },
      fs: {
        exists: p => p === 'index.html',
        readText: () => '<html><body><!-- <div id="commented"></div> --><div id="loading"></div><span id="hud"></span></body></html>'
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(docSource, sandbox);

  const loading = sandbox.document.getElementById('loading');
  assert.ok(loading, 'expected #loading element from index.html');
  assert.equal(loading.tagName, 'DIV');
  loading.innerHTML = '';
  assert.equal(loading.innerHTML, '');
  assert.ok(sandbox.document.getElementById('hud'));
  assert.equal(sandbox.document.getElementById('commented'), null);
  assert.equal(sandbox.document.getElementById('missing'), null);
});

test('MOG_SceneMenu adapter resolves translated command labels via command symbol', () => {
  const registered = [];
  const loaded = [];
  const existing = new Set([
    'img/menus/main/commands/Inventory.rpgmvp',
    'img/menus/main/commands/Equipment.rpgmvp',
    'img/menus/main/commands/Save.rpgmvp',
    'img/menus/main/commands/Options.rpgmvp',
    'img/menus/main/commands/Exit Game.rpgmvp'
  ]);

  function Bitmap(w, h) { this.width = w; this.height = h; }
  function Scene_Menu() {
    this._commandWindow = {
      _list: [
        { name: 'Hàng tồn kho', symbol: 'item' },
        { name: 'Thiết bị', symbol: 'equip' },
        { name: 'Cứu', symbol: 'save' },
        { name: 'Tùy chọn', symbol: 'options' },
        { name: 'Thoát khỏi trò chơi', symbol: 'gameEnd' },
        { name: 'Lệnh lạ', symbol: 'unknownCmd' }
      ]
    };
  }
  Scene_Menu.prototype.loadBitmapsMain = function() {
    this._comBitmaps = this._commandWindow._list.map(c => ImageManager.loadMenusMainCommands(c.name));
  };

  const ImageManager = {
    loadMenusMainCommands(name) {
      loaded.push(name);
      return { name };
    }
  };

  const sandbox = {
    Bitmap,
    Scene_Menu,
    ImageManager,
    NativeHost: {
      fs: { exists: p => existing.has(p) }
    },
    PMJS: {
      optimizations: {
        isEnabled: () => true,
        refuse() { throw new Error('unexpected refuse'); }
      },
      plugins: {
        installOptimization(plugin, spec) {
          registered.push({ plugin, spec });
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readRepoFile('js/pmjs-plugins/mog/scene-menu.js'), sandbox);

  assert.equal(registered.length, 1);
  assert.equal(registered[0].plugin, 'MOG_SceneMenu');
  assert.equal(registered[0].spec.install(), true);

  const scene = new Scene_Menu();
  scene.loadBitmapsMain();
  assert.deepEqual(loaded, ['Inventory', 'Equipment', 'Save', 'Options', 'Exit Game']);
  assert.equal(scene._comBitmaps[5] instanceof Bitmap, true);
});
