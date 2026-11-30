/**
 * ArkMail - kompleksowy system pocztowy dla klienta Dargoth (Arkadia MUD).
 * Alias: /arkmail (otwiera/zamyka okno). Menu wtyczek: "ArkMail".
 * Klawisz w stopce klienta: ArkMail (badge z liczba nieprzeczytanych).
 *
 * Fala 4c: wiring - UI (MailUiStore + render) polaczone z sesjami
 * protokolu przez DargothTransport i SessionLock. Powiadomienie
 * "[ POCZTA ] Masz nowa poczte..." odswieza odebrane/nieprzeczytane.
 * Archiwum i ustawienia trwale w IndexedDB per postac.
 */

import type PluginApi from "plugin-api";
import type { PersistentPopupHandle, PopupMenuEntryHandle, FooterButtonHandle } from "plugin-api";
import {
  PLUGIN_VERSION,
  PLUGIN_BUILD_DATE,
  PLUGIN_NAME,
  PLUGIN_AUTHOR,
  PLUGIN_DESCRIPTION,
} from "./meta";
import type { MailBox, MailError } from "./core/protocol/types";
import { parseNotification, extractPagerPrompt, parseMailDate } from "./core/protocol/parser";
import { isEchoLine, isPromptLine } from "./core/session/lines";
import { clearPagerOrphan } from "./core/session/orphanPager";
import {
  olderListingCommand,
  nextDay,
  searchListingCommand,
  searchDescription,
  isValidPersonName,
  validateListingSearch,
  type ListingSearch,
} from "./core/protocol/commands";
import type { LetterTemplate } from "./core/letterRender";
import { unknownRecipients, validateCompose } from "./core/composeValidation";
import {
  ANCHOR_RETRY_WAITS_MS,
  PAGE_PACE_MS,
  entryKey,
  oldestEntry,
  scanMailboxPages,
} from "./core/pagination";
import { contactsFromArchiveWithAliases } from "./core/contacts";
import {
  loadGroups,
  loadImportedAliases,
  loadPeople,
  saveGroups,
  saveImportedAliases,
  savePeople,
  migratePeople,
  applyBookImport,
  buildAddressBookExport,
  findGroupAliasConflicts,
  groupAliasConflict,
  unionPeople,
  type AddressBookExport,
  type ImportMode,
} from "./core/addressBook";
import { ImportSession, type PeopleImportKind } from "./core/session/importer";
import {
  archiveLetterContent,
  fromMailboxEntry,
  fromOpenedLetter,
  mergeListingPage,
  normalizeArchive,
  purgeGoneLettersNewerThan,
  replaceBoxLetters,
  scanKeyOfEntries,
  upsertLetters,
  type ArchiveLetter,
} from "./core/archive";
import {
  recordArchiveDownloadDiagnostic,
  type ArchiveDownloadStage,
  type FetchBodyResult,
} from "./core/archiveDownload";
import { totalLive } from "./core/archiveStats";
import { cancelFlag, DownloadEta, waitOrCancel } from "./core/timing";
import {
  buildReplyAllResult,
  knownRecipientNames,
  replyAllEmptyMessage,
} from "./core/replyRecipients";
import {
  MailboxSession,
  type ListingCtx,
  type ListingSearchCtx,
  type MailboxEntry,
  type MailboxResult,
} from "./core/session/mailbox";
import { AmbiguousResponseError, MailCommandError } from "./core/session/errors";
import { humanizeMailError, isOperationCancelled } from "./core/errors";
import {
  archiveExportEntries,
  archiveExportHeaderGaps,
  letterFileParties,
  letterTxt,
  txtFileName,
} from "./core/exportTxt";
import { buildZip } from "./core/zipStore";
import { downloadBlob } from "./ui/download";
import { buildDownloadSummary, buildExportSummary } from "./ui/operationSummary";
import { PagerSession } from "./core/session/pager";
import { EditorSession } from "./core/session/editor";
import { SessionLock } from "./core/sessionLock";
import { DargothTransport, MODAL_QUEUE_DROPPED_MESSAGE } from "./adapters/dargothTransport";
import { cleanupLegacyStorage, openCharStorage, type CharStorage } from "./adapters/storage";
import { STORAGE_WRITE_ERROR } from "./adapters/writeThroughStorage";
import { notify } from "./adapters/notify";
import { INDEX_BOXES, MailUiStore, formatBadgeSuffix } from "./ui/store";
import { mountMailUi, type MailUiHandlers } from "./ui/render";
import { installThemeColors } from "./ui/themeColors";
import { createAnimalHeader, type AnimalHeaderControl } from "./ui/animalHeader";
import { applyConfirmedDeletions, matchSelectionOnFreshListing } from "./core/bulkDelete";
import { formatListCount } from "./ui/deletion";
import { DiagnosticsLog } from "./core/diagnostics";
import { createDiagnosticsControl, type DiagnosticsControl } from "./ui/diagnostics";
import { instrumentDiagnosticHandlers } from "./ui/handlerDiagnostics";

const POPUP_ID = "arkmail";
const FOOTER_BUTTON_ID = "arkmail";
const FOOTER_STATE = "arkmail-poczta";
const ALIAS_REGEX = /^\/arkmail$/i;
const SESSION_OPTS = { timeoutMs: 8000, idleMs: 500 };
/** Prog szerokosci popupu dla ukladu dwupanelowego (Fala 10): >= 900px
 *  lista z lewej + podglad z prawej, nizej jeden panel (komorka). */
export const WIDE_MIN_WIDTH = 900;
/** Skala powieksza tez minimalna szerokosc potrzebna do dwoch paneli. */
export const shouldUseWideLayout = (width: number, fontScale: number): boolean => {
  const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  return width >= WIDE_MIN_WIDTH * scale;
};

/** Odczytuje prosta liczbe albo wylicza calc() ustawiane przez klienta. */
const readWindowFontScale = (root: HTMLElement): number => {
  const view = root.ownerDocument.defaultView;
  if (!view) return 1;
  const raw = view.getComputedStyle(root).getPropertyValue('--window-font-scale').trim();
  const direct = Number(raw);
  if (Number.isFinite(direct) && direct > 0) return direct;

  const probe = root.ownerDocument.createElement('span');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.width = 'calc(1px * var(--window-font-scale, 1))';
  root.appendChild(probe);
  try {
    const measured = Number.parseFloat(view.getComputedStyle(probe).width);
    return Number.isFinite(measured) && measured > 0 ? measured : 1;
  } finally {
    probe.remove();
  }
};
export const LOAD_ALL_PACE_MS = PAGE_PACE_MS;
/**
 * Fala 20d podniosla tempo stron w INDEKSACJI do 800 ms (zgloszenie
 * 2026-10-21: 400 ms/strone mlocilo wolny serwer - throttle "Listy
 * sa w tej chwili ladowane."). Fala 24d zdejmuje przyczyne: duplikat
 * strony dostaje proby z klepnieciem (INDEX_ANCHOR_RETRY_WAITS_MS),
 * wiec tempo wraca do 400 ms - tyle co reczne loadAll.
 */
export const INDEX_PACE_MS = PAGE_PACE_MS;
/**
 * Fala 24d: proby powtorki kotwicy po duplikacie strony w indeksacji
 * (zgloszenie 2026-10-21 "pominiete wyslane / 3-4"). Kazda proba:
 * pauza (2,5 s, potem 4 s) + klepniecie listingu bazowego (odswieza
 * kontekst listingu serwera, Fala 14f: jeden globalny listing) i
 * dopiero powtorka kotwicy. Duplikat po wyczerpaniu prob = serwer
 * odpowiada wolno, skrzynka pomijana.
 */
export const INDEX_ANCHOR_RETRY_WAITS_MS = ANCHOR_RETRY_WAITS_MS;
/**
 * Fala 24f2: bezczynnosc w recznym trybie poczty gracza, po ktorej
 * tryb wygasa (gracz mogl przerwac sesje bez q/x). Aktywnosc =
 * prompt pagera albo kolejna komenda pocztowa.
 */
export const PLAYER_MAIL_MODE_IDLE_MS = 180_000;
/**
 * Fala 24e: wiek stampa indexMeta, po ktorym skrzynke przeczesujemy
 * znowu w calosci. Swiezszy stamp = przeczes incrementalny do klamry
 * (strony w calosci znanej z archiwum) - pelny przeces 4 skrzynek
 * mieli serwer i trwa minuty, a swieza baza go nie wymaga.
 */
export const INDEX_FULL_SWEEP_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Tryb przeczesu skrzynki w indeksacji (Fala 24e): 'full' gdy brak
 * stampa, stamp uszkodzony albo starszy niz INDEX_FULL_SWEEP_AGE_MS;
 * inaczej 'incremental' (stop na klamrze).
 */
export const indexSweepMode = (
  meta: Partial<Record<MailBox, string>>,
  box: MailBox,
  now: number,
): "full" | "incremental" => {
  const stamp = meta[box];
  if (stamp === undefined) return "full";
  const t = Date.parse(stamp);
  if (Number.isNaN(t)) return "full";
  return now - t > INDEX_FULL_SWEEP_AGE_MS ? "full" : "incremental";
};
/**
 * Odmowa guarda blokady sesji (Fala 21a): jedna stala zamiast 13
 * kopii zdania. Krotko i po ludzku.
 */
const SESSION_BUSY_MSG = "Poczekaj, az skoncze biezaca operacje.";
const PLAYER_MAIL_MODE_BUSY_MSG =
  "Najpierw zakoncz reczna sesje poczty w grze, a potem powtorz operacje w ArkMailu.";
const OPERATION_TIMEOUT_MSG = "Serwer nie odpowiedzial na czas. Sprobuj ponownie.";
const CONNECTION_INTERRUPTED_MSG =
  "Polaczenie zostalo przerwane. Poprzednia operacja pocztowa zostala anulowana. Wykonaj ja ponownie po ponownym polaczeniu.";
const PLAYER_MAIL_INTERRUPTED_MSG =
  "Reczna poczta w grze przerwala poprzednia operacje ArkMaila. Zakoncz reczna poczte i wykonaj operacje ponownie.";
const SEND_FAILURE_MSG = "Nie udalo sie wyslac listu. Sprobuj ponownie.";
const FORWARD_FAILURE_MSG = "Nie udalo sie przekazac listu. Sprobuj ponownie.";

/** Rozpoznany blad serwera zachowuje swoja przyczyne, bez zgadywania. */
const mailErrorText = (error: MailError): string => {
  if (error.kind === "brak-adresata") return `Nie ma takiego adresata: ${error.adresat}.`;
  if (error.kind === "zly-numer") return `Zly numer listu: ${error.numer}.`;
  return "Zadne listy nie zostaly wybrane.";
};

const isPagerTimeout = (error: unknown): boolean =>
  error instanceof Error && /^timeout: pager session list \d+$/.test(error.message);

const isImportTimeout = (error: unknown): boolean =>
  error instanceof Error && /^import .+: timeout$/.test(error.message);

/**
 * Komendy gracza wchodzace w tryb poczty (jego pager jest legalny
 * i nie dostaje automatycznego q). Wersje skrocone obslugiwane
 * przez serwer: "list N" (log 2026-10-21), "listy <skrzynka>",
 * "przeczytaj list N", "poczta". Dopasowanie po prefiksie slowa.
 */
const MAIL_ENTRY_CMD_RE = /^\s*(?:list\b|listy\b|przec\w*|poczt\w*)/i;
/**
 * Timingu lotu zwierzecia pocztowego (Fala 13b). Obiekt (nie const
 * skalarne), zeby testy mogly podmienic wartosci przed init -
 * eksport ESM jest read-only z zewnatrz, wlasciwosci obiektu nie.
 * flightTimeoutMs: bezpiecznik konca lotu (roundtrip wg logow 20-50 s,
 * wiec 60 s z zapasem); sluchamWindowMs: okno na "Slucham?" po naszym
 * wyslaniu (Fala 13d).
 */
export const ANIMAL_TIMING = { flightTimeoutMs: 60000, sluchamWindowMs: 2000 };
/**
 * Kontekst listingu serwera (Fala 9a/14f): serwer ma JEDEN globalny
 * "biezacy listing" i interpretuje "przeczytaj list N" / "d N"
 * wzgledem niego. KAZDA komenda listujaca go nadpisuje - takze PUSTA
 * ("Nie masz zadnych..."; dowod: log 2026-10-19 04:22 - po pustym
 * listingu nieprzeczytanych "d N" dostalo "Zadne listy nie zostaly
 * wybrane."). Znacznik rosnie przy kazdym listingu pluginu; wpis jest
 * aktualny tylko, gdy jego ctx rowna sie biezacemu.
 */
let listingCtxSeq = 0;
let listingCtx: ListingCtx | null = null;
const NOTIFY_KEY = "powiadomienia";
const AUTO_REFRESH_KEY = "automatyczne-odswiezanie";
const COMPOSE_KEY = "compose";
const INDEX_KEY = "indeks";
const ARCHIVE_GAPS_KEY = "luki-archiwum";

/**
 * Baza osob do advisory guarda wysylki (Fala UI-2 krok 5): kontakty
 * (ze zrodla 'alias' wlacznie) + ksiazka adresowa imion + aliasy
 * pocztowe + czlonkowie grup ksiazki adresowej. Porownanie
 * case-insensitive.
 */
/** Dokladna nazwa niekolidujacej grupy jest jedynym przeksztalceniem listy. */
const expandLocalGroup = (
  value: string,
  state: {
    importedAliases: { name: string; targets: string[] }[];
    groups: { name: string; members: string[] }[];
  },
): string => {
  const key = value.toLowerCase();
  const group = state.groups.find((candidate) =>
    candidate.name.toLowerCase() === key
    && candidate.members.length > 0
    && !groupAliasConflict(candidate.name, state.importedAliases));
  return group ? group.members.join(", ") : value;
};

let apiRef: PluginApi | null = null;
let storageRef: CharStorage | null = null;
let popup: PersistentPopupHandle | null = null;
let popupOpenPromise: Promise<void> | null = null;
let popupContentStore: MailUiStore | null = null;
let popupContentHandlers: MailUiHandlers | null = null;
let menuHandle: PopupMenuEntryHandle | null = null;
let footerHandle: FooterButtonHandle | null = null;
let aliasId: string | null = null;
let transport: DargothTransport | null = null;
let store: MailUiStore | null = null;
let unmount: (() => void) | null = null;
let unsubBadge: (() => void) | null = null;
let unsubAnimalHeader: (() => void) | null = null;
let animalHeader: AnimalHeaderControl | null = null;
let diagnostics: DiagnosticsLog | null = null;
let diagnosticsControl: DiagnosticsControl | null = null;
let wideObserver: ResizeObserver | null = null;
let scaleProbe: HTMLElement | null = null;
let themeColorCleanup: (() => void) | null = null;
/** Timer bezpiecznika lotu zwierzecia (Fala 13b) - czyszczony w destroy. */
let animalTimer: ReturnType<typeof setTimeout> | null = null;
/** Timer okna "Slucham?" po naszym wyslaniu (Fala 13d) - czyszczony w destroy. */
let sluchamTimer: ReturnType<typeof setTimeout> | null = null;
/** Timer pulsowania Listy/Niewyslane po odlozeniu listu (Fala 14b) - czyszczony w destroy. */
let unsentFlashTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Fala 16a: opoznione retry odswiezenia odebranych po nowej poczcie.
 * Serwer aktualizuje skrzynke z lagiem po powiadomieniu (log 2026-10-19:
 * listing 2 s po "[ POCZTA ]" jeszcze bez listu, dopiero reczny refresh
 * ~22 s pozniej go mial) - natychmiastowy refresh dostaje stary stan,
 * a zadne kolejne zdarzenie nie strzela. Retry po 10 s i 25 s lapia lag.
 * Timery czyszczone w destroy; seria powiadomien restartuje sekwencje.
 */
let delayedInboxTimers: ReturnType<typeof setTimeout>[] = [];
const DELAYED_INBOX_RETRY_MS = [10_000, 25_000];
let playerMailModeTimer: ReturnType<typeof setTimeout> | null = null;
let deactivateActiveCharacter: (() => Promise<void>) | null = null;
let unsubscribeCharacter: (() => void) | null = null;
let lifecycleDestroyed = false;

function createContent(): HTMLDivElement {
  const root = document.createElement("div");
  // Fala 11c: lancuch wysokosci od popupu (klient daje .plugin-popup-content
  // flex:1 min-height:0) - bez tego .arkmail-root height:100% nie trzyma
  // i panele nie scrolluja sie niezaleznie.
  root.style.height = "100%";
  root.style.minHeight = "0";
  themeColorCleanup?.();
  themeColorCleanup = null;
  if (unmount) {
    unmount();
    unmount = null;
  }
  if (wideObserver) {
    wideObserver.disconnect();
    wideObserver = null;
  }
  scaleProbe?.remove();
  scaleProbe = null;
  if (store && handlersRef) {
    unmount = mountMailUi(root, store, handlersRef, diagnostics ?? undefined);
    const themedRoot = root.querySelector<HTMLElement>(".arkmail-root");
    if (themedRoot) themeColorCleanup = installThemeColors(themedRoot);
    // Szerokosc popupu -> uklad (Fala 10): >= WIDE_MIN_WIDTH dwa panele,
    // nizej jeden. ResizeObserver strzela od razu po observe, wiec uklad
    // startuje poprawny. Srodowisko bez ResizeObserver zostaje na waskim.
    if (typeof ResizeObserver !== "undefined") {
      const s = store;
      let rootWidth = 0;
      let measuredScale = 1;
      wideObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.target === scaleProbe) measuredScale = entry.contentRect.width;
          else if (entry.target === root || entry.target === undefined) rootWidth = entry.contentRect.width;
        }
        // Sonda jest rodzenstwem kontenera: repaint mountMailUi wymienia
        // dzieci kontenera, ale nie moze jej usunac. Jej szerokosc w pikselach
        // jest liczbowa skala, takze gdy klient zapisze ja jako calc(...).
        if (!scaleProbe && root.parentElement) {
          const probe = root.ownerDocument.createElement('span');
          probe.setAttribute('data-arkmail-scale-probe', '');
          probe.setAttribute('aria-hidden', 'true');
          probe.style.position = 'absolute';
          probe.style.visibility = 'hidden';
          probe.style.pointerEvents = 'none';
          probe.style.width = 'calc(1px * var(--window-font-scale, 1))';
          probe.style.height = '0';
          probe.style.padding = '0';
          probe.style.border = '0';
          root.parentElement.appendChild(probe);
          scaleProbe = probe;
          const initial = Number.parseFloat(
            root.ownerDocument.defaultView?.getComputedStyle(probe).width ?? '',
          );
          if (Number.isFinite(initial) && initial > 0) measuredScale = initial;
          wideObserver?.observe(probe);
        } else if (!scaleProbe) {
          measuredScale = readWindowFontScale(root);
        }
        s.setWide(shouldUseWideLayout(rootWidth, measuredScale));
      });
      wideObserver.observe(root);
    }
  }
  popupContentStore = store;
  popupContentHandlers = handlersRef;
  return root;
}

let handlersRef: MailUiHandlers | null = null;

export async function init(api: PluginApi) {
  apiRef = api;
  lifecycleDestroyed = false;
  popupOpenPromise = null;
  popupContentStore = null;
  popupContentHandlers = null;
  cleanupLegacyStorage();
  diagnostics = new DiagnosticsLog();
  diagnostics.record({ category: "lifecycle", action: "init", outcome: "start" });
  animalHeader = createAnimalHeader(() => handlersRef?.onSendAnimal?.());
  diagnosticsControl = createDiagnosticsControl(document, diagnostics);
  const headerActions = document.createElement("div");
  headerActions.style.display = "flex";
  headerActions.style.gap = "4px";
  headerActions.append(diagnosticsControl.element, animalHeader.element);

  popup = await api.ui.registerPersistentPopup({
    id: POPUP_ID,
    title: PLUGIN_NAME,
    headerActions,
    // Start: szeroki dwupanelowy na normalnym ekranie, waski na komorce
    // (85vw). Rozmiar ustawiony przez gracza zawsze wygrywa z tymi
    // wartosciami - po zmianie domyslnego pomocny jest reset rozmiaru.
    initialWidth: "min(1400px, 85vw)",
    initialHeight: "min(850px, 80vh)",
    createContent,
  });
  popup.onClose(() => store?.resetDeletion());

  const openPopup = (): void => {
    const handle = popup;
    if (!handle || handle.isOpen || popupOpenPromise) return;
    const task = Promise.resolve()
      .then(() => handle.open())
      .then(() => {
        if (lifecycleDestroyed || popup !== handle || !handle.isOpen) return;
        if (popupContentStore === store && popupContentHandlers === handlersRef) return;
        // open() mogl zbudowac pusta tresc przed aktywacja postaci albo
        // tresc poprzedniej postaci. Podmieniamy ja dopiero po otwarciu.
        handle.setBody(createContent());
      })
      .catch(() => {})
      .finally(() => {
        if (popupOpenPromise === task) popupOpenPromise = null;
      });
    popupOpenPromise = task;
  };

  const toggle = (): boolean => {
    if (!popup) return true;
    if (popup.isOpen) popup.close();
    else openPopup();
    return true;
  };

  aliasId = api.aliases.register(ALIAS_REGEX, toggle);
  menuHandle = api.ui.addPopupMenuEntry(PLUGIN_NAME, openPopup);
  footerHandle = api.ui.registerFooterButton(FOOTER_BUTTON_ID, {
    label: PLUGIN_NAME,
    command: "/arkmail",
    state: FOOTER_STATE,
  });

  let requestedName = api.character.getName();
  let activeName: string | null = null;
  let switchQueue: Promise<void> = Promise.resolve();
  const refreshPopup = (): void => {
    if (popup?.isOpen) popup.setBody(createContent());
  };
  const deactivateCurrent = async (): Promise<void> => {
    const deactivate = deactivateActiveCharacter;
    deactivateActiveCharacter = null;
    if (deactivate) await deactivate();
    activeName = null;
    refreshPopup();
  };

  const activateCharacter = async (character: string): Promise<boolean> => {
    diagnostics?.record({ category: "lifecycle", action: "activate", outcome: "start" });
    const storage = await openCharStorage(character, () => notify(api, STORAGE_WRITE_ERROR, { level: "error" }));
    diagnostics?.record({ category: "storage", action: "storage-open", outcome: "ok" });
    if (
      lifecycleDestroyed ||
      character.trim().toLowerCase() !== requestedName?.trim().toLowerCase()
    ) {
      await storage.close();
      return false;
    }
    storageRef = storage;
    transport = new DargothTransport(api, diagnostics ?? undefined);
    const lock = new SessionLock();
    const tasks = new Set<Promise<unknown>>();
    const trackTask = <T,>(task: Promise<T>): Promise<T> => {
      const tracked = task.finally(() => tasks.delete(tracked));
      tasks.add(tracked);
      return tracked;
    };
    type OperationSource = "manual" | "auto";
    let replayReviewRequired = false;
    let manualOperations = 0;
    let manualInterruptionNotified = false;
    const releaseReplayForManual = (): void => {
      if (!replayReviewRequired) return;
      replayReviewRequired = false;
      transport!.setOnline(true);
    };
    const notifyManualInterruption = (message: string): void => {
      if (manualInterruptionNotified) return;
      manualInterruptionNotified = true;
      notify(api, message, { level: "warning" });
    };
    const manualOperationBlocked = (): boolean => {
      if (replayReviewRequired) {
        releaseReplayForManual();
        return false;
      }
      if (playerMailMode) {
        notify(api, PLAYER_MAIL_MODE_BUSY_MSG, { level: "warning" });
        return true;
      }
      if (lock.locked) {
        notify(api, SESSION_BUSY_MSG, { level: "warning" });
        return true;
      }
      return false;
    };
    const runExclusive = <T,>(
      operation: () => Promise<T>,
      source: OperationSource = "manual",
    ): Promise<T> => {
      if (source === "manual") {
        manualInterruptionNotified = false;
        manualOperations++;
        releaseReplayForManual();
      }
      return trackTask(lock.runExclusive(operation)).finally(() => {
        if (source === "manual") manualOperations--;
      });
    };
    let autoRefreshOperations = 0;
    const runRefresh = (operation: () => Promise<void>, source: OperationSource): Promise<void> =>
      runExclusive(async () => {
        if (source === "auto") autoRefreshOperations++;
        try {
          await operation();
        } finally {
          if (source === "auto") autoRefreshOperations--;
        }
      }, source);
  let connectionGeneration = 0;
  let pendingOpen: { box: MailBox; entry: MailboxEntry; generation: number } | null = null;
  let archiveDownloadEta: DownloadEta | null = null;
  const cancelListeners = new Set<() => void>();
  const compatibleAdvanceListeners = new Set<() => void>();
  const sessionOpts = {
    ...SESSION_OPTS,
    diagnostics: diagnostics ?? undefined,
    onCancel: (cb: () => void): (() => void) => {
      cancelListeners.add(cb);
      return () => cancelListeners.delete(cb);
    },
    onCompatibleAdvance: (cb: () => void): (() => void) => {
      compatibleAdvanceListeners.add(cb);
      return () => compatibleAdvanceListeners.delete(cb);
    },
  };
  // Fala 16j: linie pocztowe (cls 'mail') przychodzace pod blokada sesji
  // to odpowiedzi na komendy pluginu - tlumione w glownym oknie gry.
  // Reczne "listy" gracza i powiadomienia POCZTA przychodza poza
  // blokada i zostaja widoczne.
  // Fala 28h: WYJATEK compose - krotki dialog (prompty Adresat:/Temat:/
  // DW:, numeracja, wynik ok/blad), nie spam. Pod compose linie mail
  // przechodza do okna, zeby gracz widzial, co pisze i co odpowiedzial
  // serwer. Listingi/tresci (spam) gagowane jak dotychczas.
  let composeVisible = false;
  transport.setGagPredicate(() => lock.locked && !composeVisible);
  // Fala 28: jednorazowy przeglad storage - rekordy oznaczone przez
  // STARE wersje jako nieobecne na serwerze (missingOnServer) fizycznie
  // wypadaja. Od tej wersji purge dzieje sie przy kazdym gone-markingu.
  const archive = normalizeArchive(storage.getLetters()).filter(
    (l) => l.missingOnServer !== true,
  );
  storage.setLetters(archive);
  diagnostics?.record({
    category: "archive", action: "load", outcome: "ok", count: archive.length,
  });
  const composePrefs = storage.getJSON<{ template?: LetterTemplate; width?: number }>(COMPOSE_KEY);
  store = new MailUiStore({
    characterName: character,
    notifyEnabled: storage.getJSON<boolean>(NOTIFY_KEY) ?? true,
    autoRefreshEnabled: storage.getJSON<boolean>(AUTO_REFRESH_KEY) ?? true,
    archive,
    composeTemplate: composePrefs?.template ?? "plain",
    composeWidth: composePrefs?.width ?? 60,
    // Fala 18c: flagi kompletnej indeksacji skrzynek (brama Kontaktow).
    indexMeta: storage.getJSON<Partial<Record<MailBox, string>>>(INDEX_KEY) ?? {},
    archiveGaps: storage.getJSON<Partial<Record<MailBox, string[]>>>(ARCHIVE_GAPS_KEY) ?? {},
    // Fala UI-2: ksiazka adresowa (osobne klucze; wipe jej nie tyka).
    // Imiona: migracja ze starego klucza pul jest jednorazowa i
    // zostawia stary klucz nietkniety (bezpieczny rollback).
    people: migratePeople(storage),
    importedAliases: loadImportedAliases(storage),
    groups: loadGroups(storage),
  });
  const ui = store;
  unsubAnimalHeader?.();
  unsubAnimalHeader = ui.subscribe((state) => {
    animalHeader?.update(state.wide, state.animalFlying);
  });
  animalHeader?.update(ui.state.wide, ui.state.animalFlying);
  const mailbox = new MailboxSession(transport, sessionOpts);
  const pager = new PagerSession(transport, sessionOpts);
  const editor = new EditorSession(transport, sessionOpts);
  const importer = new ImportSession(transport, sessionOpts);

  /**
   * Kontakty WYLACZNIE z korespondencji (nadawcy/adresaci) - bez
   * doklejania calej bazy znanych osob klienta. (Decyzja uzytkownika,
   * Fala 7b: zakladka Kontakty ma pokazywac tylko osoby, z ktorymi jest
   * realna poczta.)
   * Fala 14a: liczniki z ARCHIWUM, nie z zaladowanych widokow - widok
   * skrzynki to domyslnie pierwsze 50 wpisow i licznik skakal/znikal
   * po refreshu (zgloszenie 2026-10-19); archiwum kumuluje kazdy
   * pobrany listing i przetrwa refresh oraz restart.
   */
  const rebuildContacts = (): void => {
    // Fala UI-2: czlonkowie zaimportowanych aliasow dolaczaja do bazy
    // ze zrodlem 'alias' (mergeContacts); aliasow nie edytujemy.
    const contacts = contactsFromArchiveWithAliases(
      ui.state.archive,
      ui.state.importedAliases,
      ui.state.characterName,
    );
    ui.setContacts(contacts);
    diagnostics?.record({
      category: "contacts", action: "update", outcome: "ok", count: contacts.length,
    });
  };

  // Start i restart: archiwum jest juz wczytane, a kontakty musza byc
  // gotowe przed pierwszym createContent. Bez tej inicjalizacji znikaly
  // do pierwszej pozniejszej operacji wywolujacej rebuildContacts.
  rebuildContacts();

  /**
   * Import osob z gry (Fala UI-2): komenda "zapamietani"/
   * "przedstawieni". Import DOLACZA imiona do ksiazki adresowej
   * (dedup bez wielkosci liter), nigdy niczego nie kasuje.
   * Ksiazka jest baza, z ktorej gracz sklada grupy recznie -
   * import NIE tworzy grup.
   */
  const importPeople = (kind: PeopleImportKind): void => {
    if (manualOperationBlocked()) return;
    const label = kind === "zapamietani" ? "zapamietanych" : "przedstawionych";
    const generation = connectionGeneration;
    ui.setBusy(`Importuje ${label}...`);
    void runExclusive(async () => {
      const names = await importer.fetchPeople(kind);
      if (generation !== connectionGeneration) return;
      const before = ui.state.people.length;
      const people = unionPeople(ui.state.people, names);
      savePeople(storage, people);
      ui.setPeople(people);
      diagnostics?.record({
        category: "contacts", action: "people", outcome: "ok",
        before, after: people.length, added: people.length - before, count: names.length,
      });
      notify(api, `Liczba pobranych osob: ${names.length}. Liczba nowych osob w ksiazce: ${people.length - before}.`, { level: "success" });
    })
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) {
          notify(api, isImportTimeout(err) ? OPERATION_TIMEOUT_MSG : "Nie udalo sie zaimportowac osob z gry.", { level: "error" });
        }
      })
      .finally(() => {
        if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
      });
  };

  /**
   * Import aliasow pocztowych z gry (Fala UI-2): tylko odczyt -
   * aliasow nie edytujemy, rozstrzyga je serwer przy wysylce,
   * nie wchodza do eksportu/importu pliku. Adresaci aliasow
   * dolaczaja do ksiazki adresowej (dedup).
   */
  const importAliases = (): void => {
    if (manualOperationBlocked()) return;
    const generation = connectionGeneration;
    ui.setBusy("Importuje aliasy pocztowe...");
    void runExclusive(async () => {
      const aliases = await importer.fetchAliases();
      if (generation !== connectionGeneration) return;
      const oldConflicts = new Set(
        findGroupAliasConflicts(ui.state.groups, ui.state.importedAliases)
          .map((group) => group.name.trim().toLowerCase()),
      );
      const newConflicts = findGroupAliasConflicts(ui.state.groups, aliases)
        .filter((group) => !oldConflicts.has(group.name.trim().toLowerCase()));
      saveImportedAliases(storage, aliases);
      ui.setImportedAliases(aliases);
      const before = ui.state.people.length;
      const people = unionPeople(
        ui.state.people,
        aliases.flatMap((a) => a.targets),
      );
      savePeople(storage, people);
      ui.setPeople(people);
      rebuildContacts();
      diagnostics?.record({
        category: "contacts", action: "aliases", outcome: "ok",
        count: aliases.length, before, after: people.length, added: people.length - before,
      });
      notify(api, `Zaimportowano aliasy. Liczba aliasow: ${aliases.length}. Liczba osob dopisanych do ksiazki: ${people.length - before}.`, { level: "success" });
      if (newConflicts.length > 0) {
        notify(api, `Nowe konflikty grup z aliasami: ${newConflicts.map((group) => group.name).join(", ")}.`, { level: "warning" });
      }
    })
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) {
          notify(api, isImportTimeout(err) ? OPERATION_TIMEOUT_MSG : "Nie udalo sie zaimportowac aliasow z gry.", { level: "error" });
        }
      })
      .finally(() => {
        if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
      });
  };

  /**
   * Fala 14b: po odlozeniu listu w niewyslanych (compose poza poczta lub
   * przekazanie) pulsuja zakladka Listy i skrzynka Niewyslane (~3 s), zeby
   * uzytkownik widzial, GDZIE list trafil. Ponowne odlozenie przedluza
   * pulsowanie (restart timera).
   */
  const flashUnsent = (): void => {
    ui.setUnsentFlash(true);
    if (unsentFlashTimer !== null) clearTimeout(unsentFlashTimer);
    unsentFlashTimer = setTimeout(() => {
      unsentFlashTimer = null;
      ui.setUnsentFlash(false);
    }, 3000);
  };

  /**
   * Pobranie skrzynek. Tryb "sync" (domyslny, Fala 12b): swieza strona
   * SYNCHRONIZUJE sie z widokiem - znane wpisy aktualizowane w miejscu,
   * nowe doklejane na koncu (najnowszy), wczytane starsze strony
   * ZOSTAJA. Tryb "replace": pelna wymiana widoku (po skasowaniu listu
   * - lista ma byc ukryta natychmiast, nawet z ucietych listingow).
   * Kontrakt sync: ui/store.ts syncMailboxPage, tests/syncMailbox.test.ts.
   */
  /** Wnetrze refreshBoxes: pobranie i zastosowanie listingow (pod lockiem). */
  const fetchBoxes = async (
    boxes: MailBox[],
    mode: "sync" | "replace",
    source: "auto" | "manual",
    automatic = false,
  ): Promise<void> => {
    const generation = connectionGeneration;
    // Flaga automatic dotyczy wylacznie zadan w tle. Operacje powiazane
    // z recznym dzialaniem moga odswiezyc skrzynki takze przy opcji off.
    const autoDisabled = (): boolean => automatic && !ui.state.autoRefreshEnabled;
    for (let index = 0; index < boxes.length; index++) {
      const box = boxes[index]!;
      const parkRemaining = (): void => {
        if (source !== "auto" || !automaticMailCommandsBlocked) return;
        for (const pending of boxes.slice(index)) pendingRefresh.add(pending);
      };
      if (autoDisabled()) throw new Error("operacja anulowana");
      if (source === "auto" && automaticMailCommandsBlocked) {
        parkRemaining();
        throw new Error("operacja anulowana");
      }
      ui.setBusy(`Pobieram skrzynke ${box}...`);
      let res: MailboxResult;
      try {
        res = await mailbox.fetch(box);
      } catch (error: unknown) {
        if (isOperationCancelled(error)) parkRemaining();
        throw error;
      }
      // Zmiana polaczenia albo wejscie gracza moze nastapic miedzy
      // rozwiazaniem sesji a tym krokiem. Anulowanego wyniku nie wolno
      // zastosowac do archiwum. To samo dotyczy wylaczenia zadan w tle.
      if (generation !== connectionGeneration) throw new Error("operacja anulowana");
      if (autoDisabled()) throw new Error("operacja anulowana");
      if (source === "auto" && automaticMailCommandsBlocked) {
        parkRemaining();
        throw new Error("operacja anulowana");
      }
      // Fala 30b: granica dnia strony (najstarszy dzien swiezego
      // listingu) - przy UCIETYM listingu wpisy scisle nowsze, ktorych
      // strona nie raportuje, na pewno nie ma ich juz w skrzynce
      // (strona jest ciagla od najnowszego). Usuwamy je z widoku
      // i oznaczamy w archiwum. Dzien graniczny nietkniety.
      // w polowie dnia) - wzorzec zakresowy jak w Fali 24e.
      const boundaryDay = ((): string | undefined => {
        if (res.kind !== "lista") return undefined;
        const oldest = oldestEntry(res.entries);
        if (!oldest?.date) return undefined;
        const p = (n: number): string => String(n).padStart(2, "0");
        return `${oldest.date.year}-${p(oldest.date.month)}-${p(oldest.date.day)}`;
      })();
      // Fala 41: archiwum pierwsze, widok po nim. KAZDE pobranie
      // listingu wkleja wynik ze STALA TOZSAMOSCIA tresci (nowy wpis
      // = nowy rekord; znana tresc = dopasowanie bez duplikatu).
      // Wpis dostaje archiveId ROZWIAZANEGO rekordu (istniejacego albo
      // dopisanego). Tylko nieucieta komenda "listy <skrzynka>" jest
      // pelna prawda o skrzynce (szukanie, re-kotwice i paginacje maja
      // wlasne komendy i call-site'y).
      let resolvedIds: string[] | undefined;
      if (res.kind === "lista") {
        const listingRecords = recordsOfListing(box, res.entries);
        if (!res.header.truncated) {
          const replaced = replaceBoxLetters(ui.state.archive, box, listingRecords);
          ui.setArchive(replaced.letters);
          resolvedIds = replaced.resolvedIds;
          if (replaced.removedIds.size > 0) pruneGoneFromView(box, replaced.removedIds);
          // Fala 25 (blad 1, decyzja D1): nieuciety listing z komenda
          // "listy <skrzynka>" = skrzynka zweryfikowana w calosci.
          // Stempel dostaje KAZDA sciezka pelnej wiedzy, nie tylko
          // pedzel indeksacji - po "Odswiez + Wczytaj wszystkie"
          // status w Archiwum/Kontaktach klamal ("niekompletna"),
          // mimo ze skrzynki byly zweryfikowane listingiem.
          clearArchiveGaps(box);
          ui.setIndexMeta({ ...ui.state.indexMeta, [box]: new Date().toISOString() });
          persistIndexMeta();
        } else {
          // Uciety listing = wklejanie bez kasowania (starsze strony
          // zyja pod swoimi scanKey); przyciecie zakresowe nowszych
          // niz granica dnia (Fala 30b).
          const merged = mergeListingPage(ui.state.archive, box, listingRecords);
          diagnostics?.record({
            category: "archive", action: "merge", outcome: "ok", box,
            before: ui.state.archive.length, after: merged.letters.length,
            added: merged.added,
          });
          ui.setArchive(merged.letters);
          resolvedIds = merged.resolvedIds;
          if (boundaryDay !== undefined) {
            markGoneFromServerNewerThan(box, merged.freshIds, boundaryDay);
          }
        }
      } else if (res.kind === "pusta" && res.reason === "puste") {
        // Pusta skrzynka (reason "puste", nie "filtr") = pelna prawda:
        // wszystkie jej rekordy odpadly (skrzynka jest pusta).
        const replaced = replaceBoxLetters(ui.state.archive, box, []);
        ui.setArchive(replaced.letters);
        if (replaced.removedIds.size > 0) pruneGoneFromView(box, replaced.removedIds);
        // Fala 25 (blad 1, decyzja D1): pusta skrzynka to kompletna
        // wiedza o skrzynce - ten sam stempel co przy nieucietym listingu.
        clearArchiveGaps(box);
        ui.setIndexMeta({ ...ui.state.indexMeta, [box]: new Date().toISOString() });
        persistIndexMeta();
      }
      // Fala 14f: pusty listing TEZ nadpisuje biezacy kontekst serwera.
      if (res.kind === "lista") stampEntries(box, res.entries, resolvedIds);
      else bumpCtx(box);
      if (res.kind === "lista" && mode === "sync") {
        // null = brak widoku / widok pusty -> pelne zastosowanie.
        const synced = ui.syncMailboxPage(box, res.entries, res.header.truncated, boundaryDay);
        if (!synced) ui.applyMailbox(box, res);
      } else {
        ui.applyMailbox(box, res);
      }
      // Kazda skrzynka ma wlasny punkt zatwierdzenia. Blad kolejnej
      // nie moze oddzielic widoku i metadanych od trwalego archiwum.
      finalizeArchiveChange();
    }
  };

  /**
   * Fala 30c: widok skrzynki wyrzuca wpisy o usunietych id - operacja
   * lokalna, zero komend.
   */
  const pruneGoneFromView = (box: MailBox, removedIds: Set<string>): void => {
    ui.pruneMailboxEntries(box, removedIds);
  };

  /**
   * Fala 24e/28: purge ZAKRESOWY po klamrze przeczesu incrementalnego.
   * Klamra zatrzymuje przeces na przecieciu z baza, wiec pelny
   * markGoneFromServer usunalby niesprawdzone rekordy. Usuwamy tylko
   * rekordy NOWSZE niz boundaryDay (najstarszy dzien widziany w tej
   * petli): strony listingu sa ciagle od najnowszego, wiec wszystko
   * nowsze musialo przejsc przez pobrane strony. Dzien graniczny
   * (<= boundaryDay) nietkniety - klamra mogla uciac go w polowie
   * strony.
   */
  const markGoneFromServerNewerThan = (
    box: MailBox,
    freshIds: Set<string>,
    boundaryDay: string,
  ): void => {
    const purged = purgeGoneLettersNewerThan(ui.state.archive, box, freshIds, boundaryDay);
    if (purged.removedIds.size === 0) return;
    ui.setArchive(purged.letters);
    pruneGoneFromView(box, purged.removedIds);
  };

  const refreshBoxes = (
    boxes: MailBox[],
    mode: "sync" | "replace" = "sync",
    source: "auto" | "manual" = "auto",
    automatic = false,
  ): void => {
    if (replayReviewRequired && source === "auto") return;
    if (automatic && !ui.state.autoRefreshEnabled) return;
    if (ui.state.tab === "usuwanie") ui.resetDeletion();
    ui.clearSearchBoxes(boxes);
    const generation = connectionGeneration;
    let cancelled = false;
    void runRefresh(() => fetchBoxes(boxes, mode, source, automatic), source)
      .catch((err: unknown) => {
        cancelled = isOperationCancelled(err);
        if (source === "manual" && !cancelled) {
          notify(api, humanizeMailError(err instanceof Error ? err.message : String(err)), {
            title: "Blad odswiezania",
            level: "error",
          });
        }
      })
      .finally(() => {
        if (generation !== connectionGeneration) return;
        ui.setBusy(null);
        if (cancelled && source === "auto" && pendingRefresh.size > 0) scheduleRefresh([]);
        drainPendingOpen();
      });
  };

  // Fala 16c: reconnect/re-login uniewaznia kontekst listingu serwera.
  // Nowa sesja serwera NIE MA "biezacego listingu" - wpisy sprzed
  // polaczenia musza przejsc re-kotwice, inaczej "przeczytaj list N"
  // leci na pusto ("Zadne listy nie zostaly wybrane.", log 2026-10-19
  // 17:13:14; zgloszenie pkt 3/13 "klikam i nie moge wyswietlic listu").
  // Po uniewaznieniu auto-refresh daje widokowi swieze stemple.
  const cancelConnectionOperations = (resetMailState = true): void => {
    connectionGeneration++;
    pendingOpen = null;
    listingCtx = null;
    if (resetMailState) lastMailState = null;
    clearPagerOrphan();
    transport!.setOnline(false);
    lock.cancelWaiting();
    for (const cancel of [...cancelListeners]) cancel();
    if (loadAllFlag) cancelFlag(loadAllFlag);
    if (indexFlag) cancelFlag(indexFlag);
    if (archiveDownloadFlag) cancelFlag(archiveDownloadFlag);
    archiveDownloadEta = null;
    loadAllFlag = null;
    indexFlag = null;
    archiveDownloadFlag = null;
    pendingRefresh.clear();
    drainScheduled = false;
    for (const timer of delayedInboxTimers) clearTimeout(timer);
    delayedInboxTimers = [];
    if (unsentFlashTimer !== null) clearTimeout(unsentFlashTimer);
    unsentFlashTimer = null;
    ui.setUnsentFlash(false);
    playerMailMode = false;
    automaticMailCommandsBlocked = false;
    transport!.setPlayerMailMode(false);
    awaitingPlayerMailPrompt = false;
    clearPlayerMailModeTimer();
    animalSendSerial++;
    animalSendPending = false;
    disarmSlucham();
    endAnimalFlight();
    ui.setBusy(null);
    ui.setLoadAll(null);
    ui.setIndexRun(null);
    ui.setArchiveDownload(null);
    ui.resetDeletion();
  };
  /**
   * Fala 25 (blad 3, krytyczny): client.connect odpala na OTWARCIU
   * WebSocketa - takze na EKRANIE LOGOWANIA, zanim gracz poda nazwe
   * postaci. Login w kliencie jest prompt-driven: kazda linia na
   * ekranie logowania jest traktowana jako nazwa postaci. Auto-refresh
   * "listy ..." po connect ladowal komende na prompt nazwy i zabijal
   * logowanie ("Nie ma takiej postaci" - potwierdzone przez dwoch
   * graczy; dzialalo dopiero czyszczenie danych + usuniecie pluginu +
   * ctrl+r; z arkadia.rpg.pl logowanie dzialalo, wiec winny byl
   * plugin). Connect kasuje wylacznie operacje poprzedniej sesji;
   * brame otwieraja WYLACZNIE sygnaly potwierdzajace obecnosc w grze
   * (GMCP postaci / pokoju / stanu poczty) albo faktyczne wznowienie
   * sesji przez proxy (resumed && !upstreamClosed). Rozbrojenie:
   * client.disconnect oraz gmcp_msg.system.login (komunikat serwera
   * o zamknieciu sesji - wylapuje tez kick, gdy disconnect nie zdazy
   * nadejsc).
   */
  // Fala 27 (anti-replay): true = ostatnia ramka proxy.session mowila,
  // ze gra zamknela polaczenie. Proxy odtwarza wtedy bufor martwej
  // sesji (w tym STARE envelope'y GMCP) i zamyka socket - takie
  // odtworzone sygnaly obecnosci NIE MOGA uzbroic bramy na ekranie
  // logowania (powrot buga 3). Flage kasuje wylacznie client.connect
  // albo attach zywej sesji (resumed i brak upstreamClosed).
  let lastUpstreamClosed = false;
  let emptyReplayHandled = false;
  const onClientConnect = (): void => {
    diagnostics?.record({ category: "transport", action: "connect", outcome: "ok" });
    lastUpstreamClosed = false;
    emptyReplayHandled = false;
    // Stan GMCP resetuje disconnect/zmiana postaci. Sam connect moze
    // poprzedzac swieza ramke po replayu proxy i nie moze zatrzec jej roznicy.
    cancelConnectionOperations(false);
  };
  const armGameTransport = (): void => {
    const changed = !transport!.isOnline();
    transport!.setOnline(true);
    if (changed) diagnostics?.record({ category: "transport", action: "online", outcome: "ok" });
  };
  const onGamePresence = (): void => {
    if (lastUpstreamClosed || replayReviewRequired) return;
    armGameTransport();
  };
  // Fala 27 (blad A): pluginy Dargoth laduja sie hot-load - install/
  // enable W GRZE nastepuje PO sygnalach obecnosci (char.info itd.)
  // i brama zostaje wiecznie rozbrojona. Generyczny event 'gmcp'
  // (MudClient emituje go dla KAZDEGO envelope'a, PluginApi.ts) jest
  // dowodem ZYWEGO ruchu z gry - Arkadia wysyla Char.State przy
  // kazdym ticku, wiec uzbrojenie nastepuje w ciagu sekund. Straz
  // anti-replay obowiazuje identycznie jak dla sygnalow gate.
  const onAnyGmcp = (): void => {
    if (lastUpstreamClosed || replayReviewRequired) return;
    armGameTransport();
  };
  const onProxySession = (session: unknown): void => {
    const s = session as {
      resumed?: unknown;
      upstreamClosed?: unknown;
      replayedBytes?: unknown;
    } | null | undefined;
    diagnostics?.record({
      category: "transport", action: "state", outcome: "ok",
      resumed: s?.resumed === true,
      upstreamClosed: s?.upstreamClosed === true,
      length: typeof s?.replayedBytes === "number" && Number.isSafeInteger(s.replayedBytes)
        ? s.replayedBytes
        : undefined,
    });
    // Fala 27 (blad B): proxy Go wysyla upstreamClosed WYLACZNIE gdy
    // true (json:"upstreamClosed,omitempty", proxy/session.go) - sesja
    // zywa ma klucz POMINIETY, wiec === false nigdy nie przechodzilo
    // i uzbrajanie na wznowieniu sesji nigdy nie odpalalo. Klient
    // sam uzywa poprawnego !upstreamClosed (PlayerIdentity.ts).
    if (s?.resumed === true && !s?.upstreamClosed) {
      lastUpstreamClosed = false;
      if (s.replayedBytes !== 0) {
        if (replayReviewRequired) return;
        const interruptedManual =
          manualOperations > 0 || playerMailMode || animalSendPending || animalFlight;
        replayReviewRequired = true;
        cancelConnectionOperations();
        if (interruptedManual) {
          notifyManualInterruption(
            "Wznowienie polaczenia przerwalo poprzednia operacje. Ponow ja, gdy bedziesz gotowy.",
          );
        }
        return;
      }
      replayReviewRequired = false;
      if (emptyReplayHandled) return;
      emptyReplayHandled = true;
      armGameTransport();
      refreshBoxes(["odebrane", "nieprzeczytane", "wyslane", "niewyslane"], "sync", "auto", true);
    } else if (s?.upstreamClosed === true) {
      // Fala 26: proxy wprost mowi, ze gra zamknela polaczenie (kick:
      // ramka 'ended' albo 'attached' z upstreamClosed=true - obie
      // przychodza PRZED ekranem logowania / gmcp_msg.system.login).
      // Rozbrajamy natychmiast, zamiast czekac na system.login.
      lastUpstreamClosed = true;
      replayReviewRequired = false;
      onClientDisconnect();
    } else {
      // Swiezy attach (brak resumed i upstreamClosed) - czysta sesja
      // na ekranie logowania; zdejmujemy straz anti-replay.
      lastUpstreamClosed = false;
      emptyReplayHandled = false;
      replayReviewRequired = false;
    }
  };
  const onClientDisconnect = (): void => {
    diagnostics?.record({
      category: "transport", action: "disconnect", outcome: "ok",
      locked: manualOperations > 0 || playerMailMode || animalSendPending || animalFlight,
    });
    const interruptedManual =
      manualOperations > 0 || playerMailMode || animalSendPending || animalFlight;
    replayReviewRequired = false;
    cancelConnectionOperations();
    if (interruptedManual) notifyManualInterruption(CONNECTION_INTERRUPTED_MSG);
  };
  const onSystemLogin = (): void => {
    onClientDisconnect();
  };
  api.events.on("client.connect", onClientConnect);
  api.events.on("client.disconnect", onClientDisconnect);
  api.events.on("gmcp", onAnyGmcp);
  api.events.on("gmcp.char.info", onGamePresence);
  api.events.on("gmcp.char.name", onGamePresence);
  api.events.on("gmcp.mail.state", onGamePresence);
  api.events.on("gmcp_msg.room.long", onGamePresence);
  api.events.on("proxy.session", onProxySession);
  api.events.on("gmcp_msg.system.login", onSystemLogin);

  /**
   * Koalescencja odswiezen ze zdarzen zewnetrznych (Fala 13a): powiadomienie
   * tekstowe i GMCP Mail.State zwykle przychodza RAZEM (to samo zdarzenie
   * serwera) - bez zbiornika kazde zrodlo kolejkowaloby osobny refresh,
   * marnujac komendy i blokade. Skrzynki laduja w zbiorniku; jedna sesja
   * drenazuja pobiera caly aktywny zbior; zdarzenia naplywajace w trakcie
   * drenazu odpalaja dokladnie jedna kolejna ture.
   */
  const pendingRefresh = new Set<MailBox>();
  let drainScheduled = false;
  /**
   * Fala 24f2: reczny tryb czytania poczty gracza (zgloszenie
   * 2026-10-21: "ArkMail blokowal wpisywanie komend jak sie wyswietla
   * list recznie"). Wejscie: echo komendy pocztowej gracza poza
   * blokada. Przechwycone q/x albo jego echo natychmiast odblokowuje
   * dzialania uzytkownika, a zwykly prompt odblokowuje automatyzacje.
   * Bezczynnosc przed q/x pozostaje awaryjnym wyjsciem. scheduleRefresh
   * PARKUJE do zwyklego promptu - pager gracza zjadlby komende listujaca.
   * Zadna pozna linia poza operacja nie moze odpowiedziec "q" i zabic sesji.
   */
  // Blokada interfejsu i blokada automatyzacji to rozne stany. Reczne q/x
  // natychmiast zdejmuje pierwsza; druga znika dopiero na zwyklym prompcie.
  let playerMailMode = false;
  let automaticMailCommandsBlocked = false;
  let awaitingPlayerMailPrompt = false;
  const scheduleRefresh = (boxes: MailBox[]): void => {
    if (replayReviewRequired) return;
    // Wylaczenie nie parkuje nowych zadan na pozniej: zdarzenia w tle
    // zostaja bez komend az do recznej operacji lub ponownego wlaczenia.
    if (!ui.state.autoRefreshEnabled) return;
    for (const b of boxes) pendingRefresh.add(b);
    // Fala 24f2: w recznym trybie poczty gracza zadna komenda pluginu
    // nie wychodzi - parkujemy do jego wyjscia z trybu.
    if (automaticMailCommandsBlocked) return;
    if (drainScheduled) return;
    drainScheduled = true;
    const generation = connectionGeneration;
    void runRefresh(async () => {
        // Zadanie moglo czekac na locka w chwili wylaczenia opcji.
        if (!ui.state.autoRefreshEnabled) {
          pendingRefresh.clear();
          return;
        }
        const batch = [...pendingRefresh];
        pendingRefresh.clear();
        ui.clearSearchBoxes(batch);
        await fetchBoxes(batch, "sync", "auto", true);
      }, "auto")
      .catch(() => {})
      .finally(() => {
        if (generation !== connectionGeneration) return;
        ui.setBusy(null);
        drainScheduled = false;
        if (pendingRefresh.size > 0) scheduleRefresh([]);
        drainPendingOpen();
      });
  };

  const clearPlayerMailModeTimer = (): void => {
    if (playerMailModeTimer !== null) {
      clearTimeout(playerMailModeTimer);
      playerMailModeTimer = null;
    }
  };
  const exitPlayerMailMode = (): void => {
    if (!playerMailMode && !automaticMailCommandsBlocked) return;
    playerMailMode = false;
    automaticMailCommandsBlocked = false;
    transport!.setPlayerMailMode(false);
    awaitingPlayerMailPrompt = false;
    clearPlayerMailModeTimer();
    // Fala 24f2: po sesji gracza inbox na pewno wymaga weryfikacji
    // (mogl czytac/kasowac) + drenaz wszystkiego, co zaparkowane
    // (pendingRefresh zbiera tez skrzynki z Fali 24f3).
    scheduleRefresh(["odebrane", "nieprzeczytane"]);
  };
  const armPlayerMailModeIdle = (idleMs = PLAYER_MAIL_MODE_IDLE_MS): void => {
    clearPlayerMailModeTimer();
    playerMailModeTimer = setTimeout(() => {
      playerMailModeTimer = null;
      exitPlayerMailMode();
    }, idleMs);
  };
  const enterPlayerMailMode = (): void => {
    clearPagerOrphan();
    pendingOpen = null;
    if (automaticMailCommandsBlocked) {
      if (playerMailMode && !awaitingPlayerMailPrompt) armPlayerMailModeIdle();
      return;
    }
    const interruptedManual = manualOperations > 0 || animalSendPending || animalFlight;
    playerMailMode = true;
    automaticMailCommandsBlocked = true;
    transport!.setPlayerMailMode(true);
    awaitingPlayerMailPrompt = false;
    armPlayerMailModeIdle();
    // Gracz przejmuje poczte natychmiast. Sesje same sprzataja
    // subskrypcje i timery; petle dostaja flage stop przed kolejna
    // komenda. Automatyczne listingi wracaja przez pendingRefresh,
    // natomiast reczne operacje UI koncza sie bez wznowienia.
    lock.cancelWaiting();
    for (const cancel of [...cancelListeners]) cancel();
    if (loadAllFlag) cancelFlag(loadAllFlag);
    if (indexFlag) cancelFlag(indexFlag);
    if (archiveDownloadFlag) cancelFlag(archiveDownloadFlag);
    archiveDownloadEta = null;
    for (const timer of delayedInboxTimers) clearTimeout(timer);
    delayedInboxTimers = [];
    ui.setBusy(null);
    ui.setLoadAll(null);
    ui.setIndexRun(null);
    ui.setArchiveDownload(null);
    if (interruptedManual) notifyManualInterruption(PLAYER_MAIL_INTERRUPTED_MSG);
  };
  const closePlayerMailModeLocally = (): void => {
    if (!playerMailMode && !automaticMailCommandsBlocked) return;
    // q/x jest wystarczajacym sygnalem do odblokowania dzialan uzytkownika.
    // Nie czekamy na prompt ani zaden limit czasu. Automatyzacja pozostaje
    // wstrzymana, bo echo ani prompt pagera nie dowodza zamkniecia pagera.
    playerMailMode = false;
    transport!.setPlayerMailMode(false);
    awaitingPlayerMailPrompt = true;
    clearPlayerMailModeTimer();
  };
  const beginPagerModal = (): void => {
    transport!.beginModal({
      pager: {
        onUserCommand: (command) => {
          enterPlayerMailMode();
          if (/^(?:q|x)$/i.test(command.trim())) closePlayerMailModeLocally();
        },
        onCompatibleAdvance: () => {
          for (const listener of [...compatibleAdvanceListeners]) listener();
        },
        onCommandDropped: () => notify(
          api,
          MODAL_QUEUE_DROPPED_MESSAGE,
          { level: "warning" },
        ),
      },
    });
  };

  /** Fala 16a: retry refreshu odebranych po lagu serwera (szczegoly przy
   *  DELAYED_INBOX_RETRY_MS). Koalescencja przez sam scheduleRefresh. */
  const scheduleDelayedInboxRefresh = (): void => {
    for (const t of delayedInboxTimers) clearTimeout(t);
    delayedInboxTimers = [];
    if (replayReviewRequired || !ui.state.autoRefreshEnabled) return;
    const generation = connectionGeneration;
    delayedInboxTimers = DELAYED_INBOX_RETRY_MS.map((ms) =>
      setTimeout(() => {
        if (generation !== connectionGeneration) return;
        scheduleRefresh(["odebrane", "nieprzeczytane"]);
      }, ms),
    );
  };

  /**
   * GMCP Mail.State (Fala 13a): deklaratywne zrodlo prawdy o skrzynkach.
   * Serwer wysyla je po zalogowaniu oraz przy otrzymywaniu i czytaniu
   * poczty; klient emituje jako "gmcp.mail.state" (path lowercasowany
   * w gmcp.ts). Po co, skoro sa linie tekstowe: one potrafia sie rozjechac
   * ze stanem (log 1999-09-05 01:03 - "Masz nowa poczte od X.", a 15 s
   * pozniej przy ladowaniu zwierzecia "Nie masz zadnych nieprzeczytanych
   * listow.", choc list byl w skrzynce). GMCP jest WYZWALACZEM odswiezenia;
   * badge nadal liczy sie z listingow (computeBadge).
   *
   * Kontrakt: pierwsza ramka po starcie odswieza tylko grupy z flaga true;
   * kolejne ramki reaguja na ZMIANE pola (obie strony: true->false tez,
   * bo poczte mozna przeczytac na fizycznej poczcie); identyczna ramka
   * nic nie robi; ramka bez trzech booleanow jest ignorowana.
   */
  let lastMailState: { unread: boolean; unreceived: boolean; unsent: boolean } | null = null;
  const onMailState = (d: unknown): void => {
    if (!d || typeof d !== "object") return;
    const s = d as { unread?: unknown; unreceived?: unknown; unsent?: unknown };
    if (
      typeof s.unread !== "boolean" ||
      typeof s.unreceived !== "boolean" ||
      typeof s.unsent !== "boolean"
    ) {
      return;
    }
    const cur = { unread: s.unread, unreceived: s.unreceived, unsent: s.unsent };
    diagnostics?.record({ category: "gmcp", action: "state", outcome: "ok", ...cur });
    const prev = lastMailState;
    if (
      prev &&
      cur.unread === prev.unread &&
      cur.unreceived === prev.unreceived &&
      cur.unsent === prev.unsent
    ) {
      return;
    }
    lastMailState = cur;
    const boxes = new Set<MailBox>();
    const inboxTouched = prev
      ? cur.unread !== prev.unread || cur.unreceived !== prev.unreceived
      : cur.unread || cur.unreceived;
    if (inboxTouched) {
      boxes.add("odebrane");
      boxes.add("nieprzeczytane");
    }
    if (prev ? cur.unsent !== prev.unsent : cur.unsent) {
      boxes.add("niewyslane");
      boxes.add("wyslane");
    }
    if (boxes.size > 0) scheduleRefresh([...boxes]);
  };
  api.events.on("gmcp.mail.state", onMailState);

  const persistArchive = (): void => {
    storage.setLetters(ui.state.archive);
    diagnostics?.record({
      category: "archive", action: "save", outcome: "ok", count: ui.state.archive.length,
    });
  };

  const persistArchiveConfirmed = async (letters: readonly ArchiveLetter[]): Promise<void> => {
    await storage.setLettersConfirmed(letters);
  };

  /** Wspolny koniec zmiany archiwum: zapis i natychmiastowa przebudowa osob. */
  const finalizeArchiveChange = (): void => {
    persistArchive();
    rebuildContacts();
  };

  /** Fala 18c: flagi kompletnej indeksacji skrzynek (brama Kontaktow). */
  const persistIndexMeta = (): void => {
    storage.setJSON(INDEX_KEY, ui.state.indexMeta);
  };

  const persistArchiveGaps = (): void => {
    storage.setJSON(ARCHIVE_GAPS_KEY, ui.state.archiveGaps);
  };

  const recordArchiveGap = (box: MailBox, day: string): void => {
    const days = [...new Set([...(ui.state.archiveGaps[box] ?? []), day])].sort();
    ui.setArchiveGaps({ ...ui.state.archiveGaps, [box]: days });
    persistArchiveGaps();
    if (ui.state.indexMeta[box] !== undefined) {
      const meta = { ...ui.state.indexMeta };
      delete meta[box];
      ui.setIndexMeta(meta);
      persistIndexMeta();
    }
  };

  const clearArchiveGaps = (box: MailBox): void => {
    if (ui.state.archiveGaps[box] === undefined) return;
    const gaps = { ...ui.state.archiveGaps };
    delete gaps[box];
    ui.setArchiveGaps(gaps);
    persistArchiveGaps();
  };

  /**
   * Bump kontekstu po KAZDYM listingu (Fala 14f) - takze pustym, bo
   * serwer nadpisuje swoj biezacy listing kazda komenda listujaca.
   */
  const bumpCtx = (box: MailBox, search?: ListingSearchCtx): void => {
    listingCtxSeq += 1;
    listingCtx = { box, stamp: listingCtxSeq, ...(search ? { search } : {}) };
    diagnostics?.record({
      category: "index", action: "update", outcome: "ok",
      box, context: listingCtxSeq, filtered: search !== undefined,
    });
  };

  /**
   * Nadaje wpisom kontekst biezacego listingu serwera (Fala 9a) oraz
   * archiveId rekordu archiwum przypisanego do wpisu (Fala 41). Ids
   * przekazywane rownolegle (resolvedIds z mergeListingPage - dla
   * wpisu dopasowanego po tresci to ID ISTNIEJACEGO rekordu).
   */
  const stampEntries = (
    box: MailBox,
    entries: MailboxEntry[],
    ids?: string[],
    search?: ListingSearchCtx,
  ): void => {
    bumpCtx(box, search);
    for (let i = 0; i < entries.length; i++) {
      entries[i]!.ctx = { box, stamp: listingCtxSeq, ...(search ? { search } : {}) };
      const id = ids?.[i];
      if (id !== undefined) entries[i]!.archiveId = id;
    }
    diagnostics?.record({
      category: "index", action: "update", outcome: "ok",
      box, context: listingCtxSeq, count: entries.length,
      filtered: search !== undefined,
    });
  };

  /**
   * Fala 41: rekordy archiwum dla jednej strony listingu - tozsamosc
   * (box, scanKey strony, pozycja wpisu). KAZDY wpis = osobny rekord,
   * zero mergowania po metadanych.
   */
  const recordsOfListing = (box: MailBox, entries: MailboxEntry[]): ArchiveLetter[] => {
    const scanKey = scanKeyOfEntries(entries);
    return entries.map((e, i) => fromMailboxEntry(box, e, scanKey, i));
  };

  const hasAmbiguousIdentity = (entries: readonly MailboxEntry[], entry: MailboxEntry): boolean =>
    entries.filter((item) => entryKey(item) === entryKey(entry)).length > 1;

  const notifyAmbiguousIdentity = (): void => {
    notify(
      api,
      "Nie mozna bezpiecznie ustalic numeru listu - nowy listing zawiera identyczne wpisy. Odswiez skrzynke.",
      { level: "warning" },
    );
  };

  /**
   * Fala 41: pelny zrzut skrzynki z widoku - rekordy archiwum wskazywane
   * przez archiveId wpisow widoku (glowa + doklejone strony). Uzywane,
   * gdy wiadomo, ze widok pokrywa cala skrzynke (loadAll do dna).
   */
  const snapshotRecords = (box: MailBox): ArchiveLetter[] => {
    const byId = new Map(ui.state.archive.map((l) => [l.id, l]));
    const out: ArchiveLetter[] = [];
    for (const e of ui.state.boxes[box]?.entries ?? []) {
      const rec = e.archiveId !== undefined ? byId.get(e.archiveId) : undefined;
      if (rec) out.push(rec);
    }
    return out;
  };

  /**
   * Swiezy wpis do operacji pagerowej. Wpis z biezacego kontekstu serwera
   * zachowuje numer nadany przez serwer, rowniez pochodzacy z filtra. Kazdy
   * nieaktualny wpis dostaje re-kotwice po dacie (serwerowe "przed" wyklucza
   * dzien graniczny, wiec dzien PO dacie) i jest wybierany po archiveId.
   * Numer NIGDY nie leci do serwera bezposrednio z UI - zawsze z tego
   * tlumaczenia. Null = nie znaleziono (zadna komenda nie wylatuje na slepo).
   */
  const resolveEntry = async (box: MailBox, entry: MailboxEntry): Promise<MailboxEntry | null> => {
    const operation = diagnostics?.nextOperation("filter", "resolve", {
      box, number: entry.number, context: entry.ctx?.stamp, filtered: entry.ctx?.search !== undefined,
    });
    if (
      entry.ctx !== undefined &&
      listingCtx !== null &&
      entry.ctx.stamp === listingCtx.stamp &&
      entry.ctx.box === listingCtx.box
    ) {
      diagnostics?.record({
        category: "filter", action: "result", outcome: "ok", operation,
        box, number: entry.number, before: entry.number, after: entry.number, context: entry.ctx.stamp,
      });
      return entry;
    }
    if (!entry.date) {
      diagnostics?.record({
        category: "filter", action: "result", outcome: "error", reason: "missing",
        operation, box, number: entry.number,
      });
      notify(api, "Nie mozna odnalezc tego listu - odswiez skrzynke.", { level: "warning" });
      return null;
    }
    const generation = connectionGeneration;
    const flag = { cancelled: false };
    const offCancel = sessionOpts.onCancel(() => {
      cancelFlag(flag);
    });
    let fresh: MailboxEntry | null = null;
    let ambiguousIdentity = false;
    try {
      const scan = await scanMailboxPages({
        box,
        initialCommand: olderListingCommand(box, nextDay(entry.date)),
        cancelled: () => flag.cancelled || generation !== connectionGeneration,
        fetchPage: (command) => mailbox.fetch(box, command),
        wait: (ms) => sleepOrCancel(ms, flag, "skan"),
        onBaseRefresh: () => bumpCtx(box),
        onEmpty: () => bumpCtx(box),
        onGap: (day) => recordArchiveGap(box, day),
        onPage: (res) => {
          if (hasAmbiguousIdentity(res.entries, entry)) {
            ambiguousIdentity = true;
            bumpCtx(box);
            return { stop: true };
          }
          // Fala 41: wklejanie strony ze stala tozsamoscia tresci;
          // wpisy dostaja archiveId rozwiazanych rekordow.
          const records = recordsOfListing(box, res.entries);
          const merged = mergeListingPage(ui.state.archive, box, records);
          diagnostics?.record({
            category: "archive", action: "merge", outcome: "ok", box,
            before: ui.state.archive.length, after: merged.letters.length,
            added: merged.added,
          });
          ui.setArchive(merged.letters);
          persistArchive();
          stampEntries(box, res.entries, merged.resolvedIds);
          // Fala 41: wpis wybierany WYLACZNIE po tozsamosci rekordu
          // (archiveId ze stemplowania) - blizniak o identycznych
          // metadanych trafia na WLASNY wiersz, a brak wiersza o tej
          // tozsamosci = konkretny listu juz nie ma na serwerze
          // (missing), nawet gdy inny blizniak nadal jest na stronie.
          // Fallback metadane + numer zostaje tylko dla wpisow bez
          // archiveId (zapisy legacy sprzed Fali 41).
          if (entry.archiveId !== undefined) {
            fresh = res.entries.find((item) => item.archiveId === entry.archiveId) ?? null;
          } else {
            fresh =
              res.entries.find(
                (item) => entryKey(item) === entryKey(entry) && item.number === entry.number,
              ) ?? null;
          }
          return { stop: fresh !== null };
        },
      });
      if (scan.end === "cancelled") throw new Error("operacja anulowana");
      if (ambiguousIdentity) {
        notifyAmbiguousIdentity();
        return null;
      }
      // Jednoznaczny wpis znaleziony przed zatrzymaniem nie wymaga juz
      // sprawdzania pozostalych stron. Brak wpisu nadal odrzuca niepelny skan.
      if (fresh) return fresh;
      if (scan.end === "incomplete" || scan.end === "partial") {
        throw new Error("Nie mozna sprawdzic calej listy - sprobuj ponownie.");
      }
    } finally {
      offCancel();
      const resolved = fresh as MailboxEntry | null;
      diagnostics?.record({
        category: "filter", action: "result", outcome: resolved ? "ok" : "error",
        reason: resolved ? undefined : ambiguousIdentity ? "ambiguous" : "missing",
        operation, box, before: entry.number, after: resolved?.number,
        context: resolved?.ctx?.stamp, count: resolved ? 1 : 0,
      });
    }
    notify(api, "Nie mozna odnalezc tego listu - odswiez skrzynke.", { level: "warning" });
    return null;
  };

  /** Paginacja wstecz: jedna starsza strona listingow do archiwum. */
  const loadOlder = (box: MailBox): void => {
    const generation = connectionGeneration;
    const flag = { cancelled: false };
    ui.setBusy("Wczytuje starsze listy...");
    void runExclusive(async () => {
        const view = ui.state.boxes[box];
        const oldest = oldestEntry(view?.entries ?? []);
        if (!oldest?.date) {
          notify(api, "Nie mozna wczytac starszych - najpierw pobierz skrzynke.", { level: "warning" });
          return;
        }
        const scan = await scanMailboxPages({
          box,
          initialCommand: olderListingCommand(box, nextDay(oldest.date)),
          singlePage: true,
          cancelled: () => flag.cancelled || generation !== connectionGeneration,
          fetchPage: (command) => mailbox.fetch(box, command),
          wait: (ms) => sleepOrCancel(ms, flag, "skan"),
          onBaseRefresh: () => bumpCtx(box),
          onGap: (day) => recordArchiveGap(box, day),
          onEmpty: () => bumpCtx(box),
          onPage: (res) => {
            const records = recordsOfListing(box, res.entries);
            const merged = mergeListingPage(ui.state.archive, box, records);
            diagnostics?.record({
              category: "archive", action: "merge", outcome: "ok", box,
              before: ui.state.archive.length, after: merged.letters.length,
              added: merged.added,
            });
            ui.setArchive(merged.letters);
            persistArchive();
            stampEntries(box, res.entries, merged.resolvedIds);
            const addedToView = ui.appendMailboxPage(box, res.entries, res.header.truncated);
            return { addedToView, archiveAdded: merged.added };
          },
        });
        if (scan.end === "cancelled") return;
        if (scan.end === "complete" && scan.pages === 0) {
          ui.appendMailboxPage(box, [], false);
          // Fala 25 (blad 1, decyzja D2): pusta odpowiedz na paginacje
          // wstecz = doszlismy do dna skrzynki - cala zawartosc jest
          // juz w widoku i archiwum, wiec skrzynka ma stempel pelnej
          // wiedzy, a zapisane wczesniej luki dni znikaja.
          clearArchiveGaps(box);
          ui.setIndexMeta({ ...ui.state.indexMeta, [box]: new Date().toISOString() });
          persistIndexMeta();
          notify(api, "Brak starszych listow.");
        } else if (scan.end === "incomplete") {
          notify(
            api,
            `W widoku: ${ui.state.boxes[box]?.entries.length ?? 0} (dodano: ${scan.addedToView}). ${scan.skipWhy ?? "Sprobuj ponownie za chwile"}.`,
            { title: "Wczytano dostepne listy", level: "warning" },
          );
        } else {
          notify(
            api,
            `W widoku: ${ui.state.boxes[box]?.entries.length ?? 0} (dodano: ${scan.addedToView}).`,
            { title: "Wczytano starsze listy", level: "success" },
          );
        }
      })
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) {
          notify(
            api,
            humanizeMailError(err instanceof Error ? err.message : String(err)),
            { title: "Blad wczytywania starszych", level: "error" },
          );
        }
      })
      .finally(() => {
        if (generation !== connectionGeneration) return;
        ui.setBusy(null);
        rebuildContacts();
      });
  };

  /** Flaga biezacej petli "Wczytaj wszystkie" (jedna na raz; null = brak). */
  let loadAllFlag: { cancelled: boolean } | null = null;

  /** Jedna anulowalna pauza z pomiarem planowanego i rzeczywistego czasu. */
  const sleepOrCancel = async (
    ms: number,
    flag: { cancelled: boolean },
    stage: string,
  ): Promise<void> => waitOrCancel(ms, flag, stage, sessionOpts.onCancel);

  /** Wczytuje starsze strony bez sztywnego limitu ich liczby. */
  const loadAll = (box: MailBox): void => {
    if (loadAllFlag) {
      cancelFlag(loadAllFlag);
      return;
    }
    if (manualOperationBlocked()) return;
    const flag = { cancelled: false };
    loadAllFlag = flag;
    ui.setLoadAll({ box, pages: 0 });
    const generation = connectionGeneration;
    void runExclusive(async () => {
        try {
          const view = ui.state.boxes[box];
          const oldest = oldestEntry(view?.entries ?? []);
          if (!view?.truncated || !oldest?.date) return;
          const scan = await scanMailboxPages({
            box,
            initialCommand: olderListingCommand(box, nextDay(oldest.date)),
            cancelled: () => flag.cancelled || generation !== connectionGeneration,
            fetchPage: (command) => mailbox.fetch(box, command),
            wait: (ms) => sleepOrCancel(ms, flag, "skan"),
            onBaseRefresh: () => bumpCtx(box),
            onGap: (day) => recordArchiveGap(box, day),
            onEmpty: () => bumpCtx(box),
            onPage: (res, pages) => {
              const records = recordsOfListing(box, res.entries);
              const merged = mergeListingPage(ui.state.archive, box, records);
              diagnostics?.record({
                category: "archive", action: "merge", outcome: "ok", box,
                before: ui.state.archive.length, after: merged.letters.length,
                added: merged.added,
              });
              ui.setArchive(merged.letters);
              persistArchive();
              stampEntries(box, res.entries, merged.resolvedIds);
              const addedToView = ui.appendMailboxPage(box, res.entries, res.header.truncated);
              ui.setLoadAll({ box, pages });
              ui.setBusy(`Wczytuje wszystkie (${box}): strona ${pages}...`);
              return { addedToView, archiveAdded: merged.added };
            },
          });
          if (scan.end === "cancelled") {
            notify(
              api,
              `Dodano do widoku: ${scan.addedToView}.`,
              { title: "Przerwano wczytywanie", level: "warning" },
            );
            return;
          }
          if (scan.end === "complete") {
            ui.appendMailboxPage(box, [], false);
            clearArchiveGaps(box);
            const done = ui.state.boxes[box];
            if (done && !done.truncated) {
              // Widok = glowa + doklejone strony = pelny zrzut skrzynki;
              // zastepuje archiwum tej skrzynki wynikiem.
              const replaced = replaceBoxLetters(ui.state.archive, box, snapshotRecords(box));
              ui.setArchive(replaced.letters);
              persistArchive();
              if (replaced.removedIds.size > 0) pruneGoneFromView(box, replaced.removedIds);
              ui.setIndexMeta({ ...ui.state.indexMeta, [box]: new Date().toISOString() });
              persistIndexMeta();
            }
            notify(
              api,
              `W widoku: ${ui.state.boxes[box]?.entries.length ?? 0} (dodano: ${scan.addedToView}).`,
              { title: "Wczytano wszystkie", level: "success" },
            );
          } else {
            notify(
              api,
              `W widoku: ${ui.state.boxes[box]?.entries.length ?? 0} (dodano: ${scan.addedToView}). ${scan.skipWhy ?? "Sprobuj ponownie za chwile"}.`,
              { title: "Wczytano dostepne listy", level: "warning" },
            );
          }
        } finally {
          if (generation !== connectionGeneration) return;
          loadAllFlag = null;
          ui.setLoadAll(null);
        }
      })
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) {
          notify(
            api,
            humanizeMailError(err instanceof Error ? err.message : String(err)),
            { title: "Blad wczytywania", level: "error" },
          );
        }
      })
      .finally(() => {
        if (generation !== connectionGeneration) return;
        ui.setBusy(null);
        rebuildContacts();
      });
  };

  /** Flaga biezacej petli "Indeksuj wszystkie skrzynki" (null = brak). */
  let indexFlag: { cancelled: boolean } | null = null;

  const indexAllBoxes = (): void => {
    if (indexFlag) {
      cancelFlag(indexFlag);
      return;
    }
    if (manualOperationBlocked()) return;
    const flag = { cancelled: false };
    indexFlag = flag;
    let done = 0;
    const generation = connectionGeneration;
    const skipped: string[] = [];
    void runExclusive(async () => {
        try {
          for (let i = 0; i < INDEX_BOXES.length; i++) {
            const box = INDEX_BOXES[i]!;
            if (flag.cancelled || generation !== connectionGeneration) break;
            ui.setIndexRun({ boxIndex: i, box, pages: 0 });
            ui.setBusy(`Indeksuje skrzynke ${box} (${i + 1}/${INDEX_BOXES.length})...`);
            // Fala 41: kazda strona indeksu wklejana ze stala tozsamoscia
            // tresci; pelny przebieg ZASTEPUJE zawartosc skrzynki w
            // archiwum wynikiem. Klamra = strona w calosci dopasowana
            // po tresci (added 0) - przeglad inkrementalny staje.
            const collectedFreshIds = new Set<string>();
            const sweepMode = indexSweepMode(ui.state.indexMeta, box, Date.now());
            const mergeIndexPage = (res: Extract<MailboxResult, { kind: "lista" }>) => {
              const records = recordsOfListing(box, res.entries);
              const merged = mergeListingPage(ui.state.archive, box, records);
              diagnostics?.record({
                category: "archive", action: "merge", outcome: "ok", box,
                before: ui.state.archive.length, after: merged.letters.length,
                added: merged.added,
              });
              ui.setArchive(merged.letters);
              persistArchive();
              for (const id of merged.freshIds) collectedFreshIds.add(id);
              return merged;
            };
            const applyFirstIndexPage = (
              res: Extract<MailboxResult, { kind: "lista" }>,
              resolvedIds: string[],
            ): void => {
              stampEntries(box, res.entries, resolvedIds);
              const oldest = oldestEntry(res.entries);
              const boundaryDay = oldest?.date
                ? `${oldest.date.year}-${String(oldest.date.month).padStart(2, "0")}-${String(oldest.date.day).padStart(2, "0")}`
                : undefined;
              const synced = ui.syncMailboxPage(
                box,
                res.entries,
                res.header.truncated,
                boundaryDay,
              );
              if (!synced) ui.applyMailbox(box, res);
            };
            const scan = await scanMailboxPages({
              box,
              cancelled: () => flag.cancelled || generation !== connectionGeneration,
              fetchPage: (command) => mailbox.fetch(box, command),
              wait: (ms) => sleepOrCancel(ms, flag, "skan"),
              onGap: (day) => recordArchiveGap(box, day),
              onBaseRefresh: (res) => {
                if (res.kind === "lista") {
                  // Baza = swieza strona pierwsza; wklejamy ja (tresci
                  // juz znane = czyste dopasowanie, zero smiecia).
                  const merged = mergeIndexPage(res);
                  applyFirstIndexPage(res, merged.resolvedIds);
                } else {
                  bumpCtx(box);
                  ui.applyMailbox(box, res);
                }
                rebuildContacts();
              },
              onEmpty: (res) => {
                bumpCtx(box);
                if (collectedFreshIds.size === 0) {
                  ui.applyMailbox(box, res);
                  rebuildContacts();
                }
              },
              onPage: (res, pages) => {
                ui.setIndexRun({ boxIndex: i, box, pages });
                const merged = mergeIndexPage(res);
                if (pages === 1) {
                  applyFirstIndexPage(res, merged.resolvedIds);
                } else {
                  stampEntries(box, res.entries, merged.resolvedIds);
                  ui.appendMailboxPage(box, res.entries, res.header.truncated);
                }
                rebuildContacts();
                return {
                  archiveAdded: merged.added,
                  // Fala 41: strona bez ani jednego nowego rekordu =
                  // klamra doszla do znanego materialu - przeglad
                  // inkrementalny moze stac.
                  stop: sweepMode === "incremental" && merged.added === 0,
                };
              },
            });
            if ((scan.end === "complete" || scan.end === "clamped") && !flag.cancelled) {
              if (scan.end === "complete" && collectedFreshIds.size > 0) {
                ui.appendMailboxPage(box, [], false);
              }
              if (scan.end === "clamped") {
                markGoneFromServerNewerThan(
                  box,
                  collectedFreshIds,
                  scan.oldestSeenDay ?? "",
                );
                restoreArchiveTail(box);
              } else {
                // Fala 41: kompletny przebieg = pelna prawda o skrzynce;
                // archiwum skrzynki ZASTEPUJEMY zrzutem z widoku (glowa
                // + wszystkie strony przebiegu = cala skrzynka).
                const replaced = replaceBoxLetters(ui.state.archive, box, snapshotRecords(box));
                ui.setArchive(replaced.letters);
                persistArchive();
                if (replaced.removedIds.size > 0) pruneGoneFromView(box, replaced.removedIds);
                clearArchiveGaps(box);
                ui.setIndexMeta({ ...ui.state.indexMeta, [box]: new Date().toISOString() });
                persistIndexMeta();
              }
              done += 1;
            } else if (scan.end === "cancelled" || flag.cancelled) {
              break;
            } else {
              const why = scan.skipWhy ?? "niekompletne";
              skipped.push(`${box} (${why})`);
            }
          }
          if (flag.cancelled) {
            notify(
              api,
              `Zapisane skrzynki: ${done} z ${INDEX_BOXES.length}.`,
              { title: "Przerwano indeksowanie", level: "warning" },
            );
          } else if (skipped.length === 0) {
            rebuildContacts();
            notify(
              api,
              `${formatListCount(totalLive(ui.state.archive))} w bazie.`,
              { title: "Zindeksowano skrzynki", level: "success" },
            );
          } else {
            rebuildContacts();
            notify(
              api,
              `Pominiete: ${skipped.join(", ")}. Pozostale skrzynki zapisane.`,
              { title: "Indeksowanie niekompletne", level: "warning" },
            );
          }
        } finally {
          if (generation !== connectionGeneration) return;
          indexFlag = null;
          ui.setIndexRun(null);
          ui.setBusy(null);
        }
      })
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) {
          notify(
            api,
            humanizeMailError(err instanceof Error ? err.message : String(err)),
            { title: "Blad indeksowania", level: "error" },
          );
        }
      });
  };

  /**
   * Maszyna lotu zwierzecia pocztowego (Fala 13b). Lot = blokada przycisku
   * do ladowania albo timeoutu. Start: klik (onSendAnimal) albo linia
   * 'wysylasz' z gry (gracz wpisal komende recznie). Koniec: linia
   * 'powrot-zwierzecia' albo ANIMAL_TIMING.flightTimeoutMs (bezpiecznik;
   * serwerowy cooldown przy spamie nie jest znany - brak dowodu w logach).
   */
  let animalFlight = false;
  /** Wysylka oczekuje na przyjecie przez API; to jeszcze nie jest lot. */
  let animalSendPending = false;
  /** Uniewaznia pozne resolve po natychmiastowym "Slucham?" lub reconnectcie. */
  let animalSendSerial = 0;
  /**
   * Okno "Slucham?" (Fala 13d): uzbrojone tylko po NASZYM wyslaniu
   * "wyslij zwierze" i tylko do potwierdzenia linia 'wysylasz' albo
   * konca okna. "Slucham?" to generyczny blad parsera serwera (~250x
   * rozmaitych komend w jednej sesji logow) - globalna reakcja na nie
   * lapalaby cudze bledy.
   */
  let sluchamArmed = false;
  const disarmSlucham = (): void => {
    sluchamArmed = false;
    if (sluchamTimer !== null) {
      clearTimeout(sluchamTimer);
      sluchamTimer = null;
    }
  };
  const armSluchamWindow = (): void => {
    sluchamArmed = true;
    if (sluchamTimer !== null) clearTimeout(sluchamTimer);
    sluchamTimer = setTimeout(() => {
      sluchamTimer = null;
      sluchamArmed = false;
    }, ANIMAL_TIMING.sluchamWindowMs);
  };
  const endAnimalFlight = (): void => {
    animalFlight = false;
    if (animalTimer !== null) {
      clearTimeout(animalTimer);
      animalTimer = null;
    }
    ui.setAnimalFlying(false);
  };
  const startAnimalFlight = (): void => {
    animalFlight = true;
    if (animalTimer !== null) clearTimeout(animalTimer);
    animalTimer = setTimeout(() => {
      animalTimer = null;
      if (animalFlight) endAnimalFlight();
    }, ANIMAL_TIMING.flightTimeoutMs);
    ui.setAnimalFlying(true);
  };

  /**
   * Odczyt listu przez re-kotwice (Fala 9a) z druga szansa, gdy
   * pierwsza kotwica nie trafi (Fala 16c). Wspolna sciezka dla kliku w liste skrzynki
   * i w wpis archiwum bez tresci (Fala 16h). WYMAGA locka (caller).
   */
  const openWithResolve = async (box: MailBox, entry: MailboxEntry): Promise<void> => {
    const generation = connectionGeneration;
    // Fala 16c: blad "listing serwera odpowiedzial nietypowo" (re-login, cudzy
    // listing gracza miedzy operacjami - log 2026-10-19 17:13:14)
    // dostaje JEDNA druga szanse: wymuszamy re-kotwice (bumpCtx
    // uniewaznia dopasowanie kontekstu) i ponawiamy odczyt.
    // Powtorka bledu = toast, bez trzeciej proby.
    for (let attempt = 0; attempt < 2; attempt++) {
      // Re-kotwiczenie (Fala 9a): numer serwera dopiero ze swiezego
      // kontekstu; brak wpisu = zadna komenda nie wylatuje.
      const fresh = await resolveEntry(box, entry);
      if (generation !== connectionGeneration) throw new Error("operacja anulowana");
      if (!fresh) return;
      beginPagerModal();
      try {
        const res = await pager.readLetter(fresh.number);
        if (generation !== connectionGeneration) throw new Error("operacja anulowana");
        ui.openLetter(box, res.letter, fresh);
        diagnostics?.record({
          category: "view", action: "render", outcome: "ok", box,
          number: res.letter.number, requested: entry.number, received: fresh.number,
          hasFrom: res.letter.from.length > 0, hasTo: res.letter.to.length > 0,
          hasCc: res.letter.cc !== null && res.letter.cc.length > 0,
          hasSubject: res.letter.subject.length > 0, hasBody: res.letter.body.length > 0,
          hasDate: res.letter.date !== null, bodyLines: res.letter.body.length,
        });
        // Cache (Fala 8f): tresc listu do archiwum. Swiezy wpis
        // daje zgodnosc id (flaga forwarded) z rekordem z listingu.
        const merged = upsertLetters(ui.state.archive, [
          fromOpenedLetter(box, res.letter, fresh),
        ]);
        diagnostics?.record({
          category: "archive", action: "merge", outcome: "ok", box,
          before: ui.state.archive.length, after: merged.letters.length,
          added: merged.added, updated: merged.updated,
        });
        ui.setArchive(merged.letters);
        persistArchive();
        // Fala 11f: po odczycie swiezy listing skrzynki - znacznik
        // przeczytania i badge to prawda serwerowa (plugin niczego
        // nie zaznacza lokalnie). W trybie wynikow szukania pomijamy:
        // refresh czysci selekcje i wywalilby gracza z wynikow.
        if (ui.state.search?.box !== box) refreshBoxes([box]);
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const listingGone =
          err instanceof MailCommandError && err.retryAllowed &&
          /nie zostaly wybrane|Zly numer listu/.test(msg);
        if (attempt === 0 && listingGone) {
          bumpCtx(box); // wymuszenie re-kotwicy w drugiej probie
          continue;
        }
        throw err;
      } finally {
        transport!.endModal();
      }
    }
  };

  const startOpen = (box: MailBox, entry: MailboxEntry): void => {
    ui.setBusy(`Czytam list: ${entry.subject}...`);
    const generation = connectionGeneration;
    void runExclusive(() => openWithResolve(box, entry))
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) notify(api, "Nie udalo sie odczytac listu.", { level: "error" });
      })
      .finally(() => {
        if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
      });
  };

  const drainPendingOpen = (): void => {
    const pending = pendingOpen;
    pendingOpen = null;
    if (
      !pending || pending.generation !== connectionGeneration || lifecycleDestroyed ||
      playerMailMode || replayReviewRequired
    ) return;
    // Zwykla sciezka ponownie kotwiczy wpis; nigdy nie odtwarzamy surowej
    // komendy ani starego numeru listu.
    startOpen(pending.box, pending.entry);
  };

  /**
   * Pseudo-wpis skrzynki z rekordu archiwum (Fala 16h): ctx undefined
   * -> resolveEntry zawsze idzie przez re-kotwice po dacie. Wspolne
   * dla kliku w wpis archiwum i petli pobierania tresci (Fala 16i).
   */
  const archivePseudoEntry = (letter: ArchiveLetter, box?: MailBox): MailboxEntry => ({
    number: letter.number,
    isRead: letter.read,
    subject: letter.subject,
    forwarded: letter.forwarded === true,
    party: letter.party,
    partyKind:
      (box ?? letter.box) === "odebrane" || (box ?? letter.box) === "nieprzeczytane"
        ? "nadawca"
        : "odbiorcy",
    date: letter.dateRaw ? parseMailDate(letter.dateRaw) : null,
    // Fala 41: tozsamosc rekordu niesie pseudo-wpis - re-kotwica strony
    // wybiera wpis PO archiveId (blizniak o identycznych metadanych ma
    // wlasne id i wlasny wiersz listingu), a tresc z pagera laduje
    // dokladnie w tym rekordzie.
    archiveId: letter.id,
  });

  /**
   * Po klamrze inkrementalnej widok ma swieza glowe, ale po restarcie
   * nie ma juz starszych stron w RAM. Doklejamy brakujace rekordy z
   * archiwum bez komend i bez nadpisywania kontekstu swiezej glowy.
   */
  const restoreArchiveTail = (box: MailBox): void => {
    const entries = ui.state.archive
      .filter((letter) => letter.box === box)
      .sort((a, b) => {
        if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .map((letter) => archivePseudoEntry(letter, box));
    ui.appendMailboxPage(box, entries, false);
  };

  /**
   * Doczyt tresci jednego rekordu archiwum (Fala 16i): ta sama sciezka
   * co openWithResolve (re-kotwica + druga szansa 16c), ale BEZ
   * otwierania listu w UI. WYMAGA locka (caller).
   * Fala 17a (zgloszenie pkt 4): resolveEntry W try - wyjatek z
   * re-kotwicy (timeout, sierocy pager, linia-blad serwera) jest
   * pojedyncza porazka listu, NIE smiercia calej petli pobierania.
   * shouldAbort: Przerwij domyka pager w toku (patrz pager.readLetter).
   * Fala 17c (zgloszenie pkt 3): opcjonalny override skrzynki - petla
   * pobiera blizniaki przez skrzynke kanoniczna (odebrane), bo rekord
   * "nieprzeczytane" znika z listingu po przeczytaniu.
   */
  const fetchArchiveBody = async (
    letter: ArchiveLetter,
    opts?: { shouldAbort?: () => boolean; box?: MailBox; retry?: boolean },
  ): Promise<FetchBodyResult> => {
    const generation = connectionGeneration;
    const box = opts?.box ?? letter.box;
    const pseudo = archivePseudoEntry(letter, box);
    let stage: ArchiveDownloadStage = "kotwiczenie";
    const aborted = (): boolean =>
      opts?.shouldAbort?.() === true || playerMailMode || generation !== connectionGeneration;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        stage = "kotwiczenie";
        if (aborted()) return { kind: "anulowano", stage };
        const fresh = await resolveEntry(box, pseudo);
        if (aborted()) return { kind: "anulowano", stage };
        if (!fresh) return { kind: "nie_ma_w_skrzynce", stage: "kotwiczenie" };
        stage = "odczyt";
        beginPagerModal();
        try {
          const res = await pager.readLetter(fresh.number, opts?.shouldAbort);
          if (aborted()) return { kind: "anulowano", stage };
          if (res.letter.body.every((line) => line.trim().length === 0)) {
            return { kind: "pusta_tresc", stage: "odczyt" };
          }
          stage = "zapis";
          const previousArchive = ui.state.archive;
          const merged = upsertLetters(previousArchive, [
            fromOpenedLetter(box, res.letter, fresh),
          ]);
          diagnostics?.record({
            category: "archive", action: "merge", outcome: "ok", box,
            before: ui.state.archive.length, after: merged.letters.length,
            added: merged.added,
          });
          ui.setArchive(merged.letters);
          try {
            await persistArchiveConfirmed(merged.letters);
          } catch (error) {
            // Wynik w RAM nie moze zaslonic odrzuconego zapisu. Cofamy go
            // tylko wtedy, gdy zadna nowsza operacja nie zmienila Archiwum.
            if (ui.state.archive === merged.letters) {
              ui.setArchive(previousArchive);
              persistArchive();
            }
            throw error;
          }
          // Zapis moze zakonczyc sie juz po reconnectcie. Dane trwale zostaja,
          // ale przerwana petla nie raportuje nowego normalnego sukcesu.
          if (aborted()) return { kind: "anulowano", stage: "zapis" };
          return { kind: "pobrano", stage: "zapis", body: res.letter.body };
        } finally {
          transport!.endModal();
        }
      } catch (err) {
        if (aborted()) return { kind: "anulowano", stage };
        const msg = err instanceof Error ? err.message : String(err);
        const listingGone =
          err instanceof MailCommandError && err.retryAllowed &&
          /nie zostaly wybrane|Zly numer listu/.test(msg);
        if (attempt === 0 && listingGone && opts?.retry !== false) {
          bumpCtx(box); // wymuszenie re-kotwicy w drugiej probie
          continue;
        }
        if (stage === "zapis") {
          notify(
            api,
            "Nie udalo sie zapisac pobranej tresci w IndexedDB. Rekord pozostal do ponowienia.",
            { title: "Blad zapisu archiwum", level: "error" },
          );
          return { kind: "blad_zapisu", stage: "zapis" };
        }
        if (err instanceof AmbiguousResponseError) {
          return { kind: "niejednoznaczna_odpowiedz", stage };
        }
        if (stage === "kotwiczenie") {
          return { kind: "blad_kotwiczenia", stage: "kotwiczenie" };
        }
        return { kind: "blad_odczytu", stage: "odczyt" };
      }
    }
    return { kind: "blad_kotwiczenia", stage: "kotwiczenie" };
  };

  /** Flaga biezacej petli pobierania tresci (jedna na raz; null = brak). */
  let archiveDownloadFlag: { cancelled: boolean } | null = null;
  let archiveDownloadOperationCounter = 0;
  const onVisibilityChange = (): void => {
    const eta = archiveDownloadEta;
    const progress = ui.state.archiveDownload;
    if (!eta || !progress) return;
    eta.reset(Date.now());
    ui.setArchiveDownload({ done: progress.done, total: progress.total, etaMs: null });
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  /**
   * Prog circuit breakera petli pobierania (Fala 31a): tyle bledow
   * Z RZEDU = problem systemowy (siec/serwer lezy) i petla staje,
   * zamiast mielic wszystkie listy do konca. Pojedynczy timeout sie
   * zdarza, wiec prog to 3, nie 1.
   */
  const DOWNLOAD_BREAKER_LIMIT = 3;

  /**
   * Petla "Pobierz tresci do archiwum" (Fala 16i, zgloszenie pkt 10):
   * kolejne listy bez tresci pod JEDNA blokada sesji, tempo jak loadAll.
   * Drugi klik przycisku = Przerwij. Blad pojedynczego listu nie zabija
   * petli - liczony i podsumowany na koncu.
   * Fala 41: kandydatem jest KAZDY rekord z pusta trescia - kazdy
   * wiersz listingu to osobny rekord, wiec kazdy dostaje wlasny odczyt
   * ze swojego wiersza i tresc laduje dokladnie w nim. Zadnego
   * grupowania po kluczu tresci ani slotow occurrences (maszyneria
   * wielowystapieniowa Fali 35c wypada z runtime'u).
   * Fala 31a: circuit breaker - 3 bledy z rzedu (siec/serwer lezy)
   * zatrzymuja petle z jasnym komunikatem, zamiast mielic reszte
   * kandydatow do konca. Pobranie i brak rekordu w skrzynce resetuja
   * serie bledow.
   * Uzywa aktualnej bazy; nie uruchamia indeksacji automatycznie.
   */
  const runArchiveDownload = (): void => {
    if (archiveDownloadFlag) {
      cancelFlag(archiveDownloadFlag);
      return;
    }
    if (manualOperationBlocked()) return;
    // Kandydat: rekord z pusta trescia. Musi miec prawidlowa date, bo
    // bez niej nie mozna odnalezc listu na serwerze.
    const noBody = ui.state.archive.filter((l) => l.body.length === 0);
    const candidates = noBody.filter(
      (l) => l.dateRaw !== null && parseMailDate(l.dateRaw) !== null,
    );
    if (candidates.length === 0) {
      notify(
        api,
        ui.state.archive.length === 0
          ? "Archiwum jest puste - nie ma czego pobierac."
          : noBody.length > 0
            ? `Nie mozna pobrac tresci. Liczba listow bez prawidlowej daty: ${noBody.length}.`
            : "Wszystkie listy w bazie maja tresci.",
        { level: "warning" },
      );
      return;
    }
    const flag = { cancelled: false };
    archiveDownloadFlag = flag;
    const total = candidates.length;
    // Fala 18d (zgloszenie pkt 2): ETA z EMA po czasach ukonczen
    // kolejnych listow (fetch + pacing = realne tempo petli); alpha
    // 0.3 laguje pojedyncze dlugie odczyty. Pokazywane od 3
    // ukonczonych - wczesniej jest losowe. Zmiana widocznosci resetuje
    // probke, ale zachowuje rzeczywisty postep done/total.
    const eta = new DownloadEta(Date.now());
    archiveDownloadEta = eta;
    ui.setArchiveDownload({ done: 0, total, etaMs: null });
    ui.setBusy(`Pobieram tresci do archiwum (0/${total})...`);
    const generation = connectionGeneration;
    const operationId = ++archiveDownloadOperationCounter;
    void runExclusive(async () => {
        let done = 0;
        let failed = 0;
        let missing = 0;
        // Fala 31a (circuit breaker): serie bledow Z RZEDU zatrzymuja
        // petle. Sukces i 'missing' (serwer odpowiedzial - listu juz
        // nie ma w skrzynce) resetuja licznik, bo dowodza, ze
        // polaczenie zyje.
        let consecutiveErrors = 0;
        let breakerTripped = false;
        // Fala 42: gracz otworzyl poczte recznie w trakcie petli -
        // po domknieciu biezacego listu stajemy, pobrane do tej pory
        // zostaja w bazie.
        let playerEntry = false;
        const reportProgress = (): void => {
          const processed = done + failed + missing;
          const etaMs = eta.sample(Date.now(), processed, total);
          ui.setArchiveDownload({ done: processed, total, etaMs });
          ui.setBusy(`Pobieram tresci do archiwum (${processed}/${total})...`);
        };
        try {
          for (const [candidateIndex, record] of candidates.entries()) {
            if (flag.cancelled || breakerTripped) break;
            // Sesja pocztowa gracza ma pierwszenstwo - stajemy przed
            // wyslaniem jakiejkolwiek kolejnej komendy.
            if (playerMailMode) {
              playerEntry = true;
              break;
            }
            // Kolejnosc prob: najpierw skrzynka rekordu, potem pozostale
            // w kolejnosci kanonicznej (replica "nieprzeczytane"
            // odczytuje sie przez "odebrane", bo nieprzeczytany wiersz
            // znika z listingu po przeczytaniu).
            const order = (
              [record.box, "odebrane", "nieprzeczytane", "wyslane", "niewyslane"] as MailBox[]
            ).filter((b, i, arr) => arr.indexOf(b) === i);
            let result: FetchBodyResult = { kind: "anulowano", stage: "kotwiczenie" };
            let attempted = false;
            for (const box of order) {
              if (flag.cancelled || playerMailMode) break;
              attempted = true;
              result = await fetchArchiveBody(record, {
                shouldAbort: () => flag.cancelled,
                box,
              });
              if (result.kind === "pobrano") break;
              // Brak w jednej skrzynce nie konczy prob - replica moze
              // istniec w innej. Kazdy inny wynik konczy probe rekordu.
              if (result.kind !== "nie_ma_w_skrzynce") break;
            }
            if (playerMailMode && !attempted) {
              playerEntry = true;
              break;
            }
            if (playerMailMode) playerEntry = true;
            if ((flag.cancelled || playerMailMode) && result.kind !== "pobrano") {
              result = { kind: "anulowano", stage: result.stage };
            }
            if (result.kind === "pobrano") {
              done += 1;
              consecutiveErrors = 0;
            } else if (result.kind === "nie_ma_w_skrzynce") {
              missing += 1;
              consecutiveErrors = 0;
            } else if (result.kind === "blad_zapisu") {
              // Lokalny IndexedDB nie jest dowodem awarii serwera. Rekord
              // zostaje do ponowienia, a seria bledow komunikacji bez zmian.
              failed += 1;
            } else if (result.kind !== "anulowano") {
              failed += 1;
              consecutiveErrors += 1;
              if (consecutiveErrors >= DOWNLOAD_BREAKER_LIMIT) breakerTripped = true;
            }
            recordArchiveDownloadDiagnostic({
              operationId,
              generation,
              recordAlias: `rekord-${candidateIndex + 1}`,
              outcome: result,
              consecutiveErrors,
            });
            if (result.kind === "nie_ma_w_skrzynce") {
              // Brak na serwerze usuwa wylacznie wskazany rekord.
              ui.setArchive(ui.state.archive.filter((l) => l.id !== record.id));
              persistArchive();
              for (const b of ["odebrane", "nieprzeczytane", "wyslane", "niewyslane"] as MailBox[]) {
                pruneGoneFromView(b, new Set([record.id]));
              }
            }
            reportProgress();
            if (breakerTripped) break;
            if (flag.cancelled) break;
            if (playerEntry) break;
            await sleepOrCancel(LOAD_ALL_PACE_MS, flag, "pobieranie");
          }
          const remaining = Math.max(0, total - done - failed - missing);
          const summary = buildDownloadSummary({ done, total, failed, missing, remaining });
          if (playerEntry) {
            notify(
              api,
              `Poczta zostala otwarta w grze. ${summary.text}`,
              { title: "Przerwano pobieranie", level: "warning" },
            );
          } else if (breakerTripped) {
            notify(
              api,
              `Serwer poczty nie odpowiada. ${summary.text} Sprobuj ponownie pozniej.`,
              { title: "Przerwano pobieranie", level: "warning" },
            );
          } else if (flag.cancelled) {
            notify(
              api,
              summary.text,
              { title: "Przerwano pobieranie", level: "warning" },
            );
          } else {
            notify(
              api,
              summary.text,
              summary.level === "warning"
                ? { title: "Pobrano tresci", level: summary.level }
                : { level: summary.level },
            );
          }
        } finally {
          if (archiveDownloadEta === eta) archiveDownloadEta = null;
          if (generation !== connectionGeneration) return;
          if (archiveDownloadFlag === flag) archiveDownloadFlag = null;
          ui.setArchiveDownload(null);
          ui.setBusy(null);
        }
      })
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) notify(api, "Blad pobierania tresci do archiwum.", { level: "error" });
      });
  };

  /**
   * Zapis dostepnych tresci do ZIP. Operacja czysto lokalna: uzywa
   * tylko danych z cache, nie wysyla komend i nie wymaga pelnego indeksu.
   */
  const runExportArchive = (): void => {
    const { entries, skipped } = archiveExportEntries(ui.state.archive);
    if (entries.length === 0) {
      notify(
        api,
        ui.state.archive.length === 0
          ? "Archiwum jest puste - nie ma czego zapisywac."
          : "Brak listow z trescia w archiwum - najpierw pobierz tresci.",
        { level: "warning" },
      );
      return;
    }
    const enc = new TextEncoder();
    const zip = buildZip(entries.map((e) => ({ name: e.name, data: enc.encode(e.txt) })));
    const now = new Date();
    const p2 = (n: number) => String(n).padStart(2, "0");
    const name =
      `arkmail_listy_${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}` +
      `_${p2(now.getHours())}${p2(now.getMinutes())}.zip`;
    // buildZip alokuje bufor dokladnie na wynik - buffer jest ArrayBuffer.
    const ok = downloadBlob(name, new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" }));
    const summary = buildExportSummary(
      entries.length,
      skipped,
      archiveExportHeaderGaps(ui.state.archive),
    );
    notify(
      api,
      ok
        ? summary.text
        : "Nie udalo sie zapisac pliku - klient nie obsluguje pobierania.",
      { title: "Zapis do ZIP", level: ok ? summary.level : "error" },
    );
  };

  const deletionSelectionKey = (numbers: readonly number[]): string =>
    [...numbers].sort((a, b) => a - b).join(",");

  const searchForDeletion = (box: MailBox, command: string): void => {
    if (manualOperationBlocked()) return;
    if (ui.state.tab !== "usuwanie") return;
    const revision = ui.state.deletion.revision;
    const generation = connectionGeneration;
    ui.setBusy(`Szukam w skrzynce ${box}...`);
    void runExclusive(async () => {
      const result = await mailbox.fetch(box, command);
      if (generation !== connectionGeneration) return;
      if (
        revision !== ui.state.deletion.revision ||
        ui.state.tab !== "usuwanie" ||
        ui.state.deletion.box !== box
      ) {
        bumpCtx(box);
        return;
      }
      if (result.kind === "lista") stampEntries(box, result.entries);
      else bumpCtx(box);
      ui.applyDeletionResult(box, command, result);
    })
      .catch((err: unknown) => {
        if (isOperationCancelled(err) || generation !== connectionGeneration) return;
        if (revision === ui.state.deletion.revision && ui.state.tab === "usuwanie") {
          ui.clearDeletionResult("Blad wyszukiwania. Sprobuj ponownie.");
        }
      })
      .finally(() => {
        if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
      });
  };

  const deleteSelectedLetters = (): void => {
    if (manualOperationBlocked()) return;
    const current = ui.state.deletion;
    if (ui.state.tab !== "usuwanie" || current.result?.kind !== "lista" || current.command === null) {
      return;
    }
    const selected = current.result.entries.filter((entry) => current.selected.includes(entry.number));
    if (selected.length === 0) return;
    const box = current.box;
    const command = current.command;
    const revision = current.revision;
    const selectionKey = deletionSelectionKey(current.selected);
    const generation = connectionGeneration;
    let deleteStarted = false;
    ui.setBusy("Sprawdzam zaznaczone listy...");
    void runExclusive(async () => {
      beginPagerModal();
      try {
        const fresh = await mailbox.fetch(box, command);
        if (generation !== connectionGeneration) return;
        if (
          revision !== ui.state.deletion.revision ||
          ui.state.tab !== "usuwanie" ||
          ui.state.deletion.command !== command ||
          deletionSelectionKey(ui.state.deletion.selected) !== selectionKey
        ) {
          bumpCtx(box);
          return;
        }
        if (fresh.kind === "lista") stampEntries(box, fresh.entries);
        else bumpCtx(box);
        if (fresh.kind !== "lista") {
          ui.clearDeletionResult("Zaznaczone listy zmienily sie. Wyszukaj je ponownie.");
          return;
        }
        const match = matchSelectionOnFreshListing(selected, fresh.entries);
        if (!match) {
          ui.clearDeletionResult("Zaznaczone listy zmienily sie. Wyszukaj je ponownie.");
          return;
        }
        ui.setBusy("Usuwam zaznaczone listy...");
        deleteStarted = true;
        const result = await pager.deleteLetters(match.numbers[0], match.range);
        if (generation !== connectionGeneration) return;
        const confirmed = [...new Set([...result.deletedNumbers, ...result.unexpectedNumbers])]
          .sort((a, b) => a - b);
        const updated = applyConfirmedDeletions(ui.state.archive, box, fresh.entries, confirmed);
        if (updated.changedIds.size > 0) {
          ui.setArchive(updated.letters);
          persistArchive();
          rebuildContacts();
          // Pelny zbior usunietych id per skrzynka: pruneMailboxEntries
          // i tak ignoruje id, ktorych dana skrzynka nie zawiera.
          for (const changedBox of updated.changedBoxes) {
            pruneGoneFromView(changedBox, updated.changedIds);
          }
        }
        let message: string;
        if (result.status === "complete") {
          message = `Usunieto: ${formatListCount(result.deletedNumbers.length)}.`;
        } else if (confirmed.length > 0) {
          message =
            `Usunieto: ${formatListCount(confirmed.length)}. ` +
            "Wynik pozostalych jest nieznany. Odswiez przed kolejna proba.";
          if (result.unexpectedNumbers.length > 0) {
            message += " Potwierdzono tez usuniecie listow spoza zaznaczenia.";
          }
        } else if (result.status === "none") {
          message = "Nie usunieto listow.";
        } else {
          message = "Brak potwierdzenia usuniecia. Odswiez przed kolejna proba.";
        }
        if (revision === ui.state.deletion.revision && ui.state.tab === "usuwanie") {
          ui.clearDeletionResult(message);
        }
      } finally {
        transport!.endModal();
      }
    })
      .catch((err: unknown) => {
        if (isOperationCancelled(err) || generation !== connectionGeneration) return;
        if (revision === ui.state.deletion.revision && ui.state.tab === "usuwanie") {
          ui.clearDeletionResult(
            deleteStarted
              ? "Wynik usuwania jest nieznany. Odswiez przed kolejna proba."
              : "Nie udalo sie sprawdzic listow. Sprobuj ponownie.",
          );
        }
      })
      .finally(() => {
        if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
      });
  };

  /**
   * Doczyt wpisu archiwum z serwera (wspolny dla kliku w wiersz i
   * w puste wystapienie blizniaka, Fala 35e): pseudo-wpis
   * (ctx undefined -> zawsze re-kotwica po dacie) i ta sama sciezka
   * odczytu co klik w liste skrzynki.
   */
  const openArchiveFromServer = (letter: ArchiveLetter): void => {
    if (manualOperationBlocked()) return;
    ui.setBusy(`Czytam list: ${letter.subject}...`);
    const pseudo = archivePseudoEntry(letter);
    const generation = connectionGeneration;
    void runExclusive(() => openWithResolve(letter.box, pseudo))
      .catch((err: unknown) => {
        if (!isOperationCancelled(err)) {
          notify(api, isPagerTimeout(err) ? OPERATION_TIMEOUT_MSG : "Nie udalo sie odczytac listu.", { level: "error" });
        }
      })
      .finally(() => {
        if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
      });
  };

  handlersRef = {
    onDeletionSearch: (box, query) => {
      const validationError = validateListingSearch(query);
      if (validationError) {
        notify(api, validationError, { level: "error" });
        return;
      }
      searchForDeletion(box, searchListingCommand(box, query));
    },
    onDeletionDelete: () => deleteSelectedLetters(),
    onSendAnimal: () => {
      // Jak przy innych operacjach (Fala 12a): zero cichego kolejkowania.
      if (manualOperationBlocked()) return;
      if (animalFlight) {
        notify(api, "Zwierze jest juz w drodze - poczekaj na jego powrot.", { level: "warning" });
        return;
      }
      if (animalSendPending) {
        notify(api, "Trwa wysylanie zwierzecia - poczekaj na przyjecie komendy.", { level: "warning" });
        return;
      }
      const serial = ++animalSendSerial;
      const generation = connectionGeneration;
      animalSendPending = true;
      // Detektor stoi PRZED wywolaniem API: odpowiedz synchroniczna nie zginie.
      armSluchamWindow();
      void Promise.resolve()
        .then(() => transport!.send("wyslij zwierze", true))
        .then(() => {
          if (serial !== animalSendSerial) return;
          animalSendPending = false;
          if (generation !== connectionGeneration || lifecycleDestroyed) return;
          // Fala 28h: z echem - gracz widzi komende jak przy recznym wpisaniu.
          // Lot zaczyna sie dopiero po rzeczywistym przyjeciu komendy przez API.
          if (!animalFlight) startAnimalFlight();
        })
        .catch((err: unknown) => {
          if (serial !== animalSendSerial) return;
          animalSendPending = false;
          disarmSlucham();
          if (generation !== connectionGeneration || lifecycleDestroyed || isOperationCancelled(err)) return;
          notify(api, "Nie udalo sie wyslac komendy. Sprobuj ponownie.", {
            title: "Blad wysylania zwierzecia",
            level: "error",
          });
        });
    },
    onOpenLetter: (box, entry) => {
      // Wylacznie aktywny auto-refresh moze wstrzymac najnowszy wybor.
      // Kazda inna zajeta sesja zachowuje dotychczasowy komunikat.
      if (
        autoRefreshOperations > 0 && !replayReviewRequired && !playerMailMode
      ) {
        pendingOpen = { box, entry, generation: connectionGeneration };
        diagnostics?.record({
          category: "view", action: "open", outcome: "skip", reason: "deferred",
          box, number: entry.number, context: entry.ctx?.stamp,
        });
        return;
      }
      // Fala 12a: sesje modalne NIE kolejkuja klikow - w trakcie wiszacej
      // operacji kolejna komenda odczytu wpadalaby w sierocy pager
      // ("Nie ma takiej komendy", log 2026-10-18). Komunikat zamiast kolejki.
      if (manualOperationBlocked()) {
        diagnostics?.record({
          category: "view", action: "open", outcome: "skip",
          reason: playerMailMode ? "player-mode" : replayReviewRequired ? "replay-review" : "busy",
          box, number: entry.number, context: entry.ctx?.stamp,
        });
        return;
      }
      diagnostics?.record({
        category: "view", action: "open", outcome: "start",
        box, number: entry.number, context: entry.ctx?.stamp,
      });
      startOpen(box, entry);
    },
    onOpenArchiveLetter: (letter) => {
      // Fala 16h: klikalne archiwum (zgloszenie pkt 9). Wpis z trescia
      // w cache otwiera sie z pamieci - ZERO komend do serwera.
      if (letter.body.length > 0) {
        const content = archiveLetterContent(letter);
        ui.openLetter(letter.box, content, undefined, letter.id);
        diagnostics?.record({
          category: "view", action: "render", outcome: "ok", source: "archive",
          box: letter.box, number: content.number,
          hasFrom: content.from.length > 0, hasTo: content.to.length > 0,
          hasCc: content.cc !== null && content.cc.length > 0,
          hasSubject: content.subject.length > 0, hasBody: content.body.length > 0,
          hasDate: content.date !== null, bodyLines: content.body.length,
        });
        return;
      }
      // Bez tresci: pseudo-wpis (ctx undefined -> zawsze re-kotwica po
      // dacie) i ta sama sciezka odczytu co klik w liste skrzynki.
      openArchiveFromServer(letter);
    },
    onDownloadArchiveBodies: () => runArchiveDownload(),
    onReplyAllArchive: (archiveId, scope, apply) => {
      const applyRecord = (record: ArchiveLetter): void => {
        const result = buildReplyAllResult(
          { ...archiveLetterContent(record), box: record.box },
          ui.state.characterName,
          knownRecipientNames(ui.state),
          scope,
        );
        if (result.kind === "empty") {
          notify(api, replyAllEmptyMessage(result.scope, result.reason), { level: "warning" });
          return;
        }
        if (!apply(result.prefill)) {
          notify(
            api,
            "Nie ustawiono odpowiedzi, poniewaz formularz zostal zmieniony w trakcie odczytu.",
            { level: "warning" },
          );
        }
      };
      const letter = ui.state.archive.find((record) => record.id === archiveId);
      if (!letter) {
        notify(api, "Nie znaleziono rekordu Archiwum. Formularz nie zostal zmieniony.", {
          level: "error",
        });
        return;
      }
      if (letter.headers) {
        applyRecord(letter);
        return;
      }
      if (manualOperationBlocked()) return;
      if (!letter.dateRaw || !parseMailDate(letter.dateRaw)) {
        notify(
          api,
          "Nie mozna odzyskac naglowkow bez poprawnej daty listu. Formularz nie zostal zmieniony.",
          { level: "warning" },
        );
        return;
      }
      const generation = connectionGeneration;
      ui.setBusy(`Odzyskuje naglowki listu: ${letter.subject}...`);
      void runExclusive(() => fetchArchiveBody(letter, {
        retry: false,
        shouldAbort: () => generation !== connectionGeneration || lifecycleDestroyed,
      }))
        .then((result) => {
          if (generation !== connectionGeneration || lifecycleDestroyed) return;
          if (result.kind === "pobrano") {
            const current = ui.state.archive.find((record) => record.id === archiveId);
            if (current?.headers) applyRecord(current);
            else {
              notify(
                api,
                "Nie mozna odzyskac pelnych naglowkow listu. Formularz nie zostal zmieniony.",
                { level: "error" },
              );
            }
            return;
          }
          if (result.kind === "blad_zapisu") return;
          if (result.kind === "anulowano") {
            notify(api, "Odzyskiwanie naglowkow przerwano. Formularz nie zostal zmieniony.", {
              level: "warning",
            });
            return;
          }
          if (result.kind === "nie_ma_w_skrzynce") {
            notify(
              api,
              "Listu nie ma w skrzynce. Nie odzyskano naglowkow i nie zmieniono formularza.",
              { level: "warning" },
            );
            return;
          }
          notify(
            api,
            "Nie mozna odzyskac pelnych naglowkow listu. Formularz nie zostal zmieniony.",
            { level: "error" },
          );
        })
        .catch((err: unknown) => {
          if (generation !== connectionGeneration || lifecycleDestroyed) return;
          if (!isOperationCancelled(err)) {
            notify(
              api,
              "Nie mozna odzyskac pelnych naglowkow listu. Formularz nie zostal zmieniony.",
              { level: "error" },
            );
          }
        })
        .finally(() => {
          if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
        });
    },
    onReplyAllEmpty: (scope, reason) => notify(
      api,
      replyAllEmptyMessage(scope, reason),
      { level: "warning" },
    ),
    // Indeksacja wszystkich skrzynek jako osobna operacja.
    onIndexAll: () => indexAllBoxes(),
    // Fala UI-2: import bazy osob i aliasow z gry (pule ksiazki
    // adresowej; wipe "Wyczysc zapisane dane" ich nie tyka).
    onImportPeople: (kind) => importPeople(kind),
    onImportAliases: () => importAliases(),
    // Fala UI-2 krok 3: CRUD grup recznych - kazda mutacja zapisu
    // trwa w tym samym przebiegu (storage + stan UI).
    onSaveGroups: (groups) => {
      const oldConflicts = new Set(
        findGroupAliasConflicts(ui.state.groups, ui.state.importedAliases)
          .map((group) => group.name.trim().toLowerCase()),
      );
      const introduced = findGroupAliasConflicts(groups, ui.state.importedAliases)
        .find((group) => !oldConflicts.has(group.name.trim().toLowerCase()));
      if (introduced) {
        notify(api, `Nazwa grupy "${introduced.name}" koliduje z aliasem pocztowym z gry. Wybierz inna nazwe.`, { level: "error" });
        return;
      }
      saveGroups(storage, groups);
      ui.setGroups(groups);
    },
    onAddGroupMember: (groupName, rawName) => {
      const name = rawName.trim();
      if (!isValidPersonName(name)) return "Imie: tylko litery.";
      const group = ui.state.groups.find((candidate) => candidate.name === groupName);
      if (!group) return "Grupa nie istnieje.";
      if (group.members.some((member) => member.toLowerCase() === name.toLowerCase())) {
        return `${name} juz jest w tej grupie.`;
      }
      const groups = ui.state.groups.map((candidate) =>
        candidate.name === groupName
          ? { ...candidate, members: [...candidate.members, name] }
          : candidate,
      );
      const people = unionPeople(ui.state.people, [name]);
      saveGroups(storage, groups);
      savePeople(storage, people);
      ui.setAddressBook(people, groups);
      rebuildContacts();
      return null;
    },
    // Fala UI-2 krok 3: zapis plaskiej ksiazki imion po mutacji CRUD
    // (dodanie, usuniecie pojedyncze, usuniecie zaznaczonych) - storage
    // + stan UI w jednym przebiegu (jak onSaveGroups).
    onSavePeople: (people) => {
      savePeople(storage, people);
      ui.setPeople(people);
      rebuildContacts();
    },
    // Fala UI-2 krok 3: import ksiazki z pliku JSON (format v2; v1
    // czytany wstecz). Tryb "dolacz" scala grupy o tej samej nazwie i
    // uzupelnia ksiazke o czlonkow grup; "zastap" podmienia imiona i
    // grupy zawartoscia pliku (niezmiennik kompletnosci czlonkow i tak
    // obowiazuje). Aliasy sa lustrem z gry - import pliku ich nie rusza.
    onImportAddressBook: (data: AddressBookExport, mode: ImportMode = "dolacz") => {
      const oldConflicts = new Set(
        findGroupAliasConflicts(ui.state.groups, ui.state.importedAliases)
          .map((group) => group.name.trim().toLowerCase()),
      );
      const { data: merged, stats } = applyBookImport(
        { people: ui.state.people, groups: ui.state.groups },
        data,
        mode,
      );
      const newConflicts = findGroupAliasConflicts(merged.groups, ui.state.importedAliases)
        .filter((group) => !oldConflicts.has(group.name.trim().toLowerCase()));
      saveGroups(storage, merged.groups);
      savePeople(storage, merged.people);
      ui.setGroups(merged.groups);
      ui.setPeople(merged.people);
      rebuildContacts();
      notify(api, mode === "zastap"
        ? `Ksiazka adresowa zastapiona. Liczba grup: ${merged.groups.length}. Liczba imion: ${merged.people.length}.`
        : `Z pliku: liczba grup ${data.groups.length} (dodano: ${stats.addedGroups}, scalono: ${stats.mergedGroups}). W ksiazce: liczba imion ${merged.people.length} (dodano: ${stats.addedPeople}).`, { level: "success" });
      if (newConflicts.length > 0) {
        notify(api, `Nowe konflikty grup z aliasami: ${newConflicts.map((group) => group.name).join(", ")}.`, { level: "warning" });
      }
    },
    // Zgloszenie 2026-11-05: wyczyszczenie lokalnego lustra aliasow
    // (przycisk w pigulce "Aliasy Pocztowe"). Kasuje wylacznie lokalny
    // storage; na serwerze Arkadii nic nie znika - aliasy pobiera sie
    // z gry ponownie.
    onClearAliases: () => {
      saveImportedAliases(storage, []);
      ui.setImportedAliases([]);
      rebuildContacts();
      notify(api, "Wyczyszczono lokalne lustro aliasow. Aliasy na serwerze zostaly bez zmian.", { level: "success" });
    },
    // Zgloszenie 2026-11-05: wyczyszczenie calej ksiazki adresowej
    // (imiona + grupy + aliasy) z guardem dwukliku w pigulce
    // "Import-Eksport". Kasuje wylacznie lokalny storage; na serwerze
    // Arkadii nic nie znika.
    onClearAddressBook: () => {
      savePeople(storage, []);
      saveGroups(storage, []);
      saveImportedAliases(storage, []);
      ui.setPeople([]);
      ui.setGroups([]);
      ui.setImportedAliases([]);
      rebuildContacts();
      notify(api, "Wyczyszczono cala ksiazke adresowa (imiona, grupy, aliasy).", { level: "success" });
    },
    // Zgloszenie 2026-11-05 (K7): eksport ksiazki do pliku JSON przez
    // handler - pobranie pliku + status + toast (jak eksport listu);
    // UI nie pobiera pliku bez potwierdzenia w pasku statusu.
    onExportAddressBook: () => {
      const json = buildAddressBookExport({
        people: ui.state.people,
        groups: ui.state.groups,
      });
      const ok = downloadBlob(
        "arkmail-adresy.json",
        new Blob([json], { type: "application/json" }),
      );
      notify(
        api,
        ok
          ? `Ksiazka adresowa zapisana do pliku. Liczba imion: ${ui.state.people.length}. Liczba grup: ${ui.state.groups.length}.`
          : "Nie udalo sie zapisac pliku - klient nie obsluguje pobierania.",
        { level: ok ? "success" : "error" },
      );
    },
    // Zgloszenie 2026-11-05: dopisanie wszystkich osob zebranych z
    // listow do ksiazki adresowej jednym klikiem. Dedup bez wielkosci
    // liter robi unionPeople; przycisk aktywny tylko gdy baza istnieje.
    onAddAllContacts: () => {
      const names = ui.state.contacts.map((c) => c.name);
      const before = ui.state.people.length;
      const people = unionPeople(ui.state.people, names);
      savePeople(storage, people);
      ui.setPeople(people);
      const added = people.length - before;
      notify(
        api,
        added === 0
          ? "Brak nowych osob do dopisania."
          : `Dopisano nowe osoby do ksiazki. Liczba dodanych: ${added}. Liczba osob w ksiazce: ${people.length}.`,
        { level: added === 0 ? "info" : "success" },
      );
    },
    // Fala 17g: eksporty TXT/ZIP - operacje czysto lokalne (dane
    // z cache), bez locka i bez komend do serwera.
    onExportLetter: () => {
      const l = ui.state.letter;
      if (!l) return;
      const party = letterFileParties(l);
      const txt = letterTxt({
        subject: l.subject,
        from: l.from,
        to: l.to,
        cc: l.cc,
        bcc: l.bcc,
        date: l.date,
        box: l.box,
        body: l.body,
      });
      const blob = new Blob([txt], { type: "text/plain" });
      const ok = downloadBlob(txtFileName(party, l.subject, l.date), blob);
      notify(
        api,
        ok
          ? "Zapisano list do pliku TXT."
          : "Nie udalo sie zapisac pliku - klient nie obsluguje pobierania.",
        { level: ok ? "success" : "error" },
      );
    },
    onExportArchive: () => {
      // Zapis uzywa wylacznie danych juz dostepnych w archiwum.
      runExportArchive();
    },
    onSendCompose: (input) => {
      const validationError = validateCompose(input);
      if (validationError) {
        notify(api, validationError, { level: "error" });
        return;
      }
      // Fala 12a: jak przy odczycie - zero cichego kolejkowania sesji.
      if (manualOperationBlocked()) return;
      const recipients = {
        adresat: expandLocalGroup(input.adresat, ui.state),
        dw: expandLocalGroup(input.dw, ui.state),
        udw: expandLocalGroup(input.udw, ui.state),
      };
      // Fala UI-2 krok 5: advisory guard - imiona spoza bazy osob
      // wypisane w ostrzezeniu, wysylka NIE jest blokowana (serwer
      // i tak ostatecznie zweryfikuje adresatow).
      const unknown = unknownRecipients(recipients, knownRecipientNames(ui.state));
      if (unknown.length > 0) {
        notify(api, `Odbiorcy spoza zapisanej bazy: ${unknown.join(", ")}. Wysylka bedzie kontynuowana, a serwer zweryfikuje ich nazwy.`, { level: "warning" });
      }
      ui.setBusy("Wysylam list...");
      const generation = connectionGeneration;
      void runExclusive(async () => {
          transport!.beginModal();
          // Fala 28h: compose odgagowany na czas dialogu (patrz
          // setGagPredicate wyzej); finally przywraca gag nawet przy
          // bledzie/timeoutcie.
          composeVisible = true;
          try {
            const out = await editor.send({
              adresat: recipients.adresat,
              temat: input.temat,
              dw: recipients.dw.trim() === "" ? undefined : recipients.dw,
              // Sekcja 3.3: jedna surowa wartosc UDW - kolejnosc,
              // powtorzenia, wielkosc liter i separatory bez zmian;
              // deduplikacje wykonuje wylacznie serwer.
              udw: recipients.udw.trim() === "" ? undefined : recipients.udw,
              linie: input.linie,
            });
            if (out.result === "wyslany") {
              notify(api, "List zostal wyslany.", { level: "success" });
              // Fala 28: wczesniej refreshowala sie tylko skrzynka
              // "wyslane" - rekord szkicu w "niewyslane" zostawal zywy
              // w bazie obok wyslanej kopii i totalne liczniki sie
              // rozjezdzaly. Pelny listing niewyslanych usuwa szkic.
              refreshBoxes(["wyslane", "niewyslane"]);
              // Fala 16e: po udanej wysylce formularz sie czysci
              // (zgloszenie pkt 12) - kolejny list zaczyna sie od zera.
              ui.clearCompose();
            } else if (out.result === "gotowy") {
              // Fala 16e: "zapisany", nie "odlozony" (zgloszenie pkt 1).
              notify(api, "List zapisany w niewyslanych.", { level: "success" });
              refreshBoxes(["niewyslane"]);
              flashUnsent();
              ui.clearCompose();
            } else if (out.result === "zaniechany") {
              // Fala UI-2 krok 5: gracz przerwal compose w grze (~q).
              // Formularz ZOSTAJE - poprawka i ponowna wysylka mozliwa.
              notify(api, "Przerwano wysylke listu.", { level: "info" });
            } else if (out.result === "blad") {
              // Rozpoznany blad zachowuje przyczyne. Timeout i nieznany
              // fallback nie przypisuja porazki adresatowi.
              notify(
                api,
                out.error.kind === "timeout"
                  ? OPERATION_TIMEOUT_MSG
                  : mailErrorText(out.error),
                { level: "error" },
              );
            }
          } finally {
            composeVisible = false;
            transport!.endModal();
          }
        })
        .catch((err: unknown) => {
          if (!isOperationCancelled(err)) notify(api, SEND_FAILURE_MSG, { level: "error" });
        })
        .finally(() => {
          if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
        });
    },
    onCloseLetter: () => {
      pendingOpen = null;
      ui.closeLetter();
    },
    // Fala 20e: guardy w handlerach, NIE w refreshBoxes - wewnetrzny
    // refresh po wysylce/kasowaniu kolejkuje celowo (wolany z wnetrza
    // sesji). Klik gracza przy zajetej blokadzie: odmowa z toastem,
    // zero cichego kolejkowania komend (audyt race 2026-10-21).
    onRefreshBox: (box) => {
      if (manualOperationBlocked()) return;
      refreshBoxes([box], "sync", "manual");
    },
    // Krok 4: klik w skrzynke jako swiadome przejscie kontekstu.
    // Kontrola blokady PRZED zmiana activeBox: odrzucona zmiana nie
    // przelacza skrzynki, nie startuje odswiezenia, nie wykonuje
    // ogolnego anulowania transakcji i nie kolejkuje sie na pozniej -
    // dotychczasowy komunikat zajetosci pozostaje jedynym skutkiem.
    onSelectBox: (box) => {
      if (manualOperationBlocked()) return false;
      ui.selectBox(box);
      refreshBoxes([box], "sync", "manual");
      return true;
    },
    onLoadOlder: (box) => {
      if (manualOperationBlocked()) return;
      loadOlder(box);
    },
    onLoadAll: (box) => loadAll(box),
    onSearch: (box, query) => {
      const validationError = validateListingSearch(query);
      if (validationError) {
        notify(api, validationError, { level: "error" });
        return;
      }
      if (manualOperationBlocked()) return;
      const originalQuery: ListingSearch = {
        ...query,
        ...(query.odDaty !== undefined ? { odDaty: { ...query.odDaty } } : {}),
        ...(query.doDaty !== undefined ? { doDaty: { ...query.doDaty } } : {}),
      };
      const search: ListingSearchCtx = {
        query: originalQuery,
        command: searchListingCommand(box, originalQuery),
      };
      ui.setBusy(`Szukam w skrzynce ${box}...`);
      const generation = connectionGeneration;
      // Krok 4: rewizja swiadomego kontekstu na starcie. Zmiana kontekstu
      // w trakcie (zakladka/skryzka) uniewaznia tylko mutacje UI;
      // trwale skutki wykonanego odczytu sa ksiegowane niezaleznie.
      const revision = ui.contextRevision;
      void runExclusive(async () => {
          const res = await mailbox.fetch(box, search.command, { filtered: true });
          // Krok 4: odpowiedz ze zmienionej generacji (reconnect itp.)
          // jest porzucana CALKOWICIE - bez archiwum, listingCtx,
          // wpisow ctx, UI, notyfikacji i czyszczenia cudzej zajetosci.
          if (generation !== connectionGeneration) return;
          // Obowiazkowe ksiegowanie trwale (tez przy nieaktualnej
          // rewizji UI): resolveEntry() zalezy od zgodnosci znacznika
          // listingu, wiec bumpCtx/scalenie NIE WOLNO pominac.
          if (res.kind === "lista") {
            // Fala 41: wyniki szukania tez wklejane pod tozsamoscia
            // przebiegu (numeracja selekcji nie koliduje z pelnymi
            // listinguami - inny scanKey).
            const searchRecords = recordsOfListing(box, res.entries);
            // Cache (jak przy kazdym listingu): wyniki tez do archiwum,
            // wpisy dostaja archiveId rozwiazanych rekordow.
            const merged = mergeListingPage(ui.state.archive, box, searchRecords);
            diagnostics?.record({
              category: "archive", action: "merge", outcome: "ok", box,
              before: ui.state.archive.length, after: merged.letters.length,
              added: merged.added,
            });
            ui.setArchive(merged.letters);
            stampEntries(box, res.entries, merged.resolvedIds, search);
            finalizeArchiveChange();
          } else {
            // Fala 14f: puste wyniki szukania tez nadpisuja kontekst serwera.
            bumpCtx(box, search);
          }
          // Dopiero po ksiegowaniu: mutacje UI wylacznie dla aktualnej
          // rewizji. Nieaktualna nie moze zmienic activeBox, search,
          // boxes, stashedViews, szkicow, zaznaczenia ani komunikatow.
          if (revision !== ui.contextRevision) return;
          ui.setSearch({ box, label: searchDescription(box, originalQuery) });
          ui.applySearchResults(box, res);
          if (res.kind === "lista") {
            notify(api, `Wyniki szukania (${formatListCount(res.entries.length)}).`, { level: "success" });
          } else {
            notify(api, "Brak pasujacych listow.");
          }
        })
        .catch((err: unknown) => {
          // Pozny blad: bez starego toastu (rewizja/generacja) i bez
          // zdejmowania cudzej zajetosci (warunek w finally).
          if (isOperationCancelled(err)) return;
          if (generation !== connectionGeneration) return;
          if (revision !== ui.contextRevision) return;
          notify(
            api,
            humanizeMailError(err instanceof Error ? err.message : String(err)),
            { title: "Blad szukania", level: "error" },
          );
        })
        .finally(() => {
          if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
        });
    },
    onClearSearch: (box) => ui.clearSearch(box),
    // Fala 12e: czyszczenie pamieci podrecznej na zadanie gracza.
    // Kasuje archiwum (storage + RAM), widoki skrzynek i kontakty;
    // ZACHOWUJE ustawienia (powiadomienia, szablon compose) - one nie
    // sa cache, tylko preferencje.
    onClearCache: () => {
      // Czyszczenie jest wylacznie lokalne. Uniewaznia aktywne operacje,
      // ale nie czeka na ich blokade i nie wysyla zadnej komendy do gry.
      const wasOnline = transport!.isOnline();
      cancelConnectionOperations();
      if (wasOnline) transport!.setOnline(true);
      const generation = connectionGeneration;
      ui.setBusy("Czyszcze zapisane dane...");
      void trackTask((async () => {
        await storage.clearMailData([INDEX_KEY, ARCHIVE_GAPS_KEY]);
        if (generation !== connectionGeneration) return;
        ui.clearCacheData();
        notify(api, "Zapisane dane wyczyszczone.", { level: "success" });
      })())
        .catch((err: unknown) => {
          if (!isOperationCancelled(err)) {
            notify(api, "Nie udalo sie wyczyscic zapisanych danych.", { level: "error" });
          }
        })
        .finally(() => {
          if (generation === connectionGeneration) ui.setBusy(null);
        });
    },
    onDeleteLetter: (box, entry) => {
      // Fala 12a: zero cichego kolejkowania sesji modalnych.
      if (manualOperationBlocked()) return;
      ui.setBusy(`Usuwam list: ${entry.subject}...`);
      const generation = connectionGeneration;
      void runExclusive(async () => {
          const fresh = await resolveEntry(box, entry);
          if (!fresh) return;
          beginPagerModal();
          try {
            const res = await pager.deleteLetters(fresh.number, String(fresh.number));
            if (generation !== connectionGeneration) return;
            if (res.deleted) {
              // Fala 14e: sesja pagera (d N -> q) kasuje list FAKTYCZNIE
              // przy wyjsciu ("Kasuje: N.") - toast mowi o skutku.
              notify(api, "List zostal usuniety.", { level: "success" });
              ui.closeLetter();
              // Replace (Fala 12b): skasowany list ma byc ukryty
              // natychmiast, nawet gdy listing jest uciety (sync bez
              // pelnego listingu nie usuwa wpisow).
              refreshBoxes([box], "replace");
            } else {
              notify(api, "Nie udalo sie skasowac listu.", { level: "error" });
            }
          } finally {
            transport!.endModal();
          }
        })
        .catch((err: unknown) => {
          if (!isOperationCancelled(err)) {
            notify(api, isPagerTimeout(err) ? OPERATION_TIMEOUT_MSG : "Blad kasowania listu.", { level: "error" });
          }
        })
        .finally(() => {
          if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
        });
    },
    onForwardLetter: (box, entry, adresat) => {
      // Fala 12a: zero cichego kolejkowania sesji modalnych.
      if (manualOperationBlocked()) return;
      ui.setBusy(`Przekazuje list: ${entry.subject}...`);
      const generation = connectionGeneration;
      void runExclusive(async () => {
          const fresh = await resolveEntry(box, entry);
          if (!fresh) return;
          beginPagerModal();
          try {
            const res = await pager.forwardLetter(fresh.number, adresat);
            if (generation !== connectionGeneration) return;
            if (res.queued) {
              notify(api, "Przekazany list zapisany w niewyslanych.", { level: "success" });
              refreshBoxes(["niewyslane"]);
              flashUnsent();
            } else {
              notify(
                api,
                res.error ? mailErrorText(res.error) : FORWARD_FAILURE_MSG,
                { level: "error" },
              );
            }
          } finally {
            transport!.endModal();
          }
        })
        .catch((err: unknown) => {
          if (!isOperationCancelled(err)) {
            notify(api, isPagerTimeout(err) ? OPERATION_TIMEOUT_MSG : FORWARD_FAILURE_MSG, { level: "error" });
          }
        })
        .finally(() => {
          if (generation === connectionGeneration && !lock.locked) ui.setBusy(null);
        });
    },
  };
  if (diagnostics) instrumentDiagnosticHandlers(handlersRef, diagnostics);

  // Obsluga ech i promptow poczty gracza. Podejrzenie wlasnej sieroty
  // jest konsumowane wylacznie przez lokalna sesje Mailbox/Pager, ktora
  // utrzymuje blokade do zwyklego promptu. Pozne linie poza operacja
  // nigdy nie uruchamiaja globalnego q.
  transport.subscribe((line) => {
    if (line.cls === "command" || isEchoLine(line.text)) {
      // Uwaga: stan zakladki usuwanie NIE jest tu kasowany. Gracz z
      // otwartym popupem pisze komendy do gry - resetowanie wynikow na
      // kazda komende zabijalo usuwanie na zywym kliencie, a zakladka
      // Listy tego nie robi (parzystosc, zgloszenie 2026-10-30).
      // Bezpieczenstwo dubla nadal stoi: deleteSelectedLetters bierze
      // swiezy listing i dopasowuje po kluczach tresci, nie numerach.
      // Komenda gracza wchodzaca w tryb poczty: jego pager jest legalny.
      // Przejecie czysci stare podejrzenie, aby nie bylo uzyte przeciwko
      // nowej sesji gracza; zadne globalne q nie jest wysylane.
      const cmd = isEchoLine(line.text) ? line.text.replace(/^→\s*/, "") : line.text;
      if (MAIL_ENTRY_CMD_RE.test(cmd)) {
        clearPagerOrphan();
        // Fala 42: echo NIE wlasne = gracz wchodzi w poczte recznie -
        // rowniez POD blokada (dluga operacja nie odbiera graczowi
        // prawa do jego sesji; echo pluginu ma znacznik own z transportu
        // i trybu nie wlacza).
        if (!line.own) enterPlayerMailMode();
      } else if (automaticMailCommandsBlocked && !line.own && /^(?:q|x)$/i.test(cmd.trim())) {
        // Samo echo q/x odblokowuje interfejs od razu. Automatyzacja czeka
        // na zwykly prompt gry; kolejny prompt pagera go nie zastepuje.
        closePlayerMailModeLocally();
      }
      return;
    }
    if (awaitingPlayerMailPrompt) {
      if (line.cls === "prompt" || isPromptLine(line.text)) {
        exitPlayerMailMode();
      }
      return;
    }
    if (!extractPagerPrompt(line.text)) return;
    // Fala 24f2: prompt pagera w trybie gracza = aktywnosc, przedluza
    // wygasanie trybu (timer uzbroila juz komenda wejsciowa).
    if (playerMailMode) armPlayerMailModeIdle();
  });

  // Powiadomienia pocztowe: odswiezenie + opcjonalny tost.
  // Fala 13a: przez scheduleRefresh (koalescencja z GMCP Mail.State,
  // ktore zwykle przychodzi w parze z linia tekstowa).
  transport.subscribe((line) => {
    const n = parseNotification(line.text);
    if (!n) return;
    if (n.kind === "nowa-poczte") {
      if (ui.state.notifyEnabled) notify(api, `Masz nowa poczte od ${n.nadawca}.`);
      scheduleRefresh(["odebrane", "nieprzeczytane"]);
      scheduleDelayedInboxRefresh();
    } else if (n.kind === "wysylasz") {
      // Fala 13b: gracz wyslal zwierze recznie (komenda w gre) -
      // uzbrajamy lot, zeby przycisk nie zrobil duplikatu w locie.
      if (!animalFlight) startAnimalFlight();
      // Fala 13d: serwer potwierdzil wyslanie - okno "Slucham?" zamykane.
      disarmSlucham();
    } else if (n.kind === "slucham") {
      // Fala 13d: "Slucham?" w oknie po naszym wyslaniu = serwer nie zna
      // komendy, czyli brak zwierzecia pocztowego (log 1999-08-22).
      if (sluchamArmed) {
        animalSendSerial++;
        animalSendPending = false;
        disarmSlucham();
        endAnimalFlight();
        notify(api, "Arkadia nie rozpoznala komendy wyslania zwierzecia. Sprawdz, czy masz zwierze pocztowe.", { level: "warning" });
      }
    } else if (n.kind === "powrot-zwierzecia") {
      // Fala 13b: powrot zwierzecia konczy lot; serwer przy ladowaniu
      // sam sprawdza nieprzeczytane, wiec inbox mogl sie zmienic.
      disarmSlucham();
      endAnimalFlight();
      // Fala 24f1: zwierze moglo dostarczyc niewyslane (przechodza do
      // wyslanych) i przyniesc nowe - odswiezamy wszystkie 4 skrzynki.
      scheduleRefresh(["odebrane", "nieprzeczytane", "niewyslane", "wyslane"]);
    } else if (n.kind === "list-wyslany") {
      // Fala 13c: dostawa niewyslanych przez zwierze (poza compose).
      // Pod lockiem pomijamy - sesja compose/edytora sama odswieza
      // skrzynki na koncu (inaczej kazdy compose mialby dodatkowy
      // dwa listingi z tej samej linii).
      if (!lock.locked) scheduleRefresh(["niewyslane", "wyslane"]);
    } else if (n.kind === "kasowanie") {
      // Fala 24f3: gracz kasuje listy RECZNIE (serwer przy zamykaniu
      // zaznaczonych) - wszystkie skrzynki moga sie zmienic. Pod
      // lockiem pomijamy (wlasne kasowanie z UI odswieza samo);
      // w recznym trybie poczty parkuje (Fala 24f2).
      if (!lock.locked)
        scheduleRefresh(["odebrane", "nieprzeczytane", "wyslane", "niewyslane"]);
    }
  });

  // Badge na klawiszu stopki.
  let previousAutoRefreshEnabled = ui.state.autoRefreshEnabled;
  unsubBadge = ui.subscribe((s) => {
    if (previousAutoRefreshEnabled && !s.autoRefreshEnabled) {
      // Zadania odlozone na locka i retry sa usuwane natychmiast.
      // Juz wyslana komenda konczy sie bez kolejnej skrzynki i bez
      // zastosowania czesciowego wyniku - pilnuje tego fetchBoxes().
      pendingRefresh.clear();
      for (const timer of delayedInboxTimers) clearTimeout(timer);
      delayedInboxTimers = [];
    }
    previousAutoRefreshEnabled = s.autoRefreshEnabled;
    // Fala 14d: '(u)' albo '(u/n)' (nieprzeczytane/niewyslane);
    // podswietlenie, gdy cokolwiek czeka.
    footerHandle?.update({ label: PLUGIN_NAME + formatBadgeSuffix(s.badge, s.badgeUnsent) });
    api.ui.setFooterButtonState(FOOTER_STATE, s.badge > 0 || s.badgeUnsent > 0);
    storage.setJSON(COMPOSE_KEY, { template: s.composeTemplate, width: s.composeWidth });
    storage.setJSON(NOTIFY_KEY, s.notifyEnabled);
    storage.setJSON(AUTO_REFRESH_KEY, s.autoRefreshEnabled);
  });

    refreshPopup();
    deactivateActiveCharacter = async (): Promise<void> => {
      diagnostics?.record({ category: "lifecycle", action: "deactivate", outcome: "start" });
      cancelConnectionOperations();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      api.events.off("client.connect", onClientConnect);
      api.events.off("client.disconnect", onClientDisconnect);
      api.events.off("gmcp.mail.state", onMailState);
      api.events.off("gmcp", onAnyGmcp);
      api.events.off("gmcp.char.info", onGamePresence);
      api.events.off("gmcp.char.name", onGamePresence);
      api.events.off("gmcp_msg.room.long", onGamePresence);
      api.events.off("proxy.session", onProxySession);
      api.events.off("gmcp_msg.system.login", onSystemLogin);
      api.events.off("gmcp.mail.state", onGamePresence);
      for (const timer of [animalTimer, sluchamTimer, unsentFlashTimer, playerMailModeTimer]) {
        if (timer !== null) clearTimeout(timer);
      }
      animalTimer = null;
      sluchamTimer = null;
      unsentFlashTimer = null;
      playerMailModeTimer = null;
      for (const timer of delayedInboxTimers) clearTimeout(timer);
      delayedInboxTimers = [];
      await Promise.allSettled([...tasks]);
      if (unsubAnimalHeader) {
        unsubAnimalHeader();
        unsubAnimalHeader = null;
      }
      if (unsubBadge) {
        unsubBadge();
        unsubBadge = null;
      }
      if (unmount) {
        unmount();
        unmount = null;
      }
      if (wideObserver) {
        wideObserver.disconnect();
        wideObserver = null;
      }
      scaleProbe?.remove();
      scaleProbe = null;
      themeColorCleanup?.();
      themeColorCleanup = null;
      handlersRef = null;
      store = null;
      if (transport) {
        transport.dispose();
        transport = null;
      }
      if (storageRef === storage) storageRef = null;
      await storage.close();
      diagnostics?.record({ category: "storage", action: "storage-close", outcome: "ok" });
      diagnostics?.record({ category: "lifecycle", action: "deactivate", outcome: "finish" });
    };
    diagnostics?.record({ category: "lifecycle", action: "activate", outcome: "ok" });
    return true;
  };

  const switchCharacter = async (name: string | null): Promise<void> => {
    const normalized = name?.trim() || null;
    const key = normalized?.toLowerCase() ?? null;
    if (key === activeName) return;
    await deactivateCurrent();
    if (lifecycleDestroyed || key !== (requestedName?.trim().toLowerCase() || null)) return;
    if (!normalized) return;
    if (await activateCharacter(normalized)) activeName = key;
  };
  unsubscribeCharacter = api.character.onChange((name) => {
    requestedName = name;
    switchQueue = switchQueue.then(() => switchCharacter(name)).catch(() => {});
  });
  await switchCharacter(requestedName);

  return {
    name: PLUGIN_NAME,
    version: PLUGIN_VERSION,
    // Literal wymagany przez katalog dargoth-plugins (metadata.test.mjs
    // czyta author regexem, nie rozwinie const-ref); zgodnosc z meta.ts
    // pilnuje tests/version.test.mjs (Fala 22a).
    author: "Isithunzi000",
    description: PLUGIN_DESCRIPTION,
  };
}

export async function destroy() {
  lifecycleDestroyed = true;
  diagnostics?.record({ category: "lifecycle", action: "destroy", outcome: "start" });
  if (unsubscribeCharacter) {
    unsubscribeCharacter();
    unsubscribeCharacter = null;
  }
  if (deactivateActiveCharacter) {
    const deactivate = deactivateActiveCharacter;
    deactivateActiveCharacter = null;
    await deactivate();
  }
  if (animalTimer !== null) {
    clearTimeout(animalTimer);
    animalTimer = null;
  }
  if (sluchamTimer !== null) {
    clearTimeout(sluchamTimer);
    sluchamTimer = null;
  }
  if (unsentFlashTimer !== null) {
    clearTimeout(unsentFlashTimer);
    unsentFlashTimer = null;
  }
  for (const t of delayedInboxTimers) clearTimeout(t);
  delayedInboxTimers = [];
  if (playerMailModeTimer !== null) {
    clearTimeout(playerMailModeTimer);
    playerMailModeTimer = null;
  }
  if (unsubAnimalHeader) {
    unsubAnimalHeader();
    unsubAnimalHeader = null;
  }
  if (unsubBadge) {
    unsubBadge();
    unsubBadge = null;
  }
  if (unmount) {
    unmount();
    unmount = null;
  }
  if (wideObserver) {
    wideObserver.disconnect();
    wideObserver = null;
  }
  scaleProbe?.remove();
  scaleProbe = null;
  themeColorCleanup?.();
  themeColorCleanup = null;
  if (transport) {
    transport.dispose();
    transport = null;
  }
  handlersRef = null;
  store = null;
  if (aliasId !== null && apiRef) {
    apiRef.aliases.remove(aliasId);
    aliasId = null;
  }
  if (footerHandle) {
    footerHandle.remove();
    footerHandle = null;
  }
  if (menuHandle) {
    menuHandle.remove();
    menuHandle = null;
  }
  if (popup) {
    popup.close();
    popup = null;
  }
  popupOpenPromise = null;
  popupContentStore = null;
  popupContentHandlers = null;
  animalHeader = null;
  diagnosticsControl?.dispose();
  diagnosticsControl = null;
  diagnostics?.destroy();
  diagnostics = null;
  if (storageRef) {
    const storage = storageRef;
    storageRef = null;
    await storage.close();
  }
  apiRef = null;
}
