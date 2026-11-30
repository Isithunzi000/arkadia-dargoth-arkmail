/**
 * Formularz compose z polem UDW (sekcja 3.3 planu).
 *
 * Kontrakt:
 *  - formularz ma niezalezne pole "UDW (opcjonalnie)" z podpowiedziami
 *    jak DW; draft przetrwa rerender i zmiane zakladki;
 *  - Wyczysc pola listu, replyTo(), writeTo(), clearCompose(),
 *    composeClearSeq i sukces wysylki obejmuja rowniez UDW; zwykla
 *    odpowiedz czysci UDW, aby nie zostawic ukrytych odbiorcow;
 *  - applyReplyPrefill przenosi prefill.udw, a snapshot przed
 *    asynchronicznym prefillem chroni takze UDW przed nadpisaniem;
 *  - wysylka przekazuje UDW do handlera; handler rozwija grupe,
 *    zachowuje surowa wartosc, ostrzega advisory i nie czysci szkicu
 *    przy bledzie (retry bez duplikatu sesji).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';

import { mountMailUi, type MailUiHandlers } from '../src/arkmail/ui/render';
import { MailUiStore } from '../src/arkmail/ui/store';
import type { LetterContent } from '../src/arkmail/core/session/pager';
import { notifyText, startHarness, stopHarness, waitRt } from './harness';

const window = new Window();
const document = window.document;

const READY = 'Wpisz ~?, zeby uzyskac pomoc, lub **, by zakonczyc edycje.';

const HANDLERS: MailUiHandlers = {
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
};

function mount(store: MailUiStore, handlers: Partial<MailUiHandlers> = {}) {
  const container = document.createElement('div');
  const calls: { name: string; args: unknown[] }[] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) =>
      calls.push({ name, args });
  const off = mountMailUi(container as unknown as HTMLElement, store, {
    ...HANDLERS,
    onOpenLetter: rec('open'),
    onSendCompose: rec('send'),
    ...handlers,
  });
  return { container, calls, off };
}

const click = (el: unknown) =>
  (el as { dispatchEvent(e: unknown): void }).dispatchEvent(new window.Event('click'));

const setVal = (container: unknown, f: string, v: string) => {
  const el = (container as { querySelector(s: string): unknown }).querySelector(
    `[data-field="${f}"]`,
  ) as { value: string; dispatchEvent(e: unknown): void } | null;
  assert.ok(el, `pole ${f} istnieje`);
  el.value = v;
  el.dispatchEvent(new window.Event('input'));
};

const val = (container: unknown, f: string): string =>
  ((container as { querySelector(s: string): unknown }).querySelector(
    `[data-field="${f}"]`,
  ) as { value: string } | null)?.value ?? '(brak pola)';

const LETTER: LetterContent = {
  number: 3,
  from: 'Corge',
  subject: 'Perly',
  to: 'Gracz',
  cc: 'Waldo',
  bcc: 'Fred',
  date: null,
  body: ['czesc'],
};

// --- formularz i draft ---------------------------------------------------------------

test('formularz: pole UDW (opcjonalnie) istnieje z etykieta i identyfikatorem', () => {
  const s = new MailUiStore({ tab: 'napisz' });
  const { container, off } = mount(s);
  const input = container.querySelector('[data-field="udw"]') as unknown as HTMLInputElement;
  assert.ok(input, 'pole udw istnieje');
  assert.equal(input.id, 'arkmail-compose-udw', 'identyfikator pola');
  const labels = Array.from(
    container.querySelectorAll('label') as unknown as Array<{ getAttribute(n: string): string | null; textContent: string }>,
  )
    .filter((l) => l.getAttribute('for') === input.id);
  assert.equal(labels.length, 1, 'dokladnie jeden label');
  assert.equal(labels[0]!.textContent, 'UDW (opcjonalnie)');
  off();
});

test('formularz: draft UDW przetrwa rerender i zmiane zakladki', () => {
  const s = new MailUiStore({ tab: 'napisz' });
  const { container, off } = mount(s);
  setVal(container, 'udw', 'Waldo, Fred');
  s.setTab('listy');
  s.setTab('napisz');
  assert.equal(val(container, 'udw'), 'Waldo, Fred', 'draft po zmianie zakladki');
  s.setCompose({ width: 80 });
  assert.equal(val(container, 'udw'), 'Waldo, Fred', 'draft po rerenderze');
  off();
});

test('formularz: Wyczysc pola listu czysci takze UDW', () => {
  const s = new MailUiStore({ tab: 'napisz' });
  const { container, off } = mount(s);
  setVal(container, 'udw', 'Waldo');
  const clear = container.querySelector('.arkmail-compose-clear');
  assert.ok(clear, 'przycisk Wyczysc istnieje');
  click(clear);
  click(clear);
  assert.equal(val(container, 'udw'), '', 'UDW wyczyszczone');
  off();
});

test('formularz: composeClearSeq czysci takze UDW', () => {
  const s = new MailUiStore({ tab: 'napisz' });
  const { container, off } = mount(s);
  setVal(container, 'udw', 'Waldo');
  s.clearCompose();
  assert.equal(val(container, 'udw'), '', 'UDW wyczyszczone sygnalem ze store');
  off();
});

test('formularz: zwykla odpowiedz czysci UDW z poprzedniego szkicu', () => {
  const s = new MailUiStore();
  const { container, off } = mount(s);
  s.setTab('napisz');
  setVal(container, 'udw', 'Ukryty');
  s.openLetter('odebrane', LETTER);
  const reply = container.querySelector('.arkmail-reply') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  assert.ok(reply, 'przycisk Odpowiedz istnieje');
  click(reply);
  assert.equal(val(container, 'udw'), '', 'zwykla odpowiedz nie niesie UDW');
  assert.equal(val(container, 'adresat'), 'Corge');
  off();
});

test('formularz: writeTo z ksiazki adresowej czysci UDW', () => {
  const s = new MailUiStore();
  const { container, off } = mount(s);
  s.setTab('napisz');
  setVal(container, 'udw', 'Ukryty');
  s.setPeople(['Waldo']);
  s.setTab('kontakty');
  const write = container.querySelector('[data-book-write]') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  assert.ok(write, 'przycisk Napisz przy osobie');
  click(write);
  assert.equal(val(container, 'adresat'), 'Waldo');
  assert.equal(val(container, 'udw'), '', 'writeTo czysci UDW');
  off();
});

test('formularz: odpowiedz wszystkim przenosi bcc do UDW (zakres all)', () => {
  const s = new MailUiStore({ characterName: 'Gracz' });
  const { container, off } = mount(s);
  s.openLetter('odebrane', LETTER);
  const replyAll = container.querySelector('.arkmail-reply-all') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(replyAll);
  const proceed = container.querySelector('.arkmail-reply-all-continue') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  assert.ok(proceed, 'przycisk kontynuacji panelu');
  click(proceed);
  assert.equal(val(container, 'adresat'), 'Corge', 'nadawca jako adresat');
  assert.equal(val(container, 'dw'), 'Waldo', 'DW z cc');
  assert.equal(val(container, 'udw'), 'Fred', 'bcc przeniesione do UDW');
  off();
});

test('formularz: zakres Tylko DW ignoruje bcc i czysci UDW', () => {
  const s = new MailUiStore();
  const { container, off } = mount(s);
  s.openLetter('odebrane', LETTER);
  const replyAll = container.querySelector('.arkmail-reply-all') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(replyAll);
  const scopeCc = container.querySelector('[data-reply-scope="cc"]') as unknown as {
    checked: boolean;
    dispatchEvent(e: unknown): void;
  };
  assert.ok(scopeCc, 'zakres Tylko DW w panelu');
  scopeCc.checked = true;
  scopeCc.dispatchEvent(new window.Event('change'));
  const proceed = container.querySelector('.arkmail-reply-all-continue') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(proceed);
  assert.equal(val(container, 'adresat'), 'Waldo');
  assert.equal(val(container, 'udw'), '', 'Tylko DW nie niesie UDW');
  off();
});

test('formularz: prefill asynchroniczny odrzuca nadpisanie zmienionego UDW', () => {
  const s = new MailUiStore();
  let applyPrefill: ((prefill: unknown) => boolean) | null = null;
  const { container, off } = mount(s, {
    onReplyAllArchive: (_id, _scope, apply) => {
      applyPrefill = apply as (prefill: unknown) => boolean;
    },
  });
  s.openLetter('odebrane', LETTER, undefined, 'rekord-1');
  const replyAll = container.querySelector('.arkmail-reply-all') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(replyAll);
  const proceed = container.querySelector('.arkmail-reply-all-continue') as unknown as {
    dispatchEvent(e: unknown): void;
  };
  click(proceed);
  assert.ok(applyPrefill, 'sciezka archiwum przechwycila apply');
  // Gracz edytuje UDW zanim nadejdzie odpowiedz odczytu.
  s.setTab('napisz');
  setVal(container, 'udw', 'Reczny');
  const accepted = (applyPrefill as (p: unknown) => boolean)({
    adresat: 'Corge',
    dw: 'Waldo',
    udw: 'Fred',
  });
  assert.equal(accepted, false, 'zmieniony draft blokuje nadpisanie');
  assert.equal(val(container, 'udw'), 'Reczny', 'reczne UDW zostaje');
  off();
});

test('formularz: wysylka przekazuje UDW do handlera', () => {
  const s = new MailUiStore({ tab: 'napisz' });
  const { container, calls, off } = mount(s);
  setVal(container, 'adresat', 'Corge');
  setVal(container, 'temat', 'Perly');
  setVal(container, 'udw', 'Waldo, Fred');
  setVal(container, 'tresc', 'czesc');
  click(container.querySelector('.arkmail-send'));
  const send = calls.find((c) => c.name === 'send');
  assert.ok(send, 'handler wysylki wywolany');
  const inputArgs = send!.args[0] as { udw?: string; adresat: string };
  assert.equal(inputArgs.udw, 'Waldo, Fred', 'UDW w argumencie handlera');
  off();
});

// --- handler (prawdziwy index.ts) ----------------------------------------------------

/** Przechwytuje prawdziwe handlery z index.ts (wzorzec sendGuard). */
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

const SEND = (over: Record<string, unknown> = {}) =>
  ({
    adresat: 'Corge',
    temat: 'Perly',
    dw: '',
    udw: '',
    tresc: 'czesc',
    linie: ['czesc'],
    ...over,
  }) as Parameters<MailUiHandlers['onSendCompose']>[0];

/** Steruje szczesliwa sciezka edytora az po gotowosc (bez UDW). */
async function driveToReady(h: Awaited<ReturnType<typeof startHarness>>) {
  await h.waitFor(() => h.f.sent.includes('napisz list'), 'start edytora');
  h.f.fire('Adresat: Temat: DW: ', 'mail');
  h.f.fire(READY, 'mail');
}

test('handler: UDW leci jedna surowa komenda ~udw po gotowosci, tresc po potwierdzeniu', async () => {
  const { h, handlers, restore } = await startWithCaptured();
  try {
    handlers.onSendCompose(SEND({ udw: 'Waldo ,  Fred,WALDO' }));
    await driveToReady(h);
    await h.waitFor(() => h.f.sent.includes('~udw Waldo ,  Fred,WALDO'), 'surowa komenda ~udw');
    assert.equal(h.f.sent.filter((c) => c.startsWith('~udw')).length, 1, 'dokladnie jedna komenda ~udw');
    assert.ok(!h.f.sent.includes('czesc'), 'tresc nie wyprzedza potwierdzenia');
    h.f.fire('Imiona dodane do listy UDW.', 'mail');
    await h.waitFor(() => h.f.sent.includes('**'), 'tresc i ** po potwierdzeniu');
    const order = [h.f.sent.indexOf('~udw Waldo ,  Fred,WALDO'), h.f.sent.indexOf('czesc'), h.f.sent.indexOf('**')];
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], '~udw < tresc < **');
    h.f.fire('List jest gotowy do wyslania.', 'mail');
    await waitRt(() => notifyText(h.f, 'List zapisany w niewyslanych.'), 'wynik gotowy');
  } finally {
    await restore();
  }
});

test('handler: samo UDW (puste Do) przechodzi walidacje i transakcje', async () => {
  const { h, handlers, restore } = await startWithCaptured();
  try {
    handlers.onSendCompose(SEND({ adresat: '', udw: 'Waldo' }));
    await driveToReady(h);
    await h.waitFor(() => h.f.sent.includes('~udw Waldo'), 'wysylka z samym UDW rusza');
    h.f.fire('Imie dodane do listy UDW.', 'mail');
    await h.waitFor(() => h.f.sent.includes('**'), 'tresc poszla');
    h.f.fire('List jest gotowy do wyslania.', 'mail');
    await waitRt(() => notifyText(h.f, 'List zapisany w niewyslanych.'), 'zapis potwierdzony');
  } finally {
    await restore();
  }
});

test('handler: trzy puste pola odbiorcow odrzuca walidacja', async () => {
  const { h, handlers, restore } = await startWithCaptured();
  try {
    handlers.onSendCompose(SEND({ adresat: '', dw: '', udw: '' }));
    await waitRt(() => notifyText(h.f, 'Podaj adresata.'), 'blokada walidacji');
    assert.ok(!h.f.sent.includes('napisz list'), 'zero komend do serwera');
  } finally {
    await restore();
  }
});

test('handler: advisory wypisuje nieznane imiona takze z UDW', async () => {
  const { h, handlers, restore } = await startWithCaptured();
  try {
    handlers.onSendCompose(SEND({ udw: 'Fred' }));
    await driveToReady(h);
    await h.waitFor(() => h.f.sent.includes('~udw Fred'), 'wysylka rusza');
    assert.ok(
      notifyText(
        h.f,
        'Odbiorcy spoza zapisanej bazy: Corge, Fred. Wysylka bedzie kontynuowana, a serwer zweryfikuje ich nazwy.',
      ),
      'ostrzezenie o imieniu z UDW',
    );
  } finally {
    await restore();
  }
});

test('handler: blad po ~udw zachowuje szkic i pozwala ponowic bez duplikatu sesji', async () => {
  const { h, handlers, restore } = await startWithCaptured();
  try {
    handlers.onSendCompose(SEND({ udw: 'Waldo' }));
    await driveToReady(h);
    await h.waitFor(() => h.f.sent.includes('~udw Waldo'), '~udw wyslane');
    h.f.fire('Nie ma takiego adresata (gracza, aliasu): Waldo.', 'mail');
    await h.waitFor(() => notifyText(h.f, 'Nie ma takiego adresata: Waldo.'), 'blad wskazuje sprawce');
    assert.ok(!notifyText(h.f, 'List zapisany w niewyslanych.'), 'brak pozornego sukcesu');
    // Retry z tym samym UDW: nowa, pojedyncza sesja edytora.
    h.f.sent.length = 0;
    handlers.onSendCompose(SEND({ udw: 'Waldo' }));
    await driveToReady(h);
    await h.waitFor(() => h.f.sent.includes('~udw Waldo'), 'ponowna proba rusza');
    assert.equal(h.f.sent.filter((c) => c === 'napisz list').length, 1, 'jedna sesja edytora');
  } finally {
    await restore();
  }
});
