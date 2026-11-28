'use strict';

// Auto-switch YEP_KeyNameEntry from PC keyboard mode to gamepad-friendly
// default mode so handhelds without a physical keyboard can enter names.
(function() {
  var id = 'plugins.yanfly.key-name-entry-gamepad';

  PMJS.plugins.installOptimization('YEP_KeyNameEntry', {
    id: id,
    owner: 'pmjs-plugins/yanfly',
    fallback: 'stock YEP_KeyNameEntry keyboard mode',
    phaseKey: 'pmjs.adapter.yanfly-key-name-entry',
    install: function() {
      if (!PMJS.optimizations.isEnabled(id)) return false;
      if (typeof Window_NameInput !== 'function' ||
          typeof Window_NameInput.prototype.initialize !== 'function') {
        return false;
      }
      if (Window_NameInput.prototype.initialize._pmjsGamepadWrapped) return true;
      var originalInitialize = Window_NameInput.prototype.initialize;
      var wrapped = function() {
        var result = originalInitialize.apply(this, arguments);
        if (this._mode === 'keyboard') {
          this._mode = 'default';
          if (typeof this.select === 'function') this.select(0);
        }
        return result;
      };
      wrapped._pmjsGamepadWrapped = true;
      Window_NameInput.prototype.initialize = wrapped;
      return true;
    }
  });
})();
