/**
 * UDW (bcc) w magazynie, filtrowaniu, kontaktach i eksporcie (sekcja
 * 3.2 planu). Trzy stany bcc w magazynie: napis = odczytane UDW,
 * null = nowy pelny odczyt potwierdzil brak naglowka w tej kopii,
 * brak wlasciwosci = stary rekord, UDW nieznane. Eksport i szczegoly
 * pokazuja osobna etykiete UDW wylacznie dla rzeczywiscie odczytanego,
 * niepustego bcc; starych scalonych rekordow nie wolno automatycznie
 * rozdzielac ani przepisywac nieobecnosci na potwierdzony null.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  archiveLetterContent,
  filterLetters,
  filterVisibleArchive,
  fromOpenedLetter,
  normalizeArchive,
  upsertLetters,
  type ArchiveLetter,
} from '../src/arkmail/core/archive';
import { contactsFromArchiveWithAliases } from '../src/arkmail/core/contacts';
import {
  archiveExportEntries,
  archiveLetterTxt,
  letterFileParties,
  letterTxt,
} from '../src/arkmail/core/exportTxt';
import type { LetterContent } from '../src/arkmail/core/session/pager';

const HEADERS_DATE = 'Wt, 24 VIII 1999, 00:11:12';

function record(overrides: Partial<ArchiveLetter> = {}): ArchiveLetter {
  return {
    id: 'rec-1',
    box: 'wyslane',
    number: 1,
    party: 'Waldo',
    subject: 'temat',
    forwarded: false,
    dateRaw: HEADERS_DATE,
    sortKey: '1999-08-24 00:11:12',
    read: true,
    body: ['czesc'],
    ...overrides,
  };
}

function content(overrides: Partial<LetterContent> = {}): LetterContent {
  return {
    number: 1,
    from: 'Corge',
    subject: 'temat',
    to: 'Waldo',
    cc: null,
    bcc: null,
    date: HEADERS_DATE,
    body: ['czesc'],
    ...overrides,
  } as LetterContent;
}

/** bcc widziane docelowo; rzut pozwala wykazac czerwien na starym kodzie. */
const headersBcc = (l: ArchiveLetter): string | null | undefined =>
  (l.headers as { bcc?: string | null } | undefined)?.bcc;
const contentBcc = (l: LetterContent): string | null | undefined =>
  (l as LetterContent & { bcc?: string | null }).bcc;

// --- fromOpenedLetter i trzy stany ------------------------------------------------

test('archiwum: odczyt z UDW zapisuje bcc jako napis', () => {
  const opened = fromOpenedLetter('wyslane', content({ cc: 'Bar', bcc: 'Trzeci' } as Partial<LetterContent>));
  assert.equal(headersBcc(opened), 'Trzeci');
});

test('archiwum: pelny odczyt bez UDW zapisuje bcc=null jako potwierdzony brak', () => {
  const opened = fromOpenedLetter('wyslane', content());
  assert.equal(headersBcc(opened), null);
});

test('archiwum: stary rekord bez wlasciwosci bcc pozostaje bez niej po normalizacji i zapisie', () => {
  const legacy = record({
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar, Trzeci' } as ArchiveLetter['headers'],
  });
  const normalized = normalizeArchive([legacy]);
  assert.equal(
    headersBcc(normalized[0]),
    undefined,
    'nieobecnosc bcc nie moze stac sie nullem',
  );
  const saved = upsertLetters([], normalized);
  assert.equal(headersBcc(saved.letters[0]), undefined);
  // Ponowny zapis tego samego rekordu (np. po otwarciu bez wpisu listingu)
  // nie moze utrwalic bcc:null, gdy incoming nie niesie naglowkow.
  const again = upsertLetters(saved.letters, [record({
    id: 'rec-1',
    headers: undefined,
  })]);
  assert.equal(headersBcc(again.letters[0]), undefined, 'brak naglowkow w incoming zostawia stary stan');
});

test('archiwum: nowy pelny odczyt nadpisuje naglowki wlacznie z bcc', () => {
  const legacy = record({ headers: { from: 'Corge', to: 'Waldo', cc: 'Bar' } as ArchiveLetter['headers'] });
  const opened = fromOpenedLetter('wyslane', content({ bcc: 'Trzeci' } as Partial<LetterContent>));
  const saved = upsertLetters([legacy], [{ ...opened, id: 'rec-1' }]);
  assert.equal(headersBcc(saved.letters[0]), 'Trzeci', 'nowy pelny odczyt zapisuje odczytane UDW');
});

// --- rzut do podgladu nie zostaje zapisany ------------------------------------------

test('archiwum: rzut braku bcc na null w podgladzie nie zapisuje sie z powrotem', () => {
  const legacy = record({ headers: { from: 'Corge', to: 'Waldo', cc: 'Bar' } as ArchiveLetter['headers'] });
  const view = archiveLetterContent(legacy);
  assert.equal(contentBcc(view), null, 'podglad rzutuje nieobecnosc na null');
  // Magazyn nie byl dotkniety - w rekordzie nadal brak wlasciwosci.
  assert.equal(headersBcc(legacy), undefined, 'rzut podgladu nie zmienia magazynu');
});

test('archiwum: stare scalone rekordy nie sa automatycznie rozdzielane', () => {
  const legacy = record({
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar, Trzeci' } as ArchiveLetter['headers'],
  });
  const normalized = normalizeArchive([legacy]);
  assert.equal(normalized[0].headers?.cc, 'Bar, Trzeci', 'scalony cc zostaje bez zmian');
  assert.equal(headersBcc(normalized[0]), undefined, 'brak zgadywania skladowych UDW');
});

// --- filtrowanie i kontakty -----------------------------------------------------------

test('filtry: do i osoba obejmuja odczytane UDW bez przedstawiania go jako DW', () => {
  const withBcc = record({
    id: 'with-bcc',
    box: 'wyslane',
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar', bcc: 'Trzeci' } as ArchiveLetter['headers'],
  });
  const legacy = record({
    id: 'legacy',
    box: 'wyslane',
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar, Trzeci' } as ArchiveLetter['headers'],
  });
  const letters = [withBcc, legacy];

  // Stary scalony rekord matchuje po cc tak jak dotychczas; nowy rekord
  // matchuje wylacznie przez bcc, mimo ze 'Trzeci' nie wystepuje w DW.
  const byDo = filterLetters(letters, { do: 'Trzeci' });
  assert.deepEqual(byDo.map((l) => l.id), ['with-bcc', 'legacy'], 'filtr do widzi odczytane UDW');
  const byOsoba = filterVisibleArchive(letters, { osoba: 'Trzeci' });
  assert.deepEqual(byOsoba.map((l) => l.id).sort(), ['legacy', 'with-bcc'], 'filtr osoba widzi odczytane UDW');
  const byDoBar = filterVisibleArchive(letters, { do: 'Bar' });
  assert.equal(byDoBar.length, 2, 'zwykle DW nadal trafia do filtra do');
});

test('kontakty: odczytane UDW zasila baze korespondentow', () => {
  const withBcc = record({
    id: 'with-bcc',
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar', bcc: 'Trzeci' } as ArchiveLetter['headers'],
  });
  const contacts = contactsFromArchiveWithAliases([withBcc], [], 'Corge');
  const names = contacts.map((c) => c.name).sort();
  assert.ok(names.includes('Trzeci'), 'odbiorca UDW jest w kontaktach');
  assert.ok(names.includes('Waldo') && names.includes('Bar'), 'zwykle odbiorcy bez zmian');
});

// --- eksport ---------------------------------------------------------------------------

test('eksport: UDW ma osobna etykiete tylko dla niepustego bcc', () => {
  const withBcc = letterTxt({
    subject: 'temat',
    from: 'Corge',
    to: 'Waldo',
    cc: 'Bar',
    bcc: 'Trzeci',
    date: HEADERS_DATE,
    box: 'wyslane',
    body: ['czesc'],
  } as Parameters<typeof letterTxt>[0]);
  assert.ok(withBcc.includes('UDW: Trzeci'), 'etykieta UDW dla odczytanego bcc');
  assert.ok(withBcc.includes('DW: Bar'), 'DW bez zmian obok UDW');
  assert.ok(!/(^|\n)DW: Trzeci/m.test(withBcc), 'UDW nigdy nie jako DW');

  const noBcc = letterTxt({
    subject: 'temat',
    from: 'Corge',
    to: 'Waldo',
    cc: null,
    date: HEADERS_DATE,
    box: 'odebrane',
    body: ['czesc'],
  });
  assert.ok(!noBcc.includes('UDW:'), 'brak bcc = brak etykiety UDW');
});

test('eksport: archiveLetterTxt i letterFileParties widza UDW osobno od DW', () => {
  const rec = record({
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar', bcc: 'Trzeci' } as ArchiveLetter['headers'],
  });
  const txt = archiveLetterTxt(rec);
  assert.ok(txt.includes('DW: Bar | UDW: Trzeci'), 'meta TXT trzyma DW i UDW osobno');
  assert.equal(
    letterFileParties(archiveLetterContent(rec)),
    'Corge, Waldo, Bar, Trzeci',
    'nazwa pliku obejmuje wszystkie strony, UDW osobno',
  );
});

test('eksport: zbiorczy ZIP zachowuje UDW w tresci i nazwach plikow', () => {
  const rec = record({
    id: 'zip-1',
    headers: { from: 'Corge', to: 'Waldo', cc: 'Bar', bcc: 'Trzeci' } as ArchiveLetter['headers'],
  });
  const { entries } = archiveExportEntries([rec]);
  assert.equal(entries.length, 1);
  assert.match(entries[0].name, /^wyslane\/1999-08-24_00-11-12_corge-waldo-bar-trzeci_temat\.txt$/);
  assert.ok(entries[0].txt.includes('UDW: Trzeci'), 'tresc TXT w ZIP z UDW');
});

// --- szczegoly UI ---------------------------------------------------------------------

import { Window } from 'happy-dom';
import { MailUiStore } from '../src/arkmail/ui/store';
import { mountMailUi } from '../src/arkmail/ui/render';

test('ui: szczegoly listu pokazuja UDW osobna etykieta tylko dla niepustego bcc', () => {
  const window = new Window();
  const store = new MailUiStore();
  store.openLetter('wyslane', {
    number: 1,
    from: 'Corge',
    subject: 'temat',
    to: 'Waldo',
    cc: 'Bar',
    bcc: 'Trzeci',
    date: HEADERS_DATE,
    body: ['czesc'],
  } as unknown as LetterContent);
  const container = window.document.createElement('div');
  const noop = () => {};
  const off = mountMailUi(container as unknown as HTMLElement, store, {
    onOpenLetter: noop,
    onSendCompose: noop,
    onCloseLetter: noop,
    onRefreshBox: noop,
    onLoadOlder: noop,
    onLoadAll: noop,
    onSearch: noop,
    onClearSearch: noop,
    onDeleteLetter: noop,
    onForwardLetter: noop,
  });
  const meta = (container.querySelector('.arkmail-letter-meta') as { textContent?: string | null } | null)
    ?.textContent ?? '';
  assert.ok(meta.includes('DW: Bar'), 'meta trzyma DW');
  assert.ok(meta.includes('UDW: Trzeci'), 'meta pokazuje UDW osobno');
  assert.ok(!/(\s|^)DW: Trzeci/.test(meta), 'UDW nigdy nie jako DW w meta');
  off();
});
