/**
 * Krok 6: lokalne usuwanie jednego aliasu (sekcja 4 planu).
 * Handler `onDeleteAlias` zmienia wylacznie lokalne lustro aliasow
 * (ALIASES_KEY + importedAliases); people, grupy, archiwum, eksport
 * i transport zostaja nietkniete. Operacja synchroniczna, bez
 * runExclusive i bez komend do gry. Trwalosc potwierdzona przez
 * flush() i ponowne otwarcie tego samego backendu IndexedDB.
 * Imiona syntetyczne (Fred/Grault/Waldo/Corge - dozwolone przez guardy).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ArchiveLetter } from '../src/arkmail/core/archive';
import {
  ALIASES_KEY,
  GROUPS_KEY,
  PEOPLE_KEY,
} from '../src/arkmail/core/addressBook';
import { CharStorage } from '../src/arkmail/adapters/storage';
import { IndexedDbStorageDriver } from '../src/arkmail/adapters/storageDriver';
import type { MailUiHandlers } from '../src/arkmail/ui/render';
import { MailUiStore } from '../src/arkmail/ui/store';
import {
  click,
  notifyText,
  startHarness,
  stopHarness,
  type FakeApi,
  type Harness,
} from './harness';

type Notice = { text?: string; level?: string };

function exactNotice(f: FakeApi, text: string): Notice | undefined {
  return f.shown.map((entry) => entry as Notice).find((entry) => entry.text === text);
}

const storageKeys = async (): Promise<Record<string, string>> => {
  const driver = new IndexedDbStorageDriver();
  try {
    return await driver.loadAll();
  } finally {
    await driver.close();
  }
};

async function startCaptured(seed: {
  aliases?: { name: string; targets: string[] }[];
  peopleBook?: string[];
  groups?: { name: string; members: string[] }[];
  archive?: ArchiveLetter[];
}): Promise<{
  h: Harness;
  handlers: MailUiHandlers;
  store: MailUiStore;
  restore: () => Promise<void>;
}> {
  const renderModule = require('../src/arkmail/ui/render') as {
    mountMailUi: (...args: unknown[]) => unknown;
  };
  const originalMount = renderModule.mountMailUi;
  let handlers: MailUiHandlers | undefined;
  let store: MailUiStore | undefined;
  renderModule.mountMailUi = (container: unknown, currentStore: unknown, currentHandlers: unknown) => {
    handlers = currentHandlers as MailUiHandlers;
    store = currentStore as MailUiStore;
    return originalMount(container, currentStore, currentHandlers);
  };
  const h = await startHarness(seed);
  assert.ok(handlers && store, 'przechwycono prawdziwe handlery i store');
  return {
    h,
    handlers: handlers!,
    store: store!,
    restore: async () => {
      renderModule.mountMailUi = originalMount;
      await stopHarness();
    },
  };
}

const letterFromFred: ArchiveLetter = {
  id: 'a-1',
  box: 'odebrane',
  number: 1,
  party: 'Fred',
  subject: 'zebranie',
  dateRaw: 'Pn, 23 VIII 1999, 02:20:05',
  sortKey: '1999-08-23 02:20:05',
  read: true,
  body: [],
};

const SEED_FULL = {
  aliases: [
    { name: 'zgromadzenie', targets: ['Fred'] },
    { name: 'gildia', targets: ['Grault', 'Fred'] },
  ],
  peopleBook: ['Fred', 'Grault'],
  groups: [{ name: 'Patrol', members: ['Fred'] }],
  archive: [letterFromFred],
};

test('alias delete: zmienia sie wylacznie ALIASES_KEY i importedAliases', async () => {
  const { h, handlers, store, restore } = await startCaptured(SEED_FULL);
  try {
    const before = await storageKeys();
    const peopleBefore = JSON.stringify(store.state.people);
    const groupsBefore = JSON.stringify(store.state.groups);
    const sentBefore = JSON.stringify(h.f.sent);
    const shownBefore = h.f.shown.length;

    handlers.onDeleteAlias?.('zgromadzenie');

    assert.deepEqual(
      store.state.importedAliases,
      [{ name: 'gildia', targets: ['Grault', 'Fred'] }],
      'importedAliases bez usunietego wpisu, kolejnosc zachowana',
    );
    const after = await storageKeys();
    assert.deepEqual(
      JSON.parse(after[`arkmail.foo.${ALIASES_KEY}`] ?? 'null'),
      [{ name: 'gildia', targets: ['Grault', 'Fred'] }],
      'ALIASES_KEY = pozostale aliasy 1:1',
    );
    assert.equal(
      after[`arkmail.foo.${PEOPLE_KEY}`],
      before[`arkmail.foo.${PEOPLE_KEY}`],
      'PEOPLE_KEY identyczny',
    );
    assert.equal(
      after[`arkmail.foo.${GROUPS_KEY}`],
      before[`arkmail.foo.${GROUPS_KEY}`],
      'GROUPS_KEY identyczny',
    );
    assert.equal(JSON.stringify(store.state.people), peopleBefore, 'people identyczne');
    assert.equal(JSON.stringify(store.state.groups), groupsBefore, 'grupy identyczne');
    assert.equal(JSON.stringify(h.f.sent), sentBefore, 'zero komend do gry');
    assert.equal(h.f.shown.length, shownBefore + 1, 'jeden komunikat sukcesu');
    const notice = h.f.shown[shownBefore] as Notice;
    assert.equal(notice.level, 'success');
    assert.match(notice.text ?? '', /zgromadzenie/, 'komunikat wskazuje alias');
    assert.match(notice.text ?? '', /lokalnie/i, 'komunikat wskazuje lokalny zakres');
    assert.match(notice.text ?? '', /serwer/i, 'komunikat wyjasnia brak zmian w grze');
    assert.match(notice.text ?? '', /ksiazce/i, 'komunikat potwierdza zachowanie imion');
  } finally {
    await restore();
  }
});

test('alias delete: usuwany jest tylko dokladnie wybrany wpis (wielkosc liter)', async () => {
  const { handlers, store, restore } = await startCaptured({
    aliases: [
      { name: 'Zgromadzenie', targets: ['Fred'] },
      { name: 'zgromadzenie', targets: ['Grault'] },
    ],
  });
  try {
    handlers.onDeleteAlias?.('zgromadzenie');
    assert.deepEqual(
      store.state.importedAliases,
      [{ name: 'Zgromadzenie', targets: ['Fred'] }],
      'zostaje wpis o innej wielkosci liter, ze swoimi odbiorcami',
    );
  } finally {
    await restore();
  }
});

test('alias delete: brakujaca nazwa jest no-op bez zapisu i bez komunikatu sukcesu', async () => {
  const { h, handlers, store, restore } = await startCaptured(SEED_FULL);
  try {
    const before = await storageKeys();
    const shownBefore = h.f.shown.length;
    handlers.onDeleteAlias?.('nieistnieje');
    assert.equal(store.state.importedAliases.length, 2, 'lustro bez zmian');
    const after = await storageKeys();
    assert.equal(
      after[`arkmail.foo.${ALIASES_KEY}`],
      before[`arkmail.foo.${ALIASES_KEY}`],
      'zapis bez zmian (no-op nie tyka magazynu)',
    );
    assert.equal(h.f.shown.length, shownBefore, 'bez falszywego komunikatu sukcesu');
  } finally {
    await restore();
  }
});

test('alias delete: kontakty pochodne traca mailAlias i zrodlo alias; imie z korespondencji zostaje', async () => {
  const { handlers, store, restore } = await startCaptured({
    aliases: [{ name: 'zgromadzenie', targets: ['Fred', 'Waldo'] }],
    peopleBook: ['Fred', 'Waldo'],
    archive: [letterFromFred],
  });
  try {
    const before = store.state.contacts;
    const fredBefore = before.find((c) => c.name === 'Fred');
    assert.ok(fredBefore?.sources.includes('alias'), 'przed: Fred ma zrodlo alias');
    assert.equal(fredBefore?.mailAlias, 'zgromadzenie', 'przed: mailAlias ustawiony');
    assert.ok(before.some((c) => c.name === 'Waldo'), 'przed: Waldo pochodny z aliasu');

    handlers.onDeleteAlias?.('zgromadzenie');

    const after = store.state.contacts;
    const fredAfter = after.find((c) => c.name === 'Fred');
    assert.ok(fredAfter, 'Fred z korespondencji zostaje w kontaktach');
    assert.ok(!fredAfter!.sources.includes('alias'), 'Fred traci zrodlo alias');
    assert.equal(fredAfter!.mailAlias, undefined, 'mailAlias znika');
    assert.equal(after.some((c) => c.name === 'Waldo'), false,
      'Waldo wylacznie pochodny znika z wyliczonej listy');
    assert.ok(store.state.people.includes('Waldo'), 'imie Waldo zostaje w people');
  } finally {
    await restore();
  }
});

test('alias delete: wspolny odbiorca dwoch aliasow zachowuje powiazanie z pozostalym', async () => {
  const { handlers, store, restore } = await startCaptured({
    aliases: [
      { name: 'zgromadzenie', targets: ['Fred'] },
      { name: 'gildia', targets: ['Fred'] },
    ],
    peopleBook: ['Fred'],
  });
  try {
    handlers.onDeleteAlias?.('zgromadzenie');
    const fred = store.state.contacts.find((c) => c.name === 'Fred');
    assert.equal(fred?.mailAlias, 'gildia', 'powiazanie z drugim aliasem zostaje');
  } finally {
    await restore();
  }
});

test('alias delete: usuniety alias znika jako token podpowiedzi, imiona z people zostaja', async () => {
  const { h, handlers, restore } = await startCaptured({
    aliases: [{ name: 'zgromadzenie', targets: ['Fred', 'Grault'] }],
    peopleBook: ['Fred', 'Grault'],
  });
  try {
    handlers.onDeleteAlias?.('zgromadzenie');
    click(h, '[data-tab="napisz"]');
    const el = h.content.querySelector('[data-field="adresat"]') as HTMLInputElement;
    const type = (value: string): void => {
      el.value = value;
      el.selectionStart = value.length;
      el.selectionEnd = value.length;
      el.dispatchEvent(new h.window.Event('input') as unknown as Event);
    };
    const ghostRest = (): string => {
      const wrap = el.closest('.arkmail-ghost-wrap');
      const rest = wrap?.querySelector('.arkmail-ghost-rest') as { textContent?: string } | null;
      const ghost = wrap?.querySelector('.arkmail-ghost') as { style?: { display: string } } | null;
      if (!ghost || ghost.style?.display === 'none') return '';
      return rest?.textContent ?? '';
    };
    type('zgr');
    assert.equal(ghostRest(), '', 'usuniety alias nie podpowiada jako token');
    type('F');
    assert.equal(ghostRest(), 'red', 'imie Fred z people nadal podpowiada');
    type('G');
    assert.equal(ghostRest(), 'rault', 'imie Grault z people nadal podpowiada');
  } finally {
    await restore();
  }
});

test('alias delete: trwalosc - flush, zamkniecie i ponowne otwarcie tego samego backendu', async () => {
  const { handlers, restore } = await startCaptured(SEED_FULL);
  try {
    handlers.onDeleteAlias?.('zgromadzenie');
    const driver = new IndexedDbStorageDriver();
    const st = await CharStorage.open('Foo', driver, () => {});
    await st.flush();
    await st.close();
    const reopened = await CharStorage.open('Foo', driver, () => {});
    assert.deepEqual(
      reopened.getJSON(ALIASES_KEY),
      [{ name: 'gildia', targets: ['Grault', 'Fred'] }],
      'usuniety wpis nie wraca po ponownym otwarciu',
    );
    assert.deepEqual(
      reopened.getJSON(PEOPLE_KEY),
      ['Fred', 'Grault'],
      'imiona odczytuja sie 1:1',
    );
    await reopened.close();
    await driver.close();
  } finally {
    await restore();
  }
});

test('alias delete: ponowny import przywraca alias istniejacy w grze, bez duplikatow imion', async () => {
  const { h, handlers, store, restore } = await startCaptured(SEED_FULL);
  try {
    handlers.onDeleteAlias?.('zgromadzenie');
    handlers.onImportAliases?.();
    await h.waitFor(() => h.f.sent.includes('aliasy pocztowe'), 'komenda importu aliasow');
    h.f.fire('Posiadasz nastepujace zdefiniowane aliasy pocztowe:', 'mail');
    h.f.fire('\tzgromadzenie: Fred', 'mail');
    h.f.fire('\tgildia: Grault, Fred', 'mail');
    h.f.fire('> ', 'prompt');
    await h.waitFor(
      () => notifyText(h.f, 'Zaimportowano aliasy.'),
      'podsumowanie ponownego importu',
    );
    assert.deepEqual(
      store.state.importedAliases.map((a) => a.name),
      ['zgromadzenie', 'gildia'],
      'lustro przywraca pelny stan z gry',
    );
    assert.deepEqual(store.state.people, ['Fred', 'Grault'],
      'imiona bez duplikatow po ponownym imporcie');
  } finally {
    await restore();
  }
});

test('alias delete: onClearAliases nadal czysci cale lustro', async () => {
  const { h, handlers, store, restore } = await startCaptured(SEED_FULL);
  try {
    handlers.onDeleteAlias?.('zgromadzenie');
    assert.equal(store.state.importedAliases.length, 1, 'jeden wpis przed czyszczeniem');
    handlers.onClearAliases?.();
    assert.equal(store.state.importedAliases.length, 0, 'cale lustro czyste');
    assert.ok(
      exactNotice(h.f, 'Wyczyszczono lokalne lustro aliasow. Aliasy na serwerze zostaly bez zmian.'),
      'dotychczasowy komunikat czyszczenia calego lustra bez zmian',
    );
  } finally {
    await restore();
  }
});

test('alias delete: konflikt grupy - usuniecie konfliktowego aliasu przywraca podpowiedz grupy', async () => {
  const { h, handlers, restore } = await startCaptured({
    aliases: [{ name: 'gildia', targets: ['Fred'] }],
    peopleBook: ['Fred'],
    groups: [{ name: 'Gildia', members: ['Fred'] }],
  });
  try {
    click(h, '[data-tab="napisz"]');
    const el = h.content.querySelector('[data-field="adresat"]') as HTMLInputElement;
    const type = (value: string): void => {
      el.value = value;
      el.selectionStart = value.length;
      el.selectionEnd = value.length;
      el.dispatchEvent(new h.window.Event('input') as unknown as Event);
    };
    const ghostRest = (): string => {
      const wrap = el.closest('.arkmail-ghost-wrap');
      const rest = wrap?.querySelector('.arkmail-ghost-rest') as { textContent?: string } | null;
      const ghost = wrap?.querySelector('.arkmail-ghost') as { style?: { display: string } } | null;
      if (!ghost || ghost.style?.display === 'none') return '';
      return rest?.textContent ?? '';
    };
    type('Gi');
    assert.equal(ghostRest(), 'ldia', 'konflikt: podpowiada alias (grupa ukryta)');
    // Akceptacja strzalka w prawo: token aliasu wchodzi jako nazwa aliasu.
    const accept = (): void => {
      el.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }) as unknown as Event);
    };
    accept();
    assert.equal(el.value, 'gildia', 'przed usunieciem: akceptacja wstawia token aliasu');
    handlers.onDeleteAlias?.('gildia');
    type('Gi');
    assert.equal(ghostRest(), 'ldia', 'po usunieciu aliasu grupa znow podpowiada');
    accept();
    assert.equal(el.value, 'Fred', 'po usunieciu: akceptacja rozwija grupe (jej czlonkow)');
  } finally {
    await restore();
  }
});
