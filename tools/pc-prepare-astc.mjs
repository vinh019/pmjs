#!/usr/bin/env node
'use strict';

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const { yedSideviewFrames } = require('../runner/yed-sideview-recipes.cjs');

const CACHE_VERSION = 1;
// Must match native.assets.preparationVersion on RG35XXH (pmjs v2026.11.26)
const PROCESSOR_IDENTITY = {
  colorManagement: 'skia65',
  processor: 'images-v24-auto-texture-chunks-astcenc4.7',
  decoder: 'libpng-1.6.43-rgba8-color-v2',
  pageSize: 2048,
  pageCodec: 'lz4-1.10.0-indexed-palette-v3'
};
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ENCRYPTED_HEADER = Buffer.from('5250474d560000000003010000000000', 'hex');

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  }
  return value;
}

function identity(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function hasPathPrefix(source, prefix) {
  return typeof source === 'string' && source.toLowerCase().startsWith(prefix.toLowerCase());
}

function findAstcenc() {
  const binDir = path.join(repoRoot, '.tools', 'astcenc', 'bin');
  const candidates = process.platform === 'win32'
    ? ['astcenc-avx2.exe', 'astcenc-sse4.1.exe', 'astcenc-sse2.exe']
    : ['astcenc-avx2', 'astcenc-sse4.1', 'astcenc-sse2', 'astcenc'];
  for (const name of candidates) {
    const full = path.join(binDir, name);
    if (fs.existsSync(full)) return full;
  }
  throw new Error(
    `astcenc not found in ${binDir}. Run prepare_game_pc.ps1 or extract astcenc-4.7.0-windows-x64.zip to pmjs/.tools/astcenc/`
  );
}

function parseArgs(argv) {
  const opts = {
    game: null,
    remoteGame: null,
    out: null,
    quality: 'fast',
    jobs: Math.max(1, os.cpus().length)
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--game' && argv[i + 1]) opts.game = path.resolve(argv[++i]);
    else if (arg === '--remote-game' && argv[i + 1]) opts.remoteGame = argv[++i].replace(/\\/g, '/').replace(/\/+$/, '');
    else if (arg === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (arg === '--quality' && argv[i + 1]) opts.quality = argv[++i];
    else if (arg === '--jobs' && argv[i + 1]) opts.jobs = Math.max(1, Number(argv[++i]) || 1);
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage:
  node tools/pc-prepare-astc.mjs --game <local_game_dir> [--remote-game /mnt/mmc/ports/<name>] [--out <cache_dir>] [--quality fast|medium|thorough] [--jobs N]`);
      process.exit(0);
    }
  }
  if (!opts.game) throw new Error('--game <local_game_dir> is required');
  if (!['fast', 'medium', 'thorough'].includes(opts.quality)) {
    throw new Error('--quality must be fast, medium, or thorough');
  }
  return opts;
}

function resolveContentRoot(gameDir) {
  const www = path.join(gameDir, 'www');
  if (fs.existsSync(path.join(www, 'data', 'System.json'))) {
    return { contentRoot: www, hasWww: true };
  }
  if (fs.existsSync(path.join(gameDir, 'data', 'System.json'))) {
    return { contentRoot: gameDir, hasWww: false };
  }
  throw new Error(`data/System.json not found in ${gameDir} or ${www}`);
}

function walkImages(dir, relBase = 'img', list = []) {
  if (!fs.existsSync(dir)) return list;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = relBase + '/' + entry.name;
    if (entry.isDirectory()) walkImages(full, rel, list);
    else if (/\.(png|rpgmvp|png_)$/i.test(entry.name)) list.push({ full, source: rel });
  }
  return list;
}

function automaticRecipe(logicalSource, sourceHash, pngHeader, frames) {
  let grid;
  const frame = frames.get(logicalSource.toLowerCase()) ?? frames.get(logicalSource);
  const filenameGrid = path.basename(logicalSource).match(/\[([1-9]\d*)x([1-9]\d*)\]\.png$/i);
  if (filenameGrid) {
    grid = filenameGrid.slice(1).map(Number);
    if (!grid.every(Number.isSafeInteger) || grid[0] > 4096 / grid[1]) return undefined;
  } else if (hasPathPrefix(logicalSource, 'img/sv_actors/')) {
    grid = [9, 6];
  } else if (hasPathPrefix(logicalSource, 'img/characters/')) {
    grid = /^[!$]*\$/.test(path.basename(logicalSource)) ? [3, 4] : [12, 8];
  }
  if (!grid && !hasPathPrefix(logicalSource, 'img/parallaxes/')) return undefined;
  if (!pngHeader || pngHeader.length < 24 || !pngHeader.subarray(0, 8).equals(PNG_SIG)) return undefined;
  const width = pngHeader.readUInt32BE(16);
  const height = pngHeader.readUInt32BE(20);
  if (frame !== undefined) {
    if (!frame) return undefined;
    grid = [width / frame.width, height / frame.height];
    if (!grid.every(n => Number.isSafeInteger(n) && n > 0) || grid[0] > 4096 / grid[1]) return undefined;
  } else if (!filenameGrid && hasPathPrefix(logicalSource, 'img/sv_actors/')) {
    grid = [[9, 6], [4, 6], [4, 8], [4, 1], [3, 4]].find(
      ([c, r]) => width > 0 && height > 0 && width % c === 0 && height % r === 0
    );
  }
  if (!grid && width >= 2048 && height >= 2048) {
    const divisions = extent => {
      for (let count = Math.ceil(extent / 1536); count <= extent; ++count) {
        if (extent % count === 0) return count;
      }
      return null;
    };
    const columns = divisions(width), rows = divisions(height);
    if (columns && rows && columns * rows <= 4096) grid = [columns, rows];
  }
  if (!grid) return undefined;
  if (width > 0 && height > 0 && width % grid[0] === 0 && height % grid[1] === 0) {
    return { source: logicalSource, sourceHash, grid };
  }
  return undefined;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Accurate PNG opacity check (matches pmjs asset_processor.cpp opaque check)
// so opaque RGBA CGs/backgrounds skip redundant page-1.astc (saving ~50% disk & time).
function isPngOpaque(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return false;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  const interlace = buf[28];

  let hasTrns = false;
  let trnsAllOpaque = true;
  const idats = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > buf.length) return false;
    if (type === 'tRNS') {
      hasTrns = true;
      for (let i = dataStart; i < dataEnd; i++) {
        if (buf[i] !== 255) { trnsAllOpaque = false; break; }
      }
    } else if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (colorType === 0 || colorType === 2) return !hasTrns;
  if (colorType === 3) return !hasTrns || trnsAllOpaque;
  if ((colorType !== 4 && colorType !== 6) || bitDepth !== 8 || interlace !== 0) return false;

  try {
    const raw = zlib.inflateSync(Buffer.concat(idats));
    const bpp = colorType === 6 ? 4 : 2;
    const stride = width * bpp;
    if (raw.length < height * (stride + 1)) return false;
    let prev = new Uint8Array(stride);
    let curr = new Uint8Array(stride);
    let pos = 0;
    for (let y = 0; y < height; y++) {
      const filter = raw[pos++];
      if (filter === 0) {
        curr.set(raw.subarray(pos, pos + stride));
      } else if (filter === 1) {
        for (let i = 0; i < stride; i++) {
          curr[i] = (raw[pos + i] + (i >= bpp ? curr[i - bpp] : 0)) & 255;
        }
      } else if (filter === 2) {
        for (let i = 0; i < stride; i++) {
          curr[i] = (raw[pos + i] + prev[i]) & 255;
        }
      } else if (filter === 3) {
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? curr[i - bpp] : 0;
          curr[i] = (raw[pos + i] + ((left + prev[i]) >> 1)) & 255;
        }
      } else if (filter === 4) {
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? curr[i - bpp] : 0;
          const up = prev[i];
          const upLeft = i >= bpp ? prev[i - bpp] : 0;
          curr[i] = (raw[pos + i] + paethPredictor(left, up, upLeft)) & 255;
        }
      } else {
        return false;
      }
      pos += stride;
      for (let i = bpp - 1; i < stride; i += bpp) {
        if (curr[i] !== 255) return false;
      }
      const tmp = prev; prev = curr; curr = tmp;
    }
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const started = Date.now();
  const opts = parseArgs(process.argv.slice(2));
  const astcenc = findAstcenc();
  const { contentRoot, hasWww } = resolveContentRoot(opts.game);

  const defaultSlug = path.basename(opts.game).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const remoteBase = opts.remoteGame || `/mnt/mmc/ports/${defaultSlug}`;
  const remoteContentRoot = hasWww && !remoteBase.endsWith('/www') ? `${remoteBase}/www` : remoteBase;
  const rootHash = crypto.createHash('sha256').update(JSON.stringify(remoteContentRoot)).digest('hex').slice(0, 16);

  const cacheRoot = opts.out || path.join(opts.game, 'saves', 'asset-cache');
  const prepRoot = path.join(cacheRoot, 'preparation-v1', rootHash);
  const entriesRoot = path.join(prepRoot, 'entries');
  await fsp.mkdir(entriesRoot, { recursive: true });

  const sysPath = path.join(contentRoot, 'data', 'System.json');
  const sysBytes = await fsp.readFile(sysPath);
  const sysHash = sha256Buffer(sysBytes);
  const sys = JSON.parse(sysBytes.toString('utf8'));
  const encKey = sys.encryptionKey ? Buffer.from(sys.encryptionKey, 'hex') : null;

  let frames = new Map();
  try {
    const readText = rel => {
      const p = path.join(contentRoot, rel);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
    };
    const loaded = await yedSideviewFrames(readText);
    if (loaded instanceof Map) frames = loaded;
  } catch (_) {}
  const automaticRecipesVersion = 1;
  const images = walkImages(path.join(contentRoot, 'img')).sort((a, b) => a.source.localeCompare(b.source));

  console.log(`PMJS PC ASTC Pre-Processor`);
  console.log(`  astcenc : ${astcenc}`);
  console.log(`  game    : ${contentRoot}`);
  console.log(`  remote  : ${remoteContentRoot} (hash=${rootHash})`);
  console.log(`  output  : ${prepRoot}`);
  console.log(`  quality : ${opts.quality}, jobs=${opts.jobs}, images=${images.length}`);

  const statePath = path.join(prepRoot, 'preparation-state.json');
  let existingResults = {};
  if (fs.existsSync(statePath)) {
    try {
      const prev = JSON.parse(await fsp.readFile(statePath, 'utf8'));
      if (prev?.data?.results && typeof prev.data.results === 'object') {
        existingResults = prev.data.results;
      }
    } catch (_) {}
  }
  const stateResults = {};
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pmjs-pc-astc-'));
  let done = 0, hits = 0, generated = 0, skipped = 0;

  async function processOne(item) {
    const { full, source } = item;
    const isEncrypted = /\.(rpgmvp|png_)$/i.test(source);
    const logicalSource = isEncrypted ? source.replace(/\.(rpgmvp|png_)$/i, '.png') : source;
    const raw = await fsp.readFile(full);
    const sourceHash = sha256Buffer(raw);

    let pngBytes;
    if (isEncrypted) {
      if (!encKey || raw.length < 32 || !raw.subarray(0, 16).equals(ENCRYPTED_HEADER)) {
        skipped++;
        return;
      }
      pngBytes = Buffer.from(raw.subarray(16));
      for (let i = 0; i < 16; i++) pngBytes[i] ^= encKey[i];
      if (!pngBytes.subarray(0, 8).equals(PNG_SIG)) {
        skipped++;
        return;
      }
    } else {
      if (!raw.subarray(0, 8).equals(PNG_SIG)) {
        skipped++;
        return;
      }
      pngBytes = raw;
    }

    const width = pngBytes.readUInt32BE(16);
    const height = pngBytes.readUInt32BE(20);
    if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 32 * 1024 * 1024) {
      skipped++;
      return;
    }

    const recipe = automaticRecipe(logicalSource, sourceHash, pngBytes.subarray(0, 24), frames) || null;
    const key = identity({
      version: CACHE_VERSION,
      processorIdentity: PROCESSOR_IDENTITY,
      sourceHash,
      source,
      recipe,
      allowAstc: true,
      allowPalettes: false,
      automaticRecipes: { version: automaticRecipesVersion, frame: frames.get(logicalSource.toLowerCase()) },
      astcQuality: opts.quality,
      ...(isEncrypted ? {
        encryption: { version: 1, settingsHash: sysHash },
        characterLayout: 'mz-standard-v1'
      } : {})
    });

    const entryDir = path.join(entriesRoot, key);
    if (existingResults['entries/' + key] && fs.existsSync(path.join(entryDir, 'page-0.astc'))) {
      stateResults['entries/' + key] = existingResults['entries/' + key];
      hits++;
      return;
    }

    const stageDir = path.join(tempDir, key);
    await fsp.mkdir(stageDir, { recursive: true });
    let inputPng = full;
    if (isEncrypted) {
      inputPng = path.join(stageDir, 'source.png');
      await fsp.writeFile(inputPng, pngBytes);
    }

    const opaque = isPngOpaque(pngBytes);
    const page0 = path.join(stageDir, 'page-0.astc');
    const qualityFlag = `-${opts.quality}`;
    await execFileAsync(astcenc, ['-cl', inputPng, page0, '4x4', qualityFlag, '-j', '1', '-silent']);

    const pages = [{ path: 'page-0.astc', width, height }];
    const outputs = { 'page-0.astc': await sha256File(page0) };
    if (isEncrypted) {
      outputs['source.png'] = sha256Buffer(pngBytes);
    }

    if (!opaque) {
      const page1 = path.join(stageDir, 'page-1.astc');
      await execFileAsync(astcenc, ['-cl', inputPng, page1, '4x4', qualityFlag, '-pp-premultiply', '-j', '1', '-silent']);
      pages.push({ path: 'page-1.astc', width, height });
      outputs['page-1.astc'] = await sha256File(page1);
    }

    const descriptor = {
      version: 1,
      width,
      height,
      compression: 'astc-4x4',
      halo: 1,
      cells: [],
      pages
    };
    const manifest = {
      version: CACHE_VERSION,
      key,
      source,
      sourceHash,
      descriptor,
      descriptorHash: identity(descriptor),
      outputs,
      ...(isEncrypted ? { decrypted: 'source.png' } : {}),
      workspaceConstrained: false,
      settings: { ...(recipe ? { recipe } : {}), allowAstc: true, astcQuality: opts.quality },
      processor: PROCESSOR_IDENTITY,
      dependencies: [
        { source, hash: sourceHash },
        ...(isEncrypted ? [{ source: 'data/System.json', hash: sysHash }] : [])
      ],
      outcome: 'generated'
    };

    await fsp.mkdir(entryDir, { recursive: true });
    for (const p of pages) {
      await fsp.copyFile(path.join(stageDir, p.path), path.join(entryDir, p.path));
    }
    if (isEncrypted) {
      await fsp.copyFile(inputPng, path.join(entryDir, 'source.png'));
    }
    stateResults['entries/' + key] = manifest;
    await fsp.rm(stageDir, { recursive: true, force: true });
    generated++;
  }

  let cursor = 0;
  async function worker() {
    while (cursor < images.length) {
      const idx = cursor++;
      try {
        await processOne(images[idx]);
      } catch (err) {
        skipped++;
        console.warn(`  [skip] ${images[idx].source}: ${err.message}`);
      }
      done++;
      if (done % 50 === 0 || done === images.length) {
        const sec = ((Date.now() - started) / 1000).toFixed(1);
        process.stdout.write(`\r  Progress: ${done}/${images.length} (generated=${generated}, hits=${hits}, skipped=${skipped}, ${sec}s)   `);
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: opts.jobs }, () => worker()));
    console.log('');
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }

  const stateData = { files: {}, results: stateResults, indices: {}, failures: {} };
  const stateChecksum = crypto.createHash('sha256').update(JSON.stringify(stateData)).digest('hex');
  await fsp.writeFile(statePath, JSON.stringify({ version: 1, checksum: stateChecksum, data: stateData }));

  const totalSec = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`Done in ${totalSec}s! generated=${generated}, hits=${hits}, skipped=${skipped}`);
  console.log(`Copy "${cacheRoot}" -> "${remoteBase}/saves/asset-cache" on RG35XXH.`);
}

main().catch(err => {
  console.error(err.stack || err.message || err);
  process.exit(1);
});
