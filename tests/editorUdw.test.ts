/**
 * Transakcja edytora z UDW (sekcja 3.3 planu).
 *
 * Kontrakt:
 *  - po potwierdzeniu gotowosci edytora, a przed pierwsza linia tresci,
 *    co najwyzej jedna komenda `~udw <pelna-wartosc>`; surowa wartosc
 *    zachowuje kolejnosc, powtorzenia, wielkosc liter i separatory;
 *  - tresc i `**` dopiero po jednym potwierdzeniu dokladnie zgodnym z
 *    "Imie dodane do listy UDW." albo "Imiona dodane do listy UDW."
 *    (dopuszczalny echo numeracji wiersza); potwierdzenie i powrot
 *    tego samego numeru wiersza nie sa trescia ani wysylka;
 *  - puste UDW nie wysyla zadnej komendy i pozostawia sekwencje bez
 *    zmian; wielu odbiorcow nigdy nie daje kilku komend ~udw;
 *  - brak potwierdzenia, nieznana odpowiedz i rozpoznany blad
 *    zatrzymuja transakcje przed trescia i `**` (fail-closed);
 *  - "Zaniechane. Brak tekstu." po potwierdzonym UDW konczy sie
 *    spokojnym porzuceniem (sekcja 3.1).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EditorSession, type ComposeInput } from '../src/arkmail/core/session/editor';
import { MockTransport, type ProtoLine } from '../src/arkmail/core/session/transport';

const OPTS = { timeoutMs: 100 };
const READY = 'Wpisz ~?, zeby uzyskac pomoc, lub **, by zakonczyc edycje.';
const CONFIRM_ONE = 'Imie dodane do listy UDW.';
const CONFIRM_MANY = 'Imiona dodane do listy UDW.';
const GOTOWY = 'List jest gotowy do wyslania.';
const BODY = ['Pierwsza linia.', 'Druga linia.', '**'];

const flushPromises = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setImmediate(resolve); });
};

const mail = (text: string): ProtoLine => ({ cls: 'mail', text });
const prompt = (): ProtoLine => ({ cls: 'prompt', text: '> ' });
const echo = (text: string): ProtoLine => ({ cls: 'command', text });

const INPUT = (udw?: string): ComposeInput => ({
  adresat: 'Corge',
  temat: 'Temat',
  linie: ['Pierwsza linia.', 'Druga linia.'],
  ...(udw === undefined ? {} : { udw } as Partial<ComposeInput>),
});

const PREFIX = ['napisz list', 'Corge', 'Temat', ''];

async function reachUdwSent(t: MockTransport, udw: string) {
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT(udw));
  let settlement = 'pending';
  void operation.then(
    () => { settlement = 'resolved'; },
    () => { settlement = 'rejected'; },
  );
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  return { operation, settlement: () => settlement };
}

/** Na starym kodzie pozwala dojść watchdogowi i grace do końca. */
async function letWatchdogFinish(
  context: { mock: { timers: { tick: (ms: number) => void } } },
  settlement: () => string,
): Promise<void> {
  if (settlement() !== 'pending') return;
  context.mock.timers.tick(100);
  await flushPromises();
  if (settlement() !== 'pending') return;
  context.mock.timers.tick(400);
  await flushPromises();
}

test('edytor: jedno ~udw przed trescia, potwierdzenie pojedyncze otwiera wysylke', async () => {
  const t = new MockTransport();
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT('Waldo'));
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  assert.deepEqual(
    t.sent,
    [...PREFIX, '~udw Waldo'],
    '~udw wychodzi po gotowosci, przed jakakolwiek linia tresci',
  );
  await t.replay([mail(CONFIRM_ONE)]);
  await flushPromises();
  assert.deepEqual(t.sent, [...PREFIX, '~udw Waldo', ...BODY], 'tresc i ** dopiero po potwierdzeniu');
  await t.replay([mail(GOTOWY)]);
  assert.deepEqual(await operation, { result: 'gotowy' });
});

test('edytor: wielu odbiorcow = dokladnie jedna komenda ~udw z surowa wartoscia', async () => {
  const t = new MockTransport();
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT('Waldo ,  Fred,WALDO'));
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  assert.equal(t.sent.filter((c) => c.startsWith('~udw')).length, 1, 'jedna komenda ~udw');
  assert.ok(
    t.sent.includes('~udw Waldo ,  Fred,WALDO'),
    'surowa wartosc: kolejnosc, powtorzenia, wielkosc liter i separatory bez zmian',
  );
  await t.replay([mail(CONFIRM_MANY)]);
  await flushPromises();
  assert.deepEqual(t.sent.at(-1), '**', 'tresc po potwierdzeniu mnogim');
  await t.replay([mail(GOTOWY)]);
  assert.deepEqual(await operation, { result: 'gotowy' });
});

test('edytor: echo numeracji z potwierdzeniem nie jest trescia ani wysylka', async () => {
  const t = new MockTransport();
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT('Waldo'));
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  await t.replay([mail('1]Imie dodane do listy UDW.')]);
  await flushPromises();
  assert.deepEqual(t.sent, [...PREFIX, '~udw Waldo', ...BODY], 'powtorzony numer nie blokuje tresci');
  await t.replay([mail(GOTOWY)]);
  assert.deepEqual(await operation, { result: 'gotowy' });
});

test('edytor: samo echo wlasnej komendy ~udw nie jest potwierdzeniem', async () => {
  const t = new MockTransport();
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT('Waldo'));
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  await t.replay([echo('~udw Waldo')]);
  await flushPromises();
  assert.ok(!t.sent.includes('Pierwsza linia.'), 'echo komendy nie otwiera wysylki tresci');
  await t.replay([mail(CONFIRM_ONE), mail(GOTOWY)]);
  assert.deepEqual(await operation, { result: 'gotowy' });
});

test('edytor: puste UDW nie wysyla ~udw i zachowuje sekwencje (regresja)', async () => {
  const t = new MockTransport();
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT(''));
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  assert.deepEqual(t.sent, [...PREFIX, ...BODY], 'identyczna sekwencja jak dotychczas');
  assert.ok(!t.sent.some((c) => c.startsWith('~udw')), 'zero komend ~udw');
  await t.replay([mail(GOTOWY)]);
  assert.deepEqual(await operation, { result: 'gotowy' });
});

test('edytor: brak pola udw wcale nie wspomina ~udw (regresja)', async () => {
  const t = new MockTransport();
  const editor = new EditorSession(t, OPTS);
  const operation = editor.send(INPUT());
  await t.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  assert.deepEqual(t.sent, [...PREFIX, ...BODY]);
  await t.replay([mail(GOTOWY)]);
  assert.deepEqual(await operation, { result: 'gotowy' });
});

test('edytor: nieznana odpowiedz po ~udw zatrzymuje transakcje przed trescia', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const t = new MockTransport();
  const { operation, settlement } = await reachUdwSent(t, 'Waldo');
  await t.replay([mail('Cos zupelnie innego.')]);
  await flushPromises();
  assert.ok(!t.sent.includes('Pierwsza linia.'), 'zero linii tresci');
  assert.ok(!t.sent.includes('**'), 'zero **');
  await letWatchdogFinish(context, settlement);
  assert.deepEqual(await operation, { result: 'blad', error: { kind: 'timeout' } });
  assert.ok(!t.sent.includes('Pierwsza linia.'), 'tresc nie wyciekla po timeoutcie');
});

test('edytor: rozpoznany blad po ~udw konczy transakcje przed trescia', async () => {
  const t = new MockTransport();
  const { operation } = await reachUdwSent(t, 'Waldo');
  await t.replay([mail('Nie ma takiego adresata (gracza, aliasu): Waldo.')]);
  const outcome = await operation;
  assert.equal(outcome.result, 'blad');
  if (outcome.result === 'blad') assert.equal(outcome.error.kind, 'brak-adresata');
  assert.ok(!t.sent.includes('Pierwsza linia.'));
  assert.ok(!t.sent.includes('**'));
});

test('edytor: "Zaniechane. Brak tekstu." po potwierdzonym UDW konczy sie spokojnym porzuceniem', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const t = new MockTransport();
  const { operation, settlement } = await reachUdwSent(t, 'Waldo');
  await t.replay([mail(CONFIRM_ONE), mail('1]')]);
  await flushPromises();
  await t.replay([mail('Zaniechane. Brak tekstu.'), prompt()]);
  await flushPromises();
  await letWatchdogFinish(context, settlement);
  assert.deepEqual(await operation, { result: 'zaniechany' });
  // Tresc poszla przed zaniechanym wynikiem; serwer odrzucil gotowy list.
  assert.ok(t.sent.includes('**'), 'tresc i ** poszly przed odpowiedzia serwera');
});
