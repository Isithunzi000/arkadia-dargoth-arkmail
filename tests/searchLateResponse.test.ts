/**
 * Krok 4 planu: pozne odpowiedzi wyszukiwania (sekcja 1 planu).
 *
 * Kontrakt:
 *  - kazde wyszukiwanie przechwytuje rewizje kontekstu oraz generacje
 *    polaczenia; swiadoma zmiana kontekstu zwieksza rewizje, zwykly
 *    render nie;
 *  - odpowiedz ze zmienionej generacji jest porzucana calkowicie (bez
 *    archiwum, listingCtx, wpisow ctx, UI, notyfikacji);
 *  - pomyslna odpowiedz z tej samej generacji zachowuje trwale skutki
 *    odczytu (idempotentne scalenie archiwum, archiveId, stampEntries,
 *    bumpCtx) NAWET przy nieaktualnej rewizji UI; dopiero po ksiegowaniu
 *    rewizja decyduje o mutacjach widoku;
 *  - nieaktualna rewizja: zero zmian activeBox, search, boxes,
 *    stashedViews, szkicow, zaznaczenia i komunikatow;
 *  - pozny blad nie pokazuje starego toastu ani nie zdejmuje cudzej
 *    zajetosci.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mountMailUi, type MailUiHandlers } from '../src/arkmail/ui/render';
import { MailUiStore } from '../src/arkmail/ui/store';
import {
  click,
  loadTruncatedBox,
  notifyText,
  startHarness,
  stopHarness,
  type Harness,
} from './harness';

async function startWithStore() {
  const renderModule = require('../src/arkmail/ui/render') as {
    mountMailUi: typeof mountMailUi;
  };
  const originalMount = renderModule.mountMailUi;
  let capturedStore: MailUiStore | null = null;
  renderModule.mountMailUi = (container, store, handlers) => {
    capturedStore = store;
    return originalMount(container, store, handlers);
  };
  const h = await startHarness();
  assert.ok(capturedStore, 'przechwycono store z index.ts');
  const store = capturedStore as MailUiStore;
  const restore = async () => {
    renderModule.mountMailUi = originalMount;
    await stopHarness();
  };
  return { h, store, restore };
}

const setInput = (h: Harness, selector: string, value: string): void => {
  const el = h.content.querySelector(selector) as unknown as {
    value: string;
    dispatchEvent(e: unknown): void;
  };
  el.value = value;
  el.dispatchEvent(new h.window.Event('input'));
};

function replySearch(h: Harness, rows: readonly number[]): void {
  h.f.fire('Wybrane listy odebrane:', 'mail');
  for (const number of rows) {
    h.f.fire(` ${number}. *R* Temat: wynik ${number}`, 'mail');
    h.f.fire('Nadawca: Corge                       Wt, 24 VIII 1999, 00:11:12', 'mail');
  }
  h.f.fire('> ', 'prompt');
}

const busyText = (h: Harness): string =>
  ((h.content.querySelector('.arkmail-busy') as { textContent?: string | null } | null)
    ?.textContent ?? '');

test('pozna lista po zmianie rewizji: archiwum zaksiegowane, UI nowego kontekstu bez zmian', async () => {
  const { h, store, restore } = await startWithStore();
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => h.f.sent.includes('listy odebrane od corge'), 'komenda szukania');
    const archiveBefore = store.state.archive.length;

    // Swiadoma zmiana kontekstu w trakcie wiszacej operacji (klik
    // zakladki jest czysto UI i nie jest blokowany przez lock).
    click(h, '[data-tab="archiwum"]');
    assert.ok(!h.content.querySelector('.arkmail-search-banner'), 'banner bez powrotu');

    replySearch(h, [9]);
    await h.waitFor(() => busyText(h) === '', 'koniec operacji');
    // Trwale skutki odczytu zaksiegowane mimo nieaktualnej rewizji:
    assert.equal(
      store.state.archive.length,
      archiveBefore + 1,
      'rekord wyniku w archiwum',
    );
    assert.ok(store.state.archive[0]!.id, 'rekord ma stabilny identyfikator');
    // UI bajtowo bez zmian:
    assert.equal(store.state.search, null, 'tryb wyszukiwania nie wystartowal');
    assert.ok(!h.content.querySelector('.arkmail-search-banner'), 'bez bannera');
    assert.ok(!notifyText(h.f, 'Wyniki szukania'), 'bez notyfikacji wynikow');
  } finally {
    await restore();
  }
});

test('pozny pusty wynik po zmianie rewizji: bez odtwarzania starego widoku', async () => {
  const { h, store, restore } = await startWithStore();
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => h.f.sent.includes('listy odebrane od corge'), 'komenda szukania');

    click(h, '[data-tab="archiwum"]');
    h.f.fire('Nie znaleziono zadnych takich odebranych listow.', 'mail');
    h.f.fire('> ', 'prompt');
    await h.waitFor(() => busyText(h) === '', 'koniec operacji');

    assert.equal(store.state.search, null, 'tryb wyszukiwania nie wystartowal');
    assert.ok(!notifyText(h.f, 'Brak pasujacych listow'), 'bez notyfikacji pustego wyniku');
    assert.ok(!h.content.querySelector('.arkmail-search-banner'), 'bez bannera');
  } finally {
    await restore();
  }
});

test('pozna odpowiedz po zmianie generacji: nic nie zapisuje', async () => {
  const { h, store, restore } = await startWithStore();
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => h.f.sent.includes('listy odebrane od corge'), 'komenda szukania');

    // Reconnect uniewaznia generacje polaczenia.
    h.f.fireEvent('client.disconnect', undefined);
    h.f.fireEvent('client.connect', undefined);
    h.f.fireEvent('gmcp.char.info', { name: 'Tester' });
    h.f.fire('> ', 'prompt');
    const archiveBefore = store.state.archive.length;

    replySearch(h, [9]);
    await h.waitFor(() => busyText(h) === '', 'koniec operacji');
    assert.equal(store.state.archive.length, archiveBefore, 'archiwum bez zmian');
    assert.equal(store.state.search, null, 'tryb wyszukiwania nie wystartowal');
    assert.ok(!notifyText(h.f, 'Wyniki szukania'), 'bez notyfikacji');
  } finally {
    await restore();
  }
});

test('pozny blad po zmianie rewizji: bez starego toastu', async () => {
  const { h, store, restore } = await startWithStore();
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => h.f.sent.includes('listy odebrane od corge'), 'komenda szukania');

    click(h, '[data-tab="archiwum"]');
    // Jednoznaczny mismatch skrzynki = blad fetch.
    h.f.fire('Nie masz zadnych wyslanych listow.', 'mail');
    await h.waitFor(() => busyText(h) === '', 'koniec operacji');

    assert.ok(!notifyText(h.f, 'Blad szukania'), 'stary blad nie dostaje toastu');
    assert.equal(store.state.search, null, 'tryb wyszukiwania nie wystartowal');
  } finally {
    await restore();
  }
});

test('ponowiona ta sama odpowiedz jest idempotentna dla archiwum i wpisow', async () => {
  const { h, store, restore } = await startWithStore();
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => h.f.sent.includes('listy odebrane od corge'), 'komenda szukania');

    replySearch(h, [9]);
    await h.waitFor(() => h.content.querySelectorAll('.arkmail-entry').length === 1, 'wynik');
    const archiveAfterFirst = store.state.archive.length;

    // Ponowiona odpowiedz (np. echo opoznione) nie dokleja duplikatow.
    replySearch(h, [9]);
    await h.waitFor(() => busyText(h) === '', 'koniec operacji');
    assert.equal(
      store.state.archive.length,
      archiveAfterFirst,
      'archiwum bez duplikatow',
    );
    assert.equal(
      h.content.querySelectorAll('.arkmail-entry').length,
      1,
      'widok bez duplikatow',
    );
  } finally {
    await restore();
  }
});

test('aktualna rewizja: normalna odpowiedz ustawia tryb i notyfikuje (straznik)', async () => {
  const { h, store, restore } = await startWithStore();
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => h.f.sent.includes('listy odebrane od corge'), 'komenda szukania');
    replySearch(h, [9]);
    await h.waitFor(
      () => h.content.querySelectorAll('.arkmail-entry').length === 1,
      'wynik na ekranie',
    );
    assert.ok(store.state.search !== null, 'tryb wyszukiwania ustawiony');
    assert.ok(notifyText(h.f, 'Wyniki szukania'), 'notyfikacja wynikow');
    assert.ok(h.content.querySelector('.arkmail-search-banner'), 'banner widoczny');
  } finally {
    await restore();
  }
});
