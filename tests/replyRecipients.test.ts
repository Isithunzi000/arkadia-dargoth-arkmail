import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildReplyAllPrefill,
  knownRecipientNames,
  parseReplyHeader,
  type ReplyAllLetter,
} from '../src/arkmail/core/replyRecipients';
import type { MailBox } from '../src/arkmail/core/protocol/types';

function letter(box: MailBox, over: Partial<ReplyAllLetter> = {}): ReplyAllLetter {
  return {
    box,
    number: 1,
    from: 'Foo',
    subject: 'Syntetyczny temat',
    to: 'Gracz',
    cc: null,
    bcc: null,
    date: null,
    body: ['Syntetyczna tresc'],
    ...over,
  };
}

test('reply-all core: odebrany laczy nadawce, Do i DW bez duplikatow', () => {
  const result = buildReplyAllPrefill(
    letter('odebrane', { from: 'Foo', to: 'Gracz, Bar i foo', cc: 'BAR i Baz' }),
    'gracz',
    new Set(),
  );
  assert.deepEqual(result, { adresat: 'Foo, Bar', dw: 'Baz', udw: '' });
});

test('reply-all core: nieznana aktualna postac nie usuwa nikogo', () => {
  const result = buildReplyAllPrefill(
    letter('nieprzeczytane', { to: 'Gracz i Bar', cc: 'Baz' }),
    null,
    new Set(),
  );
  assert.deepEqual(result, { adresat: 'Foo, Gracz, Bar', dw: 'Baz', udw: '' });
});

test('reply-all core: wyslany nie dodaje nadawcy i promuje DW przy pustym Adresat', () => {
  const result = buildReplyAllPrefill(
    letter('wyslane', { from: 'Gracz', to: 'gracz', cc: 'Foo i Bar' }),
    'Gracz',
    new Set(),
  );
  assert.deepEqual(result, { adresat: 'Foo, Bar', dw: '', udw: '' });
});

test('reply-all core: pusty wynik jest odrzucony', () => {
  assert.equal(buildReplyAllPrefill(
    letter('niewyslane', { from: 'Gracz', to: 'gracz', cc: 'GRACZ' }),
    'Gracz',
    new Set(),
  ), null);
});

test('reply-all core: znana nazwa wielowyrazowa i alias nie sa dzielone', () => {
  const known = new Set(['foo bar', 'dlugi alias']);
  assert.deepEqual(
    parseReplyHeader('Foo Bar, Dlugi Alias i Baz', known),
    ['Foo Bar', 'Dlugi Alias', 'Baz'],
  );
  assert.deepEqual(
    buildReplyAllPrefill(
      letter('odebrane', { from: 'Zork', to: 'Foo Bar i Dlugi Alias', cc: null }),
      'Gracz',
      known,
    ),
    { adresat: 'Zork, Foo Bar, Dlugi Alias', dw: '', udw: '' },
  );
});

test('reply-all core: znane nazwy obejmuja kontakty, aliasy, osoby i grupy', () => {
  const known = knownRecipientNames({
    contacts: [{ name: 'Foo', mailAlias: 'Foo Alias' }],
    people: ['Foo Bar'],
    importedAliases: [{ name: 'Dlugi Alias' }],
    groups: [{ members: ['Bar', 'Baz'] }],
  });
  assert.deepEqual(
    [...known].sort(),
    ['bar', 'baz', 'dlugi alias', 'foo', 'foo alias', 'foo bar'],
  );
});

test('reply-all core: jawny zakres DO + DW zachowuje domyslny wynik', () => {
  const value = letter('odebrane', { from: 'Foo', to: 'Gracz, Bar', cc: 'Baz' });
  assert.deepEqual(buildReplyAllPrefill(value, 'Gracz', new Set(), 'all'), { adresat: 'Foo, Bar', dw: 'Baz', udw: '' });
});

test('reply-all core: Tylko DO nie promuje DW, a Tylko DW przenosi oryginalne DW do Adresat', () => {
  const value = letter('odebrane', { from: 'Foo', to: 'Gracz, Bar', cc: 'Baz i Qux' });
  assert.deepEqual(buildReplyAllPrefill(value, 'Gracz', new Set(), 'to'), { adresat: 'Foo, Bar', dw: '', udw: '' });
  assert.deepEqual(buildReplyAllPrefill(value, 'Gracz', new Set(), 'cc'), { adresat: 'Baz, Qux', dw: '', udw: '' });
});

test('reply-all core: Tylko DW zachowuje osoby powtorzone z nadawca i DO', () => {
  for (const box of ['odebrane', 'nieprzeczytane', 'wyslane', 'niewyslane'] as const) {
    const value = letter(box, { from: 'Foo', to: 'Gracz, Bar', cc: 'foo, BAR i Baz' });
    assert.deepEqual(
      buildReplyAllPrefill(value, 'Gracz', new Set(), 'cc'),
      { adresat: 'foo, BAR, Baz', dw: '', udw: '' },
      box,
    );
  }
});

test('reply-all core: Tylko DW deduplikuje tylko wewnatrz DW i nie usuwa wyslania przez duplikaty', () => {
  const duplicates = letter('odebrane', {
    from: 'Foo',
    to: 'Gracz, Bar',
    cc: 'foo, BAR, FOO i bar',
  });
  assert.deepEqual(
    buildReplyAllPrefill(duplicates, 'Gracz', new Set(), 'cc'),
    { adresat: 'foo, BAR', dw: '', udw: '' },
  );
  const onlyCurrent = letter('odebrane', { from: 'Foo', to: 'Gracz', cc: 'gracz i GRACZ' });
  assert.equal(buildReplyAllPrefill(onlyCurrent, 'Gracz', new Set(), 'cc'), null);
});

test('reply-all core: pusty wybrany zakres nie ma fallbacku do innego zbioru', () => {
  const onlyCarbon = letter('wyslane', { from: 'Gracz', to: 'gracz', cc: 'Bar' });
  assert.deepEqual(buildReplyAllPrefill(onlyCarbon, 'Gracz', new Set(), 'all'), { adresat: 'Bar', dw: '', udw: '' });
  assert.equal(buildReplyAllPrefill(onlyCarbon, 'Gracz', new Set(), 'to'), null);
  const onlyPrimary = letter('odebrane', { from: 'Foo', to: 'Gracz', cc: null });
  assert.equal(buildReplyAllPrefill(onlyPrimary, 'Gracz', new Set(), 'cc'), null);
});

test('reply-all core: zakresy zachowuja znane nazwy wielowyrazowe i aliasy', () => {
  const known = new Set(['foo bar', 'dlugi alias']);
  const value = letter('odebrane', {
    from: 'Zork',
    to: 'Foo Bar i Gracz',
    cc: 'Dlugi Alias i Baz',
  });
  assert.deepEqual(buildReplyAllPrefill(value, 'Gracz', known, 'to'), { adresat: 'Zork, Foo Bar', dw: '', udw: '' });
  assert.deepEqual(buildReplyAllPrefill(value, 'Gracz', known, 'cc'), { adresat: 'Dlugi Alias, Baz', dw: '', udw: '' });
});
