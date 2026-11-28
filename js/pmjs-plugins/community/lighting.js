'use strict';

// Optimize Community_Lighting for low-power handhelds:
// 1. Render the full-screen radial-gradient lightmask at 1/4 resolution
//    (16x fewer CPU pixels and 16x smaller GPU texture uploads), then upscale 4x on GPU.
// 2. Pool the lightmask Sprite instead of destroying/recreating it every frame.
// 3. Throttle steady-state lightmask redraws to every 2nd frame while still
//    updating immediately on map or event-count changes.
(function() {
  var id = 'community.lighting-quarter-res';
  var SCALE = 0.25;
  var INV_SCALE = 4;

  var installedCreateLightmask;

  function installCommunityLightingOptimizer() {
    if (!PMJS.optimizations.isEnabled(id)) return false;
    if (typeof Spriteset_Map === 'undefined' ||
        typeof Spriteset_Map.prototype.createLightmask !== 'function') {
      PMJS.optimizations.refuse(id, 'Community_Lighting createLightmask method unavailable');
      return false;
    }
    if (Spriteset_Map.prototype.createLightmask === installedCreateLightmask) return true;

    var originalCreateLightmask = Spriteset_Map.prototype.createLightmask;
    Spriteset_Map.prototype.createLightmask = function() {
      var result = originalCreateLightmask.apply(this, arguments);
      var lightmask = this._lightmask;
      if (!lightmask || !lightmask._maskBitmap || !lightmask._sprites) {
        return result;
      }

      var origBmp = lightmask._maskBitmap;
      var fullW = origBmp.width || (typeof Graphics !== 'undefined' ? Graphics.width : 816);
      var fullH = origBmp.height || (typeof Graphics !== 'undefined' ? Graphics.height : 624);
      var smallW = Math.max(1, Math.ceil(fullW * SCALE));
      var smallH = Math.max(1, Math.ceil(fullH * SCALE));

      if (typeof Bitmap === 'function' && (origBmp.width > smallW || origBmp.height > smallH)) {
        var scaledBmp = new Bitmap(smallW, smallH);
        if (scaledBmp._context && typeof scaledBmp._context.setTransform === 'function') {
          scaledBmp._context.setTransform(SCALE, 0, 0, SCALE, 0, 0);
        }
        lightmask._maskBitmap = scaledBmp;
      }

      lightmask._addSprite = function(x, y, bitmap) {
        var sprite = this._pmjsMaskSprite;
        if (!sprite) {
          sprite = this._pmjsMaskSprite = new Sprite(this.viewport);
          this.addChild(sprite);
        }
        sprite.bitmap = bitmap;
        sprite.opacity = 255;
        sprite.blendMode = 2;
        sprite.x = x;
        sprite.y = y;
        sprite.scale.x = INV_SCALE;
        sprite.scale.y = INV_SCALE;
        sprite.rotation = 0;
        sprite.ax = 0;
        sprite.ay = 0;
        sprite.visible = true;
        if (this._sprites.indexOf(sprite) < 0) this._sprites.push(sprite);
      };

      lightmask._removeSprite = function() {
        var sprite = this._sprites.pop();
        if (sprite) sprite.visible = false;
      };

      var originalUpdateMask = lightmask._updateMask;
      if (typeof originalUpdateMask === 'function') {
        lightmask._pmjsTick = 0;
        lightmask._pmjsLastMapId = -1;
        lightmask._pmjsLastEventCount = -1;
        lightmask._updateMask = function() {
          var mapId = (typeof $gameMap !== 'undefined' && $gameMap && typeof $gameMap.mapId === 'function')
            ? $gameMap.mapId() : -1;
          var eventCount = (typeof $gameMap !== 'undefined' && $gameMap && typeof $gameMap.events === 'function')
            ? $gameMap.events().length : -1;
          this._pmjsTick = (this._pmjsTick || 0) + 1;
          var unchanged = mapId === this._pmjsLastMapId &&
            eventCount === this._pmjsLastEventCount &&
            this._sprites && this._sprites.length > 0;
          if (unchanged && (this._pmjsTick & 1) === 1) {
            return;
          }
          this._pmjsLastMapId = mapId;
          this._pmjsLastEventCount = eventCount;
          var bmp = this._maskBitmap;
          if (bmp && bmp._context && typeof bmp._context.setTransform === 'function') {
            bmp._context.setTransform(SCALE, 0, 0, SCALE, 0, 0);
          }
          return originalUpdateMask.apply(this, arguments);
        };
      }

      return result;
    };
    installedCreateLightmask = Spriteset_Map.prototype.createLightmask;
    return true;
  }

  PMJS.plugins.installOptimization('Community_Lighting', {
    id: id,
    owner: 'pmjs-plugins/community/lighting',
    fallback: 'stock full-resolution Community_Lighting Canvas _updateMask',
    phaseKey: 'pmjs.adapter.community-lighting',
    order: 'module',
    install: installCommunityLightingOptimizer
  });
})();
