/**
 * Odpornosc pagera na niedoszly/sklejony prompt (Fala 12a).
 * Dowod z logu sesji 2026-10-18 (odczyt listu ramkowego 22:44:52):
 * prompt "[1-50 ...] -- " nie dociera do triggerow jako czysta linia
 * (klient trzyma linie bez znaku nowej linii albo skleja ja z nastepna),
 * sesja wisiala do timeoutu, zostawiala sierocy pager, a sklejona linia
 * "prompt+odrzucenie" byla niewidzialna dla kotwiczonych regexow.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MockTransport, type ProtoLine } from '../src/arkmail/core/session/transport';
import { PagerSession } from '../src/arkmail/core/session/pager';
import {
  suspectPagerOrphan,
  clearPagerOrphan,
  isPagerOrphanSuspected,
} from '../src/arkmail/core/session/orphanPager';
import {
  startHarness,
  stopHarness,
  loadTruncatedBox,
  click,
  notifyText,
  waitRt,
} from './harness';

const OPTS = { timeoutMs: 900, idleMs: 120 };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  );

/** Ramkowy list (pergamin) BEZ linii promptu pagera - jak w logu 22:44:52. */
const FRAMED_LETTER: ProtoLine[] = [
  { cls: 'mail', text: 'List : 1' },
  { cls: 'mail', text: 'Od   : Gracz' },
  { cls: 'mail', text: 'Temat: notatka 3' },
  { cls: 'mail', text: 'Do   : Waldo' },
  { cls: 'mail', text: 'DW   : Bar' },
  { cls: 'mail', text: 'Data : Pt, 21 VIII 2026, 18:25:34' },
  { cls: 'mail', text: '' },
  { cls: 'mail', text: ' +--------------------------------------------------------------------+ ' },
  { cls: 'mail', text: ' |                                                                    | ' },
  { cls: 'mail', text: ' |  Droga Waldo,                                                      | ' },
  { cls: 'mail', text: ' |                                                                    | ' },
  { cls: 'mail', text: ' |  Serdecznie pozdrawiam, mam nadzieje, ze do zobaczenia.            | ' },
  { cls: 'mail', text: ' |                                                                    | ' },
  { cls: 'mail', text: ' +--------------------------------------------------------------------+ ' },
];

test('odczyt bez widocznego promptu pagera: q wymaga potwierdzenia zwyklym promptem', async () => {
  const t = new MockTransport();
  const s = new PagerSession(t, OPTS);
  const op = settle(s.readLetter(1));
  await t.replay(FRAMED_LETTER);
  // Prompt pagera nigdy nie dociera (linia bez \n trzymana przez klienta).
  // Po trzech probach advance plugin wysyla q, ale koniec transakcji
  // potwierdza dopiero zwykly prompt gry.
  for (let i = 0; i < 180 && !t.sent.includes('q'); i++) await sleep(5);
  assert.ok(
    t.sent.filter((c) => c === '').length >= 3,
    'przed domknieciem wyczerpane proby advance',
  );
  assert.ok(t.sent.includes('q'), 'po ciszy wyslano q mimo braku promptu pagera');
  await t.replay([{ cls: 'prompt', text: '> ' }]);
  const out = await op;
  assert.ok(out.ok, 'odczyt rozwiazany po zwyklym prompcie');
  if (!out.ok) return;
  assert.equal(out.value.letter.from, 'Gracz');
  assert.equal(out.value.letter.to, 'Waldo');
  assert.equal(out.value.letter.cc, 'Bar');
  assert.ok(
    out.value.letter.body.some((l) => l.includes('Droga Waldo')),
    'pelna tresc ramki w body',
  );
});

test('odczyt naglowka UDW: UDW trafia do bcc, a DW pozostaje puste', async () => {
  const t = new MockTransport();
  const s = new PagerSession(t, OPTS);
  const op = settle(s.readLetter(1));
  await t.replay([
    ...FRAMED_LETTER.map((line) => line.text === 'DW   : Bar'
      ? { ...line, text: 'UDW  : Trzeci' }
      : line),
    { cls: 'mail', text: '[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) -- ' },
    { cls: 'prompt', text: '> ' },
  ]);
  const out = await op;
  assert.ok(out.ok, 'odczyt z UDW rozwiazany po potwierdzonym zamknieciu');
  if (!out.ok) return;
  assert.equal(out.value.letter.from, 'Gracz');
  assert.equal(out.value.letter.to, 'Waldo');
  assert.equal(out.value.letter.cc, null);
  assert.equal(out.value.letter.bcc, 'Trzeci');
});

/** Naglowki listu jak w FRAMED_LETTER, bez ramki. */
const PLAIN_HEADERS: ProtoLine[] = [
  { cls: 'mail', text: 'List : 1' },
  { cls: 'mail', text: 'Od   : Gracz' },
  { cls: 'mail', text: 'Temat: dluga notatka' },
  { cls: 'mail', text: 'Do   : Waldo' },
  { cls: 'mail', text: 'Data : Pt, 21 VIII 2026, 18:25:34' },
];

test('odczyt listu stronicowanego: cisza po stronie = advance, pelna tresc bez obciecia', async () => {
  const t = new MockTransport();
  const s = new PagerSession(t, OPTS);
  const op = settle(s.readLetter(1));
  const page1 = Array.from({ length: 40 }, (_, i) => ({
    cls: 'mail',
    text: `linia ${String(i + 1).padStart(2, '0')}`,
  })) as ProtoLine[];
  const page2 = Array.from({ length: 25 }, (_, i) => ({
    cls: 'mail',
    text: `linia ${String(i + 41).padStart(2, '0')}`,
  })) as ProtoLine[];
  await t.replay([...PLAIN_HEADERS, ...page1]);
  // Cisza po pierwszej stronie = serwer czeka na more-prompt. Plugin
  // ma wyslac advance (pusty Enter), a nie domykac "q" (obciecie).
  await sleep(200); // > idleMs
  assert.ok(
    t.sent.filter((c) => c === '').length >= 1,
    'po ciszy wyslano advance zamiast od razu zamykac pager',
  );
  await t.replay([
    ...page2,
    { cls: 'mail', text: '[1-1 adefFhHmnqrsRux.!?-+] (aktualny: 1) -- ' },
    { cls: 'prompt', text: '> ' },
  ]);
  const out = await op;
  assert.ok(out.ok, 'odczyt rozwiazany po dwoch stronach i zwyklym prompcie');
  if (!out.ok) return;
  assert.equal(out.value.letter.body.length, 65, 'pelna tresc: obie strony w body');
  assert.ok(
    out.value.letter.body.some((l) => l.includes('linia 65')),
    'ostatnia linia listu w body',
  );
});

test('sklejona linia prompt+odrzucenie: wykrycie wlasnej sieroty, q i ponowienie odczytu', async () => {
  clearPagerOrphan();
  suspectPagerOrphan();
  const t = new MockTransport();
  const s = new PagerSession(t, OPTS);
  const op = settle(s.readLetter(1));
  await t.replay([
    {
      cls: 'mail',
      text: '[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) -- Nie ma takiej komendy. Wpisz "?", zeby uzyskac pomoc albo "q", zeby wyjsc.',
    },
  ]);
  assert.deepEqual(
    t.sent,
    ['przeczytaj list 1', 'q'],
    'sklejone odrzucenie sieroczego pagera zamkniete przez q',
  );
  await t.replay([{ cls: 'prompt', text: '> ' }]);
  await waitRt(
    () => t.sent.filter((c) => c === 'przeczytaj list 1').length === 2,
    'ponowienie odczytu po odbudowie',
  );
  // Drugie podejscie: normalny odczyt z widocznym promptem pagera.
  await t.replay([
    { cls: 'mail', text: 'List : 1' },
    { cls: 'mail', text: 'Od   : Bar' },
    { cls: 'mail', text: 'Temat: liscik 3' },
    { cls: 'mail', text: 'Data : Pn, 13 VII 2026, 02:13:58' },
    { cls: 'mail', text: '' },
    { cls: 'mail', text: 'Kocham Cie' },
    { cls: 'mail', text: '[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) -- ' },
  ]);
  await waitRt(() => t.sent.filter((c) => c === 'q').length === 2, 'q na koncu odczytu');
  await t.replay([{ cls: 'prompt', text: '> ' }]);
  const out = await op;
  assert.ok(out.ok, 'odczyt rozwiazany po odbudowie');
  if (out.ok) assert.equal(out.value.letter.from, 'Bar');
});

test('timeout sesji bez potwierdzonego pagera konczy sie bez q', async () => {
  const t = new MockTransport();
  const s = new PagerSession(t, OPTS);
  const out = await settle(s.readLetter(7));
  assert.ok(!out.ok, 'sesja bez odpowiedzi konczy sie rejectem');
  if (!out.ok) assert.ok(/timeout/.test(String(out.error)), 'powod: timeout');
  assert.deepEqual(
    t.sent,
    ['przeczytaj list 7'],
    'bez naglowkow i promptu nie wolno zgadywac, ze pager jest otwarty',
  );
});

test('poza operacja: sklejony prompt pagera przy podejrzeniu nie dostaje q', async () => {
  const h = await startHarness();
  const { f } = h;
  try {
    await loadTruncatedBox(h);
    suspectPagerOrphan();
    const qBefore = f.sent.filter((c) => c === 'q').length;
    f.fire(
      '[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) -- Nie ma takiej komendy. Wpisz "?", zeby uzyskac pomoc albo "q", zeby wyjsc.',
      'mail',
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(f.sent.filter((c) => c === 'q').length, qBefore, 'bez globalnego q');
    assert.equal(isPagerOrphanSuspected(), true, 'podejrzenie czeka na lokalna operacje');
  } finally {
    clearPagerOrphan();
    await stopHarness();
  }
});

test('klik w list w trakcie innej operacji: komunikat zamiast cichej kolejki', async () => {
  const h = await startHarness();
  const { f, waitFor, content } = h;
  try {
    await loadTruncatedBox(h);
    click(h, '.arkmail-older-all'); // start "Wczytaj wszystkie" - blokada trzymana
    await waitFor(
      () => f.sent.some((c) => c.startsWith('listy odebrane przed')),
      'strona loadAll w toku',
    );
    click(h, '.arkmail-entry'); // klik w trakcie blokady sesji
    await waitFor(() => notifyText(f, 'Poczekaj, az skoncze biezaca operacje'), 'komunikat o zajetej sesji');
    assert.ok(
      !f.sent.includes('przeczytaj list 1'),
      'klik nie skolejkowal komendy odczytu',
    );
    // Grzeczne domkniecie petli loadAll (strona pusta -> koniec).
    f.fire('Nie znaleziono zadnych takich odebranych listow.', 'mail');
    await waitFor(() => ((content.querySelector('.arkmail-busy') as { textContent?: string | null } | null)?.textContent ?? 'missing') === '', 'koniec loadAll');
  } finally {
    await stopHarness();
  }
});
