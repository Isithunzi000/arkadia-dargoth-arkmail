/**
 * Struktura zakladki Kontakty (zgloszenie live 2026-11-05):
 * 4 sub-pigulki - Ksiazka adresowa / Aliasy pocztowe / Grupy /
 * Import i eksport. Eksport/import przeniesione z sekcji Grupy do
 * Import i eksport. Aliasy pocztowe jako osobna sekcja z klawiszem
 * czyszczenia lustra (guard dwukliku, poziom danger). Sekcja
 * Import i eksport: czyszczenie calej ksiazki (imiona + grupy + aliasy,
 * guard) i dopisanie wszystkich osob zebranych z listow (klawisz
 * aktywny tylko gdy baza istnieje).
 * Imiona syntetyczne (Fred/Grault/Corge/Waldo - dozwolone przez guardy).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';

import { mountMailUi } from '../src/arkmail/ui/render';
import { MailUiStore } from '../src/arkmail/ui/store';
import type { Contact } from '../src/arkmail/core/contacts';

const window = new Window();
const document = window.document;

interface Calls {
  clearAliases: number;
  clearBook: number;
  addAll: number;
  deleteAlias: string[];
}

function contact(name: string): Contact {
  return { name, sources: ['korespondencja'], lettersReceived: 1, lettersSent: 0 };
}

function mount(store: MailUiStore) {
  const container = document.createElement('div');
  const calls: Calls = { clearAliases: 0, clearBook: 0, addAll: 0, deleteAlias: [] };
  mountMailUi(container as unknown as HTMLElement, store, {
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
    onClearAliases: () => {
      calls.clearAliases += 1;
    },
    onDeleteAlias: (name: string) => {
      calls.deleteAlias.push(name);
    },
    onClearAddressBook: () => {
      calls.clearBook += 1;
    },
    onAddAllContacts: () => {
      calls.addAll += 1;
    },
  });
  return { container: container as unknown as Root, calls };
}

interface Root {
  querySelector(s: string): unknown;
  querySelectorAll(s: string): Iterable<unknown>;
}

const q = (root: Root, selector: string): unknown => root.querySelector(selector);
const qa = (root: Root, selector: string): unknown[] => Array.from(root.querySelectorAll(selector));
const click = (el: unknown): void => (el as { click(): void }).click();
const classesOf = (el: unknown): string[] =>
  ((el as { className?: string }).className ?? '').split(' ');

/** Klik w sub-pigulke sekcji Kontaktow po etykiecie. */
const switchSub = (root: Root, label: string): void => {
  for (const pill of qa(root, '.arkmail-subpill')) {
    if ((pill as { textContent?: string }).textContent === label) {
      click(pill);
      return;
    }
  }
  assert.fail(`brak sub-pigulki: ${label}`);
};

const PILL_LABELS = ['Ksiazka adresowa', 'Aliasy pocztowe', 'Grupy', 'Import i eksport'];

test('kontakty: 4 sub-pigulki w zatwierdzonym porzadku', () => {
  const { container } = mount(new MailUiStore({ tab: 'kontakty' }));
  assert.deepEqual(
    qa(container, '.arkmail-subpill').map((p) => (p as { textContent?: string }).textContent),
    PILL_LABELS,
    'pigulki i kolejnosc',
  );
});

test('kontakty: eksport/import nie mieszka juz w sekcji Grupy', () => {
  const s = new MailUiStore({
    tab: 'kontakty',
    groups: [{ name: 'Gildia', members: ['Fred'] }],
  });
  const { container } = mount(s);
  switchSub(container, 'Grupy');
  assert.equal(q(container, '[data-book-export]'), null, 'eksport przeniesiony');
  assert.equal(q(container, '[data-book-import]'), null, 'import przeniesiony');
  assert.equal(q(container, '[data-book-import-mode]'), null, 'tryby importu przeniesione');
});

test('kontakty: sekcja Import i eksport ma eksport, import i tryby', () => {
  const s = new MailUiStore({
    tab: 'kontakty',
    people: ['Fred'],
    groups: [{ name: 'Gildia', members: ['Fred'] }],
  });
  const { container } = mount(s);
  switchSub(container, 'Import i eksport');
  assert.ok(q(container, '[data-book-export]'), 'eksport obecny');
  assert.ok(q(container, '[data-book-import]'), 'import obecny');
  assert.equal(
    qa(container, '[data-book-import-mode] input[type=radio]').length,
    2,
    'dwa tryby importu',
  );
  assert.equal(qa(container, '[data-import]').length, 2, 'dwa importy osob z gry');
  assert.equal(q(container, '[data-import="aliasy"]'), null, 'import aliasow jest w Aliasach');
  // Wydanie 1.30.1 (zgloszenia 4/5): reczne dodawanie mieszka w Ksiazce
  // i Grupach; Import i eksport to czysty import/eksport.
  assert.equal(q(container, '[data-book-new]'), null, 'dodawanie imienia w Ksiazce, nie tu');
  assert.equal(q(container, '[data-group-add]'), null, 'tworzenie grupy w Grupach, nie tu');
});

test('kontakty: Aliasy pocztowe jako osobna sekcja z czyszczeniem', () => {
  const s = new MailUiStore({
    tab: 'kontakty',
    importedAliases: [{ name: 'zgromadzenie', targets: ['Fred'] }],
  });
  const { container, calls } = mount(s);
  // W Ksiazce aliasow juz nie ma - sekcja ma wlasna pigulke.
  assert.equal(q(container, '[data-book-aliases]'), null, 'Ksiazka bez sekcji aliasow');
  switchSub(container, 'Aliasy pocztowe');
  assert.ok(q(container, '[data-book-aliases]'), 'aliasy w swojej sekcji');
  assert.ok(q(container, '[data-import="aliasy"]'), 'import aliasow w swojej sekcji');
  assert.match(
    (q(container, '[data-book-aliases]') as { textContent?: string }).textContent ?? '',
    /zgromadzenie/,
    'lista aliasow widoczna',
  );
  const clear = q(container, '[data-aliases-clear]');
  assert.ok(clear, 'klawisz czyszczenia aliasow');
  assert.ok(classesOf(clear).includes('popup-btn--danger'), 'czyszczenie: danger');
  click(clear);
  assert.equal(calls.clearAliases, 0, 'pierwszy klik tylko uzbraja');
  click(q(container, '[data-aliases-clear][data-armed="1"]'));
  assert.equal(calls.clearAliases, 1, 'drugi klik czysci aliasy');
});

test('kontakty: Wyczysc cala ksiazke - guard i zakres', () => {
  const { container, calls } = mount(new MailUiStore({ tab: 'kontakty' }));
  switchSub(container, 'Import i eksport');
  const clearAll = q(container, '[data-book-clear-all]');
  assert.ok(clearAll, 'klawisz czyszczenia calej ksiazki');
  assert.ok(classesOf(clearAll).includes('popup-btn--danger'), 'danger');
  assert.match(
    (clearAll as { getAttribute(n: string): string | null }).getAttribute('title') ?? '',
    /imiona.*grupy.*aliasy/i,
    'tooltip enumeruje zakres: imiona, grupy, aliasy',
  );
  click(clearAll);
  assert.equal(calls.clearBook, 0, 'pierwszy klik tylko uzbraja');
  click(q(container, '[data-book-clear-all][data-armed="1"]'));
  assert.equal(calls.clearBook, 1, 'drugi klik czysci cala ksiazke');
});

test('kontakty: Dopisz wszystkie osoby z listow - tylko gdy baza istnieje', () => {
  const empty = mount(new MailUiStore({ tab: 'kontakty' }));
  switchSub(empty.container, 'Import i eksport');
  const disabledBtn = q(empty.container, '[data-book-add-all-contacts]');
  assert.ok(disabledBtn, 'klawisz istnieje');
  assert.equal(
    (disabledBtn as { getAttribute(n: string): string | null }).getAttribute('disabled'),
    '1',
    'bez bazy wylaczony',
  );

  const s = new MailUiStore({ tab: 'kontakty', contacts: [contact('Fred'), contact('Grault')] });
  const { container, calls } = mount(s);
  switchSub(container, 'Import i eksport');
  const btn = q(container, '[data-book-add-all-contacts]');
  assert.notEqual((btn as { getAttribute(n: string): string | null }).getAttribute('disabled'), '1',
    'z baza aktywny');
  click(btn);
  assert.equal(calls.addAll, 1, 'jedno klikniecie dopisuje (operacja doklejajaca)');
});

test('kontakty: kazdy alias ma Usun z klasami danger i lokalnym zakresem; guard przekazuje nazwe raz', () => {
  const s = new MailUiStore({
    tab: 'kontakty',
    importedAliases: [
      { name: 'zgromadzenie', targets: ['Fred'] },
      { name: 'gildia', targets: ['Grault', 'Fred'] },
    ],
  });
  const { container, calls } = mount(s);
  switchSub(container, 'Aliasy pocztowe');
  const del = qa(container, '[data-alias-delete]');
  assert.equal(del.length, 2, 'dwa aliasy = dwa klawisze Usun');
  for (const btn of del) {
    const cls = classesOf(btn);
    for (const required of ['popup-btn', 'popup-btn--control', 'popup-btn--danger', 'popup-btn--ghost']) {
      assert.ok(cls.includes(required), `klasa ${required} przy ${(btn as { getAttribute(n: string): string | null }).getAttribute('data-alias-name')}`);
    }
  }
  const first = del[0] as { getAttribute(n: string): string | null };
  assert.match(first.getAttribute('title') ?? '', /zgromadzenie/, 'title wskazuje alias');
  assert.match(first.getAttribute('title') ?? '', /lokalnie/i, 'title wskazuje lokalny zakres');
  assert.equal(first.getAttribute('aria-label'), first.getAttribute('title'),
    'aria-label spelnia etykiete title');
  // Kontener akcji trzyma Napisz i Usun razem, obok tekstu.
  const actions = qa(container, '.arkmail-book-alias-actions');
  assert.equal(actions.length, 2, 'kontener akcji przy kazdym aliasie');
  for (const box of actions) {
    assert.equal(qa(box as Root, 'button').length, 2, 'Napisz i Usun obok siebie');
  }
  assert.equal(qa(container, '[data-alias-write]').length, 2, 'Napisz bez zmian');
  // Guard: pierwszy klik uzbraja, drugi przekazuje dokladna nazwe raz.
  click(first);
  assert.equal(calls.deleteAlias.length, 0, 'pierwszy klik tylko uzbraja');
  assert.ok(q(container, '[data-alias-delete][data-armed="1"]'), 'stan uzbrojenia widoczny');
  click(q(container, '[data-alias-delete][data-armed="1"]'));
  assert.deepEqual(calls.deleteAlias, ['zgromadzenie'], 'dokladna nazwa dokladnie raz');
  click(first);
  click(q(container, '[data-alias-delete][data-armed="1"]'));
  assert.deepEqual(calls.deleteAlias, ['zgromadzenie', 'zgromadzenie'],
    'kolejny cykl guardu znow wymaga dwoch klikow');
  // Drugi wiersz przekazuje wlasna nazwe (domkniecie, nie tekst klawisza).
  const second = del[1] as { getAttribute(n: string): string | null; click(): void };
  second.click();
  click(q(container, '[data-alias-delete][data-armed="1"]'));
  assert.deepEqual(calls.deleteAlias, ['zgromadzenie', 'zgromadzenie', 'gildia'],
    'kazdy wiersz usuwa wlasny alias');
});

test('kontakty: Usun rozroznia nazwy rozniace sie wielkoscia liter', () => {
  const s = new MailUiStore({
    tab: 'kontakty',
    importedAliases: [
      { name: 'Zgromadzenie', targets: ['Fred'] },
      { name: 'zgromadzenie', targets: ['Grault'] },
    ],
  });
  const { container } = mount(s);
  switchSub(container, 'Aliasy pocztowe');
  const del = qa(container, '[data-alias-delete]');
  assert.equal(del.length, 2, 'dwa wpisy jako dwa wiersze');
  const t0 = (del[0] as { getAttribute(n: string): string | null }).getAttribute('title') ?? '';
  const t1 = (del[1] as { getAttribute(n: string): string | null }).getAttribute('title') ?? '';
  assert.match(t0, /Zgromadzenie/);
  assert.match(t1, /zgromadzenie/);
  assert.notEqual(t0, t1, 'etykiety rozrozniaja wielkosc liter');
});
