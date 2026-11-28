'use strict';

// Fix MOG_SceneMenu freezing on translated games where Window_MenuCommand labels
// (e.g. Vietnamese "Hàng tồn kho", "Thiết bị", "Cứu") do not match the English
// image filenames inside img/menus/main/commands/ (e.g. "Inventory", "Equipment", "Save").
(function() {
  var id = 'mog.scene-menu-command-fallback';

  var SYMBOL_CANDIDATES = {
    item: ['Inventory', 'Item', 'Items'],
    skill: ['Skill', 'Skills'],
    equip: ['Equipment', 'Equip'],
    status: ['Status'],
    formation: ['Formation'],
    options: ['Options', 'Option', 'Config'],
    save: ['Save'],
    load: ['Load'],
    gameend: ['Exit Game', 'Game End', 'End Game', 'Exit', 'Quit'],
    quest: ['Quest Log', 'Quest', 'Quests'],
    quests: ['Quest Log', 'Quest', 'Quests']
  };

  function hasCommandImage(name) {
    if (!name || typeof NativeHost === 'undefined' || !NativeHost.fs ||
        typeof NativeHost.fs.exists !== 'function') {
      return true;
    }
    var base = 'img/menus/main/commands/' + name;
    return Boolean(
      NativeHost.fs.exists(base + '.png') ||
      NativeHost.fs.exists(base + '.rpgmvp') ||
      NativeHost.fs.exists(base + '.png_')
    );
  }

  function resolveCommandImageName(name, symbol) {
    if (hasCommandImage(name)) return name;
    var key = String(symbol || '').toLowerCase();
    var candidates = SYMBOL_CANDIDATES[key];
    if (candidates) {
      for (var i = 0; i < candidates.length; i++) {
        if (hasCommandImage(candidates[i])) return candidates[i];
      }
    }
    if (symbol && hasCommandImage(String(symbol))) return String(symbol);
    return null;
  }

  var installedLoadBitmapsMain;

  function installMogSceneMenuFix() {
    if (!PMJS.optimizations.isEnabled(id)) return false;
    if (typeof Scene_Menu === 'undefined' ||
        typeof Scene_Menu.prototype.loadBitmapsMain !== 'function' ||
        typeof ImageManager === 'undefined' ||
        typeof ImageManager.loadMenusMainCommands !== 'function') {
      PMJS.optimizations.refuse(id, 'MOG_SceneMenu methods unavailable');
      return false;
    }
    if (Scene_Menu.prototype.loadBitmapsMain === installedLoadBitmapsMain) return true;

    var originalLoadBitmapsMain = Scene_Menu.prototype.loadBitmapsMain;
    Scene_Menu.prototype.loadBitmapsMain = function() {
      var list = this._commandWindow && this._commandWindow._list;
      var symbolByName = Object.create(null);
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].name && list[i].symbol) {
            symbolByName[list[i].name] = list[i].symbol;
          }
        }
      }
      var originalLoader = ImageManager.loadMenusMainCommands;
      ImageManager.loadMenusMainCommands = function(filename) {
        var resolved = resolveCommandImageName(filename, symbolByName[filename]);
        if (resolved !== null) {
          return originalLoader.call(this, resolved);
        }
        return typeof Bitmap === 'function' ? new Bitmap(64, 64) : originalLoader.call(this, filename);
      };
      try {
        return originalLoadBitmapsMain.apply(this, arguments);
      } finally {
        ImageManager.loadMenusMainCommands = originalLoader;
      }
    };
    installedLoadBitmapsMain = Scene_Menu.prototype.loadBitmapsMain;
    return true;
  }

  PMJS.plugins.installOptimization('MOG_SceneMenu', {
    id: id,
    owner: 'pmjs-plugins/mog/scene-menu',
    fallback: 'stock MOG_SceneMenu command bitmap loading by display name',
    phaseKey: 'pmjs.adapter.mog-scene-menu',
    order: 'module',
    install: installMogSceneMenuFix
  });
})();
