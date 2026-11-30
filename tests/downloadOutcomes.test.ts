/**
 * Sekcja 16, krok 1: jednoznaczny wynik kazdego rekordu pobierania.
 * Dane protokolowe sa w calosci syntetyczne. Twarde dowody wyniku to
 * podsumowanie powiadomienia, liczniki krokow Archiwum i tresc bazy;
 * testy nie czytaja zadnych rejestrow diagnostycznych.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { upsertLetters, type ArchiveLetter } from '../src/arkmail/core/archive';
import {
  startHarness,
  stopHarness,
  loadTruncatedBox,
  click,
  waitRt,
  notifyText,
  type Harness,
} from './harness';

interface SummaryModule {
  buildDownloadSummary(result: {
    done: number;
    total: number;
    failed: number;
    missing: number;
    remaining?: number;
  }): { text: string; level: 'success' | 'warning' };
}

async function summaryModule(): Promise<SummaryModule> {
  const path = '../src/arkmail/ui/operationSummary.js';
  return (await import(path)) as SummaryModule;
}

const downloadBtn = (h: Harness): { textContent: string; dispatchEvent(e: unknown): void } => {
  const button = h.content.querySelector('.arkmail-arch-download') as unknown as {
    textContent: string;
    dispatchEvent(e: unknown): void;
  } | null;
  assert.ok(button, 'przycisk pobierania istnieje');
  return button;
};

const clickDownload = (h: Harness): void =>
  downloadBtn(h).dispatchEvent(new h.window.Event('click'));

async function startDownload(h: Harness): Promise<void> {
  await loadTruncatedBox(h);
  click(h, '[data-tab="archiwum"]');
  clickDownload(h);
  clickDownload(h);
  await waitRt(
    () => h.f.sent.includes('listy odebrane przed 25 VIII 1999'),
    'pierwsza re-kotwica',
  );
}

function replayListing3(h: Harness): void {
  const { f } = h;
  f.fire('Listy odebrane (prezentowane jest pierwsze 50):', 'mail');
  f.fire(' 3. *R* Temat: najstarszy', 'mail');
  f.fire('Nadawca: Foo                        Nd, 22 VIII 1999, 01:15:04', 'mail');
  f.fire(' 2. *R* Temat: srodkowy', 'mail');
  f.fire('Nadawca: Foo                        Pn, 23 VIII 1999, 02:20:05', 'mail');
  f.fire(' 1. *R* Temat: najnowszy', 'mail');
  f.fire('Nadawca: Corge                       Wt, 24 VIII 1999, 00:11:12', 'mail');
  f.fire('> ', 'prompt');
}

function replayLetter(h: Harness, numer: number, subject: string, body: string[]): void {
  const { f } = h;
  f.fire(`List : ${numer}`, 'mail');
  f.fire('Od   : Corge', 'mail');
  f.fire(`Temat: ${subject}`, 'mail');
  f.fire('Data : Wt, 24 VIII 1999, 00:11:12', 'mail');
  if (body.length > 0) {
    f.fire('', 'mail');
    for (const line of body) f.fire(line, 'mail');
  }
  f.fire(`[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: ${numer}) -- `, 'mail');
  f.fire('> ', 'prompt');
}

function archiveStepText(h: Harness): string {
  const steps = Array.from(
    h.content.querySelectorAll('.arkmail-archive-step') as unknown as Iterable<{
      textContent?: string;
    }>,
  );
  return steps.map((step) => String(step.textContent ?? '')).join('\n');
}

test('pobieranie: podsumowanie rozdziela pobrane, nieudane, znikniete i pozostale', async () => {
  const { buildDownloadSummary } = await summaryModule();
  assert.deepEqual(
    buildDownloadSummary({ done: 4, total: 8, failed: 1, missing: 1, remaining: 2 }),
    {
      text: 'Pobrano: 4 z 8. Nieudane: 1. Nie ma juz w skrzynce: 1. Pozostale: 2.',
      level: 'warning',
    },
  );
});

test('pobieranie: body = [] jest pusta_tresc, nieudanym rekordem i nadal kandydatem', async () => {
  const h = await startHarness();
  const { f } = h;
  try {
    await startDownload(h);
    replayListing3(h);
    await waitRt(() => f.sent.includes('przeczytaj list 1'), 'odczyt z pusta trescia');
    replayLetter(h, 1, 'najnowszy', []);

    await waitRt(() => f.sent.includes('listy odebrane przed 24 VIII 1999'), 'druga re-kotwica');
    replayListing3(h);
    await waitRt(() => f.sent.includes('przeczytaj list 2'), 'drugi odczyt');
    replayLetter(h, 2, 'srodkowy', ['Syntetyczna tresc drugiego.']);

    await waitRt(() => f.sent.includes('listy odebrane przed 23 VIII 1999'), 'trzecia re-kotwica');
    replayListing3(h);
    await waitRt(() => f.sent.includes('przeczytaj list 3'), 'trzeci odczyt');
    replayLetter(h, 3, 'najstarszy', ['Syntetyczna tresc trzeciego.']);

    await waitRt(() => notifyText(f, 'Pobrano: 2 z 3. Nieudane: 1.'), 'podsumowanie');
    assert.ok(!notifyText(f, 'Pobrano tresci do archiwum (3 listy).'), 'pusta tresc nie jest sukcesem');
    await waitRt(() => archiveStepText(h).includes('Do pobrania: 1.'), 'rekord pozostal kandydatem');
    assert.ok(archiveStepText(h).includes('Liczba listow z trescia: 2.'), 'licznik pobranych wynika z Archiwum');
  } finally {
    await stopHarness();
  }
});

test('pobieranie: jeden blad przy pelnym pasku zostawia Do pobrania: 1 i ma diagnostyke etapu', async () => {
  const h = await startHarness();
  const { f } = h;
  try {
    await startDownload(h);
    f.fire('Data zostala podana w zlym formacie.', 'mail');

    await waitRt(() => f.sent.includes('listy odebrane przed 24 VIII 1999'), 'druga re-kotwica');
    replayListing3(h);
    await waitRt(() => f.sent.includes('przeczytaj list 2'), 'drugi odczyt');
    replayLetter(h, 2, 'srodkowy', ['Syntetyczna tresc drugiego.']);

    await waitRt(() => f.sent.includes('listy odebrane przed 23 VIII 1999'), 'trzecia re-kotwica');
    replayListing3(h);
    await waitRt(() => f.sent.includes('przeczytaj list 3'), 'trzeci odczyt');
    replayLetter(h, 3, 'najstarszy', ['Syntetyczna tresc trzeciego.']);

    await waitRt(() => notifyText(f, 'Pobrano: 2 z 3. Nieudane: 1.'), 'jeden nieudany przy pelnym zakresie');
    await waitRt(() => archiveStepText(h).includes('Do pobrania: 1.'), 'rzeczywisty stan Archiwum');
  } finally {
    await stopHarness();
  }
});

test('pobieranie: anulowanie kotwiczenia nie jest normalnym zakonczeniem i raportuje pozostale', async () => {
  const h = await startHarness();
  const { f } = h;
  try {
    await startDownload(h);
    clickDownload(h);
    replayListing3(h);

    await waitRt(() => notifyText(f, 'Przerwano pobieranie'), 'osobny komunikat przerwania');
    assert.ok(notifyText(f, 'Pobrano: 0 z 3. Pozostale: 3.'), 'podsumowanie zawiera pozostale rekordy');
    assert.ok(!notifyText(f, 'Pobrano tresci do archiwum'), 'anulowanie nie jest pelnym sukcesem');
    assert.ok(!f.sent.includes('przeczytaj list 1'), 'anulowana kotwica nie otwiera listu');
  } finally {
    await stopHarness();
  }
});

test('pobieranie: pusta odpowiedz nie nadpisuje istniejacej tresci podczas upsertu', () => {
  const existing = {
    id: 'syntetyczny-rekord',
    box: 'odebrane',
    number: 1,
    party: 'Foo',
    subject: 'Syntetyczny temat',
    dateRaw: 'Wt, 24 VIII 1999, 00:11:12',
    sortKey: '1999-08-24 00:11:12',
    read: false,
    body: ['Zachowana syntetyczna tresc.'],
  } satisfies ArchiveLetter;
  const merged = upsertLetters([existing], [{ ...existing, read: true, body: [] }]);
  assert.deepEqual(merged.letters[0]?.body, ['Zachowana syntetyczna tresc.']);
});
