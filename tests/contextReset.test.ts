/**
 * Krok 4 planu: reset filtrow i ochrona kontekstu (sekcja 1).
 *
 * Kontrakt:
 *  - reset filtrow wykonuja jawne operacje przejscia (klik zakladki,
 *    zmiana skrzynki, zmiana podwidoku), nigdy sam render;
 *  - wyjscie z List czysci searchDraft, konczy state.search, usuwa
 *    wpisy stashedViews i przywraca pelne widoki;
 *  - wyjscie z Usuwania czysci deletionDraft, filtry, wynik,
 *    zaznaczenie, komunikat, uzbrojenie i uniewaznia rewizje;
 *  - wyjscie z Archiwum czysci wszystkie pola archFilter (lacznie ze
 *    skrzynka i datami), archView.sub oraz contactView.filter,
 *    contactView.sort i contactView.sub;
 *  - wyjscie z Kontaktow czysci bookFilter i groupFilter;
 *  - zmiana podwidoku czysci filtry opuszczanego kontekstu, a powrot
 *    pokazuje stan poczatkowy;
 *  - programowy skok z osoby (jumpTo) czysci poprzednie filtry, ustawia
 *    archFilter.osoba i archFilter.skrzynka, a pozniejsze setTab bez
 *    zmiany zakladki nie usuwa celowo ustawionego filtra;
 *  - composeDraft nie jest filtrem: zmiana zakladki, skrzynki,
 *    podwidoku, zwykly rerender i otwarcie listu go nie kasuja.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';

import { mountMailUi, type MailUiHandlers } from '../src/arkmail/ui/render';
import { MailUiStore } from '../src/arkmail/ui/store';
import type { Contact } from '../src/arkmail/core/contacts';
import type { MailboxEntry, MailboxResult } from '../src/arkmail/core/session/mailbox';

const window = new Window();
const document = window.document;

const HANDLERS: MailUiHandlers = {
  onOpenLetter: () => {},
  onSendCompose: () => {},
  onCloseLetter: () => {},
  onRefreshBox: () => {},
  onLoadOlder: () => {},
  onLoadAll: () => {},
  onSearch: () => {},
  onClearSearch: () => {},
  onDeleteLetter: () => {},
  onForwardLetter: () => {},
  onDeletionSearch: () => {},
};

function mount(store: MailUiStore, handlers: Partial<MailUiHandlers> = {}) {
  const container = document.createElement('div');
  const calls: { name: string; args: unknown[] }[] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) =>
      calls.push({ name, args });
  const off = mountMailUi(container as unknown as HTMLElement, store, {
    ...HANDLERS,
    onRefreshBox: rec('refresh'),
    onSearch: rec('search'),
    onClearSearch: rec('clear-search'),
    onDeletionSearch: rec('deletion-search'),
    ...handlers,
  });
  return { container, calls, off };
}

const click = (el: unknown) =>
  (el as { dispatchEvent(e: unknown): void }).dispatchEvent(new window.Event('click'));

const setInput = (container: unknown, selector: string, value: string) => {
  const el = (container as { querySelector(s: string): unknown }).querySelector(
    selector,
  ) as { value: string; dispatchEvent(e: unknown): void } | null;
  assert.ok(el, `pole ${selector} istnieje`);
  el.value = value;
  el.dispatchEvent(new window.Event('input'));
};

const inputVal = (container: unknown, selector: string): string =>
  ((container as { querySelector(s: string): unknown }).querySelector(selector) as {
    value: string;
  } | null)?.value ?? '(brak pola)';

const clickTab = (container: unknown, tab: string) => {
  const el = (container as { querySelector(s: string): unknown }).querySelector(
    `[data-tab="${tab}"]`,
  ) as { dispatchEvent(e: unknown): void } | null;
  assert.ok(el, `zakladka ${tab} istnieje`);
  click(el);
};

const entry = (n: number): MailboxEntry => ({
  number: n,
  party: 'Corge',
  partyKind: 'nadawca',
  subject: `Temat ${n}`,
  forwarded: false,
  date: null,
  isRead: true,
  ctx: undefined,
  archiveId: undefined,
});

const lista = (n: number): MailboxResult => ({
  kind: 'lista',
  header: { box: 'odebrane', truncated: false },
  entries: [entry(n)],
});

const CONTACT: Contact = {
  name: 'Waldo',
  sources: ['people'],
  lettersReceived: 3,
  lettersSent: 1,
};

// --- macierz resetow: Listy ------------------------------------------------

test('listy: wyjscie z aktywnym wyszukiwaniem czysci draft, konczy tryb i przywraca pelny widok', () => {
  const s = new MailUiStore({ tab: 'listy' });
  s.applyMailbox('odebrane', {
    kind: 'lista',
    header: { box: 'odebrane', truncated: false },
    entries: [entry(1), entry(2)],
  });
  const { container, calls, off } = mount(s);
  // Gracz wpisal zapytanie, zatwierdzil wyszukiwanie: wynik zastapil widok.
  setInput(container, '[data-search="osoba"]', 'Foo');
  s.applySearchResults('odebrane', lista(9));
  s.setSearch({ box: 'odebrane', label: 'osoba: Foo' });
  assert.equal(s.state.boxes['odebrane']?.entries.length, 1, 'wynik zastapil widok');

  clickTab(container, 'kontakty');
  assert.equal(s.state.search, null, 'tryb wyszukiwania zakonczony');
  assert.equal(
    s.state.boxes['odebrane']?.entries.length,
    2,
    'schowany pelny widok przywrocony',
  );

  clickTab(container, 'listy');
  assert.equal(
    s.state.boxes['odebrane']?.entries.length,
    2,
    'po powrocie pelny widok bez wynikow',
  );
  assert.equal(inputVal(container, '[data-search="osoba"]'), '', 'draft nie wrocil');
  assert.equal(
    calls.filter((c) => c.name === 'refresh').length,
    0,
    'wyjscie z zakladki bez odswiezen',
  );
  off();
});

// --- macierz resetow: Usuwanie ----------------------------------------------

test('usuwanie: wyjscie czysci draft, filtry, wynik, zaznaczenie, komunikat i uzbrojenie', () => {
  const s = new MailUiStore({ tab: 'usuwanie' });
  s.setDeletionFilters({ osoba: 'Foo', temat: '', tresc: '', odDaty: '', doDaty: '' });
  s.applyDeletionResult('odebrane', 'listy odebrane od foo', lista(4));
  s.toggleDeletionEntry(4);
  s.armDeletionConfirm();
  const revisionBefore = s.state.deletion.revision;
  const { container, off } = mount(s);
  setInput(container, '[data-deletion-filter="osoba"]', 'Foo');

  clickTab(container, 'listy');
  const d = s.state.deletion;
  assert.deepEqual(
    { ...d.filters },
    { osoba: '', temat: '', tresc: '', odDaty: '', doDaty: '' },
    'filtry store wyczyszczone',
  );
  assert.equal(d.result, null, 'wynik wyczyszczony');
  assert.deepEqual(d.selected, [], 'zaznaczenie wyczyszczone');
  assert.equal(d.message, null, 'komunikat wyczyszczony');
  assert.equal(d.armedAt, 0, 'uzbrojenie zdjete');
  assert.ok(d.revision > revisionBefore, 'rewizja uniewazniona');

  clickTab(container, 'usuwanie');
  assert.equal(inputVal(container, '[data-deletion-filter="osoba"]'), '', 'draft pusty');
  assert.equal(s.state.deletion.result, null, 'powrot bez odtwarzania wyniku');
  off();
});

test('usuwanie: zmiana skrzynki startuje z pustym zapytaniem i nie ponawia filtra', () => {
  const s = new MailUiStore({ tab: 'usuwanie' });
  const { container, calls, off } = mount(s);
  setInput(container, '[data-deletion-filter="osoba"]', 'Foo');
  const search = container.querySelector('.arkmail-deletion-search') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(search);
  assert.equal(calls.filter((c) => c.name === 'deletion-search').length, 1, 'pierwsze szukanie');
  assert.deepEqual(
    (calls.find((c) => c.name === 'deletion-search')!.args[1] as Record<string, string>).osoba,
    'Foo',
    'zapytanie z filtrem',
  );

  const box = container.querySelector('.arkmail-deletion-box') as unknown as {
    value: string;
    dispatchEvent(e: unknown): void;
  };
  box.value = 'wyslane';
  box.dispatchEvent(new window.Event('change'));

  const calls2 = calls.filter((c) => c.name === 'deletion-search');
  assert.equal(calls2.length, 2, 'dokladnie jedno nowe szukanie');
  assert.equal(calls2[1]!.args[0], 'wyslane', 'szukanie w nowej skrzynce');
  assert.deepEqual(calls2[1]!.args[1], {}, 'puste zapytanie bez starego filtra');
  assert.equal(
    inputVal(container, '[data-deletion-filter="osoba"]'),
    '',
    'draft wyczyszczony',
  );
  assert.equal(s.state.deletion.box, 'wyslane', 'skrzynka store zmieniona');
  assert.deepEqual(
    { ...s.state.deletion.filters },
    { osoba: '', temat: '', tresc: '', odDaty: '', doDaty: '' },
    'filtry store puste',
  );
  off();
});

// --- macierz resetow: Archiwum ----------------------------------------------

test('archiwum: wyjscie czysci wszystkie filtry, sub archiwum i stan panelu osob', () => {
  const s = new MailUiStore({ tab: 'archiwum' });
  const { container, off } = mount(s);
  setInput(container, '[data-filter="osoba"]', 'Foo');
  setInput(container, '[data-filter="temat"]', 'Perly');
  const skr = container.querySelector('[data-filter="skrzynka"]') as unknown as {
    value: string;
    dispatchEvent(e: unknown): void;
  };
  skr.value = 'odebrane';
  skr.dispatchEvent(new window.Event('change'));
  const osoby = container.querySelector('[data-archive-tab="osoby"]') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(osoby);
  const sort = container.querySelector('[data-arch-people-sort]') as unknown as {
    value: string;
    dispatchEvent(e: unknown): void;
  } | null;
  if (sort) {
    sort.value = 'ostatnio';
    sort.dispatchEvent(new window.Event('change'));
  }
  const peopleFilter = container.querySelector('[data-arch-people-filter]') as unknown as {
    value: string;
    dispatchEvent(e: unknown): void;
  } | null;
  if (peopleFilter) setInput(container, '[data-filter="kontakty"]', 'Foo');

  clickTab(container, 'listy');
  clickTab(container, 'archiwum');

  for (const f of ['osoba', 'temat', 'tresc', 'odDaty', 'doDaty', 'skrzynka']) {
    assert.equal(inputVal(container, `[data-filter="${f}"]`), '', `filtr ${f} pusty`);
  }
  click(container.querySelector('[data-archive-tab="osoby"]'));
  assert.equal(
    inputVal(container, '[data-filter="kontakty"]'),
    '',
    'filtr panelu osob pusty',
  );
  // Sub archiwum wrocil do widoku list po ponownym wejsciu w zakladke.
  click(container.querySelector('[data-archive-tab="listy"]'));
  assert.ok(
    (container.querySelector('[data-archive-tab="listy"]') as { className: string })
      .className.includes('is-active'),
    'sub archiwum wrocil do list (domyslny)',
  );
  off();
});

test('archiwum: zmiana podwidoku czysci filtry opuszczanego kontekstu', () => {
  const s = new MailUiStore({ tab: 'archiwum' });
  const { container, off } = mount(s);
  setInput(container, '[data-filter="osoba"]', 'Foo');
  click(container.querySelector('[data-archive-tab="osoby"]'));
  assert.equal(
    inputVal(container, '[data-filter="osoba"]'),
    '(brak pola)',
    'filtry listy schowane po zmianie sub',
  );
  click(container.querySelector('[data-archive-tab="listy"]'));
  assert.equal(inputVal(container, '[data-filter="osoba"]'), '', 'powrot pokazuje stan poczatkowy');
  off();
});

test('archiwum: skok z osoby ustawia filtr osoby i skrzynki i przetrwa powrotny setTab', () => {
  const s = new MailUiStore({ tab: 'archiwum', contacts: [CONTACT] });
  const { container, off } = mount(s);
  click(container.querySelector('[data-archive-tab="osoby"]'));
  const name = container.querySelector(
    '[data-arch-people] .arkmail-contact-name',
  ) as unknown as { dispatchEvent(e: unknown): void } | null;
  assert.ok(name, 'osoba widoczna w panelu');
  click(name);

  assert.equal(inputVal(container, '[data-filter="osoba"]'), 'Waldo', 'filtr osoby ustawiony');
  assert.equal(
    inputVal(container, '[data-filter="skrzynka"]'),
    'odebrane',
    'filtr skrzynki ustawiony',
  );
  assert.equal(
    (container.querySelector('[data-filter="skrzynka"]') as unknown as { value: string }).value,
    'odebrane',
  );
  // Programowy setTab bez zmiany zakladki nie moze usunac celowego filtra.
  s.setTab('archiwum');
  assert.equal(inputVal(container, '[data-filter="osoba"]'), 'Waldo', 'filtr po setTab');
  off();
});

// --- macierz resetow: Kontakty ----------------------------------------------

test('kontakty: wyjscie czysci filtr ksiazki i filtr grup', () => {
  const s = new MailUiStore({ tab: 'kontakty' });
  const { container, off } = mount(s);
  click(container.querySelector('[data-contact-tab="grupy"]'));
  setInput(container, '[data-group-filter]', 'Zgrupowanie');
  click(container.querySelector('[data-contact-tab="ksiazka"]'));
  setInput(container, '[data-book-filter]', 'Waldo');

  clickTab(container, 'listy');
  clickTab(container, 'kontakty');
  assert.equal(inputVal(container, '[data-book-filter]'), '', 'filtr ksiazki pusty');
  click(container.querySelector('[data-contact-tab="grupy"]'));
  assert.equal(inputVal(container, '[data-group-filter]'), '', 'filtr grup pusty');
  off();
});

test('kontakty: zmiana podwidoku czysci filtry opuszczanego podwidoku', () => {
  const s = new MailUiStore({ tab: 'kontakty' });
  const { container, off } = mount(s);
  setInput(container, '[data-book-filter]', 'Waldo');
  click(container.querySelector('[data-contact-tab="grupy"]'));
  assert.equal(
    inputVal(container, '[data-book-filter]'),
    '(brak pola)',
    'filtr ksiazki schowany po zmianie sub',
  );
  setInput(container, '[data-group-filter]', 'Zgrupowanie');
  click(container.querySelector('[data-contact-tab="ksiazka"]'));
  assert.equal(
    inputVal(container, '[data-group-filter]'),
    '(brak pola)',
    'filtr grup schowany po powrocie',
  );
  click(container.querySelector('[data-contact-tab="grupy"]'));
  assert.equal(
    inputVal(container, '[data-group-filter]'),
    '',
    'stan poczatkowy po powrocie do grup',
  );
  off();
});

// --- composeDraft nie jest filtrem ------------------------------------------

test('compose: szkic przetrwa zmiane zakladki, skrzynki i zwykly rerender', () => {
  const s = new MailUiStore({ tab: 'napisz' });
  const { container, off } = mount(s);
  setInput(container, '[data-field="adresat"]', 'Corge');
  setInput(container, '[data-field="tresc"]', 'czesc');

  s.setTab('listy');
  click((container as { querySelector(s: string): unknown }).querySelector('[data-box="wyslane"]'));
  s.setTab('napisz');
  assert.equal(inputVal(container, '[data-field="adresat"]'), 'Corge', 'adresat po zmianach');
  assert.equal(inputVal(container, '[data-field="tresc"]'), 'czesc', 'tresc po zmianach');

  s.refresh();
  assert.equal(inputVal(container, '[data-field="adresat"]'), 'Corge', 'adresat po rerenderze');
  off();
});

test('listy: otwarcie listu nie resetuje draftow wyszukiwania', () => {
  const s = new MailUiStore({ tab: 'listy', wide: true });
  s.applyMailbox('odebrane', {
    kind: 'lista',
    header: { box: 'odebrane', truncated: false },
    entries: [entry(1)],
  });
  const { container, off } = mount(s);
  setInput(container, '[data-search="osoba"]', 'Foo');
  s.openLetter('odebrane', {
    number: 1,
    from: 'Corge',
    subject: 'Temat 1',
    to: 'Gracz',
    cc: null,
    bcc: null,
    date: null,
    body: ['czesc'],
  });
  assert.equal(inputVal(container, '[data-search="osoba"]'), 'Foo', 'draft zachowany');
  off();
});
