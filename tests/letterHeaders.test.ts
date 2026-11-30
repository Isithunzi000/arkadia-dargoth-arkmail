/**
 * Pelne i rozdzielone odczyty naglowkow listu (sekcja 3.2 planu):
 *  - osobne pola DW -> cc i UDW -> bcc; zadna kombinacja nie zapisuje
 *    UDW w cc ani DW w bcc;
 *  - cztery perspektywy odbioru (nadawca, odbiorca Do, odbiorca DW,
 *    odbiorca UDW widzacy siebie w DW); brak rekonstrukcji UDW;
 *  - kontynuacje lamanych naglowkow (co najmniej dwa biale znaki)
 *    wylacznie przed Data, tylko dla Od/Temat/Do/DW/UDW, doklejane
 *    jedna spacja, bez normalizacji tresci;
 *  - niepasujaca linia i linia z samych bialych znakow przerywaja
 *    kontekst kontynuacji; po Data wciete linie trafiaja do body bajtowo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseLetterHeaderLine } from '../src/arkmail/core/protocol/parser';
import { MockTransport, type ProtoLine } from '../src/arkmail/core/session/transport';
import { PagerSession, type LetterContent } from '../src/arkmail/core/session/pager';

const OPTS = { timeoutMs: 900, idleMs: 120 };
const DATE = 'Data : Pt, 21 VIII 2026, 18:25:34';
const PAGER = '[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) -- ';

const mail = (text: string): ProtoLine => ({ cls: 'mail', text });

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  );

/** UDW widziane docelowo; rzut pozwala wykazac czerwien na starym kodzie. */
const bccOf = (letter: LetterContent): string | null | undefined =>
  (letter as LetterContent & { bcc?: string | null }).bcc;

/** Pelny odczyt listu 1: naglowki + pager prompt + zwykly prompt. */
async function readLines(lines: ProtoLine[]): Promise<LetterContent> {
  const t = new MockTransport();
  const s = new PagerSession(t, OPTS);
  const op = settle(s.readLetter(1));
  await t.replay([
    ...lines,
    mail(PAGER),
    { cls: 'prompt', text: '> ' },
  ]);
  const out = await op;
  assert.ok(out.ok, 'odczyt rozwiazany po zwyklym prompcie');
  if (!out.ok) assert.fail('odczyt odrzucony');
  return out.value.letter;
}

// --- parser ------------------------------------------------------------------

test('parser: DW i UDW maja osobne pola naglowka', () => {
  assert.deepEqual(parseLetterHeaderLine('DW   : Bar'), { field: 'dw', value: 'Bar' });
  assert.deepEqual(parseLetterHeaderLine('UDW  : Trzeci'), { field: 'udw', value: 'Trzeci' });
  assert.deepEqual(parseLetterHeaderLine('UDW  : Baz'), { field: 'udw', value: 'Baz' });
});

// --- rozdzielenie pol ---------------------------------------------------------

test('odczyt: jednoliniowe Do, DW i UDW trafiaja do to, cc i bcc osobno', async () => {
  const letter = await readLines([
    mail('List : 1'),
    mail('Od   : Gracz'),
    mail('Temat: notatka'),
    mail('Do   : Waldo'),
    mail('DW   : Bar'),
    mail('UDW  : Trzeci'),
    mail(DATE),
  ]);
  assert.equal(letter.to, 'Waldo');
  assert.equal(letter.cc, 'Bar');
  assert.equal(bccOf(letter), 'Trzeci');
});

test('odczyt: sam UDW nie zasila cc, a sam DW nie zasila bcc', async () => {
  const onlyUdw = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: notatka'),
    mail('Do   : Waldo'), mail('UDW  : Trzeci'), mail(DATE),
  ]);
  assert.equal(onlyUdw.cc, null, 'bez DW brak cc');
  assert.equal(bccOf(onlyUdw), 'Trzeci');

  const onlyDw = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: notatka'),
    mail('Do   : Waldo'), mail('DW   : Bar'), mail(DATE),
  ]);
  assert.equal(onlyDw.cc, 'Bar');
  assert.equal(bccOf(onlyDw), null, 'brak UDW daje bcc=null przy pelnym odczycie');
});

// --- cztery perspektywy ---------------------------------------------------------

test('perspektywa nadawcy: Do, DW i UDW pozostaja rozdzielone', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: notatka'),
    mail('Do   : Waldo'), mail('DW   : Bar'), mail('UDW  : Trzeci'), mail(DATE),
  ]);
  assert.equal(letter.from, 'Gracz');
  assert.equal(letter.to, 'Waldo');
  assert.equal(letter.cc, 'Bar');
  assert.equal(bccOf(letter), 'Trzeci');
});

test('perspektywa odbiorcy Do: brak UDW w kopii daje bcc=null', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: notatka'),
    mail('Do   : Waldo'), mail('DW   : Bar'), mail(DATE),
  ]);
  assert.equal(letter.to, 'Waldo');
  assert.equal(letter.cc, 'Bar');
  assert.equal(bccOf(letter), null, 'null = potwierdzony brak naglowka UDW w tej kopii');
});

test('perspektywa odbiorcy DW: kopie zapisuja dokladnie widok serwera', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: notatka'),
    mail('Do   : Waldo'), mail('DW   : Bar, Gracz'), mail(DATE),
  ]);
  assert.equal(letter.cc, 'Bar, Gracz', 'odbiorca DW widzi siebie w DW');
  assert.equal(bccOf(letter), null, 'zadnego UDW w kopii odbiorcy DW');
});

test('perspektywa odbiorcy UDW: widzi siebie w DW, bez bcc i bez rekonstrukcji', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: notatka'),
    mail('Do   : Waldo'), mail('DW   : Bar, Baz'), mail(DATE),
  ]);
  // Serwer pokazuje odbiorce UDW jego wlasne imie w polu DW obok
  // zwyklych odbiorcow DW. Plugin zapisuje widok 1:1 i nie probuje
  // odzyskac pierwotnej klasyfikacji ani ukrytych odbiorcow.
  assert.equal(letter.to, 'Waldo');
  assert.equal(letter.cc, 'Bar, Baz', 'widoczny DW zawiera odbiorce UDW');
  assert.equal(bccOf(letter), null, 'brak naglowka UDW w kopii odbiorcy UDW');
});

// --- kontynuacje -----------------------------------------------------------------

async function expectJoined(
  name: string,
  headerLines: string[],
  expected: { subject?: string; to?: string; cc?: string | null; bcc?: string | null },
): Promise<void> {
  const letter = await readLines([
    mail('List : 1'),
    mail('Od   : Gracz'),
    ...headerLines.map(mail),
    mail(DATE),
  ]);
  if (expected.subject !== undefined) assert.equal(letter.subject, expected.subject, name);
  if (expected.to !== undefined) assert.equal(letter.to, expected.to, name);
  if (expected.cc !== undefined) assert.equal(letter.cc, expected.cc, name);
  if (expected.bcc !== undefined) assert.equal(bccOf(letter), expected.bcc, name);
}

test('kontynuacja: lamany Temat z jedna i kilkoma kontynuacjami', async () => {
  await expectJoined('temat jedna', ['Temat: dluga', '  notatka'], { subject: 'dluga notatka' });
  await expectJoined('temat kilka', ['Temat: dluga', '  notatka', '   o listach'], {
    subject: 'dluga notatka o listach',
  });
});

test('kontynuacja: lamany DW trafia wylacznie do cc', async () => {
  await expectJoined('dw jedna', ['Do   : Waldo', 'DW   : Bar,', '  Baz'], {
    to: 'Waldo', cc: 'Bar, Baz',
  });
  await expectJoined('dw kilka', ['Do   : Waldo', 'DW   : Bar,', '  Baz,', '   Corge'], {
    to: 'Waldo', cc: 'Bar, Baz, Corge',
  });
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: t'),
    mail('Do   : Waldo'), mail('DW   : Bar,'), mail('  Baz'), mail(DATE),
  ]);
  assert.equal(bccOf(letter), null, 'kontynuacja DW nigdy nie zasila bcc');
});

test('kontynuacja: lamany UDW trafia wylacznie do bcc', async () => {
  await expectJoined('udw jedna', ['Do   : Waldo', 'UDW  : Trzeci,', '  Czwarty'], {
    to: 'Waldo', bcc: 'Trzeci, Czwarty',
  });
  await expectJoined('udw kilka', ['Do   : Waldo', 'UDW  : Trzeci,', '  Czwarty,', '   Piaty'], {
    to: 'Waldo', bcc: 'Trzeci, Czwarty, Piaty',
  });
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: t'),
    mail('Do   : Waldo'), mail('UDW  : Trzeci,'), mail('  Czwarty'), mail(DATE),
  ]);
  assert.equal(letter.cc, null, 'kontynuacja UDW nigdy nie zasila cc');
});

test('kontynuacja: fragmenty bez normalizacji (przecinki, spojniki, powtorzenia)', async () => {
  await expectJoined('do wielolinijkowe', ['Do   : Waldo,', '  Baz i Corge'], {
    to: 'Waldo, Baz i Corge',
  });
  await expectJoined('bez deduplikacji', ['Do   : Waldo,', '  Waldo'], {
    to: 'Waldo, Waldo',
  });
  await expectJoined('wielkosc liter bez zmian', ['Do   : Waldo,', '  BAZ'], {
    to: 'Waldo, BAZ',
  });
});

test('kontynuacja: puste Do z kontynuacja nie zostawia spacji poczatkowej', async () => {
  await expectJoined('puste do', ['Do   : ', '  Waldo'], { to: 'Waldo' });
  await expectJoined('puste do kilka', ['Do   : ', '  Waldo,', '   Baz'], { to: 'Waldo, Baz' });
});

// --- kontekst kontynuacji ---------------------------------------------------------

test('kontynuacja: nieznana linia przed Data przerywa kontekst', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'),
    mail('Temat: pierwsza'),
    mail('Cos zupelnie innego.'),
    mail('  osierocona kontynuacja'),
    mail('Do   : Waldo'),
    mail(DATE),
  ]);
  assert.equal(letter.subject, 'pierwsza', 'kontynuacja po przerwie nie jest doklejana');
  assert.equal(letter.to, 'Waldo');
});

test('kontynuacja: linia przed pierwszym obslugiwanym naglowkiem nic nie tworzy', async () => {
  const letter = await readLines([
    mail('List : 1'),
    mail('  osierocona kontynuacja przed naglowkami'),
    mail('Od   : Gracz'),
    mail('Temat: temat'),
    mail('Do   : Waldo'),
    mail(DATE),
  ]);
  assert.equal(letter.from, 'Gracz');
  assert.equal(letter.subject, 'temat');
  assert.equal(letter.to, 'Waldo');
});

test('kontynuacja: linia z samych bialych znakow nie dokleja pustego fragmentu', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'),
    mail('Temat: pierwsza'),
    mail('   '),
    mail('  osierocona kontynuacja'),
    mail('Do   : Waldo'),
    mail(DATE),
  ]);
  assert.equal(letter.subject, 'pierwsza', 'biala linia przerywa kontekst');
  assert.equal(letter.to, 'Waldo');
  const noTrailing = await readLines([
    mail('List : 1'), mail('Od   : Gracz'),
    mail('Temat: pierwsza'),
    mail('  czesc druga'),
    mail('	'),
    mail(DATE),
  ]);
  assert.equal(noTrailing.subject, 'pierwsza czesc druga', 'biala linia nie dokleja spacji');
});

// --- granica body ------------------------------------------------------------------

test('body: Data zamyka naglowki, wciete i puste linie tresci trafiaja bajtowo', async () => {
  const letter = await readLines([
    mail('List : 1'), mail('Od   : Gracz'), mail('Temat: temat'), mail('Do   : Waldo'),
    mail(DATE),
    mail('  wyglada jak kontynuacja tematu'),
    mail(''),
    mail('zwykla linia'),
    mail('   '),
  ]);
  assert.deepEqual(letter.body, [
    '  wyglada jak kontynuacja tematu',
    '',
    'zwykla linia',
    '   ',
  ], 'wciete i puste linie po Data zostaja w tresci bez zmian');
});

// --- regresja jednoliniowa ----------------------------------------------------------

test('regresja: jednoliniowe naglowki pozostaja identyczne, brak UDW daje bcc=null', async () => {
  const letter = await readLines([
    mail('List : 1'),
    mail('Od   : Corge'),
    mail('Temat: --'),
    mail('Do   : Gracz i Baz'),
    mail('DW   : Bar'),
    mail(DATE),
    mail('tresc'),
  ]);
  assert.equal(letter.number, 1);
  assert.equal(letter.from, 'Corge');
  assert.equal(letter.subject, '--');
  assert.equal(letter.to, 'Gracz i Baz');
  assert.equal(letter.cc, 'Bar');
  assert.equal(bccOf(letter), null);
  assert.deepEqual(letter.body, ['tresc']);
});
