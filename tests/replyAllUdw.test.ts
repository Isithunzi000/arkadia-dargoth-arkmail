/**
 * UDW (bcc) w odpowiedziach (sekcja 3.3 planu).
 *
 * Kontrakt:
 *  - "Tylko DO" uzywa glownych adresatow (bez zmian), "Tylko DW"
 *    wylacznie cc (bez zmian), a odpowiedz wszystkim przenosi bcc do
 *    udw i zachowuje dotychczasowe reguly to/cc, w tym ich promocje;
 *  - samo bcc daje wysylalny prefill z pustym adresat i dw - NIGDY
 *    nie jest promowane i nie daje wyniku empty;
 *  - aktualna postac jest pomijana takze w UDW; osoba moze pozostac
 *    jednoczesnie w DW i UDW (serwer nie deduplikuje miedzy polami);
 *  - prefill niesie osobne pole udw, ktore formularz umie wyslac.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildReplyAllResult,
  type ReplyAllPrefill,
} from '../src/arkmail/core/replyRecipients';
import type { MailBox } from '../src/arkmail/core/protocol/types';
import type { LetterContent } from '../src/arkmail/core/session/pager';

function letter(over: Partial<LetterContent & { box: MailBox }> = {}): LetterContent & { box: MailBox } {
  return {
    box: 'odebrane',
    number: 1,
    from: 'Nadawca',
    subject: 'Syntetyczny temat',
    to: 'Gracz',
    cc: null,
    bcc: null,
    date: null,
    body: ['czesc'],
    ...over,
  } as LetterContent & { box: MailBox };
}

/** Rzut pozwala wykazac czerwien na starym kodzie (brak pola udw). */
const udwOf = (prefill: ReplyAllPrefill): string | undefined =>
  (prefill as ReplyAllPrefill & { udw?: string }).udw;

test('odpowiedz wszystkim: bcc przechodzi do udw obok to i cc', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: 'Waldo', bcc: 'Fred' }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.adresat, 'Corge');
  assert.equal(result.prefill.dw, 'Waldo');
  assert.equal(udwOf(result.prefill), 'Fred');
});

test('odpowiedz wszystkim: samo bcc daje wysylalny prefill bez promocji', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: null, bcc: 'Fred' }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.adresat, 'Corge');
  assert.equal(result.prefill.dw, '');
  assert.equal(udwOf(result.prefill), 'Fred');
});

test('odpowiedz wszystkim: wylacznie bcc bez innych odbiorcow nie daje empty', () => {
  // Nadawca = aktualna postac, wiec primary jest puste; samo bcc ma
  // wystarczyc do wysylalnego prefillu (bez promocji do adresata).
  const result = buildReplyAllResult(
    letter({ from: 'Gracz', to: 'Gracz', cc: null, bcc: 'Fred, Waldo' }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.adresat, '');
  assert.equal(result.prefill.dw, '');
  assert.equal(udwOf(result.prefill), 'Fred, Waldo');
});

test('odpowiedz wszystkim: brak jakichkolwiek odbiorcow nadal daje empty', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Gracz', to: 'Gracz', cc: null, bcc: null }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.deepEqual(result, { kind: 'empty', scope: 'all', reason: 'only-current-character' });
});

test('odpowiedz wszystkim: aktualna postac pomijana takze w UDW', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: null, bcc: 'Gracz, Fred' }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(udwOf(result.prefill), 'Fred');
});

test('odpowiedz wszystkim: ta sama osoba moze pozostac w DW i UDW', () => {
  // Serwer nie deduplikuje miedzy Do, DW i UDW - plugin tez nie.
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: 'Waldo', bcc: 'Waldo' }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.dw, 'Waldo');
  assert.equal(udwOf(result.prefill), 'Waldo');
});

test('odpowiedz wszystkim: znane nazwy wielowyrazowe z bcc sa chronione', () => {
  const known = new Set(['dlugi alias']);
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: null, bcc: 'Dlugi Alias, Fred' }),
    'Gracz',
    known,
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(udwOf(result.prefill), 'Dlugi Alias, Fred');
});

test('odpowiedz wszystkim: istniejaca promocja DW do glownych pozostaje', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Gracz', to: '', cc: 'Waldo', bcc: 'Fred' }),
    'Gracz',
    new Set(),
    'all',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.adresat, 'Waldo');
  assert.equal(result.prefill.dw, '');
  assert.equal(udwOf(result.prefill), 'Fred');
});

test('tylko DO: zakres bez zmian i bez UDW', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz, Waldo', cc: 'Bar', bcc: 'Fred' }),
    'Gracz',
    new Set(),
    'to',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.adresat, 'Corge, Waldo');
  assert.equal(result.prefill.dw, '');
  assert.equal(udwOf(result.prefill), '');
});

test('tylko DW: wylacznie cc, bcc nie zasila zakresu', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: null, bcc: 'Fred' }),
    'Gracz',
    new Set(),
    'cc',
  );
  assert.deepEqual(result, { kind: 'empty', scope: 'cc', reason: 'no-recipients' });
});

test('tylko DW: cc trafia do adresata, bcc pozostaje niewidoczne', () => {
  const result = buildReplyAllResult(
    letter({ from: 'Corge', to: 'Gracz', cc: 'Waldo', bcc: 'Fred' }),
    'Gracz',
    new Set(),
    'cc',
  );
  assert.equal(result.kind, 'prefill');
  if (result.kind !== 'prefill') return;
  assert.equal(result.prefill.adresat, 'Waldo');
  assert.equal(udwOf(result.prefill), '');
});
