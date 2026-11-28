'use strict';

(function() {
  var id = 'mv.neutral-tone-bypass';

  PMJS.optimizations.install({
    id: id, owner: 'pmjs-mv',
    fallback: 'retain the authored neutral screen-tone composition pass',
    phaseKey: 'pmjs.mv.neutral-tone', install: function() {
      if (!PMJS.optimizations.isEnabled(id)) return;
      var prototype = globalThis.Spriteset_Base && Spriteset_Base.prototype;
      var update = prototype && prototype.updateToneChanger;
      var create = prototype && prototype.createWebGLToneChanger;
      var webgl = prototype && prototype.updateWebGLToneChanger;
      function hash(method) {
        return typeof method === 'function' && PMJS.methods.fingerprint(PMJS.methods.sourceOf(method));
      }
      if (typeof globalThis.ToneFilter !== 'function' ||
          hash(create) !== '92ec27688f58bff9c19fcc5f7183e6717d7a23712572a7bedfb3dd0e02d1e677' ||
          hash(update) !== '706ae66cd6736f0200fd55e8d41136ea7f3f6c7ce07c6cd1f4c5e52f586f2f45' ||
          hash(webgl) !== '385d2fd8f898fd005e3b7dd05d5e7383f98119e15e65bb25a5d807863ee7bdfc') {
        PMJS.optimizations.refuse(id, 'unrecognized screen-tone lifecycle');
        return;
      }
      var Filter = ToneFilter;
      var template = new Filter();
      var fields = ['vertexSrc', 'fragmentSrc', 'apply', 'resolution', 'padding', 'autoFit'];
      var contract = fields.map(function(field) { return template[field]; });
      var suppressed = new WeakMap();
      function baseFilterEligible(spriteset, filter) {
        if (globalThis.ToneFilter !== Filter || spriteset.createWebGLToneChanger !== create ||
            spriteset.updateWebGLToneChanger !== webgl) return false;
        var tone = spriteset._tone;
        var filters = spriteset._baseSprite && spriteset._baseSprite.filters;
        if (!Graphics.isWebGL() || !tone || tone.length !== 4 ||
            !filter || Object.getPrototypeOf(filter) !== ToneFilter.prototype ||
            filter.constructor !== ToneFilter || !filters || filters.indexOf(filter) < 0 ||
            filter.alpha !== 1 || filter.blendMode !== PIXI.BLEND_MODES.NORMAL) return false;
        return fields.every(function(field, index) { return filter[field] === contract[index]; });
      }
      function eligible(spriteset, filter) {
        if (!baseFilterEligible(spriteset, filter)) return false;
        var tone = spriteset._tone;
        if (tone[0] !== 0 || tone[1] !== 0 || tone[2] !== 0 || tone[3] !== 0) return false;
        var matrix = filter.matrix;
        if (!matrix || matrix.length !== 20) return false;
        for (var n = 0; n < 20; n++) {
          if (matrix[n] !== (n === 0 || n === 6 || n === 12 || n === 18 ? 1 : 0)) return false;
        }
        return true;
      }
      function blackoutEligible(spriteset, filter) {
        if (!baseFilterEligible(spriteset, filter)) return false;
        var tone = spriteset._tone;
        return tone[0] <= -255 && tone[1] <= -255 && tone[2] <= -255;
      }
      prototype.updateToneChanger = function() {
        var result = update.apply(this, arguments);
        var filter = this._toneFilter;
        var base = this._baseSprite;
        var previous = suppressed.get(this);
        var neutral = eligible(this, filter);
        var blackout = !neutral && blackoutEligible(this, filter);
        var bypass = neutral || blackout;
        if (previous && (previous.filter !== filter || !bypass)) {
          if (previous.filter.enabled === false) previous.filter.enabled = previous.enabled;
          if (previous.base && previous.hidBase) previous.base.renderable = previous.renderable;
          suppressed.delete(this);
          previous = null;
        }
        if (bypass) {
          if (!previous && filter.enabled !== false) {
            previous = { filter: filter, enabled: filter.enabled, base: base, renderable: base ? base.renderable : true, hidBase: false };
            suppressed.set(this, previous);
            filter.enabled = false;
          } else if (previous) {
            filter.enabled = false;
          }
          if (previous && base) {
            if (blackout && !previous.hidBase) {
              previous.renderable = base.renderable;
              base.renderable = false;
              previous.hidBase = true;
            } else if (!blackout && previous.hidBase) {
              base.renderable = previous.renderable;
              previous.hidBase = false;
            }
          }
        }
        return result;
      };
    }
  });
})();
