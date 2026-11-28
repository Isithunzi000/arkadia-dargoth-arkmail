/**
 * MailboxSession: pobranie listing skrzynki jako transakcja.
 * Wysyla "listy <skrzynka>", zbiera wpisy do linii promptu, obsluguje
 * warianty puste ("Nie masz zadnych...", "Nie znaleziono zadnych takich...").
 *
 * Przenosnosc: zywy PluginApi daje triggerom SAM tekst linii (bez klas
 * gmcp_msgs), wiec koniec listingu wykrywamy tez po samej tresci:
 * echo komendy ("→ ...") oraz prompt ("> "). Po ciszy zwracamy zebrany
 * listing i konczymy sesje tak samo jak po zwyklym prompcie.
 */

import {
  extractPagerPrompt,
  LISTS_LOADING_RE,
  parseEmptyListing,
  parseListingEntry,
  parseListingHeader,
  parseListingParty,
} from '../protocol/parser.js';
import type {
  ListingEntry,
  ListingHeader,
  MailBox,
  MailDate,
} from '../protocol/types.js';
import type { ListingSearch } from '../protocol/commands.js';
import { isEchoLine, isPromptLine } from './lines.js';
import { clearPagerOrphan, isPagerOrphanSuspected } from './orphanPager.js';
import { AmbiguousResponseError, UnknownPagerError } from './errors.js';
import type { ProtoLine, Transport } from './transport.js';
import type { DiagnosticReason, DiagnosticsLog } from '../diagnostics.js';

/** Linie-bledy serwera przerywajace transakcje (log 2026-10-17/18). */
const MAIL_ERROR_RE = /^Data zostala podana w zlym formacie\./;

/** Retry po komunikacie "Listy sa w tej chwili ladowane." (ms). */
export const LISTS_LOADING_RETRY_MS = 2000;
/** Domyslny limit ciszy przed zwroceniem zebranego listingu (ms). */
export const DEFAULT_IDLE_FLUSH_MS = 600;

export interface SessionOptions {
  timeoutMs: number;
  /** Limit ciszy; po nim zebrany listing konczy sesje. */
  idleMs?: number;
  /** Rejestracja natychmiastowego anulowania przy zmianie polaczenia. */
  onCancel?: (cb: () => void) => () => void;
  /** Rejestracja pustego advance zgodnego z biezacym odczytem pagera. */
  onCompatibleAdvance?: (cb: () => void) => () => void;
  /** Opcjonalny, wylacznie ulotny dziennik bezpiecznych zdarzen. */
  diagnostics?: DiagnosticsLog;
}

/**
 * Kontekst listingu serwera (Fala 14f): skrzynka + znacznik kolejnosci.
 * Serwer ma JEDEN globalny "biezacy listing" - kazda komenda listujaca
 * go nadpisuje, takze pusta; stamp rosnie przy kazdym listingu pluginu.
 */
export interface ListingSearchCtx {
  /** Pierwotne zapytanie zachowane wylacznie w pamieci. */
  query: ListingSearch;
  /** Dokladna komenda uzyta do pierwotnego i kazdego kolejnego listingu. */
  command: string;
}

export interface ListingCtx {
  box: MailBox;
  stamp: number;
  /** Obecnosc filtra wymusza swieza kotwice przed kazdym odczytem. */
  search?: ListingSearchCtx;
}

export interface MailboxEntry extends ListingEntry {
  /** Surowa strona listu: nadawca (odebrane) lub odbiorcy (wyslane). */
  party: string;
  partyKind: 'nadawca' | 'odbiorcy' | null;
  date: MailDate | null;
  /**
   * Wewnetrzne (Fala 9a/14f): kontekst listingu serwera, z ktorego
   * pochodzi wpis. Serwer rozumie "przeczytaj list N" wzgledem
   * OSTATNIEGO listingu - numer jest wazny tylko, gdy ctx == biezacy
   * kontekst; inaczej wpis wymaga re-kotwiczenia (patrz index.ts
   * resolveEntry). Nie trafia do archiwum ani storage.
   */
  ctx?: ListingCtx;
  /**
   * Fala 41: id rekordu archiwum powstalego z tego wpisu (recordId =
   * box|scanKey strony|pozycja). Wpis i rekord to 1:1 - otwarcie listu
   * przez wpis dopelnia tresc DOKLADNIE tego rekordu (blizniaki o
   * identycznych metadanych maja rozne archiveId i zostaja nietkniete).
   * Nadawane przez warstwe skanu (index.ts) przy kazdym ingescie;
   * nie trafia do storage.
   */
  archiveId?: string;
}

/** Zwraca wpis tylko wtedy, gdy archiveId ma dokladnie jedno dopasowanie. */
export function uniqueEntryByArchiveId(
  entries: readonly MailboxEntry[],
  archiveId: string | undefined,
): MailboxEntry | null {
  if (archiveId === undefined) return null;
  const matches = entries.filter((entry) => entry.archiveId === archiveId);
  return matches.length === 1 ? matches[0]! : null;
}

/** Klucz deduplikacji wpisu: strona, temat, przekaz, surowa data. */
export const entryKey = (entry: MailboxEntry): string =>
  [entry.party, entry.subject, entry.forwarded ? 'f' : '', entry.date?.raw ?? ''].join('|');

export type MailboxResult =
  | {
      kind: 'lista';
      header: ListingHeader;
      entries: MailboxEntry[];
    }
  | { kind: 'pusta'; box: MailBox; reason: 'puste' | 'filtr' };

export class MailboxSession {
  constructor(
    private readonly transport: Transport,
    private readonly opts: SessionOptions,
  ) {}

  /**
   * Pobiera listing skrzynki. command: wlasna komenda (paginacja wstecz
   * "listy <skrzynka> przed <data>", patrz protocol/commands.ts);
   * domyslnie "listy <skrzynka>". filtered wymaga odpowiedzi "Wybrane
   * listy" i pustego wyniku filtra, zamiast akceptowac pelny listing.
   */
  fetch(
    box: MailBox,
    command?: string,
    options?: { filtered?: boolean },
  ): Promise<MailboxResult> {
    const operation = this.opts.diagnostics?.nextOperation('mailbox', 'fetch', {
      box,
      filtered: options?.filtered === true,
    });
    return new Promise((resolve, reject) => {
      const session = this.transport.openSession();
      const cmd = command ?? `listy ${box}`;
      let header: ListingHeader | null = null;
      const entries: MailboxEntry[] = [];
      let done = false;
      /** Fala 16b: jeden retry po linii throttle "Listy sa w tej chwili
       *  ladowane." (serwer nie zdazyl zbudowac listingu). */
      let loadRetried = false;
      let loadRetryTimer: ReturnType<typeof setTimeout> | null = null;
      /** Jedna kontrolowana proba zamkniecia wlasnej sieroty i jedno ponowienie. */
      let orphanRetried = false;
      let recoveringOrphan = false;
      const idleMs = this.opts.idleMs ?? DEFAULT_IDLE_FLUSH_MS;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let cancelUnsub: () => void = () => {};

      const cleanup = () => {
        done = true;
        clearTimeout(timer);
        if (idleTimer) clearTimeout(idleTimer);
        if (loadRetryTimer) clearTimeout(loadRetryTimer);
        cancelUnsub();
        session.close();
        this.opts.diagnostics?.record({
          category: 'session', action: 'session-close', outcome: 'finish',
          session: session.id, generation: session.generation, operation,
        });
      };
      const fail = (error: unknown): void => {
        if (done) return;
        const reason: DiagnosticReason = error instanceof UnknownPagerError
          ? 'unknown-pager'
          : error instanceof AmbiguousResponseError
            ? 'ambiguous'
            : 'transport';
        this.opts.diagnostics?.record({
          category: 'mailbox', action: 'result', outcome: 'error', reason,
          box, operation, session: session.id, count: entries.length,
        });
        // Blad konczy wylacznie biezaca sesje; kolejna operacja jest niezalezna.
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      /** Kazda wysylka konczy sesje przez ten sam cleanup; zadne odrzucenie
       *  nie zostaje bez obslugi, takze w retry i awaryjnym q. */
      const send = (line: string): void => {
        if (done) return;
        try {
          void Promise.resolve(this.transport.send(line)).catch(fail);
        } catch (error: unknown) {
          fail(error);
        }
      };
      const finish = (r: MailboxResult) => {
        this.opts.diagnostics?.record({
          category: 'mailbox', action: 'result', outcome: 'ok', box, operation,
          session: session.id, filtered: options?.filtered === true,
          count: r.kind === 'lista' ? r.entries.length : 0,
        });
        cleanup();
        // Listing doszedl = komendy docieraja do serwera, sieroty nie ma.
        // Zdejmij podejrzenie wylacznie w tej generacji polaczenia.
        clearPagerOrphan(session.generation);
        resolve(r);
      };
      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (done || !header) return;
          finish({ kind: 'lista', header, entries });
        }, idleMs);
      };

      const timer = setTimeout(() => {
        this.opts.diagnostics?.record({
          category: 'mailbox', action: 'result', outcome: 'timeout', reason: 'timeout',
          box, operation, session: session.id, count: entries.length,
        });
        cleanup();
        reject(new Error(`timeout: mailbox fetch ${box}`));
      }, this.opts.timeoutMs);

      session.subscribe((line: ProtoLine) => {
        if (done) return;

        if (recoveringOrphan) {
          // Pager moze powtarzac wlasny prompt. Jedynie zwykly prompt
          // potwierdza q i zezwala na dokladnie jedno ponowienie listingu.
          if (extractPagerPrompt(line.text)) return;
          if (line.cls === 'prompt' || isPromptLine(line.text)) {
            recoveringOrphan = false;
            clearPagerOrphan(session.generation);
            send(cmd);
          }
          return;
        }

        // Linia-blad serwera (np. "Data zostala podana w zlym formacie...")
        // konczy transakcje od razu - bez cichego czekania na timeout.
        if (MAIL_ERROR_RE.test(line.text)) {
          cleanup();
          reject(new Error(line.text.trim()));
          return;
        }

        // Fala 16b: throttle serwera "Listy sa w tej chwili ladowane."
        // (log 2026-10-19 17:25:10). Stary kod tej linii nie znal -
        // fetch wisial w ciszy do timeoutu ~8 s (zgloszenie pkt 3/13:
        // "klikam i nic sie nie dzieje"). Jeden retry komendy po ~2 s;
        // powtorka = blad od razu, bez cichego czekania.
        if (LISTS_LOADING_RE.test(line.text)) {
          if (loadRetried) {
            cleanup();
            reject(new Error('Listy sa w tej chwili ladowane.'));
            return;
          }
          loadRetried = true;
          loadRetryTimer = setTimeout(() => {
            if (!done) send(cmd);
          }, LISTS_LOADING_RETRY_MS);
          return;
        }

        if (!header) {
          // Echo wlasnej komendy: po klasie albo po samej tresci.
          if (line.cls === 'command' || isEchoLine(line.text)) return;
          if (extractPagerPrompt(line.text)) {
            // Tylko wczesniejsza awaria wlasnej sesji w tej samej generacji
            // daje podstawe do jednego q. Pager gracza pozostaje nietkniety.
            if (!orphanRetried && isPagerOrphanSuspected(session.generation)) {
              orphanRetried = true;
              recoveringOrphan = true;
              send('q');
              return;
            }
            // Brak potwierdzonego pochodzenia albo wyczerpane ponowienie:
            // konczymy bez q i bez kolejnej proby.
            fail(new UnknownPagerError());
            return;
          }
          const empty = parseEmptyListing(line.text);
          if (empty) {
            // Fala 14d: fail-fast, gdy serwer odpowiada za INNA skrzynke
            // (desynchronizacja). Stary kod przyjmowal cudzy komunikat
            // po cichu - listing 50 odebranych ladowal jako "nieprzeczytane"
            // i badge pokazywal 50 (zgloszenie 2026-10-19, pkt 6).
            // Genityw "otrzymanych" pasuje do odebranych i nieprzeczytanych.
            // Pusty wynik filtra jest bezpieczny, ale pelna pusta odpowiedz
            // bez jednej skrzynki nie moze wyczyscic zadnego archiwum.
            if (!empty.boxes.includes(box)) {
              fail(new AmbiguousResponseError(
                `pusta ${empty.boxes.join('/')} podczas fetch ${box}`,
              ));
              return;
            }
            if (options?.filtered === true && empty.reason !== 'filtr') {
              fail(new AmbiguousResponseError(`pelna pusta odpowiedz podczas filtra ${box}`));
              return;
            }
            if (empty.reason === 'puste' && empty.boxes.length > 1) {
              fail(new AmbiguousResponseError(
                `pusta ${empty.boxes.join('/')} bez jednej skrzynki podczas fetch ${box}`,
              ));
              return;
            }
            // Zaakceptowany pusty wynik raportuje skrzynke ZADANA.
            finish({ kind: 'pusta', box, reason: empty.reason });
            return;
          }
          const h = parseListingHeader(line.text);
          if (h) {
            if (options?.filtered === true && !line.text.startsWith('Wybrane ')) {
              fail(new AmbiguousResponseError(`pelny listing podczas filtra ${box}`));
              return;
            }
            if (h.box !== box) {
              fail(new AmbiguousResponseError(`listing ${h.box} podczas fetch ${box}`));
              return;
            }
            // Fala 20a: serwer dostarczyl listing mimo throttle'u -
            // rozbrajamy odroczone retry, inaczej dosyla komende w
            // polowie strony (duplikat wpisow; zgloszenie 2026-10-21
            // "pominiete wyslane / kotwica bez postepu / 3-4").
            if (loadRetryTimer) {
              clearTimeout(loadRetryTimer);
              loadRetryTimer = null;
            }
            header = h;
            armIdle();
          }
          return;
        }

        // Koniec listingu: prompt albo echo kolejnej komendy gracza
        // (w logach prompt bywa skonsumowany przed nastepna komenda).
        // Klasa albo sama tresc - zaleznie od tego, co daje klient.
        if (
          line.cls === 'prompt' ||
          line.cls === 'command' ||
          isPromptLine(line.text) ||
          isEchoLine(line.text)
        ) {
          finish({ kind: 'lista', header, entries });
          return;
        }
        armIdle();
        const entry = parseListingEntry(line.text);
        if (entry) {
          entries.push({ ...entry, party: '', partyKind: null, date: null });
          return;
        }
        const party = parseListingParty(line.text);
        if (party && entries.length > 0) {
          const last = entries[entries.length - 1];
          last.party = party.names;
          last.partyKind = party.kind;
          last.date = party.date;
        }
      });

      cancelUnsub = this.opts.onCancel?.(() => {
        cleanup();
        reject(new Error('operacja anulowana'));
      }) ?? (() => {});
      if (!done) send(cmd);
    });
  }
}
