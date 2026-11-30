/**
 * Szukanie serwerowe (Fala 8g) - komenda "listy" z filtrami + integracja UI.
 *
 * Skladnia z helpu w grze (?listy, log 2026-10-18):
 *   listy [nieprzeczytane/otrzymane/wyslane/niewyslane] [do kogo] [od kogo]
 *         [dzis|wczoraj|przedwczoraj | dnia data | przed data | po data]
 *         [o temacie temat] [o tresci tresc]
 *   Argumenty mozna dowolnie laczyc. Zawsze max 50 najnowszych.
 * Potwierdzone w grze 2026-10-23: "o temacie" to chciwy ogon (wartosc =
 * reszta linii) - musi byc OSTATNIM argumentem; "o tresci" i daty sa
 * tokenizowane, lacza sie ze soba i z tematem (AND).
 * Uwaga: help mowi "otrzymane", ale komenda "listy odebrane ..." dziala
 * (dowod: logi paginacji 2026-10-17/18) - trzymamy sie "odebrane".
 * Wynik filtra przychodzi z naglowkiem "Wybrane listy <skrzynka>"
 * i RENUMERUJE wpisy (parser obsluguje od Fali 8b).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  searchListingCommand,
  searchDescription,
  fromISODate,
} from '../src/arkmail/core/protocol/commands';
import {
  startHarness,
  stopHarness,
  loadTruncatedBox,
  click,
  clickText,
  textOf,
  type Harness,
} from './harness';

test('szukaj: komenda listy z filtrami serwera (skladnia ?listy)', () => {
  assert.equal(
    searchListingCommand('odebrane', { osoba: 'Bar' }),
    'listy odebrane od bar',
  );
  assert.equal(
    searchListingCommand('wyslane', { osoba: 'Bar' }),
    'listy wyslane do bar',
    'kierunek po skrzynce: wyslane/niewyslane szukaja po adresacie (do)',
  );
  assert.equal(
    searchListingCommand('odebrane', {
      odDaty: { day: 13, month: 10, year: 1999 },
      doDaty: { day: 30, month: 4, year: 2026 },
    }),
    'listy odebrane po 12 X 1999 przed 1 V 2026',
    'zakres WLACZNIE: OBIE granice wykluczaja dzien graniczny (potwierdzone w grze) - po dostaje -1 dzien, przed +1 dzien',
  );
  // Fala 29: "po <data>" jest WYLACZNE jak "przed" (potwierdzone w grze
  // 2026-10-23). Wlaczna dolna granica UI = po dzien WCZESNIEJ.
  assert.equal(
    searchListingCommand('odebrane', { odDaty: { day: 7, month: 10, year: 2026 } }),
    'listy odebrane po 6 X 2026',
    'po wylaczne: srodek miesiaca',
  );
  assert.equal(
    searchListingCommand('odebrane', { odDaty: { day: 19, month: 9, year: 1999 } }),
    'listy odebrane po 18 IX 1999',
    'po wylaczne: granica miesiaca (2026 nieprzestepny)',
  );
  assert.equal(
    searchListingCommand('odebrane', { odDaty: { day: 1, month: 3, year: 2024 } }),
    'listy odebrane po 29 II 2024',
    'po wylaczne: granica miesiaca (2024 przestepny)',
  );
  assert.equal(
    searchListingCommand('odebrane', { odDaty: { day: 2, month: 9, year: 1999 } }),
    'listy odebrane po 1 IX 1999',
    'po wylaczne: granica roku',
  );
  assert.equal(
    searchListingCommand('wyslane', {
      osoba: 'Alvin',
      doDaty: { day: 7, month: 3, year: 2002 },
      temat: 'pomoc',
    }),
    'listy wyslane do alvin przed 8 III 2002 o temacie pomoc',
    'temat zawsze ostatni (wzorzec z helpu: listy wyslane do alvina przed 7 III 2002 o temacie pomoc)',
  );
  // Fala 30d (potwierdzone w grze 2026-10-23): "o temacie" jest
  // chciwym ogonem (wartosc = reszta linii) i MUSI byc ostatnie;
  // "o tresci" jest tokenizowane. Kolejnosc temat->tresc dawala pusty
  // wynik mimo pasujacego listu; tresc->temat dziala (AND obu filtrow).
  assert.equal(
    searchListingCommand('odebrane', { temat: 'perly', tresc: 'morze' }),
    'listy odebrane o tresci morze o temacie perly',
    'tresc przed tematem - temat chciwy ogon, zawsze ostatni (gra 2026-10-23)',
  );
  assert.equal(
    searchListingCommand('nieprzeczytane', {}),
    'listy nieprzeczytane',
    'puste zapytanie = zwykly listing',
  );
});

test('szukaj: tylko osoba jest mala litera, daty i pozostale filtry bez zmian', () => {
  const query = {
    osoba: 'BaR',
    odDaty: { day: 20, month: 9, year: 1999 },
    tresc: 'Zachowaj TEKST',
    temat: 'WaZny Temat',
  };
  assert.equal(
    searchListingCommand('odebrane', query),
    'listy odebrane od bar po 19 IX 1999 o tresci Zachowaj TEKST o temacie WaZny Temat',
  );
  assert.equal(
    searchDescription('odebrane', query),
    'odebrane, nadawca: BaR, od dnia: 1999-09-20, temat: "WaZny Temat", tresc: "Zachowaj TEKST"',
    'opis dla gracza zachowuje wpisana forme',
  );
});

test('szukaj: fromISODate parsuje pole type=date; smieci odrzuca', () => {
  assert.deepEqual(fromISODate('1999-10-13'), { day: 13, month: 10, year: 1999 });
  assert.deepEqual(fromISODate('2026-12-31'), { day: 31, month: 12, year: 2026 });
  assert.deepEqual(fromISODate('2024-02-29'), { day: 29, month: 2, year: 2024 }, 'przestepny');
  assert.equal(fromISODate(''), null);
  assert.equal(fromISODate('01.04.2026'), null);
  assert.equal(fromISODate('2026-13-01'), null);
  assert.equal(fromISODate('2026-02-30'), null, 'walidacja kalendarza (serwer odrzuca 30 II)');
});

test('szukaj: opis zapytania do bannera wynikow', () => {
  assert.equal(
    searchDescription('odebrane', { osoba: 'Bar', temat: 'perly' }),
    'odebrane, nadawca: Bar, temat: "perly"',
  );
  assert.equal(
    searchDescription('wyslane', {
      osoba: 'Grault',
      odDaty: { day: 13, month: 10, year: 1999 },
      doDaty: { day: 30, month: 4, year: 2026 },
    }),
    'wyslane, adresat: Grault, od dnia: 1999-10-13, do dnia: 2026-04-30',
  );
  assert.equal(
    searchDescription('odebrane', { tresc: 'morze' }),
    'odebrane, tresc: "morze"',
  );
});

const setInput = (h: Harness, selector: string, value: string): void => {
  const el = h.content.querySelector(selector) as unknown as {
    value: string;
    dispatchEvent(e: unknown): void;
  };
  el.value = value;
  el.dispatchEvent(new h.window.Event('input'));
};

test('szukaj integracja: komenda z UI, wyniki w widoku, Wyczysc bez refetchu', async () => {
  const h = await startHarness();
  const { f, waitFor, content } = h;
  try {
    await loadTruncatedBox(h); // 3 wpisy odebranych w widoku

    setInput(h, '[data-search="osoba"]', 'Corge');
    click(h, '.arkmail-search-go');
    await waitFor(
      () => f.sent.includes('listy odebrane od corge'),
      'komenda szukania po nadawcy',
    );

    // Wynik: strona "Wybrane" z renumeracja (1 wpis).
    f.fire('Wybrane listy odebrane:', 'mail');
    f.fire(' 1. *R* Temat: najnowszy', 'mail');
    f.fire('Nadawca: Corge                       Wt, 24 VIII 1999, 00:11:12', 'mail');
    f.fire('> ', 'prompt');
    await waitFor(() => content.querySelectorAll('.arkmail-entry').length === 1, 'wynik w widoku');
    assert.ok(textOf(h, '.arkmail-search-banner').includes('Corge'), 'banner wynikow');
    assert.ok(
      !content.querySelector('.arkmail-older'),
      'w trybie wynikow paginacja schowana (renumeracja)',
    );

    // Wyczysc: pelny widok wraca BEZ strzalu do serwera.
    const sentBefore = f.sent.length;
    click(h, '.arkmail-search-clear');
    await waitFor(
      () => content.querySelectorAll('.arkmail-entry').length === 3,
      'pelny widok przywrocony',
    );
    assert.equal(f.sent.length, sentBefore, 'Wyczysc nie wysyla komend (restore z pamieci)');
    assert.ok(!content.querySelector('.arkmail-search-banner'), 'banner zniknal');
  } finally {
    await stopHarness();
  }
});

test('szukaj integracja: pusty wynik pokazuje komunikat i banner zostaje', async () => {
  const h = await startHarness();
  const { f, waitFor, content } = h;
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="temat"]', 'nie-ma-tego');
    click(h, '.arkmail-search-go');
    await waitFor(
      () => f.sent.includes('listy odebrane o temacie nie-ma-tego'),
      'komenda szukania po temacie',
    );
    f.fire('Nie znaleziono zadnych takich odebranych listow.', 'mail');
    f.fire('> ', 'prompt');
    await waitFor(
      () => textOf(h, '.arkmail-pane').includes('Brak pasujacych listow.'),
      'komunikat o pustym wyniku',
    );
    assert.ok(textOf(h, '.arkmail-search-banner').includes('nie-ma-tego'), 'banner dalej widoczny');
    // Wyczysc przywraca listing.
    click(h, '.arkmail-search-clear');
    await waitFor(
      () => content.querySelectorAll('.arkmail-entry').length === 3,
      'powrot do pełnego widoku',
    );
  } finally {
    await stopHarness();
  }
});

test('szukaj integracja: pole Tresc buduje komende "o tresci" (Fala 28a)', async () => {
  const h = await startHarness();
  const { f, waitFor } = h;
  try {
    await loadTruncatedBox(h);
    setInput(h, '[data-search="tresc"]', 'zloto z morza');
    click(h, '.arkmail-search-go');
    await waitFor(
      () => f.sent.includes('listy odebrane o tresci zloto z morza'),
      'komenda szukania po tresci',
    );

    // Tresc laczy sie z innymi filtrami; temat (chciwy ogon) zawsze
    // ostatni - tresc przed tematem (potwierdzone w grze 2026-10-23).
    f.fire('Nie znaleziono zadnych takich odebranych listow.', 'mail');
    f.fire('> ', 'prompt');
    await waitFor(
      () => h.content.querySelector('.arkmail-search-clear') !== null,
      'banner wynikow po pierwszym szukaniu',
    );
    click(h, '.arkmail-search-clear');
    setInput(h, '[data-search="osoba"]', 'Corge');
    setInput(h, '[data-search="temat"]', 'perly');
    setInput(h, '[data-search="tresc"]', 'morze');
    click(h, '.arkmail-search-go');
    await waitFor(
      () => f.sent.includes('listy odebrane od corge o tresci morze o temacie perly'),
      'komenda laczona: osoba -> tresc -> temat (temat ostatni)',
    );
  } finally {
    await stopHarness();
  }
});


test('szukaj integracja: nowa osoba trafia do kontaktow, Dodaj wszystkie ja widzi, powtorka nie duplikuje', async () => {
  const h = await startHarness();
  const { f, waitFor, content } = h;
  const reply = (): void => {
    f.fire('Wybrane listy odebrane:', 'mail');
    f.fire(' 1. *R* Temat: nowy kontakt', 'mail');
    f.fire('Nadawca: Grault                      Wt, 24 VIII 1999, 00:11:12', 'mail');
    f.fire('> ', 'prompt');
  };
  const search = async (): Promise<void> => {
    click(h, '[data-tab="listy"]');
    setInput(h, '[data-search="temat"]', 'nowy kontakt');
    click(h, '.arkmail-search-go');
    await waitFor(
      () => f.sent.filter((c) => c === 'listy odebrane o temacie nowy kontakt').length >= 1,
      'komenda wyszukania nowej osoby',
    );
    reply();
    await waitFor(() => content.querySelectorAll('.arkmail-entry').length === 1, 'wynik wyszukania');
    await waitFor(() => textOf(h, '.arkmail-busy') === '', 'koniec wyszukania');
  };
  const addAll = (): void => {
    click(h, '[data-tab="kontakty"]');
    clickText(h, '.arkmail-subpill', 'Import i eksport');
    const button = content.querySelector('[data-book-add-all-contacts]') as {
      hasAttribute(name: string): boolean;
    };
    assert.equal(button.hasAttribute('disabled'), false, 'wyszukana osoba odblokowuje Dodaj wszystkie');
    click(h, '[data-book-add-all-contacts]');
    clickText(h, '.arkmail-subpill', 'Ksiazka adresowa');
  };
  try {
    await search();
    addAll();
    const names = () => Array.from(content.querySelectorAll('[data-book-name]')).map(
      (element) => (element as { textContent?: string }).textContent,
    );
    assert.deepEqual(names(), ['Grault'], 'ostatnie wyszukiwanie zasila Dodaj wszystkie');

    click(h, '[data-tab="listy"]');
    // Wyjscie z List czysci pole szukania (kontrakt resetu kontekstu),
    // wiec powtorka wymaga ponownego wpisania zapytania.
    setInput(h, '[data-search="temat"]', 'nowy kontakt');
    click(h, '.arkmail-search-go');
    await waitFor(
      () => f.sent.filter((c) => c === 'listy odebrane o temacie nowy kontakt').length === 2,
      'powtorzone wyszukanie',
    );
    reply();
    await waitFor(() => textOf(h, '.arkmail-busy') === '', 'koniec powtornego wyszukania');
    addAll();
    assert.deepEqual(names(), ['Grault'], 'osoba nie jest duplikowana');

    click(h, '[data-tab="archiwum"]');
    assert.equal(content.querySelectorAll('.arkmail-arch-entry').length, 1, 'rekord archiwum nie jest duplikowany');
  } finally {
    await stopHarness();
  }
});
