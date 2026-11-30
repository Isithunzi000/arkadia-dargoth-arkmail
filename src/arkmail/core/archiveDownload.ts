/**
 * Wyniki pobierania tresci per rekord. Modul nie przenosi metadanych
 * ani tresci listow poza wynik koncowy operacji.
 */

export type ArchiveDownloadResultKind =
  | 'pobrano'
  | 'nie_ma_w_skrzynce'
  | 'blad_kotwiczenia'
  | 'blad_odczytu'
  | 'niejednoznaczna_odpowiedz'
  | 'pusta_tresc'
  | 'blad_zapisu'
  | 'anulowano';

export type ArchiveDownloadStage = 'kotwiczenie' | 'odczyt' | 'zapis';

export interface ArchiveDownloadOutcome<
  K extends ArchiveDownloadResultKind = ArchiveDownloadResultKind,
  S extends ArchiveDownloadStage = ArchiveDownloadStage,
> {
  kind: K;
  stage: S;
}

export type FetchBodyResult =
  | (ArchiveDownloadOutcome<'pobrano', 'zapis'> & { body: string[] })
  | ArchiveDownloadOutcome<'nie_ma_w_skrzynce', 'kotwiczenie'>
  | ArchiveDownloadOutcome<'blad_kotwiczenia', 'kotwiczenie'>
  | ArchiveDownloadOutcome<'blad_odczytu', 'odczyt'>
  | ArchiveDownloadOutcome<'niejednoznaczna_odpowiedz', 'kotwiczenie' | 'odczyt'>
  | ArchiveDownloadOutcome<'pusta_tresc', 'odczyt'>
  | ArchiveDownloadOutcome<'blad_zapisu', 'zapis'>
  | ArchiveDownloadOutcome<'anulowano'>;
