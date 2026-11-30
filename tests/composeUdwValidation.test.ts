/**
 * UDW (ukryte DW) w walidacji compose i advisory (sekcja 3.3 planu).
 *
 * Kontrakt:
 *  - co najmniej jedno niepuste pole sposrod adresat/dw/udw; puste Do
 *    jest poprawne przy poprawnym samym DW albo poprawnym samym UDW;
 *    zupelnie puste Do+DW+UDW nadal zwraca blad;
 *  - kazde niepuste pole walidowane osobno tymi samymi lokalnymi regułami
 *    znakow, separatorow i zakazanego wolnego spojnika "i" co DW;
 *  - unknownRecipients() objmuje rowniez UDW, bez zmiany tokenizacji
 *    wartosci przekazywanej do edytora (advisory nigdy nie blokuje).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  unknownRecipients,
  validateCompose,
  type ComposeValidationInput,
} from '../src/arkmail/core/composeValidation';

/** Rzut pozwala wykazac czerwien na starym kodzie (brak pola udw). */
const input = (over: Record<string, unknown> = {}): ComposeValidationInput =>
  ({
    adresat: 'Corge',
    temat: 'Perly',
    dw: '',
    udw: '',
    tresc: 'czesc',
    ...over,
  }) as unknown as ComposeValidationInput;

test('walidacja: puste Do przechodzi z poprawnym samym DW', () => {
  assert.equal(validateCompose(input({ adresat: '', dw: 'Waldo' })), null);
});

test('walidacja: puste Do przechodzi z poprawnym samym UDW', () => {
  assert.equal(validateCompose(input({ adresat: '', udw: 'Waldo' })), null);
});

test('walidacja: puste Do przechodzi z poprawnym DW i UDW razem', () => {
  assert.equal(validateCompose(input({ adresat: '', dw: 'Waldo', udw: 'Fred' })), null);
});

test('walidacja: trzy puste pola odbiorcow sa odrzucane', () => {
  assert.equal(
    validateCompose(input({ adresat: '', dw: '', udw: '' })),
    'Podaj adresata.',
  );
});

test('walidacja: puste UDW jest dozwolone obok zwyklych pol', () => {
  assert.equal(validateCompose(input({ udw: '' })), null);
  assert.equal(validateCompose(input({ udw: '   ' })), null);
});

test('walidacja: poprawne separatory UDW (przecinki, spacje, wielkosc liter)', () => {
  assert.equal(validateCompose(input({ udw: 'Waldo, Fred' })), null);
  assert.equal(validateCompose(input({ udw: 'Waldo Fred' })), null);
  assert.equal(validateCompose(input({ udw: 'WALDO, fred' })), null);
  assert.equal(validateCompose(input({ udw: 'Waldo ,  Fred' })), null);
});

test('walidacja: zakazane znaki w UDW odrzucaja wysylke', () => {
  const error = validateCompose(input({ udw: 'Waldo1' }));
  assert.ok(error && error.startsWith('Adresatow UDW'), `komunikat o polu UDW: ${error}`);
});

test('walidacja: wolny spojnik "i" w UDW odrzuca wysylke', () => {
  const error = validateCompose(input({ udw: 'Waldo i Fred' }));
  assert.ok(error && error.startsWith('Adresatow UDW'), `komunikat o polu UDW: ${error}`);
});

test('walidacja: kazde niepuste pole walidowane osobno', () => {
  // Zle UDW nie przykrywa poprawnego adresata i odwrotnie.
  assert.ok(validateCompose(input({ udw: 'Waldo1' })));
  assert.ok(validateCompose(input({ adresat: 'Corge1', udw: 'Waldo' })));
  assert.equal(validateCompose(input({ udw: 'Waldo' })), null);
});

test('walidacja: tresc i temat pozostaja bez zmian przy UDW', () => {
  assert.equal(validateCompose(input({ udw: 'Waldo', tresc: '' })), 'Brak tresci listu.');
  assert.equal(validateCompose(input({ udw: 'Waldo', temat: '' })), 'Podaj temat.');
});

test('advisory: unknownRecipients obejmuje wszystkie trzy pola', () => {
  const known = new Set(['corge']);
  assert.deepEqual(
    unknownRecipients(
      { adresat: 'Corge', dw: 'Waldo', udw: 'Fred' } as Parameters<typeof unknownRecipients>[0],
      known,
    ),
    ['Waldo', 'Fred'],
  );
});

test('advisory: deduplikacja case-insensitive obejmuje UDW bez zmiany pisowni', () => {
  const known = new Set<string>();
  assert.deepEqual(
    unknownRecipients(
      { adresat: 'Waldo', dw: 'waldo', udw: 'WALDO' } as Parameters<typeof unknownRecipients>[0],
      known,
    ),
    ['Waldo'],
  );
});
