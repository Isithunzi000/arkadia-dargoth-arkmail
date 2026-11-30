/**
 * Krok 4 planu: zmiana skrzynki z aktywnym wyszukiwaniem oraz
 * odrzucenie przez blokade (sekcja 1 planu).
 *
 * Kontrakt:
 *  - zaakceptowana zmiana skrzynki czysci pola szukajki, konczy stary
 *    tryb wyszukiwania, przywraca pelny widok poprzedniej skrzynki i
 *    wykonuje dokladnie jedno pelne odswiezenie bez starego zapytania;
 *  - kontrola blokady przed zmiana activeBox: odrzucona zmiana nie
 *    przelacza skrzynki, nie startuje odswiezenia i nie wykonuje
 *    ogolnego anulowania transakcji (wiszące wyszukiwanie konczy sie
 *    normalnie); dotychczasowy komunikat zajetosci pozostaje jedynym
 *    skutkiem dla UI.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mountMailUi, type MailUiHandlers } from '../src/arkmail/ui/render';
import { MailUiStore } from '../src/arkmail/ui/store';
import { startHarness, stopHarness, notifyText, click, type Harness } from './harness';

const SEARCH_CMD = 'listy odebrane od corge';

async function startWithCaptured() {
  const renderModule = require('../src/arkmail/ui/render') as {
    mountMailUi: typeof mountMailUi;
  };
  const originalMount = renderModule.mountMailUi;
  let captured: MailUiHandlers | null = null;
  let capturedStore: MailUiStore | null = null;
  renderModule.mountMailUi = (container, store, handlers) => {
    captured = handlers;
    capturedStore = store;
    return originalMount(container, store, handlers);
  };
  const h = await startHarness();
  assert.ok(captured && capturedStore, 'przechwycono handler i store z index.ts');
  const handlers = captured as unknown as MailUiHandlers;
  const store = capturedStore as MailUiStore;
  const restore = async () => {
    renderModule.mountMailUi = originalMount;
    await stopHarness();
  };
  return { h, handlers, store, restore };
}

const setInput = (h: Harness, selector: string, value: string): void => {
  const element = h.content.querySelector(selector) as unknown as {
    value: string;
    dispatchEvent(event: unknown): void;
  };
  element.value = value;
  element.dispatchEvent(new h.window.Event('input'));
};

function replySearch(h: Harness, rows: readonly number[]): void {
  h.f.fire('Wybrane listy odebrane:', 'mail');
  for (const number of rows) {
    h.f.fire(` ${number}. *R* Temat: wynik ${number}`, 'mail');
    h.f.fire('Nadawca: Corge                       Wt, 24 VIII 1999, 00:11:12', 'mail');
  }
  h.f.fire('> ', 'prompt');
}

const searchCommands = (h: Harness): string[] =>
  h.f.sent.filter((c) => c.startsWith('listy odebrane od'));

/** Czeka na koniec biezacej zajetosci (busy pusty). */
async function waitIdle(h: Harness): Promise<void> {
  await h.waitFor(
    () =>
      ((h.content.querySelector('.arkmail-busy') as { textContent?: string | null } | null)
        ?.textContent ?? '') === '',
    'koniec zajetosci',
  );
}

test('zmiana skrzynki z aktywnym wyszukiwaniem: konczy tryb, przywraca widok, jedno odswiezenie bez zapytania', async () => {
  const { h, store, restore } = await startWithCaptured();
  try {
    click(h, '[data-box="odebrane"]');
    await h.waitFor(() => h.f.sent.includes('listy odebrane'), 'poczatkowy listing');
    h.f.fire('Nie masz zadnych odebranych listow.', 'mail');
    h.f.fire('> ', 'prompt');
    await waitIdle(h);

    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => searchCommands(h).length === 1, 'komenda wyszukiwania');
    replySearch(h, [9]);
    await h.waitFor(
      () => h.content.querySelectorAll('.arkmail-entry').length === 1,
      'wynik wyszukiwania na ekranie',
    );
    const sentBefore = h.f.sent.length;

    click(h, '[data-box="wyslane"]');
    await h.waitFor(() => h.f.sent.includes('listy wyslane'), 'odswiezenie nowej skrzynki');

    assert.equal(store.state.search, null, 'stary tryb wyszukiwania zakonczony');
    assert.equal(
      store.state.boxes['odebrane']?.entries.length,
      0,
      'pelny widok poprzedniej skrzynki przywrocony (pusta skrzynka)',
    );
    const refresh = h.f.sent.slice(sentBefore).filter((c) => c.startsWith('listy wyslane'));
    assert.equal(refresh.length, 1, 'dokladnie jedno odswiezenie nowej skrzynki');
    assert.equal(
      h.f.sent.slice(sentBefore).filter((c) => c.startsWith('listy odebrane od')).length,
      0,
      'zero komend ze starym filtrem',
    );
    const osoba = h.content.querySelector('[data-search="osoba"]') as unknown as {
      value: string;
    } | null;
    assert.ok(!osoba || osoba.value === '', 'pole szukajki czyste po zmianie skrzynki');
  } finally {
    await restore();
  }
});

test('odrzucenie przez blokade: zero zmiany skrzynki, zero odswiezen, wiszace wyszukiwanie konczy sie normalnie', async () => {
  const { h, store, restore } = await startWithCaptured();
  try {
    click(h, '[data-box="odebrane"]');
    await h.waitFor(() => h.f.sent.includes('listy odebrane'), 'poczatkowy listing');
    h.f.fire('Nie masz zadnych odebranych listow.', 'mail');
    h.f.fire('> ', 'prompt');
    await waitIdle(h);

    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await h.waitFor(() => searchCommands(h).length === 1, 'komenda wyszukiwania');
    // Wyszukiwanie wisi: lock zajety. Klik innej skrzynki = odrzucenie.
    click(h, '[data-box="wyslane"]');
    await h.waitFor(
      () => notifyText(h.f, 'Poczekaj, az skoncze biezaca operacje.'),
      'komunikat zajetosci',
    );
    assert.equal(store.state.activeBox, 'odebrane', 'skrzynka bez zmian');
    assert.ok(!h.f.sent.includes('listy wyslane'), 'zero odswiezen przy odrzuceniu');

    // Brak ogolnego anulowania: odpowiedz konczy wyszukiwanie normalnie.
    replySearch(h, [9]);
    await h.waitFor(
      () => h.content.querySelectorAll('.arkmail-entry').length === 1,
      'wynik wyszukiwania zaksięgowany mimo odrzuconego klika',
    );
    assert.ok(store.state.search !== null, 'tryb wyszukiwania dziala dalej');
    assert.ok(!h.f.sent.includes('listy wyslane'), 'nadal zero odswiezen');
  } finally {
    await restore();
  }
});
