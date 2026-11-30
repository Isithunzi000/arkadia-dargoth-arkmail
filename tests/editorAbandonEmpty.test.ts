/**
 * Porzucenie pustego edytora (sekcja 3.1 planu): serwer zamyka pusty
 * edytor komunikatem "Zaniechane. Brak tekstu." — plugin ma zakończyć
 * compose od razu wynikiem "zaniechany", bez dodatkowego ~q i bez
 * ogólnego błędu timeoutu. Dotychczas rozpoznawano wyłącznie dokładne
 * "Zaniechane.", więc nowy wariant wisiał do watchdog-timeoutu, po
 * czym plugin wysyłał zbędne ~q do już zamkniętego edytora i zgłaszał
 * błąd. Potwierdzenie UDW ("Imie dodane do listy UDW.") i powtórzony
 * numer wiersza przed porzuceniem nie są wysyłką ani treścią.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EditorSession, type ComposeInput } from '../src/arkmail/core/session/editor';
import { MockTransport, type ProtoLine } from '../src/arkmail/core/session/transport';
import {
  mountMailUi,
  type MailUiHandlers,
} from '../src/arkmail/ui/render';
import { notifyText, startHarness, stopHarness } from './harness';

const OPTS = { timeoutMs: 100 };
const READY = 'Wpisz ~?, zeby uzyskac pomoc, lub **, by zakonczyc edycje.';
const ABANDON_EMPTY = 'Zaniechane. Brak tekstu.';
const UDW_CONFIRMED = 'Imie dodane do listy UDW.';
const INPUT: ComposeInput = {
  adresat: 'Corge',
  temat: 'Temat',
  linie: ['Pierwsza linia.', 'Druga linia.'],
};
const PREFIX = ['napisz list', 'Corge', 'Temat', ''];
const BODY = ['Pierwsza linia.', 'Druga linia.', '**'];

const flushPromises = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setImmediate(resolve); });
};

const mail = (text: string): ProtoLine => ({ cls: 'mail', text });
const prompt = (): ProtoLine => ({ cls: 'prompt', text: '> ' });

function start(transport: MockTransport) {
  const editor = new EditorSession(transport, OPTS);
  const operation = editor.send(INPUT);
  let settlement = 'pending';
  void operation.then(
    () => { settlement = 'resolved'; },
    () => { settlement = 'rejected'; },
  );
  return { operation, settlement: () => settlement };
}

async function reachEditor(transport: MockTransport) {
  const current = start(transport);
  await transport.replay([mail('Adresat: Temat: DW: '), mail(READY)]);
  await flushPromises();
  assert.deepEqual(transport.sent, [...PREFIX, ...BODY], 'potwierdzony edytor otrzymal tresc i **');
  return current;
}

/** Na starym kodzie pozwala dojść watchdogowi do końca — bez wieszania. */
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

test('editor: "Zaniechane. Brak tekstu." po gotowosci konczy od razu wynikiem zaniechany, bez ~q', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const transport = new MockTransport();
  const { operation, settlement } = await reachEditor(transport);

  await transport.replay([mail(ABANDON_EMPTY), prompt()]);
  await flushPromises();
  await letWatchdogFinish(context, settlement);

  assert.deepEqual(
    await operation,
    { result: 'zaniechany' },
    'serwerowy komunikat porzucenia pustego edytora konczy compose wynikiem zaniechany',
  );
  assert.ok(
    !transport.sent.includes('~q'),
    'edytor zamkniety przez serwer nie dostaje dodatkowego ~q',
  );
  assert.deepEqual(
    transport.sent,
    [...PREFIX, ...BODY],
    'po zamknieciu nie wychodzi zadna dodatkowa komenda',
  );
});

test('editor: potwierdzenie UDW i powtorzony numer wiersza nie sa wysylka ani trescia', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const transport = new MockTransport();
  const { operation, settlement } = await reachEditor(transport);

  await transport.replay([
    mail(UDW_CONFIRMED),
    mail('2]'),
    mail(ABANDON_EMPTY),
    prompt(),
  ]);
  assert.deepEqual(
    transport.sent,
    [...PREFIX, ...BODY],
    'potwierdzenie UDW i echo numeru wiersza nie wysylaja niczego nowego',
  );
  await flushPromises();
  await letWatchdogFinish(context, settlement);

  assert.deepEqual(
    await operation,
    { result: 'zaniechany' },
    'porzucenie po potwierdzeniu UDW konczy sie spokojnym zaniechanym',
  );
  assert.ok(!transport.sent.includes('~q'), 'bez dodatkowego ~q');
});

test('editor: "Zaniechane. Brak tekstu." po wlasnym ~q zamyka sesje wynikiem zaniechany', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const transport = new MockTransport();
  const { operation, settlement } = await reachEditor(transport);

  context.mock.timers.tick(100);
  await flushPromises();
  assert.equal(transport.sent.filter((line) => line === '~q').length, 1, 'watchdog wysyla jedno ~q');

  await transport.replay([mail(ABANDON_EMPTY), prompt()]);
  await flushPromises();
  if (settlement() === 'pending') {
    context.mock.timers.tick(400);
    await flushPromises();
  }

  assert.deepEqual(
    await operation,
    { result: 'zaniechany' },
    'po ~q potwierdzeniem zamkniecia jest porzucenie pustego edytora i zwykly prompt',
  );
  assert.equal(transport.sent.filter((line) => line === '~q').length, 1, 'bez drugiego ~q');
});

// --- handler UI: zajetosc, modal i komunikat ---------------------------------

/** Przechwytuje prawdziwe handlery z index.ts (wzorca sendGuard). */
async function startWithCaptured() {
  const renderModule = require('../src/arkmail/ui/render') as {
    mountMailUi: typeof mountMailUi;
  };
  const originalMount = renderModule.mountMailUi;
  let captured: MailUiHandlers | null = null;
  renderModule.mountMailUi = (container, store, handlers) => {
    captured = handlers;
    return originalMount(container, store, handlers);
  };
  const h = await startHarness();
  assert.ok(captured, 'przechwycono prawdziwy handler z index.ts');
  const handlers = captured as unknown as MailUiHandlers;
  const restore = async () => {
    renderModule.mountMailUi = originalMount;
    await stopHarness();
  };
  return { h, handlers, restore };
}

const SEND_INPUT = {
  adresat: 'Thud',
  temat: 'Temat',
  dw: '',
  udw: '',
  tresc: 'czesc',
  linie: ['czesc'],
};

const busyText = (content: {
  querySelector(s: string): unknown;
  querySelectorAll(s: string): unknown[];
}): string =>
  (content.querySelector('.arkmail-busy') as { textContent?: string | null } | null)
    ?.textContent ?? 'missing';

test('handler: "Zaniechane. Brak tekstu." zamyka wysylke bez bledu i zdejmuje zajetosc', async () => {
  const { h, handlers, restore } = await startWithCaptured();
  try {
    handlers.onSendCompose(SEND_INPUT);
    await h.waitFor(() => h.f.sent.includes('Thud'), 'adresat wyslany');
    h.f.fire('Adresat: Temat: DW: ', 'mail');
    h.f.fire(READY, 'mail');
    await h.waitFor(() => h.f.sent.includes('**'), 'tresc i ** wyslane do otwartego edytora');

    h.f.fire(ABANDON_EMPTY, 'mail');
    await h.waitFor(
      () => notifyText(h.f, 'Przerwano wysylke listu.'),
      'toast informacyjny o porzuceniu pustego edytora',
    );
    assert.ok(
      !notifyText(h.f, 'Serwer nie odpowiedzial na czas.'),
      'zero ogolnego bledu timeoutu za zamkniecie edytora',
    );
    await h.waitFor(
      () => busyText(h.content) === '',
      'zajetosc zdjeta po zamknieciu edytora',
    );
  } finally {
    await restore();
  }
});
