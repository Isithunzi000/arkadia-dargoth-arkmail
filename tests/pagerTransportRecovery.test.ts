import { test } from 'node:test';
import assert from 'node:assert/strict';

import type PluginApi from 'plugin-api';
import { DargothTransport } from '../src/arkmail/adapters/dargothTransport';
import { PagerSession } from '../src/arkmail/core/session/pager';

const PAGER_PROMPT = '[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) -- ';
type Hook = (command: string) => string | null | undefined;
type Trigger = (line: { text: string }, matches: null, cls: string) => unknown;

class PagerClient {
  readonly wire: string[] = [];
  readonly wireEcho: boolean[] = [];
  hook: Hook | null = null;
  trigger: Trigger | null = null;
  reject: string | null = null;
  deferNextBlankHook = false;
  deferredBlankHook: Hook | null = null;
  readonly visible: string[] = [];

  readonly api = {
    command: {
      send: async (command: string, echo = false): Promise<void> => {
        const currentHook = this.hook;
        if (command === '' && this.deferNextBlankHook && currentHook) {
          // Pierwotna komenda dociera raz; jej hook zostaje wywolany pozniej.
          this.deferNextBlankHook = false;
          this.deferredBlankHook = currentHook;
        } else {
          const hooked = currentHook?.(command);
          if (hooked === null) return;
          command = typeof hooked === 'string' ? hooked : command;
        }
        if (command === this.reject) throw new Error(`syntetyczne odrzucenie: ${command}`);
        this.wire.push(command);
        this.wireEcho.push(echo);
      },
    },
    commandHooks: {
      register: (hook: Hook): string => {
        this.hook = hook;
        return 'hook';
      },
      unregister: (): boolean => {
        this.hook = null;
        return true;
      },
    },
    triggers: {
      register: (_pattern: unknown, trigger: Trigger): { id: string } => {
        this.trigger = trigger;
        return { id: 'trigger' };
      },
      removeByTag: (): void => {
        this.trigger = null;
      },
    },
    notifications: { show: (): void => {} },
  } as unknown as PluginApi;

  fire(text: string, cls = 'mail'): unknown {
    const result = this.trigger?.({ text }, null, cls);
    if (result !== null) this.visible.push(text);
    return result;
  }

  runDeferredBlankHook(): unknown {
    const hook = this.deferredBlankHook;
    this.deferredBlankHook = null;
    assert.ok(hook, 'opozniony hook pustej komendy istnieje');
    return hook('');
  }
}

function setup(client: PagerClient, timeoutMs = 60, idleMs = 2) {
  const transport = new DargothTransport(client.api);
  transport.setOnline(true);
  transport.subscribe(() => {});
  let cancel = (): void => {};
  let compatibleAdvance = (): void => {};
  let cancellations = 0;
  // Zmienna zamiast literalu przy konstrukcji zachowuje kompilacje testu
  // takze przed rozszerzeniem produkcyjnego kontraktu sesji.
  const pagerOptions = {
    timeoutMs,
    idleMs,
    onCancel: (cb: () => void) => {
      cancel = cb;
      return () => {};
    },
    onCompatibleAdvance: (cb: () => void) => {
      compatibleAdvance = cb;
      return () => {
        if (compatibleAdvance === cb) compatibleAdvance = () => {};
      };
    },
  };
  const pager = new PagerSession(transport, pagerOptions);
  (transport as unknown as {
    beginModal(options: { pager: {
      onUserCommand: (command: string) => void;
      onCommandDropped: () => void;
      onCompatibleAdvance: () => void;
    } }): void;
  }).beginModal({
    pager: {
      onUserCommand: () => {
        cancellations++;
        transport.setPlayerMailMode(true);
        cancel();
      },
      onCommandDropped: () => {},
      onCompatibleAdvance: () => compatibleAdvance(),
    },
  });
  return { transport, pager, cancellations: () => cancellations };
}

function feedLetter(client: PagerClient, prompt: boolean): void {
  client.fire('List : 1');
  client.fire('Od   : Corge');
  client.fire('Temat: syntetyczny');
  client.fire('Data : Wt, 24 VIII 1999, 00:11:12');
  client.fire('');
  client.fire('Syntetyczna tresc.');
  if (prompt) client.fire(PAGER_PROMPT);
}

function feedNextLetter(client: PagerClient): void {
  client.fire('List : 2');
  client.fire('Od   : Foo');
  client.fire('Temat: kolejny syntetyczny');
  client.fire('Data : Wt, 24 VIII 1999, 00:12:12');
  client.fire('Tresc kolejnego listu.');
  client.fire('[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: 2) -- ');
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(promise: Promise<T>): Promise<Settled<T>> => promise.then(
  (value) => ({ ok: true as const, value }),
  (error) => ({ ok: false as const, error }),
);

async function drain(): Promise<void> {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail(`Nie doczekano: ${label}`);
}

test('opozniony hook wlasnego advance: bez cancel, duplikatu i wycieku kolejnego listu', async () => {
  const client = new PagerClient();
  client.deferNextBlankHook = true;
  const { transport, pager, cancellations } = setup(client, 500, 50);
  let locked = true;
  let settled = false;
  transport.setGagPredicate(() => locked);
  const operation = settle(pager.readLetter(1));
  void operation.then(() => { settled = true; });
  try {
    await waitFor(() => client.wire.includes('przeczytaj list 1'), 'komenda odczytu przed odpowiedzia');
    feedLetter(client, false);
    await waitFor(() => client.deferredBlankHook !== null, 'wlasne puste advance');
    transport.confirmPagerOpen();
    client.runDeferredBlankHook();
    await drain();
    locked = !settled;

    feedNextLetter(client);
    await waitFor(() => client.wire.includes('q'), 'q po kolejnym liscie');
    client.fire('> ', 'prompt');
    await waitFor(() => settled, 'koniec odczytu');
    locked = false;
    const result = await operation;
    assert.deepEqual({
      ok: result.ok,
      cancellations: cancellations(),
      commands: client.wire,
      nextBodyVisible: client.visible.includes('Tresc kolejnego listu.'),
    }, {
      ok: true,
      cancellations: 0,
      commands: ['przeczytaj list 1', '', 'q'],
      nextBodyVisible: false,
    });
    if (result.ok) assert.deepEqual(result.value.letter.body, ['', 'Syntetyczna tresc.']);
  } finally {
    transport.dispose();
  }
});

test('puste Enter gracza przechodzi raz i pozostaje zgodne z odczytem pluginu', async () => {
  const client = new PagerClient();
  const { transport, pager, cancellations } = setup(client, 500, 1000);
  let locked = true;
  let settled = false;
  transport.setGagPredicate(() => locked);
  const operation = settle(pager.readLetter(1));
  void operation.then(() => { settled = true; });
  try {
    await waitFor(() => client.wire.includes('przeczytaj list 1'), 'komenda odczytu przed pustym Enter');
    feedLetter(client, false);
    transport.confirmPagerOpen();
    await client.api.command.send('', true);
    await drain();
    locked = !settled;

    feedNextLetter(client);
    await waitFor(() => client.wire.includes('q'), 'q po pustym Enter');
    client.fire('> ', 'prompt');
    await waitFor(() => settled, 'koniec odczytu po pustym Enter');
    locked = false;
    const result = await operation;
    assert.deepEqual({
      ok: result.ok,
      cancellations: cancellations(),
      commands: client.wire,
      echoes: client.wireEcho,
      nextBodyVisible: client.visible.includes('Tresc kolejnego listu.'),
    }, {
      ok: true,
      cancellations: 0,
      commands: ['przeczytaj list 1', '', 'q'],
      echoes: [false, true, false],
      nextBodyVisible: false,
    });
  } finally {
    transport.dispose();
  }
});

test('odlozone puste advance jest scalone bez przejecia i dodatkowej wysylki', async () => {
  const client = new PagerClient();
  const { transport, pager, cancellations } = setup(client, 500, 1000);
  let locked = true;
  let settled = false;
  transport.setGagPredicate(() => locked);
  const operation = settle(pager.readLetter(1));
  void operation.then(() => { settled = true; });
  try {
    await waitFor(() => client.wire.includes('przeczytaj list 1'), 'komenda odczytu przed odlozonym Enter');
    await client.api.command.send('', true);
    assert.equal(transport.modalQueueLength, 1, 'puste wejscie czeka na rozpoznanie pagera');
    feedLetter(client, false);
    transport.confirmPagerOpen();
    await drain();
    locked = !settled;

    feedNextLetter(client);
    await waitFor(() => client.wire.includes('q'), 'q po scaleniu advance');
    client.fire('> ', 'prompt');
    await waitFor(() => settled, 'koniec odczytu po scaleniu advance');
    locked = false;
    const result = await operation;
    assert.deepEqual({
      ok: result.ok,
      cancellations: cancellations(),
      commands: client.wire,
      queued: transport.modalQueueLength,
      nextBodyVisible: client.visible.includes('Tresc kolejnego listu.'),
    }, {
      ok: true,
      cancellations: 0,
      commands: ['przeczytaj list 1', 'q'],
      queued: 0,
      nextBodyVisible: false,
    });
  } finally {
    transport.dispose();
  }
});

for (const closeCommand of ['q', 'x'] as const) {
  test(`pager bez jawnego promptu: wczesne ${closeCommand} gracza jest jedynym zamknieciem`, async () => {
    const client = new PagerClient();
    const { transport, pager } = setup(client);
    const operation = pager.readLetter(1);
    const cancelled = assert.rejects(operation, /operacja anulowana/);
    await client.api.command.send(closeCommand, true);
    await cancelled;
    transport.endModal();

    assert.deepEqual(client.wire, [closeCommand]);
    assert.deepEqual(client.wireEcho, [true]);

    // Opozniona odpowiedz serwera nie moze wznowic odczytu ani wyslac kopii q/x.
    feedLetter(client, false);
    client.fire(PAGER_PROMPT);
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(client.wire, [closeCommand]);
    assert.deepEqual(client.wireEcho, [true]);
    transport.dispose();
  });
}

test('pager bez jawnego promptu: odlozone r trafia do gry bez automatycznego q', async () => {
  const client = new PagerClient();
  const { transport, pager } = setup(client);
  const operation = pager.readLetter(1);
  const cancelled = assert.rejects(operation, /operacja anulowana/);
  await client.api.command.send('r', true);
  feedLetter(client, false);
  await waitFor(() => client.wire.includes('r'), 'r po ciszy');
  await cancelled;
  transport.endModal();

  assert.equal(client.wire.filter((line) => line === 'r').length, 1);
  assert.ok(!client.wire.includes('q'));
  assert.ok(!client.wire.includes('x'));
  transport.dispose();
});

test('pager: odrzucenie automatycznego q konczy operacje i pozwala graczowi ponowic', async () => {
  const client = new PagerClient();
  client.reject = 'q';
  const { transport, pager } = setup(client);
  const operation = pager.readLetter(1);
  feedLetter(client, true);
  await assert.rejects(operation, /syntetyczne odrzucenie: q/);
  transport.endModal();

  assert.deepEqual(client.fire('Pozna tresc.'), { text: 'Pozna tresc.' });
  const nextSession = transport.openSession();
  nextSession.close();
  client.reject = null;
  await client.api.command.send('q', true);
  assert.equal(client.wire.filter((line) => line === 'q').length, 1);
  assert.equal(client.wireEcho.at(-1), true);
  client.fire('> ', 'prompt');
  const session = transport.openSession();
  session.close();
  transport.dispose();
});

test('pager: odrzucenie bezposredniego q gracza nie blokuje ponowienia', async () => {
  const client = new PagerClient();
  const transport = new DargothTransport(client.api);
  transport.setOnline(true);
  transport.subscribe(() => {});
  transport.beginModal({
    pager: { onUserCommand: () => transport.setPlayerMailMode(true), onCommandDropped: () => {} },
  });
  client.fire(PAGER_PROMPT);
  client.reject = 'q';
  await assert.rejects(client.api.command.send('q', true), /syntetyczne odrzucenie: q/);
  await new Promise((resolve) => setImmediate(resolve));
  transport.endModal();

  client.reject = null;
  await client.api.command.send('q', true);
  assert.deepEqual(client.wire, ['q']);
  assert.deepEqual(client.wireEcho, [true]);
  transport.dispose();
});

test('pager: zwrot listu bez zwyklego promptu pozwala recznie zamknac i kontynuowac', async () => {
  const client = new PagerClient();
  const { transport, pager } = setup(client, 1000);
  const operation = pager.readLetter(1);
  feedLetter(client, true);
  await waitFor(() => client.wire.includes('q'), 'automatyczne q');
  const result = await operation;
  transport.endModal();

  assert.equal(result.letter.body.join('\n').trim(), 'Syntetyczna tresc.');
  assert.equal(client.hook, null);
  await client.api.command.send('q', true);
  assert.deepEqual(client.wire.filter((line) => line === 'q' || line === 'x'), ['q', 'q']);
  client.fire('> ', 'prompt');
  const session = transport.openSession();
  session.close();
  transport.dispose();
});

test('pager: krotki timeout nie uniewaznia listu zwroconego po ciszy', async () => {
  const client = new PagerClient();
  const { transport, pager } = setup(client, 20);
  const operation = pager.readLetter(1);
  feedLetter(client, true);
  await waitFor(() => client.wire.includes('q'), 'automatyczne q');
  const result = await operation;
  transport.endModal();

  assert.equal(result.letter.body.join('\n').trim(), 'Syntetyczna tresc.');
  await client.api.command.send('x', true);
  assert.deepEqual(client.wire.filter((line) => line === 'q' || line === 'x'), ['q', 'x']);
  client.fire('> ', 'prompt');
  const session = transport.openSession();
  session.close();
  transport.dispose();
});

test('pager: odrzucenie akcji po potwierdzeniu pagera konczy tylko te operacje', async () => {
  const client = new PagerClient();
  client.reject = 'f Corge';
  const { transport, pager } = setup(client);
  const operation = pager.forwardLetter(1, 'Corge');
  feedLetter(client, true);
  await assert.rejects(operation, /syntetyczne odrzucenie: f Corge/);

  assert.deepEqual(client.fire('Pozna tresc.'), { text: 'Pozna tresc.' });
  const session = transport.openSession();
  session.close();
  transport.dispose();
});

test('pager: odrzucenie przed odpowiedzia serwera nie zgaduje otwartego pagera', async () => {
  const client = new PagerClient();
  client.reject = 'przeczytaj list 1';
  const { transport, pager } = setup(client);
  await assert.rejects(pager.readLetter(1), /syntetyczne odrzucenie: przeczytaj list 1/);

  assert.deepEqual(client.wire, []);
  transport.dispose();
});
