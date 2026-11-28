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
        lightmask._pmjsLastState = '';
        lightmask._pmjsIdleTicks = 0;
        lightmask._updateMask = function() {
          var map = (typeof $gameMap !== 'undefined' && $gameMap) || null;
          var player = (typeof $gamePlayer !== 'undefined' && $gamePlayer) || null;
          var mapId = (map && typeof map.mapId === 'function') ? map.mapId() : -1;
          var eventCount = (map && typeof map.events === 'function') ? map.events().length : -1;
          var dx = map && typeof map._displayX === 'number' ? Math.round(map._displayX * 16) : 0;
          var dy = map && typeof map._displayY === 'number' ? Math.round(map._displayY * 16) : 0;
          var px = player && typeof player._realX === 'number' ? Math.round(player._realX * 16) : 0;
          var py = player && typeof player._realY === 'number' ? Math.round(player._realY * 16) : 0;
          var pdir = player && typeof player.direction === 'function' ? player.direction() : 0;
          var dn = (typeof $gameVariables !== 'undefined' && $gameVariables &&
            typeof $gameVariables.GetDaynightColor === 'function') ? $gameVariables.GetDaynightColor() : '';
          var state = mapId + '|' + eventCount + '|' + dx + '|' + dy + '|' + px + '|' + py + '|' + pdir + '|' + dn;

          this._pmjsTick = (this._pmjsTick || 0) + 1;
          var hasSprites = this._sprites && this._sprites.length > 0;
          var mapChanged = mapId !== this._pmjsLastMapId || eventCount !== this._pmjsLastEventCount;
          if (!mapChanged && hasSprites) {
            if (state === this._pmjsLastState) {
              this._pmjsIdleTicks = (this._pmjsIdleTicks || 0) + 1;
              if (this._pmjsIdleTicks < 30) {
                return;
              }
              this._pmjsIdleTicks = 0;
            } else if ((this._pmjsTick % 3) !== 0) {
              return;
            } else {
              this._pmjsIdleTicks = 0;
            }
          } else {
            this._pmjsIdleTicks = 0;
          }

          this._pmjsLastMapId = mapId;
          this._pmjsLastEventCount = eventCount;
          this._pmjsLastState = state;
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
