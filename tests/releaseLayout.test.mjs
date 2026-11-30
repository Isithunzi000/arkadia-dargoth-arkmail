import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const meta = fs.readFileSync(path.join(REPO, 'src/arkmail/meta.ts'), 'utf8');
const VERSION = meta.match(/PLUGIN_VERSION = "([^"]+)"/)?.[1];
assert.ok(VERSION, 'meta.ts: brak PLUGIN_VERSION');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function makeFixtureZip(root, version) {
  const buildName = `fixture-${version.replace(/[.-]/g, '_')}`;
  const fixture = path.join(root, buildName, 'arkmail');
  fs.mkdirSync(fixture, { recursive: true });
  const index = fs.readFileSync(path.join(REPO, 'build/arkmail/index.ts'), 'utf8')
    .replace(/PLUGIN_VERSION = "[^"]+"/, `PLUGIN_VERSION = "${version}"`);
  fs.writeFileSync(path.join(fixture, 'index.ts'), index);
  const plugin = JSON.parse(fs.readFileSync(path.join(REPO, 'build/arkmail/plugin.json'), 'utf8'));
  plugin.version = version;
  plugin.metadata.version = version;
  fs.writeFileSync(path.join(fixture, 'plugin.json'), JSON.stringify(plugin, null, 2) + '\n');
  execFileSync('python3', ['scripts/make_release_zip.py', buildName, 'arkmail', version], { cwd: root, stdio: 'pipe' });
}

test('ZIP ma dwa pliki w katalogu glownym, nazwe ArkMail i deterministyczne bajty', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-release-layout-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'releases'), { recursive: true });
  fs.mkdirSync(path.join(root, 'build/arkmail'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO, 'scripts/make_release_zip.py'),
    path.join(root, 'scripts/make_release_zip.py'),
  );
  for (const file of ['index.ts', 'plugin.json']) {
    fs.copyFileSync(path.join(REPO, 'build/arkmail', file), path.join(root, 'build/arkmail', file));
  }
  const args = ['scripts/make_release_zip.py', 'build', 'arkmail', VERSION];
  execFileSync('python3', args, { cwd: root, stdio: 'pipe' });
  const zip = path.join(root, `releases/arkmail_${VERSION.replace(/[.-]/g, '_')}.zip`);
  const first = sha256(zip);
  execFileSync('python3', args, { cwd: root, stdio: 'pipe' });
  assert.equal(sha256(zip), first, 'dwa buildy maja identyczne bajty');

  const report = JSON.parse(execFileSync('python3', ['-c', `
import json, zipfile
with zipfile.ZipFile(${JSON.stringify(zip)}) as z:
    print(json.dumps([{
        'name': i.filename,
        'date': i.date_time,
        'attr': i.external_attr,
        'compression': i.compress_type,
        'plugin': json.loads(z.read('plugin.json')) if i.filename == 'plugin.json' else None,
    } for i in z.infolist()]))
`], { encoding: 'utf8' }));
  assert.deepEqual(report.map((entry) => entry.name), ['index.ts', 'plugin.json']);
  const plugin = report.find((entry) => entry.name === 'plugin.json').plugin;
  assert.equal(plugin.name, 'ArkMail');
  for (const entry of report) {
    assert.deepEqual(entry.date, [1980, 1, 1, 0, 0, 0]);
    assert.equal(entry.compression, 0, 'ZIP_STORED');
    assert.equal(entry.attr, 0o100644 * 0x10000, 'stale uprawnienia pliku');
  }
});

test('produkcyjny build wybiera biezacy stabilny ZIP i pomija stary oraz diagnostyczny', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-production-build-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'releases'), { recursive: true });
  for (const script of ['build.js', 'make_release_zip.py']) {
    fs.copyFileSync(path.join(REPO, 'scripts', script), path.join(root, 'scripts', script));
  }
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const current = `arkmail_${VERSION.replace(/[.-]/g, '_')}.zip`;
  fs.copyFileSync(path.join(REPO, 'releases', current), path.join(root, 'releases', current));
  makeFixtureZip(root, '0.0.1');
  execFileSync(process.execPath, ['scripts/build.js'], { cwd: root, stdio: 'pipe' });
  const index = JSON.parse(fs.readFileSync(path.join(root, 'dist/index.json'), 'utf8'));
  assert.deepEqual(index.plugins.map((plugin) => plugin.zip), [current]);
});


test('skrypt release odrzuca wersje prerelease', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-release-prerelease-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO, 'scripts/make_release_zip.py'),
    path.join(root, 'scripts/make_release_zip.py'),
  );
  assert.throws(
    () => execFileSync('python3', ['scripts/make_release_zip.py', 'build', 'arkmail', `${VERSION}-rc.1`], { cwd: root, stdio: 'pipe' }),
    /BLAD: wersja ma byc zgodna z semver/,
    'wersja prerelease nie moze trafic do releases/',
  );
});

test('CI dziala dla main, a GitHub Pages publikuje wylacznie main', () => {
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/build.yml'), 'utf8');
  assert.match(workflow, /branches: \[main\]/);
  assert.doesNotMatch(workflow, /debug\/arkmail|fix\/arkmail/);
  assert.match(workflow, /- if: github\.ref == 'refs\/heads\/main'\n\s+uses: actions\/upload-pages-artifact@v3/);
  assert.match(workflow, /  deploy:\n    needs: build\n    if: github\.ref == 'refs\/heads\/main'/);
});
