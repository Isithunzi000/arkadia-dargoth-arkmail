/**
 * EditorSession: compose listu jako transakcja etapowana.
 * Etapy: adresat -> temat -> dw -> tresc + "**". Kolejny etap wysylamy
 * dopiero po potwierdzeniu poprzedniego echem promptu (pipelining serwera
 * skleja echo: "Adresat: Temat: DW: " potwierdza wszystkie naraz).
 * Tresc i "**" wysylamy dopiero po komunikacie gotowosci edytora.
 * Blad adresata na starcie przerywa compose - tresc NIE wycieka do gry.
 * Fala 28h: wszystkie wysylki composera z echem - gracz widzi w oknie
 * gry dokladnie to, co przy recznym pisaniu listu.
 */

import {
  isEditorReady,
  isUdwConfirmed,
  parseComposeEcho,
  parseComposeResult,
  parseEditorEcho,
  parseMailError,
} from '../protocol/parser.js';
import type { MailError } from '../protocol/types.js';
import { isEchoLine, isPromptLine } from './lines.js';
import type { ProtoLine, Transport } from './transport.js';
import type { SessionOptions } from './mailbox.js';

export interface ComposeInput {
  adresat: string;
  temat: string;
  dw?: string;
  /** Surowa wartosc UDW: jeden napis, bez lokalnego dzielenia. */
  udw?: string;
  linie: string[];
}

export type ComposeOutcome =
  | { result: 'wyslany' | 'gotowy' | 'zaniechany' }
  | { result: 'blad'; error: MailError | { kind: 'timeout' } };

type Stage = 'adresat' | 'temat' | 'dw' | 'tresc' | 'tresc-wyslana';

/** Krotkie oczekiwanie na "Zaniechane." i zwykly prompt po naszym ~q. */
const EDITOR_CLOSE_GRACE_MS = 400;

/**
 * Serwer zamyka edytor po porzuceniu (~q gracza) albo po pustej tresci
 * (** bez linii): "Zaniechane." lub "Zaniechane. Brak tekstu.". Obie
 * formy koncza compose wynikiem zaniechany - pusty edytor jest juz
 * zamkniety, wiec dodatkowe ~q poszloby do zwyklego trybu gry.
 */
function isEditorAbandoned(text: string): boolean {
  return text === 'Zaniechane.' || text === 'Zaniechane. Brak tekstu.';
}

export class EditorSession {
  constructor(
    private readonly transport: Transport,
    private readonly opts: SessionOptions,
  ) {}

  send(input: ComposeInput): Promise<ComposeOutcome> {
    const operation = this.opts.diagnostics?.nextOperation('editor', 'compose', {
      hasCc: (input.dw ?? '').length > 0,
      hasSubject: input.temat.length > 0,
      bodyLines: input.linie.length,
      length: input.linie.reduce((sum, line) => sum + line.length, 0),
    });
    return new Promise((resolve, reject) => {
      const session = this.transport.openSession();
      let stage: Stage = 'adresat';
      let done = false;
      let editorReady = false;
      let bodyStarted = false;
      let closingEditor = false;
      let editorAbandoned = false;
      let closeTimer: ReturnType<typeof setTimeout> | null = null;
      const dw = input.dw ?? '';
      const udw = input.udw ?? '';
      // Sekcja 3.3: puste UDW nie wysyla zadnej komendy i zachowuje
      // dotychczasowa sekwencje bez zmian.
      let udwSent = false;
      let udwConfirmed = udw.trim() === '';
      let cancelUnsub: () => void = () => {};
      let transition: Promise<void> = Promise.resolve();

      const cleanup = () => {
        done = true;
        clearTimeout(timer);
        if (closeTimer) clearTimeout(closeTimer);
        closeTimer = null;
        cancelUnsub();
        unsub();
        session.close();
        this.opts.diagnostics?.record({
          category: 'session', action: 'session-close', outcome: 'finish',
          session: session.id, generation: session.generation, operation,
        });
      };
      const finish = (r: ComposeOutcome) => {
        this.opts.diagnostics?.record({
          category: 'editor', action: 'result',
          outcome: r.result === 'blad' ? 'error' : r.result === 'zaniechany' ? 'cancel' : 'ok',
          reason: r.result === 'blad' ? (r.error.kind === 'timeout' ? 'timeout' : 'validation') : undefined,
          operation, session: session.id, hasCc: dw.length > 0,
          hasSubject: input.temat.length > 0, bodyLines: input.linie.length,
        });
        cleanup();
        resolve(r);
      };
      const fail = (error: unknown) => {
        if (done) return;
        this.opts.diagnostics?.record({
          category: 'editor', action: 'result', outcome: 'error', reason: 'transport',
          operation, session: session.id,
        });
        cleanup();
        reject(error);
      };
      const enqueue = (job: () => Promise<void>) => {
        transition = transition.then(job);
        transition.catch(fail);
      };
      const sendLine = async (line: string): Promise<void> => {
        if (!done && !closingEditor) await this.transport.send(line, true);
      };
      const finishTimeout = () => {
        if (done) return;
        finish({ result: 'blad', error: { kind: 'timeout' } });
      };
      const closeConfirmedEditor = async (): Promise<void> => {
        try {
          await this.transport.send('~q', true);
        } catch {
          finishTimeout();
          return;
        }
        if (done) return;
        closeTimer = setTimeout(finishTimeout, EDITOR_CLOSE_GRACE_MS);
        (closeTimer as unknown as { unref?: () => void }).unref?.();
      };

      const timer = setTimeout(() => {
        if (done) return;
        // Bez odpowiedzi serwera nie wiadomo, czy nasz edytor istnieje.
        // Wyslanie ~q mogloby trafic do zwyklego trybu gry albo cudzej sesji.
        const confirmedEditor = editorReady || bodyStarted || stage === 'tresc-wyslana';
        if (!confirmedEditor) {
          finishTimeout();
          return;
        }
        // Potwierdzony edytor dostaje jedno ~q. Od tej chwili zadna linia
        // tresci nie moze juz wyjsc, nawet gdy wczesniejsza wysylka sie konczy.
        closingEditor = true;
        void closeConfirmedEditor();
      }, this.opts.timeoutMs);

      /** Wysyla odpowiedzi na wszystkie potwierdzone prompty. */
      const flush = async (confirmed: Stage[]): Promise<void> => {
        const order: Stage[] = ['adresat', 'temat', 'dw'];
        for (const c of confirmed) {
          if (done || closingEditor) return;
          const idx = order.indexOf(c);
          const cur = order.indexOf(stage);
          if (idx < cur) continue;
          stage = order[idx + 1] ?? 'tresc';
          this.opts.diagnostics?.record({
            category: 'editor', action: 'stage', outcome: 'ok', operation,
            session: session.id, count: idx + 1, hasCc: dw.length > 0,
          });
          if (c === 'temat') await sendLine(input.temat);
          else if (c === 'dw') await sendLine(dw);
        }
      };

      /** Co najwyzej jedno ~udw, po gotowosci edytora, przed trescia. */
      const maybeSendUdw = async (): Promise<void> => {
        if (done || closingEditor || udwSent || udwConfirmed) return;
        if (stage !== 'tresc' || !editorReady) return;
        udwSent = true;
        await sendLine(`~udw ${udw}`);
      };

      const sendBody = async (): Promise<void> => {
        if (done || closingEditor || bodyStarted || stage !== 'tresc' || !editorReady) return;
        // Tresc i ** dopiero po jednym potwierdzeniu UDW. Brak
        // potwierdzenia, nieznana odpowiedz i rozpoznany blad
        // zatrzymuja transakcje przed trescia (fail-closed).
        if (!udwConfirmed) return;
        bodyStarted = true;
        stage = 'tresc-wyslana';
        for (const linia of input.linie) {
          if (done || closingEditor) return;
          await sendLine(linia);
        }
        if (!done && !closingEditor) await sendLine('**');
      };

      const unsub = session.subscribe((line: ProtoLine) => {
        // Echo wlasnych komend: po klasie albo po samej tresci
        // (przenosnosc: zywy PluginApi nie daje klas gmcp_msgs).
        if (done || line.cls === 'command' || isEchoLine(line.text)) return;

        if (closingEditor) {
          // Po timeoutcie sukces wysylki ani sam prompt nie rozstrzygaja
          // zamkniecia. Potwierdzeniem jest dopiero zwykly prompt otrzymany
          // po "Zaniechane."; wczesniejszy prompt nie zostaje zapamietany.
          if (isEditorAbandoned(line.text)) {
            editorAbandoned = true;
            return;
          }
          if (editorAbandoned && (line.cls === 'prompt' || isPromptLine(line.text))) {
            finish({ result: 'zaniechany' });
          }
          return;
        }

        // Fala UI-2 krok 5: gracz przerywa compose w grze klawiszem ~q -
        // serwer odpowiada "Zaniechane.". Konczymy od razu, bez czekania
        // na watchdog-timeout i bez ogolnego bledu wysylki. Pusta tresc
        // daje "Zaniechane. Brak tekstu." - edytor zamkniety, ta sama sciezka.
        if (isEditorAbandoned(line.text)) {
          finish({ result: 'zaniechany' });
          return;
        }

        // Blad (np. adresata) - w kazdym stanie przerywa compose.
        const err = parseMailError(line.text);
        if (err) {
          finish({ result: 'blad', error: err });
          return;
        }

        // Wynik samodzielny albo doklejony do numeracji edytora.
        const standalone = parseComposeResult(line.text);
        if (standalone) {
          finish({ result: standalone });
          return;
        }
        const echo = parseEditorEcho(line.text);
        if (echo?.result) {
          finish({ result: echo.result });
          return;
        }

        if (stage === 'tresc-wyslana') return;

        // Potwierdzenie ~udw: dokladna odpowiedz w liczbie pojedynczej
        // albo mnogiej (dopuszczalny echo numeracji wiersza). Potwierdzenie
        // i powrot tego samego numeru wiersza nie sa trescia ani wysylka.
        if (!udwConfirmed && udwSent && isUdwConfirmed(line.text)) {
          udwConfirmed = true;
          enqueue(sendBody);
          return;
        }

        if (isEditorReady(line.text)) editorReady = true;

        // Prompt i gotowosc moga przyjsc w tej samej linii. Obie czynnosci
        // wykonuje jedna kolejka, wiec tresc nie wyprzedzi tematu ani DW.
        const prompts = parseComposeEcho(line.text);
        if (prompts) {
          enqueue(async () => {
            await flush(prompts as Stage[]);
            await maybeSendUdw();
            await sendBody();
          });
        } else if (editorReady) {
          enqueue(async () => {
            await maybeSendUdw();
            await sendBody();
          });
        }
      });

      cancelUnsub = this.opts.onCancel?.(() => {
        cleanup();
        reject(new Error('operacja anulowana'));
      }) ?? (() => {});
      if (!done) {
        // Adresat wchodzi do kolejki dopiero po przyjeciu "napisz list".
        // Odrzucenie pierwszej komendy nie moze zwolnic go jako zwyklego
        // polecenia do gry.
        transition = (async () => {
          await this.transport.send('napisz list', true);
          if (!done) await this.transport.send(input.adresat, true);
        })();
        transition.catch(fail);
      }
    });
  }
}
