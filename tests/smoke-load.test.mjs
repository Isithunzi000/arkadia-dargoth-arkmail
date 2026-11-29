// Test dymny: dist/arkmail.js laduje sie w czystym Node z zamockowanym
// PluginApi i robi dokladnie to, co obiecuje kontrakt pluginu Dargoth:
// init() -> PluginInfo + rejestracje (alias /arkmail, popup, wpis w menu,
// klawisz w stopce); destroy() zdejmuje wszystkie rejestracje.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function importCurrentSource(target) {
  const result = await esbuild.build({
    entryPoints: [path.join(REPO, 'src/arkmail/index.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2020',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  assert.ok(!code.includes('plugin-api'), 'biezacy bundle nie zawiera importu plugin-api');
  fs.writeFileSync(target, code);
  return import(pathToFileURL(target).href);
}

function makeElement(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    style: {},
    dataset: {},
    className: '',
    textContent: '',
    value: '',
    ownerDocument: null,
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = [...cs]; },
    remove() { this.removed = true; },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  el.ownerDocument = {
    createElement: (t) => makeElement(t),
    createTextNode: (t) => ({ textContent: t }),
  };
  // Zgloszenie 2026-11-05 (F4c): plugin doklada natywne klasy pol
  // przez classList (jak w prawdziwym DOM klienta) - atrapka musi
  // umiec add/contains, inaczej smoke nie odpala renderu.
  el.classList = {
    add(...cs) {
      const set = new Set(el.className.split(' ').filter(Boolean));
      cs.forEach((c) => set.add(c));
      el.className = [...set].join(' ');
    },
    contains(c) {
      return el.className.split(' ').includes(c);
    },
  };
  return el;
}

async function waitForSmoke(predicate, what) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timeout: ${what}`);
}

function makeMockApi(capture) {
  return {
    aliases: {
      register(pattern, cb) { capture.alias = { pattern, cb }; return 'alias-1'; },
      remove(id) { capture.removed.push(['alias', id]); },
    },
    ui: {
      async registerPersistentPopup(config) {
        capture.popup = config;
        const createContent = async () => {
          const content = await config.createContent();
          capture.popupCreates = (capture.popupCreates || 0) + 1;
          (capture.popupContents = capture.popupContents || []).push(content);
          return content;
        };
        const handle = {
          id: config.id,
          isOpen: false,
          wasRestored: false,
          isPinned: false,
          element: makeElement('div'),
          async open() {
            if (handle.isOpen) return;
            capture.popupOpenCalls = (capture.popupOpenCalls || 0) + 1;
            const content = await createContent();
            if (capture.openGate) await capture.openGate;
            handle.content = content;
            handle.isOpen = true;
          },
          close() { handle.isOpen = false; capture.closed = (capture.closed || 0) + 1; },
          onClose(cb) { capture.onClose = cb; },
          setTitle() {},
          setBody(content) {
            capture.popupSetBodies = (capture.popupSetBodies || 0) + 1;
            handle.content = content;
          },
          setPinned() {}, setHeaderActions() {},
        };
        capture.popupHandle = handle;
        if (capture.restored) {
          handle.wasRestored = true;
          handle.content = await createContent();
          handle.isOpen = true;
        }
        return handle;
      },
      addPopupMenuEntry(label, onSelect) {
        capture.menu = { label, onSelect };
        return { remove() { capture.removed.push(['menu', label]); }, setLabel() {}, setDisabled() {} };
      },
      registerFooterButton(id, button) {
        capture.footer = { id, button };
        return {
          update(b) { (capture.footerUpdates = capture.footerUpdates || []).push(b); },
          remove() { capture.removed.push(['footer', id]); },
        };
      },
      setFooterButtonState(name, on) {
        (capture.footerStates = capture.footerStates || []).push([name, on]);
      },
    },
    character: {
      getName() { return Object.hasOwn(capture, 'characterName') ? capture.characterName : 'Foo'; },
      onChange(listener) {
        capture.characterListener = listener;
        return () => { capture.characterListener = null; };
      },
    },
    notifications: {
      show: () => ({ dismiss: () => {}, update: () => {}, repeat: () => {} }),
    },
    events: {
      // Klient dopuszcza wiele nasluchow na jedno zdarzenie (Fala 25:
      // np. "gmcp.mail.state" ma osobno brame gry i reakcje na stan) -
      // mock musi trzymac tablice, nie ostatni callback.
      on(event, listener) {
        (capture.listeners = capture.listeners || {})[event] = (
          capture.listeners[event] || []
        ).concat(listener);
      },
      off() {},
      emit(event, ...args) { (capture.emitted = capture.emitted || []).push([event, ...args]); },
    },
    output: { print() {} },
    command: {
      async send(command, echo) { (capture.sent = capture.sent || []).push([command, echo]); },
    },
    triggers: {
      register(pattern, cb, tag) {
        capture.trigger = { pattern, cb, tag };
        return { id: 'trig-1' };
      },
      remove() {},
      removeByTag(tag) { (capture.removedTags = capture.removedTags || []).push(tag); },
    },
    commandHooks: {
      register(cb) { capture.hook = cb; return 'hook-1'; },
      unregister(id) { capture.removed.push(['hook', id]); return true; },
    },
    people: {
      subscribe(listener) { capture.peopleListener = listener; return () => { capture.peopleOff = true; }; },
      getAll: () => [],
    },
  };
}

test('smoke: init rejestruje kontrakt, destroy zdejmuje rejestracje', async () => {
  execSync('node scripts/build.js', { cwd: REPO, stdio: 'pipe' });
  const dist = path.join(REPO, 'dist/arkmail.js');
  assert.ok(fs.existsSync(dist), 'brak dist/arkmail.js po buildzie');

  const code = fs.readFileSync(dist, 'utf8');
  assert.ok(!code.includes('plugin-api'), 'dist nie moze zawierac importu plugin-api');

  // dist jest ESM; repo jest CJS -> import z katalogu tymczasowego jako .mjs
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-smoke-'));
  const mjs = path.join(tmp, 'arkmail.mjs');
  const mod = await importCurrentSource(mjs);
  assert.equal(typeof mod.init, 'function', 'dist eksportuje init()');
  assert.equal(typeof mod.destroy, 'function', 'dist eksportuje destroy()');

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: makeElement,
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const capture = { removed: [] };
    const api = makeMockApi(capture);
    const initializing = mod.init(api);
    const info = await initializing;
    // Fala 25: brama gry - sygnal obecnosci DOPERO po zaladowaniu
    // pluginu; wczesniej nasluchy jeszcze nie istnieja i sygnal
    // przepadlby bez echa (jak na ekranie logowania przed init).
    for (const cb of capture.listeners?.['gmcp.char.info'] ?? []) cb({ name: 'Foo' });

    assert.equal(info.name, 'ArkMail');
    const distIndex = JSON.parse(fs.readFileSync(path.join(REPO, 'dist/index.json'), 'utf8'));
    const entry = distIndex.plugins.find((plugin) => plugin.name === 'arkmail');
    assert.ok(entry, 'dist/index.json zawiera produkcyjny ArkMail');
    const zipVersion = entry.zip.match(/^arkmail_(\d+(?:_\d+)*)\.zip$/)?.[1].replaceAll('_', '.');
    assert.ok(zipVersion, 'produkcyjny ZIP ma jednoznaczna wersje');
    const distVersion = code.match(/const PLUGIN_VERSION = "([^"]+)"/)?.[1];
    assert.equal(distVersion, zipVersion, 'produkcyjny dist ma wersje zgodna z ZIP-em');
    const sourceVersion = JSON.parse(
      fs.readFileSync(path.join(REPO, 'src/arkmail/plugin.json'), 'utf8'),
    ).version;
    assert.equal(info.version, sourceVersion, 'PluginInfo.version == wersja biezacego zrodla');
    assert.ok(info.author && info.description, 'PluginInfo ma autora i opis');

    assert.ok(capture.alias, 'zarejestrowany alias');
    assert.ok(capture.alias.pattern.test('/arkmail'), 'alias łapie /arkmail');
    assert.ok(capture.alias.pattern.test('/ArkMail'), 'alias jest case-insensitive');
    assert.ok(!capture.alias.pattern.test('/poczta'), 'alias NIE łapie /poczta');

    assert.ok(capture.popup, 'zarejestrowany popup');
    assert.equal(capture.popup.id, 'arkmail');
    assert.equal(typeof capture.popup.createContent, 'function');

    assert.ok(capture.menu, 'wpis w menu wtyczek');
    assert.ok(capture.footer, 'klawisz w stopce');
    assert.equal(capture.footer.button.command, '/arkmail', 'klawisz stopki odpala /arkmail');

    // klik aliasu otwiera popup, fabryka tresci dziala bez DOM klienta
    assert.equal(capture.alias.cb(), true);
    await waitForSmoke(
      () => capture.popupHandle.isOpen && capture.popupHandle.content,
      'otwarcie popupu po inicjalizacji',
    );
    assert.ok(capture.popupHandle.content.children.length > 0, 'pelna tresc po inicjalizacji');

    await mod.destroy();
    const kinds = capture.removed.map((r) => r[0]).sort();
    assert.ok(kinds.includes('alias'), 'destroy zdejmuje alias');
    assert.ok(kinds.includes('menu'), 'destroy zdejmuje wpis menu');
    assert.ok(kinds.includes('footer'), 'destroy zdejmuje klawisz stopki');
    assert.ok(capture.closed >= 1, 'destroy zamyka popup');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('smoke: otwarcie przed aktywacja podmienia pusta tresc i scala alias z menu', async () => {
  execSync('node scripts/build.js', { cwd: REPO, stdio: 'pipe' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-smoke-open-'));
  const mjs = path.join(tmp, 'arkmail.mjs');
  const mod = await importCurrentSource(mjs);

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: makeElement,
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const capture = { removed: [], characterName: null };
    let releaseOpen;
    capture.openGate = new Promise((resolve) => { releaseOpen = resolve; });
    const api = makeMockApi(capture);
    await mod.init(api);
    assert.ok(capture.alias && capture.menu && capture.popupHandle, 'kontrolki dostepne bez postaci');

    assert.equal(capture.alias.cb(), true);
    capture.menu.onSelect();
    await waitForSmoke(() => (capture.popupContents || []).length >= 1, 'pierwsza fabryka tresci');
    assert.equal(capture.popupContents[0].children.length, 0, 'przed aktywacja tresc jest pusta');

    capture.characterName = 'Foo';
    capture.characterListener('Foo');
    await waitForSmoke(
      () => (capture.listeners?.['gmcp.char.info'] || []).length > 0,
      'aktywacja postaci podczas otwarcia',
    );
    releaseOpen();
    capture.openGate = null;
    await waitForSmoke(
      () => capture.popupHandle.isOpen && capture.popupHandle.content?.children.length > 0,
      'pelna tresc po aktywacji i otwarciu',
    );
    assert.equal(capture.popupOpenCalls, 1, 'alias i menu maja jedno fizyczne otwarcie');
    assert.equal(capture.popupSetBodies, 1, 'dokladnie jedna naprawcza podmiana tresci');

    assert.equal(capture.alias.cb(), true, 'zamkniecie gotowego okna');
    assert.equal(capture.popupHandle.isOpen, false);
    assert.equal(capture.alias.cb(), true, 'ponowne otwarcie gotowego okna');
    await waitForSmoke(
      () => capture.popupOpenCalls === 2 && capture.popupHandle.isOpen
        && capture.popupHandle.content?.children.length > 0,
      'ponowne otwarcie z aktywna postacia',
    );
    assert.equal(capture.popupSetBodies, 1, 'gotowa tresc nie jest montowana drugi raz');
    await mod.destroy();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('smoke: przywrocony popup dostaje pelna tresc bez dodatkowego open', async () => {
  execSync('node scripts/build.js', { cwd: REPO, stdio: 'pipe' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-smoke-restored-'));
  const mjs = path.join(tmp, 'arkmail.mjs');
  const mod = await importCurrentSource(mjs);

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: makeElement,
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const capture = { removed: [], restored: true };
    await mod.init(makeMockApi(capture));
    assert.equal(capture.popupHandle.wasRestored, true);
    assert.equal(capture.popupHandle.isOpen, true);
    assert.ok(capture.popupHandle.content?.children.length > 0, 'pelna tresc po aktywacji');
    assert.equal(capture.popupOpenCalls || 0, 0, 'przywrocenie nie wywoluje open ponownie');
    assert.ok((capture.popupSetBodies || 0) >= 1, 'aktywacja podmienia poczatkowo pusta tresc');
    await mod.destroy();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

// Integracja Fali 4c przez zbudowany dist: powiadomienie "[ POCZTA ]"
// odpala odswiezenie skrzynek przez prawdziwe sesje na fixture,
// badge trafia na klawisz stopki, destroy zdejmuje trigger.
test('smoke: powiadomienie odswieza skrzynki i badge stopki', async () => {
  execSync('node scripts/build.js', { cwd: REPO, stdio: 'pipe' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmail-smoke2-'));
  const mjs = path.join(tmp, 'arkmail.mjs');
  const mod = await importCurrentSource(mjs);

  const fixture = (name) =>
    JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures', name + '.json'), 'utf8')).lines;

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: makeElement,
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const capture = { removed: [] };
    const api = makeMockApi(capture);
    const initializing = mod.init(api);
    await initializing;
    // Fala 25: brama gry - sygnal obecnosci dopiero po zaladowaniu
    // pluginu (w.cz. zarejestrowaniu nasluchow), inaczej przepada.
    for (const cb of capture.listeners?.['gmcp.char.info'] ?? []) cb({ name: 'Foo' });

    assert.ok(capture.trigger, 'init rejestruje zbiorczy trigger linii');
    assert.equal(capture.trigger.tag, 'arkmail');
    assert.ok(!capture.peopleListener, 'kontakty tylko z listow - BEZ subskrypcji bazy people');

    const tick = () => new Promise((r) => setImmediate(r));
    const fire = (text, cls = '') => capture.trigger.cb({ text }, null, cls);
    const waitFor = async (pred, what) => {
      for (let i = 0; i < 200; i++) {
        if (pred()) return;
        await tick();
      }
      assert.fail(`timeout: ${what}`);
    };
    // Fixture zawiera takze pozniejsze, reczne czytanie listu przez gracza.
    // Ten test obejmuje wylacznie odpowiedz na automatyczne "listy ...";
    // zwykly prompt konczy listing przed komendami "list 1" i "q".
    const listingResponse = (name, header) => {
      const lines = fixture(name);
      const start = lines.findIndex((l) => l.text === header);
      const end = lines.findIndex((l, index) => index > start && l.cls === 'command');
      assert.ok(start >= 0 && end > start, `fixture zawiera kompletny listing: ${name}`);
      return [...lines.slice(start, end), { cls: 'prompt', text: '> ' }];
    };

    fire(' [ POCZTA ] Masz nowa poczte od Foo.');
    await waitFor(
      () => (capture.sent || []).some(([c]) => c === 'listy odebrane'),
      'komenda listy odebrane po powiadomieniu',
    );
    // echo wysylki jest wyciszone (echo=false)
    assert.ok((capture.sent || []).every(([, echo]) => echo === false), 'echo=false');

    for (const l of listingResponse('listing-odebrane-male', 'Listy odebrane:')) {
      fire(l.text, l.cls);
      await tick();
    }
    await waitFor(
      () => (capture.sent || []).some(([c]) => c === 'listy nieprzeczytane'),
      'komenda listy nieprzeczytane po odebranych',
    );
    for (const l of listingResponse('listing-nieprzeczytane', 'Listy nieprzeczytane:')) {
      fire(l.text, l.cls);
      await tick();
    }
    await waitFor(
      () => (capture.footerUpdates || []).some((u) => u.label === 'ArkMail (1)'),
      'badge stopki ArkMail (1)',
    );

    await mod.destroy();
    assert.ok((capture.removedTags || []).includes('arkmail'), 'destroy zdejmuje trigger po tagu');
    assert.ok(!capture.peopleOff, 'nigdy nie subskrybuje people - nie ma co odpinac');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
