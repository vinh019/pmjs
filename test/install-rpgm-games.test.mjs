import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  slugify,
  sanitizeLauncherName,
  findRpgmGameRoot,
  installInboxGames
} from '../scripts/install-rpgm-games.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeMvGame(dir, title) {
  fs.mkdirSync(path.join(dir, 'www', 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'www', 'index.html'), '<html></html>', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'www', 'data', 'System.json'),
    '\uFEFF' + JSON.stringify({ gameTitle: title }),
    'utf8'
  );
}

function createFakeMzGame(dir, title) {
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>', 'utf8');
  fs.writeFileSync(path.join(dir, 'js', 'rmmz_core.js'), '// mz', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'data', 'System.json'),
    JSON.stringify({ gameTitle: title }),
    'utf8'
  );
}

test('slugify and sanitizeLauncherName handle Vietnamese and unsafe characters', () => {
  assert.equal(slugify('Đường Về Nhà v1.04'), 'duong_ve_nha_v1_04');
  assert.equal(slugify('Harem in Another World!'), 'harem_in_another_world');
  assert.equal(sanitizeLauncherName('My:Game/Name?*  Test'), 'My Game Name Test');
});

test('findRpgmGameRoot detects nested MV and direct MZ structures', () => {
  const tmp = makeTempDir('pmjs-detect-');
  try {
    const mvContainer = path.join(tmp, 'mv_wrap');
    const mvInner = path.join(mvContainer, 'Release_v1', 'MyMVGame');
    createFakeMvGame(mvInner, 'Test MV');
    const foundMv = findRpgmGameRoot(mvContainer);
    assert.equal(foundMv.engine, 'mv');
    assert.equal(foundMv.root, mvInner);

    const mzDir = path.join(tmp, 'mz_direct');
    createFakeMzGame(mzDir, 'Test MZ');
    const foundMz = findRpgmGameRoot(mzDir);
    assert.equal(foundMz.engine, 'mz');
    assert.equal(foundMz.root, mzDir);

    const emptyDir = path.join(tmp, 'empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.equal(findRpgmGameRoot(emptyDir), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installInboxGames installs nested MV archive, direct MZ folder, handles collisions and invalid archives', () => {
  const tmp = makeTempDir('pmjs-install-');
  try {
    const inboxDir = path.join(tmp, 'ports', '_inbox');
    const portsDir = path.join(tmp, 'ports');
    const launchersDir = path.join(tmp, 'ROMS', 'Ports');
    fs.mkdirSync(inboxDir, { recursive: true });

    // 1. Valid MV archive
    fs.writeFileSync(path.join(inboxDir, 'GameA_v1.zip'), 'fake-zip', 'utf8');
    // 2. Duplicate title archive
    fs.writeFileSync(path.join(inboxDir, 'GameA_v2.zip'), 'fake-zip-2', 'utf8');
    // 3. Invalid archive
    fs.writeFileSync(path.join(inboxDir, 'NotAGame.zip'), 'bad', 'utf8');
    // 4. Direct MZ folder dropped into inbox
    createFakeMzGame(path.join(inboxDir, 'DroppedMZ'), 'Phiêu Lưu Ký');

    const logs = [];
    const res = installInboxGames({
      inboxDir,
      portsDir,
      launchersDir,
      log: (msg) => logs.push(msg),
      extractArchive(archivePath, destDir) {
        const name = path.basename(archivePath);
        if (name === 'GameA_v1.zip' || name === 'GameA_v2.zip') {
          createFakeMvGame(path.join(destDir, 'WrappedFolder', 'Inner'), 'Harem: World');
          return { ok: true, tool: 'mock' };
        }
        if (name === 'NotAGame.zip') {
          fs.writeFileSync(path.join(destDir, 'readme.txt'), 'not rpgm', 'utf8');
          return { ok: true, tool: 'mock' };
        }
        return { ok: false, error: 'unsupported' };
      }
    });

    assert.equal(res.installed.length, 3);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].source, 'NotAGame.zip');

    // First MV install
    const first = res.installed.find(x => x.source === 'GameA_v1.zip');
    assert.equal(first.slug, 'harem_world');
    assert.equal(first.engine, 'mv');
    assert.ok(fs.existsSync(path.join(first.targetDir, 'www', 'index.html')));
    assert.ok(fs.existsSync(path.join(first.targetDir, 'pmjs-config.json')));
    assert.ok(fs.existsSync(path.join(first.targetDir, 'state')));
    assert.ok(fs.existsSync(path.join(first.targetDir, 'saves')));
    assert.ok(fs.existsSync(first.launcherPath));
    const sh = fs.readFileSync(first.launcherPath, 'utf8');
    assert.ok(!sh.includes('\r\n'), 'launcher must use LF line endings');
    assert.ok(sh.includes('/usr/bin/pmjs run'));
    assert.ok(!fs.existsSync(path.join(inboxDir, 'GameA_v1.zip')), 'archive removed after install');

    // Second MV install gets unique slug and launcher name
    const second = res.installed.find(x => x.source === 'GameA_v2.zip');
    assert.equal(second.slug, 'harem_world_2');
    assert.ok(path.basename(second.launcherPath).includes('(2).sh'));

    // MZ folder install
    const mz = res.installed.find(x => x.source === 'DroppedMZ');
    assert.equal(mz.engine, 'mz');
    assert.equal(mz.slug, 'phieu_luu_ky');
    assert.equal(path.basename(mz.launcherPath), 'Phiêu Lưu Ký.sh');

    // Failed archive stays untouched in inbox
    assert.ok(fs.existsSync(path.join(inboxDir, 'NotAGame.zip')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
