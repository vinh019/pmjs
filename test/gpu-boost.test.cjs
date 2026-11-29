'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createGpuBoost, parseGpuBoostMode, parseMaxFrequency } = require('../runner/gpu-boost.cjs');

function createMockDevfreqFs(initial = {}) {
  const files = new Map(Object.entries({
    '/sys/class/devfreq/gpu/min_freq': '0\n',
    '/sys/class/devfreq/gpu/available_frequencies': '420000000 456000000 504000000 552000000 600000000 648000000\n',
    ...initial
  }));
  const writes = [];
  return {
    files,
    writes,
    fs: {
      accessSync(filePath) {
        if (!files.has(filePath)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      readFileSync(filePath) {
        if (!files.has(filePath)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return files.get(filePath);
      },
      writeFileSync(filePath, value) {
        files.set(filePath, String(value));
        writes.push({ filePath, value: String(value).trim() });
      }
    }
  };
}

test('parseGpuBoostMode and parseMaxFrequency handle expected inputs', () => {
  assert.equal(parseGpuBoostMode(undefined), 'auto');
  assert.equal(parseGpuBoostMode(''), 'auto');
  assert.equal(parseGpuBoostMode('auto'), 'auto');
  assert.equal(parseGpuBoostMode('always'), 'always');
  assert.equal(parseGpuBoostMode('1'), 'always');
  assert.equal(parseGpuBoostMode('off'), 'off');
  assert.equal(parseGpuBoostMode('0'), 'off');

  assert.equal(parseMaxFrequency('420000000 456000000 648000000\n'), 648000000);
  assert.equal(parseMaxFrequency(''), 0);
});

test('createGpuBoost is a safe no-op when sysfs is missing or mode is off', () => {
  const missingFs = createMockDevfreqFs();
  missingFs.files.clear();
  const unsupported = createGpuBoost({ fs: missingFs.fs, mode: 'auto', log: () => {} });
  assert.equal(unsupported.supported, false);
  unsupported.observeFrame(40, 10000, 30, 100);
  unsupported.dispose();
  assert.equal(missingFs.writes.length, 0);

  const offFs = createMockDevfreqFs();
  const disabled = createGpuBoost({ fs: offFs.fs, mode: 'off', log: () => {} });
  assert.equal(disabled.supported, false);
  assert.equal(offFs.writes.length, 0);
});

test('createGpuBoost mode=always boosts immediately and restores original min_freq on dispose', () => {
  const mock = createMockDevfreqFs();
  const logs = [];
  const boost = createGpuBoost({ fs: mock.fs, mode: 'always', log: msg => logs.push(msg) });
  assert.equal(boost.supported, true);
  assert.equal(boost.boostFreq, 648000000);
  assert.equal(boost.isBoosted(), true);
  assert.deepEqual(mock.writes, [{ filePath: '/sys/class/devfreq/gpu/min_freq', value: '648000000' }]);

  boost.dispose();
  assert.equal(boost.isBoosted(), false);
  assert.equal(mock.writes.at(-1).value, '0');
  assert.ok(logs.some(line => line.includes('state=boosted') && line.includes('reason=always')));
  assert.ok(logs.some(line => line.includes('state=idle') && line.includes('reason=dispose')));
});

test('createGpuBoost mode=auto stays idle during smooth 30fps, boosts on fps drop, and relaxes after cooldown', () => {
  const mock = createMockDevfreqFs();
  const logs = [];
  const boost = createGpuBoost({
    fs: mock.fs,
    mode: 'auto',
    windowMs: 1000,
    minHoldMs: 5000,
    cooldownMs: 5000,
    startupGraceMs: 1000,
    log: msg => logs.push(msg)
  });

  // Startup grace period (0..1000ms)
  boost.observeFrame(50, 0, 30, 8);
  boost.observeFrame(50, 999, 30, 38);
  assert.equal(boost.isBoosted(), false);

  // Smooth 30 FPS window (999 -> 1999ms, +30 frames, 10ms frame work)
  boost.observeFrame(10, 1499, 30, 53);
  boost.observeFrame(10, 1999, 30, 68);
  assert.equal(boost.isBoosted(), false);
  assert.equal(mock.writes.length, 0);

  // Heavy FPS drop window (1999 -> 2999ms, only +20 frames = 20 FPS < 27 FPS)
  boost.observeFrame(22, 2499, 30, 78);
  boost.observeFrame(22, 2999, 30, 88);
  assert.equal(boost.isBoosted(), true);
  assert.equal(mock.writes.at(-1).value, '648000000');
  assert.ok(logs.some(line => line.includes('reason=fps-drop')));

  // Smooth again for 4s (2999 -> 6999ms): still inside 5s minHoldMs/cooldownMs
  let t = 2999;
  let f = 88;
  for (let i = 0; i < 4; i++) {
    t += 1000;
    f += 30;
    boost.observeFrame(10, t, 30, f);
  }
  assert.equal(boost.isBoosted(), true);

  // 5th smooth second (t = 7999ms, 5000ms since boostedAt=2999 and lightSince=2999): relaxes
  t += 1000; f += 30;
  boost.observeFrame(10, t, 30, f);
  assert.equal(boost.isBoosted(), false);
  assert.equal(mock.writes.at(-1).value, '0');
  assert.ok(logs.some(line => line.includes('reason=cooldown')));
});

test('createGpuBoost mode=auto boosts proactively on heavy frame time before fps drops', () => {
  const mock = createMockDevfreqFs();
  const logs = [];
  const boost = createGpuBoost({
    fs: mock.fs,
    mode: 'auto',
    windowMs: 1000,
    startupGraceMs: 0,
    log: msg => logs.push(msg)
  });

  boost.observeFrame(10, 0, 30, 8);
  // 30 FPS maintained, but frame work is 29ms (> 80% of 33.33ms budget)
  boost.observeFrame(29, 500, 30, 23);
  boost.observeFrame(29, 1000, 30, 38);
  assert.equal(boost.isBoosted(), true);
  assert.ok(logs.some(line => line.includes('reason=heavy-frame')));

  boost.dispose();
  assert.equal(boost.isBoosted(), false);
  assert.equal(mock.writes.at(-1).value, '0');
});
