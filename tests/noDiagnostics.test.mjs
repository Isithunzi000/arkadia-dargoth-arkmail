/**
 * Krok 5: trzy mechanizmy diagnostyczne (glowny dziennik, rejestr pobierania
 * archiwum, rejestr pauz) sa calkowicie usuniete ze zrodel, ze swiezego
 * bundle i z paczki roboczej zbudowanej z biezacego zrodla do katalogu
 * tymczasowego. Historyczny ZIP w releases/ NIE jest sprawdzany.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(REPO, 'src');
const FORBIDDEN = /diagnostic/i;

function hitsInText(label, text) {
  return text
    .split('\n')
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => FORBIDDEN.test(line))
    .map(({ line, index }) => `${label}:${index + 1} ${line.trim().slice(0, 80)}`);
}

function walkFiles(root) {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test('zrodla src sa wolne od mechanizmow diagnostycznych', () => {
  const hits = walkFiles(SRC).flatMap((file) =>
    hitsInText(path.relative(REPO, file), fs.readFileSync(file, 'utf8')),
  );
  assert.deepEqual(hits, []);
});

test('swiezy bundle nie zawiera diagnostyki', () => {
  execFileSync(process.execPath, ['scripts/bundle.mjs'], { cwd: REPO, stdio: 'pipe' });
  const dir = path.join(REPO, 'build', 'arkmail');
  const hits = ['index.ts', 'plugin.json'].flatMap((name) => {
    const file = path.join(dir, name);
    return fs.existsSync(file) ? hitsInText(`build/arkmail/${name}`, fs.readFileSync(file, 'utf8')) : [];
  });
  assert.deepEqual(hits, []);
});

test('paczka robocza z biezacego zrodla nie zawiera diagnostyki', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-no-diagnostics-'));
  try {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(root, 'releases'), { recursive: true });
    fs.mkdirSync(path.join(root, 'build', 'arkmail'), { recursive: true });
    fs.copyFileSync(
      path.join(REPO, 'scripts', 'make_release_zip.py'),
      path.join(root, 'scripts', 'make_release_zip.py'),
    );
    for (const file of ['index.ts', 'plugin.json']) {
      fs.copyFileSync(
        path.join(REPO, 'build', 'arkmail', file),
        path.join(root, 'build', 'arkmail', file),
      );
    }
    const meta = fs.readFileSync(path.join(REPO, 'src', 'arkmail', 'meta.ts'), 'utf8');
    const version = meta.match(/PLUGIN_VERSION = "([^"]+)"/)?.[1];
    assert.ok(version, 'meta.ts: brak PLUGIN_VERSION');
    execFileSync('python3', ['scripts/make_release_zip.py', 'build', 'arkmail', version], {
      cwd: root,
      stdio: 'pipe',
    });
    const zip = path.join(root, 'releases', `arkmail_${version.replace(/\./g, '_')}.zip`);
    const indexText = execFileSync('python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile(${JSON.stringify(zip)}) as z:
    sys.stdout.write(z.read('index.ts').decode('utf-8'))
`], { encoding: 'utf8' });
    assert.deepEqual(hitsInText('paczka robocza/index.ts', indexText), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
