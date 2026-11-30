/**
 * Eksport listow do TXT (Fala 17g, zgloszenie 2026-10-19/20 pkt 7).
 *
 * Format jak na ekranie (renderList): temat, meta "Od: X | Do: Y |
 * [DW: Z |] data | skrzynka: B" (puste pola pomijane, jak w meta
 * widoku), pusta linia, tresc. Konce linii LF, kody ANSI zdjete,
 * plik konczy sie znakiem nowej linii. Nazwy plikow ASCII z slugow
 * (Arkadia i tak nie ma diakrytykow; slug chroni przed znakami
 * niebezpiecznymi dla systemu plikow).
 */

import { archiveLetterContent, type ArchiveLetter } from './archive.js';
import { parseMailDate } from './protocol/parser.js';
import type { MailBox } from './protocol/types.js';

// Sekwencje ANSI (kolory klienta) nie naleza do tresci listu.
const ANSI_RE = /\[[0-9;]*m/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

export interface LetterTxtInput {
  subject: string;
  from?: string;
  to?: string;
  cc?: string | null;
  /** UDW: osobna etykieta wylacznie dla niepustego odczytanego bcc. */
  bcc?: string | null;
  date?: string | null;
  box: MailBox;
  body: string[];
}

/** Tresc TXT listu - uklad 1:1 z widokiem na ekranie + skrzynka. */
export function letterTxt(l: LetterTxtInput): string {
  const meta: string[] = [];
  if (l.from) meta.push(`Od: ${stripAnsi(l.from)}`);
  if (l.to) meta.push(`Do: ${stripAnsi(l.to)}`);
  if (l.cc) meta.push(`DW: ${stripAnsi(l.cc)}`);
  if (l.bcc) meta.push(`UDW: ${stripAnsi(l.bcc)}`);
  if (l.date) meta.push(stripAnsi(l.date));
  meta.push(`skrzynka: ${l.box}`);
  const lines = [stripAnsi(l.subject), meta.join(' | '), '', ...l.body.map(stripAnsi)];
  return lines.join('\n') + '\n';
}

/** Rekord archiwum -> TXT; pelne naglowki lub wiarygodny fallback listingu. */
export function archiveLetterTxt(l: ArchiveLetter): string {
  return letterTxt({ ...archiveLetterContent(l), box: l.box });
}

/** Wszystkie znane strony listu do nazwy pliku; puste pola pomijane. */
export function letterFileParties(
  l: Pick<LetterTxtInput, 'from' | 'to' | 'cc' | 'bcc'>,
): string {
  return [l.from ?? '', l.to ?? '', l.cc ?? '', l.bcc ?? '']
    .filter((party) => party.trim() !== '')
    .join(', ');
}

/** Slug ASCII do nazwy pliku (fallback 'list' dla pustego). */
export function slugAscii(s: string, max = 40): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (slug || 'list').slice(0, max);
}

const p2 = (n: number): string => String(n).padStart(2, '0');

/** <sortKey>_<strona>_<temat>.txt - sortKey z daty protokolu. */
export function txtFileName(party: string, subject: string, dateRaw: string | null): string {
  const d = dateRaw ? parseMailDate(dateRaw) : null;
  const stamp = d
    ? `${d.year}-${p2(d.month)}-${p2(d.day)}_${d.time.replace(/:/g, '-')}`
    : '0000-00-00_00-00-00';
  return `${stamp}_${slugAscii(party, 24)}_${slugAscii(subject, 40)}.txt`;
}

export interface ExportEntry {
  /** Sciezka w ZIP: <skrzynka>/<plik>.txt. */
  name: string;
  txt: string;
}

/** Same liczniki do podgladu; nie sortuje rekordow i nie tworzy TXT. */
export function archiveExportStats(letters: readonly ArchiveLetter[]): {
  count: number;
  skipped: number;
} {
  let count = 0;
  let skipped = 0;
  for (const letter of letters) {
    if (letter.body.length > 0) count += 1;
    else skipped += 1;
  }
  return { count, skipped };
}

/** Liczba eksportowanych rekordow bez kompletu naglowkow z pagera. */
export function archiveExportHeaderGaps(letters: readonly ArchiveLetter[]): number {
  let gaps = 0;
  for (const letter of letters) {
    if (letter.body.length > 0 && !letter.headers) gaps += 1;
  }
  return gaps;
}

/**
 * Eksport calego archiwum (Fala 41): jeden plik na REKORD. Kazdy
 * wylistowany wpis to osobny rekord i osobny plik w folderze swojej
 * skrzynki; replika miedzy skrzynkami eksportuje sie w kazdej z nich
 * osobno. Rekord bez tresci: pomijany i liczony. Kolizje nazw dostaja
 * suffiks -2, -3, ... Wynik posortowany od najnowszych
 * (deterministycznie: sortKey, potem id).
 */
export function archiveExportEntries(letters: readonly ArchiveLetter[]): {
  entries: ExportEntry[];
  skipped: number;
} {
  let skipped = 0;
  const withBody: ArchiveLetter[] = [];
  for (const l of letters) {
    if (l.body.length > 0) withBody.push(l);
    else skipped += 1;
  }
  const sorted = [...withBody].sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const used = new Map<string, number>();
  const entries: ExportEntry[] = sorted.map((letter) => {
    const content = archiveLetterContent(letter);
    const base = `${letter.box}/${txtFileName(letterFileParties(content), letter.subject, letter.dateRaw)}`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const name = n === 1 ? base : base.replace(/\.txt$/, `-${n}.txt`);
    return { name, txt: archiveLetterTxt(letter) };
  });
  return { entries, skipped };
}
