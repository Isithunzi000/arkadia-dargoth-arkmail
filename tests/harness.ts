/**
 * Wspolny harness integracyjny (happy-dom + FakeApi + prawdziwy index.ts).
 * Uzywany przez pagination.test.ts i cache.test.ts. NIE jest testem sam
 * w sobie (nazwa bez .test.) - node --test go nie odpala.
 */
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { IDBFactory } from 'fake-indexeddb';

import type PluginApi from 'plugin-api';
import { init, destroy, WIDE_MIN_WIDTH } from '../src/arkmail/index';
import { IndexedDbStorageDriver } from '../src/arkmail/adapters/storageDriver';
import type { ArchiveLetter } from '../src/arkmail/core/archive';
import type { MailBox } from '../src/arkmail/core/protocol/types';

export type TriggerCb = (line: { text: string }, matches: unknown, type: string) => unknown;
export type HookCb = (command: string, echo: boolean) => string | null | undefined;

export class FakeApi {
  sent: string[] = [];
  triggerCb: TriggerCb | null = null;
  hookCb: HookCb | null = null;
  inputHookCb: HookCb | null = null;
  emitted: { event: string; args: unknown[] }[] = [];
  shown: unknown[] = [];
  popupConfig: {
    createContent: () => Promise<unknown>;
    headerActions?: { querySelector(s: string): unknown; querySelectorAll(s: string): unknown[] } | null;
  } | null = null;
  popupCloseCallback: (() => void) | null = null;

  closePopup(): void {
    this.popupCloseCallback?.();
  }
  /** Zarejestrowane nasluchy zdarzen klienta (Fala 13a: gmcp.mail.state). */
  eventListeners = new Map<string, Array<(payload: unknown) => void>>();
  /** Historia update'ow klawisza stopki (Fala 14d: badge '(u/n)'). */
  footerUpdates: Array<{ label?: string }> = [];
  /** Historia podswietlen stopki (setFooterButtonState). */
  footerStates: Array<{ state: string; highlighted: boolean }> = [];
  /** Linie stlumione przez trigger pluginu (zwrot null = gag, Fala 16j). */
  gagged: string[] = [];
  /** Flagi echa wysylek, rownolegle do sent (Fala 28h: compose/zwierze
   *  wysylaja z echem, reszta bez). */
  sentEcho: boolean[] = [];
  characterName: string | null = 'Foo';
  characterListeners = new Set<(name: string | null) => void>();
  sendImpl: ((command: string) => Promise<void>) | null = null;
  headerActions: { querySelector(s: string): unknown; querySelectorAll(s: string): unknown[] } | null = null;
  headerUpdates = 0;

  setCharacter(name: string | null): void {
    this.characterName = name;
    for (const listener of [...this.characterListeners]) listener(name);
  }

  readonly api = {
    command: {
      send: (command: string, echo?: boolean): Promise<void> => {
        const observed = this.inputHookCb?.(command, echo ?? false);
        if (observed === null) return Promise.resolve();
        const observedCommand = typeof observed === 'string' ? observed : command;
        const hooked = this.hookCb?.(observedCommand, echo ?? false);
        if (hooked === null) return Promise.resolve();
        const delivered = typeof hooked === 'string' ? hooked : observedCommand;
        this.sent.push(delivered);
        this.sentEcho.push(echo ?? false);
        return this.sendImpl?.(delivered) ?? Promise.resolve();
      },
      addSuggestions: () => {},
      removeSuggestions: () => {},
    },
    triggers: {
      register: (_pattern: unknown, cb: TriggerCb, _tag?: string) => {
        this.triggerCb = cb;
        return { id: 'trig-1' };
      },
      remove: () => {},
      removeByTag: () => {},
    },
    commandHooks: {
      register: (cb: HookCb, priority?: number) => {
        if (priority === 101) {
          this.inputHookCb = cb;
          return 'input-hook';
        }
        this.hookCb = cb;
        return 'hook-1';
      },
      unregister: (id: string) => {
        if (id === 'input-hook') {
          this.inputHookCb = null;
          return true;
        }
        this.hookCb = null;
        return true;
      },
    },
    character: {
      getName: () => this.characterName,
      onChange: (listener: (name: string | null) => void) => {
        this.characterListeners.add(listener);
        return () => this.characterListeners.delete(listener);
      },
    },
    notifications: {
      show: (options: unknown) => {
        this.shown.push(options);
        return { dismiss: () => {}, update: () => {}, repeat: () => {} };
      },
    },
    events: {
      on: (event: string, cb: (payload: unknown) => void) => {
        const arr = this.eventListeners.get(event) ?? [];
        arr.push(cb);
        this.eventListeners.set(event, arr);
      },
      off: (event: string, cb: (payload: unknown) => void) => {
        const arr = this.eventListeners.get(event) ?? [];
        this.eventListeners.set(event, arr.filter((listener) => listener !== cb));
      },
      emit: (event: string, ...args: unknown[]) => {
        this.emitted.push({ event, args });
      },
    },
    aliases: {
      register: () => 'alias-1',
      remove: () => {},
    },
    people: {
      subscribe: () => () => {},
      getAll: () => [],
    },
    ui: {
      registerPersistentPopup: async (cfg: {
        createContent: () => Promise<unknown>;
        headerActions?: { querySelector(s: string): unknown; querySelectorAll(s: string): unknown[] } | null;
      }) => {
        this.popupConfig = cfg;
        this.headerActions = cfg.headerActions ?? null;
        return {
          id: 'arkmail',
          isOpen: false,
          wasRestored: false,
          isPinned: false,
          element: null,
          open: async () => {},
          close: async () => {},
          onClose: (cb: () => void) => {
            this.popupCloseCallback = cb;
          },
          setTitle: () => {},
          setBody: () => {},
          setPinned: () => {},
          setHeaderActions: (actions: { querySelector(s: string): unknown; querySelectorAll(s: string): unknown[] } | null) => {
            this.headerActions = actions;
            this.headerUpdates++;
          },
        };
      },
      addPopupMenuEntry: () => ({ remove: () => {} }),
      registerFooterButton: (_id: string, _cfg: unknown) => ({
        update: (u: { label?: string }) => {
          this.footerUpdates.push(u);
        },
        remove: () => {},
      }),
      setFooterButtonState: (state: string, highlighted: boolean) => {
        this.footerStates.push({ state, highlighted });
      },
    },
  } as unknown as PluginApi;

  fire(text: string, cls = ''): void {
    const ret = this.triggerCb?.({ text }, null, cls);
    if (ret === null) this.gagged.push(text); // Fala 16j: null = gag linii
  }

  /** Wystrzelenie zdarzenia klienta do nasluchow pluginu (np. gmcp.mail.state). */
  fireEvent(event: string, payload: unknown): void {
    for (const cb of this.eventListeners.get(event) ?? []) cb(payload);
  }
}

export interface Harness {
  f: FakeApi;
  content: {
    querySelector(s: string): unknown;
    querySelectorAll(s: string): unknown[];
  };
  window: Window;
  waitFor(pred: () => boolean, what: string): Promise<void>;
}

let previousIndexedDB: IDBFactory | undefined;
let previousResizeObserver: unknown;

export async function startHarness(
  options: {
    archive?: ArchiveLetter[];
    notifyEnabled?: boolean;
    autoRefreshEnabled?: boolean;
    indexMeta?: Partial<Record<MailBox, string>>;
    archiveGaps?: Partial<Record<MailBox, string[]>>;
    // Krok 6: lokalne usuwanie aliasu - prologi ksiazki adresowej.
    aliases?: { name: string; targets: string[] }[];
    peopleBook?: string[];
    groups?: { name: string; members: string[] }[];
    // Fala 27: true = pominac domyslne uzbrojenie bramy po init
    // (symulacja install/enable pluginu W GRZE - sygnaly obecnosci
    // przeminely, zanim plugin zdazyl sie zaladowac).
    skipArm?: boolean;
    /** Symuluje ResizeObserver i od razu ustawia szeroki albo waski popup. */
    wide?: boolean;
  } = {},
): Promise<Harness> {
  const window = new Window();
  (globalThis as { document?: unknown }).document = window.document;
  previousIndexedDB = globalThis.indexedDB;
  globalThis.indexedDB = new IDBFactory();
  const resizeGlobal = globalThis as { ResizeObserver?: unknown };
  previousResizeObserver = resizeGlobal.ResizeObserver;
  if (options.wide !== undefined) {
    resizeGlobal.ResizeObserver = class {
      constructor(private readonly callback: (entries: Array<{ contentRect: { width: number } }>) => void) {}
      observe(): void {
        this.callback([{ contentRect: { width: options.wide ? WIDE_MIN_WIDTH + 100 : WIDE_MIN_WIDTH - 100 } }]);
      }
      disconnect(): void {}
    };
  }
  if (options.archive || options.notifyEnabled !== undefined || options.autoRefreshEnabled !== undefined || options.indexMeta || options.archiveGaps || options.aliases || options.peopleBook || options.groups) {
    const seed = new IndexedDbStorageDriver(globalThis.indexedDB);
    if (options.archive) {
      await seed.putLetters(
        'foo',
        Object.fromEntries(options.archive.map((letter) => [letter.id, JSON.stringify(letter)])),
      );
    }
    if (options.notifyEnabled !== undefined) {
      await seed.put('arkmail.foo.powiadomienia', JSON.stringify(options.notifyEnabled));
    }
    if (options.autoRefreshEnabled !== undefined) {
      await seed.put('arkmail.foo.automatyczne-odswiezanie', JSON.stringify(options.autoRefreshEnabled));
    }
    if (options.indexMeta) {
      await seed.put('arkmail.foo.indeks', JSON.stringify(options.indexMeta));
    }
    if (options.archiveGaps) {
      await seed.put('arkmail.foo.luki-archiwum', JSON.stringify(options.archiveGaps));
    }
    if (options.aliases) {
      await seed.put('arkmail.foo.aliasy-importowane', JSON.stringify(options.aliases));
    }
    if (options.peopleBook) {
      await seed.put('arkmail.foo.osoby', JSON.stringify(options.peopleBook));
    }
    if (options.groups) {
      await seed.put('arkmail.foo.grupy-kontaktow', JSON.stringify(options.groups));
    }
    await seed.close();
  }
  const f = new FakeApi();
  f.characterName = 'Foo';
  await init(f.api);
  // Fala 25 (blad 3): brama gry - transport pluginu startuje rozbrojony
  // i uzbraja sie WYLACZNIE sygnalami obecnosci w grze. Kazdy test
  // harnessu symuluje gracza w grze, wiec po init oddajemy ten sygnal,
  // inaczej zadna komenda pluginu nie wyszlaby na zadna skrzynke.
  if (!options.skipArm) f.fireEvent('gmcp.char.info', { name: 'Foo' });
  const content = (await f.popupConfig!.createContent()) as Harness['content'];
  const tick = () => new Promise((r) => setImmediate(r));
  const waitFor = async (pred: () => boolean, what: string) => {
    for (let i = 0; i < 500; i++) {
      if (pred()) return;
      await tick();
    }
    assert.fail(`timeout: ${what}`);
  };
  return { f, content, window, waitFor };
}

export async function stopHarness(): Promise<void> {
  await destroy();
  delete (globalThis as { document?: unknown }).document;
  if (previousIndexedDB === undefined) delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  else globalThis.indexedDB = previousIndexedDB;
  const resizeGlobal = globalThis as { ResizeObserver?: unknown };
  if (previousResizeObserver === undefined) delete resizeGlobal.ResizeObserver;
  else resizeGlobal.ResizeObserver = previousResizeObserver;
}

/** Wspolny prolog: powiadomienie -> listing 3 listow (obciety) -> puste nieprzeczytane. */
export async function loadTruncatedBox(h: Harness): Promise<void> {
  const { f, waitFor, content } = h;
  f.fire(' [ POCZTA ] Masz nowa poczte od Foo.');
  await waitFor(() => f.sent.includes('listy odebrane'), 'komenda listy odebrane');
  f.fire('Listy odebrane (prezentowane jest pierwsze 50):', 'mail');
  f.fire(' 3. *R* Temat: najstarszy', 'mail');
  f.fire('Nadawca: Foo                        Nd, 22 VIII 1999, 01:15:04', 'mail');
  f.fire(' 2. *R* Temat: srodkowy', 'mail');
  f.fire('Nadawca: Foo                        Pn, 23 VIII 1999, 02:20:05', 'mail');
  f.fire(' 1. *R* Temat: najnowszy', 'mail');
  f.fire('Nadawca: Corge                       Wt, 24 VIII 1999, 00:11:12', 'mail');
  f.fire('> ', 'prompt');
  await waitFor(() => f.sent.includes('listy nieprzeczytane'), 'komenda listy nieprzeczytane');
  f.fire('Nie masz zadnych nieprzeczytanych listow.', 'mail');
  await waitFor(() => !!content.querySelector('.arkmail-older'), 'przycisk Wczytaj starsze');
  // Fala 13a: koniec prologu = sesja ZAMKNIETA. Sam przycisk pojawia sie
  // juz po listingu odebranych (przed koncem fetchu nieprzeczytanych),
  // wiec czekamy tez na znikniecie paska busy - inaczej test łapal
  // chwile, gdy blokada sesji jeszcze stoi (wyscig mikrozadan).
  await waitFor(() => ((content.querySelector('.arkmail-busy') as { textContent?: string | null } | null)?.textContent ?? 'missing') === '', 'koniec sesji prologu');
}

export const queryUi = (h: Harness, selector: string): unknown => {
  const inContent = h.content.querySelector(selector);
  if (inContent) return inContent;
  const root = h.f.headerActions as unknown as {
    matches(selector: string): boolean;
    querySelector(selector: string): unknown;
  } | null;
  if (root?.matches(selector)) return root;
  return root?.querySelector(selector) ?? null;
};

export const click = (h: Harness, selector: string): void =>
  (queryUi(h, selector) as { dispatchEvent(e: unknown): void }).dispatchEvent(
    new h.window.Event('click'),
  );

/** Klik w pierwszy element pasujacy do selektora o DOKLADNIE takiej tresci. */
export const clickText = (h: Harness, selector: string, text: string): void => {
  const el = Array.from(h.content.querySelectorAll(selector)).find(
    (e) => (e as { textContent?: string }).textContent === text,
  ) as { dispatchEvent(e: unknown): void };
  el.dispatchEvent(new h.window.Event('click'));
};

/**
 * Napedza pelny przebieg indeksacji 4 skrzynek (indexAllBoxes) do konca.
 * Dla kazdej skrzynki (kolejnosc stala: odebrane, nieprzeczytane,
 * wyslane, niewyslane) czeka na NOWA komende "listy <skrzynka>" (liczona
 * od chwili wywolania, wiec wczesniejsze listingi nie myla rachunku)
 * i odpowiada zadanymi liniami + promptem. Domyslna odpowiedz: pusta
 * skrzynka ("Nie masz zadnych ... listow."). Odpowiedzi podawac tak,
 * zeby przebieg byl kompletny: listing bez suffixu uciecia albo pusta
 * skrzynka (listing uciety wymagalby kotwic paginacji).
 */
export async function driveIndexAll(
  h: Harness,
  answers?: Partial<
    Record<'odebrane' | 'nieprzeczytane' | 'wyslane' | 'niewyslane', string[]>
  >,
): Promise<void> {
  const { f } = h;
  const boxes = ['odebrane', 'nieprzeczytane', 'wyslane', 'niewyslane'] as const;
  const emptyLine: Record<(typeof boxes)[number], string> = {
    odebrane: 'Nie masz zadnych odebranych listow.',
    nieprzeczytane: 'Nie masz zadnych nieprzeczytanych listow.',
    wyslane: 'Nie masz zadnych wyslanych listow.',
    niewyslane: 'Nie masz zadnych niewyslanych listow.',
  };
  const base = new Map(boxes.map((b) => [b, f.sent.filter((c) => c === `listy ${b}`).length]));
  for (const box of boxes) {
    const want = base.get(box)! + 1;
    await waitRt(
      () => f.sent.filter((c) => c === `listy ${box}`).length >= want,
      `indeksacja: listing ${box}`,
    );
    const lines = answers?.[box] ?? [emptyLine[box]];
    for (const line of lines) f.fire(line, 'mail');
    f.fire('> ', 'prompt');
  }
}

/** waitFor w czasie rzeczywistym (pacing petli to setTimeout, nie setImmediate). */
export async function waitRt(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 240; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`timeout(rt): ${what}`);
}

export const notifyText = (f: FakeApi, fragment: string): boolean =>
  f.shown.some((o) => {
    const n = o as { text?: string; title?: string };
    return `${n.title ?? ''} ${n.text ?? ''}`.includes(fragment);
  });

/** Tekst elementu (happy-dom) albo ''. */
export const textOf = (h: Harness, selector: string): string =>
  String((queryUi(h, selector) as { textContent?: string } | null)?.textContent ?? '');
