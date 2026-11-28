import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';

import { DiagnosticsLog } from '../src/arkmail/core/diagnostics';
import { DargothTransport } from '../src/arkmail/adapters/dargothTransport';
import { createDiagnosticsControl } from '../src/arkmail/ui/diagnostics';
import { instrumentDiagnosticHandlers } from '../src/arkmail/ui/handlerDiagnostics';
import { startHarness, stopHarness, click, textOf, type Harness } from './harness';

const MARKERS = [
  'KontrolnaPostac',
  'KontrolnyAdresat',
  'KontrolnyTemat',
  'KontrolnaTresc',
  'KontrolnyFiltr',
  'KontrolnyKontakt',
  'KontrolnaGrupa',
  'KontrolnyBlad',
];

function assertAnonymous(rendered: string): void {
  for (const marker of MARKERS) assert.equal(rendered.includes(marker), false);
  assert.equal(rendered.includes('Kontrolna'), false);
}

test('diagnostyka: biala lista pomija surowe tresci, bledy i nieznane pola', () => {
  const log = new DiagnosticsLog({ limit: 20, now: () => 1000 });
  log.record({
    category: 'pager',
    action: 'result',
    outcome: 'error',
    number: 5,
    hasFrom: true,
    hasTo: true,
    hasCc: true,
    hasSubject: true,
    bodyLines: 42,
    reason: 'ambiguous',
    raw: 'KontrolnaTresc',
    from: 'KontrolnaPostac',
    to: 'KontrolnyAdresat',
    subject: 'KontrolnyTemat',
    filter: 'KontrolnyFiltr',
    contact: 'KontrolnyKontakt',
    group: 'KontrolnaGrupa',
    error: new Error('KontrolnyBlad'),
  } as never);
  assert.equal(log.snapshot().length, 1);
  const entry = log.snapshot()[0]!;
  assert.equal(entry.number, 5);
  assert.equal(entry.hasCc, true);
  assert.equal(entry.bodyLines, 42);
  assert.equal('raw' in entry, false);
  assert.equal('error' in entry, false);
  assertAnonymous(log.renderText());
});

test('diagnostyka: nieznane wartosci wyliczen i niepoprawne liczby sa pomijane', () => {
  const log = new DiagnosticsLog({ now: () => 0 });
  log.record({
    category: 'transport',
    action: 'line',
    outcome: 'KontrolnyBlad',
    reason: 'KontrolnyBlad',
    number: Number.NaN,
    count: -4,
    elapsedMs: 123,
  } as never);
  const text = log.renderText();
  assertAnonymous(text);
  assert.equal(text.includes('NaN'), false);
  assert.equal(text.includes('-4'), false);
});

test('diagnostyka: przepelnienie jest jawne, a clear i destroy czyszcza caly stan', () => {
  let time = 10;
  const log = new DiagnosticsLog({ limit: 2, now: () => time++ });
  const operation = log.nextOperation('mailbox', 'fetch', { box: 'wyslane' });
  assert.equal(operation, 1);
  log.record({ category: 'mailbox', action: 'result', operation, outcome: 'ok', count: 50 });
  log.record({ category: 'mailbox', action: 'page', operation, page: 2, count: 1 });
  assert.equal(log.snapshot().length, 2);
  assert.equal(log.dropped, 1);
  assert.match(log.renderText(), /Odrzucone zdarzenia: 1/);
  log.clear();
  assert.equal(log.snapshot().length, 0);
  assert.equal(log.dropped, 0);
  log.record({ category: 'lifecycle', action: 'clear', outcome: 'ok' });
  log.destroy();
  assert.equal(log.snapshot().length, 0);
  assert.equal(log.renderText(), 'Brak zdarzen diagnostycznych.');
  log.record({ category: 'lifecycle', action: 'destroy', outcome: 'ok' });
  assert.equal(log.snapshot().length, 0);
});

test('diagnostyka: kazda linia ma bezpieczne zdarzenie przed gagowaniem', () => {
  const sent: string[] = [];
  let trigger: ((line: { text: string }, matches: null, type: string) => unknown) | null = null;
  const api = {
    command: {
      send: (command: string) => {
        sent.push(command);
        return Promise.resolve();
      },
      addSuggestions: () => {},
      removeSuggestions: () => {},
    },
    triggers: {
      register: (_pattern: unknown, cb: typeof trigger) => {
        trigger = cb;
        return { id: 't' };
      },
      remove: () => {},
      removeByTag: () => {},
    },
    commandHooks: { register: () => 'h', unregister: () => true },
    notifications: { show: () => ({ dismiss: () => {}, update: () => {}, repeat: () => {} }) },
    events: { on: () => {}, off: () => {}, emit: () => {} },
  };
  const log = new DiagnosticsLog({ now: () => 0 });
  const transport = new DargothTransport(api as never, log);
  transport.setOnline(true);
  transport.setGagPredicate(() => true);
  const session = transport.openSession();
  session.subscribe(() => {});
  const secret = `Do: KontrolnyAdresat\nDW: KontrolnyKontakt\nKontrolnaTresc`;
  const result = trigger!({ text: secret }, null, 'mail');
  assert.equal(result, null, 'instrumentacja nie zmienia gagowania');
  const line = log.snapshot().find((event) => event.action === 'line');
  assert.ok(line);
  assert.equal(line.session, session.id);
  assert.equal(line.lineClass, 'mail');
  assert.equal(line.length, secret.length);
  assert.equal(line.gagged, true);
  for (const header of ['UDW  : KontrolnyKontakt', 'DW   : KontrolnyKontakt']) {
    trigger!({ text: header }, null, 'mail');
    const lines = log.snapshot().filter((event) => event.action === 'line');
    assert.equal(lines[lines.length - 1]?.lineKind, 'letter-header');
  }
  assertAnonymous(log.renderText());
  session.close();
  transport.dispose();
});

test('diagnostyka: wlasne echo i komenda sa rejestrowane bez tekstu', async () => {
  const sent: string[] = [];
  let trigger: ((line: { text: string }, matches: null, type: string) => unknown) | null = null;
  const api = {
    command: {
      send: (command: string) => {
        sent.push(command);
        return Promise.resolve();
      },
      addSuggestions: () => {},
      removeSuggestions: () => {},
    },
    triggers: {
      register: (_pattern: unknown, cb: typeof trigger) => {
        trigger = cb;
        return { id: 't' };
      },
      remove: () => {},
      removeByTag: () => {},
    },
    commandHooks: { register: () => 'h', unregister: () => true },
    notifications: { show: () => ({ dismiss: () => {}, update: () => {}, repeat: () => {} }) },
    events: { on: () => {}, off: () => {}, emit: () => {} },
  };
  const log = new DiagnosticsLog({ now: () => 0 });
  const transport = new DargothTransport(api as never, log);
  transport.setOnline(true);
  transport.subscribe(() => {});
  await transport.send('przeczytaj list 7');
  trigger!({ text: '→ przeczytaj list 7' }, null, 'command');
  assert.deepEqual(sent, ['przeczytaj list 7']);
  const send = log.snapshot().find((event) => event.action === 'send');
  assert.equal(send?.command, 'read');
  assert.equal(send?.number, 7);
  const line = log.snapshot().find((event) => event.action === 'line');
  assert.equal(line?.own, true);
  assert.equal(line?.echoed, true);
  assertAnonymous(log.renderText());
  transport.dispose();
});

test('diagnostyka: podglad jest wylacznie na ekranie, bez eksportu i z czyszczeniem', () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  const log = new DiagnosticsLog({ now: () => 0 });
  log.record({ category: 'contacts', action: 'add', outcome: 'ok', count: 1 });
  const control = createDiagnosticsControl(document, log);
  document.body.appendChild(control.element);
  const toggle = control.element.querySelector<HTMLButtonElement>('.arkmail-diagnostics-toggle')!;
  toggle.click();
  assert.equal(control.element.querySelector<HTMLElement>('.arkmail-diagnostics-panel')!.hidden, false);
  assert.match(document.body.textContent ?? '', /contacts\/add/);
  assert.equal(control.element.querySelector('[data-export]'), null);
  assert.equal(control.element.querySelector('[data-copy]'), null);
  assert.equal(control.element.querySelector('input[type=file]'), null);
  control.element.querySelector<HTMLButtonElement>('.arkmail-diagnostics-clear')!.click();
  assert.match(document.body.textContent ?? '', /Brak zdarzen diagnostycznych/);
  control.dispose();
  assert.equal(log.snapshot().length, 0);
  assert.equal(control.element.isConnected, false);
});

test('diagnostyka: nieznana kategoria lub akcja nie tworzy zdarzenia', () => {
  const log = new DiagnosticsLog({ now: () => 0 });
  log.record({ category: 'KontrolnaTresc', action: 'line' } as never);
  log.record({ category: 'transport', action: 'KontrolnyBlad' } as never);
  assert.equal(log.snapshot().length, 0);
  assertAnonymous(log.renderText());
});

test('diagnostyka: handlery UI raportuja start i wynik bez argumentow ani surowego bledu', async () => {
  const log = new DiagnosticsLog({ now: () => 0 });
  const handlers = {
    onSavePeople: async (people: readonly string[]) => people.length,
    onSendCompose: (input: { adresat: string; temat: string; dw: string; linie: string[] }) => {
      throw new Error(`KontrolnyBlad ${input.adresat} ${input.temat}`);
    },
  };
  instrumentDiagnosticHandlers(handlers, log);
  assert.equal(await handlers.onSavePeople(['KontrolnyKontakt']), 1);
  assert.throws(() => handlers.onSendCompose({
    adresat: 'KontrolnyAdresat', temat: 'KontrolnyTemat', dw: 'KontrolnyKontakt',
    linie: ['KontrolnaTresc'],
  }));
  const text = log.renderText();
  assert.match(text, /contacts\/save/);
  assert.match(text, /editor\/compose/);
  assert.match(text, /outcome=error/);
  assert.match(text, /bodyLines=1/);
  assertAnonymous(text);
});

test('diagnostyka: integracja ma jedna kontrolke, a destroy usuwa element i stary dziennik', async () => {
  let active: Harness | null = null;
  try {
    const first = await startHarness();
    active = first;
    const firstHeader = first.f.headerActions as unknown as HTMLElement;
    await first.f.popupConfig!.createContent();
    assert.equal(firstHeader.querySelectorAll('.arkmail-diagnostics').length, 1);
    click(first, '.arkmail-diagnostics-toggle');
    const raw = 'KontrolnaTresc'.padEnd(517, 'x');
    first.f.fire(raw, 'mail');
    click(first, '.arkmail-diagnostics-refresh');
    const before = textOf(first, '.arkmail-diagnostics-output');
    assert.match(before, /length=517/);
    assertAnonymous(before);

    await stopHarness();
    active = null;
    assert.equal(firstHeader.querySelector('.arkmail-diagnostics'), null);

    const second = await startHarness();
    active = second;
    click(second, '.arkmail-diagnostics-toggle');
    click(second, '.arkmail-diagnostics-refresh');
    const after = textOf(second, '.arkmail-diagnostics-output');
    assert.doesNotMatch(after, /length=517/);
    assertAnonymous(after);
    const secondHeader = second.f.headerActions as unknown as HTMLElement;
    assert.equal(secondHeader.querySelectorAll('.arkmail-diagnostics').length, 1);
  } finally {
    if (active) await stopHarness();
  }
});

test('diagnostyka: integracja nie wywoluje storage, IndexedDB, sieci ani konsoli', async () => {
  let active: Harness | null = null;
  const calls: string[] = [];
  const globalTarget = globalThis as unknown as Record<string, unknown>;
  const storageDescriptors = new Map<string, PropertyDescriptor | undefined>();
  const fakeStorage = {
    get length() { calls.push('storage.length'); return 0; },
    clear: () => { calls.push('storage.clear'); },
    getItem: () => { calls.push('storage.getItem'); return null; },
    key: () => { calls.push('storage.key'); return null; },
    removeItem: () => { calls.push('storage.removeItem'); },
    setItem: () => { calls.push('storage.setItem'); },
  };
  const fetchStub = () => {
    calls.push('fetch');
    throw new Error('KontrolnyBlad');
  };
  const consoleTarget = console as unknown as Record<string, unknown>;
  const consoleNames = ['debug', 'info', 'log', 'warn', 'error'];
  const consoleOriginals = new Map<string, unknown>();
  let idbDescriptor: PropertyDescriptor | undefined;
  let idb: Record<string, unknown> | null = null;
  let stopped = false;
  try {
    active = await startHarness();
    for (const name of ['localStorage', 'sessionStorage']) {
      storageDescriptors.set(name, Object.getOwnPropertyDescriptor(globalTarget, name));
      Object.defineProperty(globalTarget, name, { configurable: true, value: fakeStorage });
    }
    const fetchDescriptor = Object.getOwnPropertyDescriptor(globalTarget, 'fetch');
    storageDescriptors.set('fetch', fetchDescriptor);
    Object.defineProperty(globalTarget, 'fetch', { configurable: true, writable: true, value: fetchStub });
    idb = globalThis.indexedDB as unknown as Record<string, unknown>;
    idbDescriptor = Object.getOwnPropertyDescriptor(idb, 'open');
    const originalOpen = idb.open;
    Object.defineProperty(idb, 'open', {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        calls.push('indexedDB.open');
        return Reflect.apply(originalOpen as (...args: unknown[]) => unknown, idb, args);
      },
    });
    for (const name of consoleNames) {
      consoleOriginals.set(name, consoleTarget[name]);
      consoleTarget[name] = () => { calls.push(`console.${name}`); };
    }

    active.f.fire('KontrolnaTresc KontrolnyAdresat', 'mail');
    click(active, '.arkmail-diagnostics-toggle');
    click(active, '.arkmail-diagnostics-refresh');
    assertAnonymous(textOf(active, '.arkmail-diagnostics-output'));
    click(active, '.arkmail-diagnostics-clear');
    click(active, '.arkmail-diagnostics-close');
    await stopHarness();
    stopped = true;
    active = null;
    assert.deepEqual(calls, []);
  } finally {
    for (const name of consoleNames) {
      const original = consoleOriginals.get(name);
      if (original !== undefined) consoleTarget[name] = original;
    }
    if (idb) {
      if (idbDescriptor) Object.defineProperty(idb, 'open', idbDescriptor);
      else delete idb.open;
    }
    for (const [name, descriptor] of storageDescriptors) {
      if (descriptor) Object.defineProperty(globalTarget, name, descriptor);
      else delete globalTarget[name];
    }
    if (!stopped) await stopHarness();
  }
});
