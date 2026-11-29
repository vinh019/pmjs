#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ARCHIVE_EXTENSIONS = ['.tar.gz', '.tgz', '.zip', '.7z', '.rar', '.tar'];

export function stripArchiveExtension(fileName) {
  const lower = fileName.toLowerCase();
  for (const ext of ARCHIVE_EXTENSIONS) {
    if (lower.endsWith(ext)) return fileName.slice(0, -ext.length);
  }
  return fileName;
}

export function getArchiveExtension(fileName) {
  const lower = fileName.toLowerCase();
  for (const ext of ARCHIVE_EXTENSIONS) {
    if (lower.endsWith(ext)) return ext;
  }
  return null;
}

export function slugify(text) {
  const ascii = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return ascii || 'rpgm_game';
}

export function sanitizeLauncherName(title, fallback = 'RPGM Game') {
  const cleaned = String(title || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

export function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function detectRpgmRootAt(dir) {
  const mvIndex = path.join(dir, 'www', 'index.html');
  const mvSystem = path.join(dir, 'www', 'data', 'System.json');
  if (fs.existsSync(mvIndex) && fs.existsSync(mvSystem)) {
    return { root: dir, engine: 'mv', systemJson: mvSystem };
  }
  const directIndex = path.join(dir, 'index.html');
  const directSystem = path.join(dir, 'data', 'System.json');
  if (fs.existsSync(directIndex) && fs.existsSync(directSystem)) {
    const isMz = fs.existsSync(path.join(dir, 'js', 'rmmz_core.js'));
    return { root: dir, engine: isMz ? 'mz' : 'mv', systemJson: directSystem };
  }
  return null;
}

export function findRpgmGameRoot(baseDir, maxDepth = 4) {
  const direct = detectRpgmRootAt(baseDir);
  if (direct) return direct;

  const queue = [{ dir: baseDir, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
      const child = path.join(dir, entry.name);
      const found = detectRpgmRootAt(child);
      if (found) return found;
      queue.push({ dir: child, depth: depth + 1 });
    }
  }
  return null;
}

export function buildLauncherScript({ slug, gameDir }) {
  const resolvedDir = gameDir || `/mnt/mmc/ports/${slug}`;
  return [
    '#!/bin/bash',
    '',
    'XDG_DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}',
    '',
    'if [ -d "/opt/system/Tools/PortMaster/" ]; then',
    '  controlfolder="/opt/system/Tools/PortMaster"',
    'elif [ -d "/opt/tools/PortMaster/" ]; then',
    '  controlfolder="/opt/tools/PortMaster"',
    'elif [ -d "$XDG_DATA_HOME/PortMaster/" ]; then',
    '  controlfolder="$XDG_DATA_HOME/PortMaster"',
    'else',
    '  controlfolder="/roms/ports/PortMaster"',
    'fi',
    '',
    '[ -f "$controlfolder/control.txt" ] && source "$controlfolder/control.txt"',
    '[ -f "${controlfolder}/mod_${CFW_NAME}.txt" ] && source "${controlfolder}/mod_${CFW_NAME}.txt"',
    'command -v get_controls >/dev/null 2>&1 && get_controls',
    '',
    `GAMEDIR="${resolvedDir}"`,
    'mkdir -p "$GAMEDIR/state" "$GAMEDIR/saves"',
    'cd "$GAMEDIR" || exit 1',
    '> "$GAMEDIR/log.txt" && exec > >(tee "$GAMEDIR/log.txt") 2>&1',
    '',
    'export SDL_GAMECONTROLLERCONFIG="$sdl_controllerconfig"',
    'command -v pm_platform_helper >/dev/null 2>&1 && pm_platform_helper "/opt/pmjs/bin/node"',
    '',
    '/usr/bin/pmjs run \\',
    '  --game "$GAMEDIR" \\',
    '  --state "$GAMEDIR/state" \\',
    '  --save-root "$GAMEDIR/saves" \\',
    '  --config "$GAMEDIR/pmjs-config.json"',
    'status=$?',
    '',
    'command -v pm_finish >/dev/null 2>&1 && pm_finish',
    'exit "$status"',
    ''
  ].join('\n');
}

function hasCommand(cmd) {
  const probe = spawnSync('sh', ['-c', `command -v "${cmd}" >/dev/null 2>&1`], { stdio: 'ignore' });
  return probe.status === 0;
}

export function defaultExtractArchive(archivePath, destDir) {
  const ext = getArchiveExtension(path.basename(archivePath));
  const candidates = [];

  if (ext === '.zip') {
    candidates.push(
      { cmd: 'unzip', args: ['-o', '-q', archivePath, '-d', destDir] },
      { cmd: '7z', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: '7za', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: '7zz', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: 'bsdtar', args: ['-xf', archivePath, '-C', destDir] },
      { cmd: 'python3', args: ['-m', 'zipfile', '-e', archivePath, destDir] }
    );
  } else if (ext === '.7z') {
    candidates.push(
      { cmd: '7z', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: '7za', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: '7zz', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: 'bsdtar', args: ['-xf', archivePath, '-C', destDir] }
    );
  } else if (ext === '.rar') {
    candidates.push(
      { cmd: 'unrar', args: ['x', '-o+', archivePath, `${destDir}/`] },
      { cmd: '7z', args: ['x', '-y', `-o${destDir}`, archivePath] },
      { cmd: 'bsdtar', args: ['-xf', archivePath, '-C', destDir] }
    );
  } else if (ext === '.tar.gz' || ext === '.tgz') {
    candidates.push(
      { cmd: 'tar', args: ['-xzf', archivePath, '-C', destDir] },
      { cmd: 'bsdtar', args: ['-xf', archivePath, '-C', destDir] }
    );
  } else if (ext === '.tar') {
    candidates.push(
      { cmd: 'tar', args: ['-xf', archivePath, '-C', destDir] },
      { cmd: 'bsdtar', args: ['-xf', archivePath, '-C', destDir] }
    );
  }

  let triedAny = false;
  let lastError = '';
  for (const { cmd, args } of candidates) {
    if (!hasCommand(cmd)) continue;
    triedAny = true;
    const res = spawnSync(cmd, args, { encoding: 'utf8' });
    if (res.status === 0) return { ok: true, tool: cmd };
    lastError = (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 200);
  }

  if (!triedAny) {
    return {
      ok: false,
      error: `No extractor found for ${ext} (please convert archive to .zip)`
    };
  }
  return { ok: false, error: `Extract failed: ${lastError}` };
}

function moveDirectory(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      fs.cpSync(src, dest, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

function pickUniquePath(basePath, suffix = '') {
  if (!fs.existsSync(`${basePath}${suffix}`)) return `${basePath}${suffix}`;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${basePath} (${i})${suffix}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  return `${basePath}_${Date.now()}${suffix}`;
}

function pickUniqueDir(parentDir, slug) {
  const first = path.join(parentDir, slug);
  if (!fs.existsSync(first)) return { slug, dir: first };
  for (let i = 2; i < 1000; i++) {
    const nextSlug = `${slug}_${i}`;
    const candidate = path.join(parentDir, nextSlug);
    if (!fs.existsSync(candidate)) return { slug: nextSlug, dir: candidate };
  }
  const fallbackSlug = `${slug}_${Date.now()}`;
  return { slug: fallbackSlug, dir: path.join(parentDir, fallbackSlug) };
}

export function installInboxGames({
  inboxDir = '/mnt/mmc/ports/_inbox',
  portsDir = '/mnt/mmc/ports',
  launchersDir = '/mnt/mmc/ROMS/Ports',
  deleteArchiveAfterInstall = true,
  extractArchive = defaultExtractArchive,
  log = (msg) => console.log(msg)
} = {}) {
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(portsDir, { recursive: true });
  fs.mkdirSync(launchersDir, { recursive: true });

  const entries = fs.readdirSync(inboxDir, { withFileTypes: true })
    .filter(e => !e.name.startsWith('.') && e.name !== '_failed' && e.name !== '_installed')
    .sort((a, b) => a.name.localeCompare(b.name));

  const results = { installed: [], skipped: [], failed: [] };

  if (entries.length === 0) {
    log(`Inbox is empty (${inboxDir}). Copy .zip/.7z/.rar RPG Maker games here.`);
    return results;
  }

  for (const entry of entries) {
    const fullPath = path.join(inboxDir, entry.name);
    const isArchive = entry.isFile() && getArchiveExtension(entry.name) !== null;
    const isFolder = entry.isDirectory();

    if (!isArchive && !isFolder) {
      results.skipped.push({ name: entry.name, reason: 'not an archive or folder' });
      continue;
    }

    const baseName = isArchive ? stripArchiveExtension(entry.name) : entry.name;
    let stagingDir = null;
    let inspectDir = fullPath;

    try {
      if (isArchive) {
        log(`Extracting: ${entry.name} ...`);
        stagingDir = path.join(inboxDir, `.staging_${slugify(baseName)}_${process.pid}_${Date.now()}`);
        fs.mkdirSync(stagingDir, { recursive: true });
        const extracted = extractArchive(fullPath, stagingDir);
        if (!extracted || !extracted.ok) {
          throw new Error(extracted?.error || 'Extraction failed');
        }
        inspectDir = stagingDir;
      } else {
        log(`Inspecting folder: ${entry.name} ...`);
      }

      const detected = findRpgmGameRoot(inspectDir);
      if (!detected) {
        throw new Error('Not a valid RPG Maker MV/MZ game (missing index.html + data/System.json)');
      }

      const system = readJsonSafe(detected.systemJson);
      const rawTitle = (system && typeof system.gameTitle === 'string' && system.gameTitle.trim())
        ? system.gameTitle.trim()
        : baseName;
      const displayTitle = sanitizeLauncherName(rawTitle, sanitizeLauncherName(baseName, 'RPGM Game'));
      const baseSlug = slugify(rawTitle || baseName);
      const { slug, dir: targetDir } = pickUniqueDir(portsDir, baseSlug);

      log(`Installing "${displayTitle}" (${detected.engine.toUpperCase()}) -> ${slug} ...`);
      moveDirectory(detected.root, targetDir);

      fs.mkdirSync(path.join(targetDir, 'state'), { recursive: true });
      fs.mkdirSync(path.join(targetDir, 'saves'), { recursive: true });

      const configPath = path.join(targetDir, 'pmjs-config.json');
      if (!fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, JSON.stringify({}, null, 2) + '\n', 'utf8');
      }

      const launcherPath = pickUniquePath(path.join(launchersDir, displayTitle), '.sh');
      const launcherContent = buildLauncherScript({ slug, gameDir: targetDir });
      fs.writeFileSync(launcherPath, launcherContent, 'utf8');
      try { fs.chmodSync(launcherPath, 0o755); } catch {}

      if (stagingDir && fs.existsSync(stagingDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
      if (isArchive && deleteArchiveAfterInstall && fs.existsSync(fullPath)) {
        fs.rmSync(fullPath, { force: true });
      } else if (isFolder && fs.existsSync(fullPath)) {
        fs.rmSync(fullPath, { recursive: true, force: true });
      }

      log(`Installed: ${displayTitle} -> ${path.basename(launcherPath)}`);
      results.installed.push({
        source: entry.name,
        title: displayTitle,
        engine: detected.engine,
        slug,
        targetDir,
        launcherPath
      });
    } catch (error) {
      if (stagingDir && fs.existsSync(stagingDir)) {
        try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
      }
      const message = error && error.message ? error.message : String(error);
      log(`ERROR (${entry.name}): ${message}`);
      results.failed.push({ source: entry.name, error: message });
    }
  }

  return results;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const inboxDir = process.env.PMJS_INBOX_DIR || '/mnt/mmc/ports/_inbox';
  const portsDir = process.env.PMJS_PORTS_DIR || '/mnt/mmc/ports';
  const launchersDir = process.env.PMJS_LAUNCHERS_DIR || '/mnt/mmc/ROMS/Ports';
  const deleteArchive = process.env.PMJS_KEEP_ARCHIVES !== '1';
  const res = installInboxGames({
    inboxDir,
    portsDir,
    launchersDir,
    deleteArchiveAfterInstall: deleteArchive
  });
  console.log(`[PMJS-Install] Summary: installed=${res.installed.length} failed=${res.failed.length} skipped=${res.skipped.length}`);
  if (res.failed.length > 0 && res.installed.length === 0) {
    process.exit(1);
  }
}
