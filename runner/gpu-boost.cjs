'use strict';

const fs = require('node:fs');

const DEFAULT_DEVFREQ_DIR = '/sys/class/devfreq/gpu';
const DEFAULT_WINDOW_MS = 1500;
const DEFAULT_MIN_HOLD_MS = 15000;
const DEFAULT_COOLDOWN_MS = 15000;
const DEFAULT_STARTUP_GRACE_MS = 2000;
const DEFAULT_MAX_WINDOW_MS = 6000;

function parseGpuBoostMode(raw) {
  if (raw === undefined || raw === null || raw === '') return 'auto';
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === '0' || normalized === 'off' || normalized === 'false' || normalized === 'never') return 'off';
  if (normalized === '1' || normalized === 'always' || normalized === 'on' || normalized === 'true') return 'always';
  return 'auto';
}

function parseMaxFrequency(raw) {
  if (typeof raw !== 'string') return 0;
  let best = 0;
  for (const token of raw.trim().split(/\s+/)) {
    const value = Number(token);
    if (Number.isFinite(value) && value > best) best = Math.floor(value);
  }
  return best;
}

function createGpuBoost(options = {}) {
  const mode = parseGpuBoostMode(options.mode !== undefined ? options.mode : process.env.PMJS_GPU_BOOST);
  const log = typeof options.log === 'function' ? options.log : (message => console.log(message));
  const fsApi = options.fs || fs;
  const devfreqDir = options.devfreqDir || DEFAULT_DEVFREQ_DIR;
  const minFreqPath = `${devfreqDir}/min_freq`;
  const availFreqPath = `${devfreqDir}/available_frequencies`;
  const maxFreqPath = `${devfreqDir}/max_freq`;

  const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : DEFAULT_WINDOW_MS;
  const minHoldMs = Number(options.minHoldMs) >= 0 ? Number(options.minHoldMs) : DEFAULT_MIN_HOLD_MS;
  const cooldownMs = Number(options.cooldownMs) >= 0 ? Number(options.cooldownMs) : DEFAULT_COOLDOWN_MS;
  const startupGraceMs = Number(options.startupGraceMs) >= 0 ? Number(options.startupGraceMs) : DEFAULT_STARTUP_GRACE_MS;
  const maxWindowMs = Number(options.maxWindowMs) > 0 ? Number(options.maxWindowMs) : DEFAULT_MAX_WINDOW_MS;

  const noop = {
    mode,
    supported: false,
    boostFreq: 0,
    isBoosted: () => false,
    observeFrame() {},
    dispose() {}
  };

  if (mode === 'off') return noop;

  let originalMinFreq = null;
  let boostFreq = 0;
  try {
    fsApi.accessSync(minFreqPath, fs.constants.W_OK);
    originalMinFreq = String(fsApi.readFileSync(minFreqPath, 'utf8')).trim();
    if (!originalMinFreq) originalMinFreq = '0';
  } catch (_) {
    return noop;
  }

  try {
    boostFreq = parseMaxFrequency(String(fsApi.readFileSync(availFreqPath, 'utf8')));
  } catch (_) {
    boostFreq = 0;
  }
  if (!boostFreq) {
    try {
      boostFreq = parseMaxFrequency(String(fsApi.readFileSync(maxFreqPath, 'utf8')));
    } catch (_) {
      boostFreq = 0;
    }
  }
  if (!boostFreq) return noop;

  let boosted = false;
  let disposed = false;
  let firstObservedAt = null;
  let windowStartAt = null;
  let windowStartFrame = 0;
  let frameDurationSum = 0;
  let frameDurationSamples = 0;
  let boostedAt = 0;
  let lightSinceAt = null;

  function writeMinFreq(value) {
    try {
      fsApi.writeFileSync(minFreqPath, String(value) + '\n', 'utf8');
      return true;
    } catch (_) {
      return false;
    }
  }

  function setBoost(enable, reason, stats) {
    if (disposed || enable === boosted) return;
    const targetValue = enable ? String(boostFreq) : originalMinFreq;
    if (!writeMinFreq(targetValue)) return;
    boosted = enable;
    if (stats) {
      log(`[pmjs] gpu-boost mode=${mode} state=${enable ? 'boosted' : 'idle'} ` +
        `freq=${targetValue} reason=${reason} fps=${stats.fps.toFixed(1)} ` +
        `frame_ms=${stats.avgFrameMs.toFixed(1)} target_hz=${stats.targetHz}`);
    } else {
      log(`[pmjs] gpu-boost mode=${mode} state=${enable ? 'boosted' : 'idle'} ` +
        `freq=${targetValue} reason=${reason}`);
    }
  }

  if (mode === 'always') {
    setBoost(true, 'always');
  }

  function observeFrame(frameDurationMs, nowMs, targetHz, frameCount) {
    if (disposed || mode !== 'auto') return;
    if (!Number.isFinite(nowMs) || !Number.isFinite(frameCount)) return;

    if (firstObservedAt === null) {
      firstObservedAt = nowMs;
      windowStartAt = nowMs;
      windowStartFrame = frameCount;
      frameDurationSum = 0;
      frameDurationSamples = 0;
      return;
    }

    if (nowMs - firstObservedAt < startupGraceMs) {
      windowStartAt = nowMs;
      windowStartFrame = frameCount;
      frameDurationSum = 0;
      frameDurationSamples = 0;
      return;
    }

    if (Number.isFinite(frameDurationMs) && frameDurationMs >= 0) {
      frameDurationSum += frameDurationMs;
      frameDurationSamples += 1;
    }

    const elapsedMs = nowMs - windowStartAt;
    if (elapsedMs < windowMs) return;

    const prevWindowStartAt = windowStartAt;
    const deltaFrames = frameCount - windowStartFrame;
    const avgFrameMs = frameDurationSamples > 0 ? (frameDurationSum / frameDurationSamples) : 0;

    // Reset window before decision so next window starts cleanly.
    windowStartAt = nowMs;
    windowStartFrame = frameCount;
    frameDurationSum = 0;
    frameDurationSamples = 0;

    // Ignore huge pauses (e.g. device sleep or long blocking scene load).
    if (elapsedMs > maxWindowMs || deltaFrames <= 0) {
      lightSinceAt = null;
      return;
    }

    const effectiveTargetHz = Number(targetHz) > 0 ? Number(targetHz) : 60;
    const budgetMs = 1000 / effectiveTargetHz;
    const fps = (deltaFrames * 1000) / elapsedMs;

    const fpsDropped = fps < effectiveTargetHz * 0.90;
    const frameHeavy = avgFrameMs > budgetMs * 0.80;
    const isHeavy = fpsDropped || frameHeavy;

    const isLight = fps >= effectiveTargetHz * 0.95 && avgFrameMs <= budgetMs * 0.65;
    const stats = { fps, avgFrameMs, targetHz: effectiveTargetHz };

    if (isHeavy) {
      lightSinceAt = null;
      if (!boosted) {
        boostedAt = nowMs;
        setBoost(true, fpsDropped ? 'fps-drop' : 'heavy-frame', stats);
      } else {
        // Extend hold while heavy load persists.
        boostedAt = nowMs;
      }
      return;
    }

    if (!boosted) return;

    if (isLight) {
      if (lightSinceAt === null) lightSinceAt = prevWindowStartAt;
      if (nowMs - boostedAt >= minHoldMs && nowMs - lightSinceAt >= cooldownMs) {
        lightSinceAt = null;
        setBoost(false, 'cooldown', stats);
      }
    } else {
      lightSinceAt = null;
    }
  }

  function dispose() {
    if (disposed) return;
    if (boosted) {
      writeMinFreq(originalMinFreq);
      boosted = false;
      log(`[pmjs] gpu-boost mode=${mode} state=idle freq=${originalMinFreq} reason=dispose`);
    }
    disposed = true;
  }

  return {
    mode,
    supported: true,
    boostFreq,
    isBoosted: () => boosted,
    observeFrame,
    dispose
  };
}

module.exports = { createGpuBoost, parseGpuBoostMode, parseMaxFrequency };
