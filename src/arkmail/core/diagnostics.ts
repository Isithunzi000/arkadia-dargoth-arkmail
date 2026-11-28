/**
 * Ulotny dziennik diagnostyczny. Modul swiadomie nie importuje storage,
 * sieci ani API przegladarki. Nie przyjmuje surowych danych gry.
 */

export const DIAGNOSTIC_CATEGORIES = [
  'lifecycle',
  'transport',
  'session',
  'mailbox',
  'pager',
  'editor',
  'archive',
  'index',
  'contacts',
  'filter',
  'view',
  'compose',
  'delete',
  'import',
  'export',
  'storage',
  'gmcp',
  'recovery',
] as const;

export const DIAGNOSTIC_ACTIONS = [
  'init',
  'activate',
  'deactivate',
  'destroy',
  'clear',
  'storage-open',
  'storage-close',
  'line',
  'send',
  'echo',
  'input',
  'modal',
  'connect',
  'disconnect',
  'online',
  'offline',
  'session-open',
  'session-close',
  'queue',
  'fetch',
  'retry',
  'result',
  'page',
  'read',
  'close',
  'advance',
  'delete',
  'forward',
  'prompt',
  'header',
  'compose',
  'stage',
  'people',
  'aliases',
  'import',
  'export',
  'scan',
  'merge',
  'gap',
  'refresh',
  'complete',
  'load',
  'save',
  'add',
  'update',
  'apply',
  'resolve',
  'open',
  'render',
  'reply',
  'reply-all',
  'quote',
  'draft',
  'run',
  'state',
  'manual-close',
  'takeover',
] as const;

export const DIAGNOSTIC_OUTCOMES = [
  'start',
  'ok',
  'error',
  'skip',
  'cancel',
  'timeout',
  'reject',
  'finish',
  'pass',
] as const;

export const DIAGNOSTIC_REASONS = [
  'timeout',
  'cancelled',
  'ambiguous',
  'unknown-pager',
  'invalid-number',
  'offline',
  'storage',
  'parse',
  'transport',
  'busy',
  'mismatch',
  'missing',
  'duplicate',
  'unsupported',
  'player-mode',
  'replay-review',
  'deferred',
  'validation',
  'unknown',
] as const;

export const DIAGNOSTIC_COMMANDS = [
  'list',
  'read',
  'advance',
  'pager-close',
  'pager-command',
  'delete',
  'delete-withdraw',
  'forward',
  'reply',
  'editor-close',
  'compose-finish',
  'send-animal',
  'remembered',
  'introduced',
  'aliases',
  'other',
] as const;

export const DIAGNOSTIC_LINE_KINDS = [
  'prompt',
  'pager-prompt',
  'letter-header',
  'listing-entry',
  'listing-header',
  'empty-listing',
  'mail-error',
  'editor',
  'echo',
  'other',
] as const;

export type DiagnosticCategory = (typeof DIAGNOSTIC_CATEGORIES)[number];
export type DiagnosticAction = (typeof DIAGNOSTIC_ACTIONS)[number];
export type DiagnosticOutcome = (typeof DIAGNOSTIC_OUTCOMES)[number];
export type DiagnosticReason = (typeof DIAGNOSTIC_REASONS)[number];
export type DiagnosticCommand = (typeof DIAGNOSTIC_COMMANDS)[number];
export type DiagnosticLineKind = (typeof DIAGNOSTIC_LINE_KINDS)[number];

export interface DiagnosticEvent {
  category: DiagnosticCategory;
  action: DiagnosticAction;
  outcome?: DiagnosticOutcome;
  reason?: DiagnosticReason;
  box?: 'odebrane' | 'wyslane' | 'nieprzeczytane' | 'niewyslane';
  source?: 'arkmail' | 'user' | 'live' | 'archive';
  command?: DiagnosticCommand;
  lineKind?: DiagnosticLineKind;
  lineClass?: 'mail' | 'prompt' | 'command' | 'other';
  session?: number;
  generation?: number;
  operation?: number;
  number?: number;
  requested?: number;
  received?: number;
  page?: number;
  row?: number;
  context?: number;
  count?: number;
  before?: number;
  after?: number;
  added?: number;
  updated?: number;
  removed?: number;
  length?: number;
  bodyLines?: number;
  attempts?: number;
  queue?: number;
  own?: boolean;
  echoed?: boolean;
  locked?: boolean;
  gagged?: boolean;
  modal?: boolean;
  filtered?: boolean;
  hasFrom?: boolean;
  hasTo?: boolean;
  hasCc?: boolean;
  hasSubject?: boolean;
  hasBody?: boolean;
  hasDate?: boolean;
  resumed?: boolean;
  upstreamClosed?: boolean;
  unread?: boolean;
  unreceived?: boolean;
  unsent?: boolean;
  quoted?: boolean;
}

export interface DiagnosticEntry extends DiagnosticEvent {
  seq: number;
  elapsedMs: number;
}

export interface DiagnosticsOptions {
  limit?: number;
  now?: () => number;
}

const has = <T extends readonly string[]>(values: T, value: unknown): value is T[number] =>
  typeof value === 'string' && values.includes(value);

const NUMBER_FIELDS = [
  'session',
  'generation',
  'operation',
  'number',
  'requested',
  'received',
  'page',
  'row',
  'context',
  'count',
  'before',
  'after',
  'added',
  'updated',
  'removed',
  'length',
  'bodyLines',
  'attempts',
  'queue',
] as const;

const BOOLEAN_FIELDS = [
  'own',
  'echoed',
  'locked',
  'gagged',
  'modal',
  'filtered',
  'hasFrom',
  'hasTo',
  'hasCc',
  'hasSubject',
  'hasBody',
  'hasDate',
  'resumed',
  'upstreamClosed',
  'unread',
  'unreceived',
  'unsent',
  'quoted',
] as const;

export class DiagnosticsLog {
  private readonly events: DiagnosticEntry[] = [];
  private readonly limit: number;
  private readonly now: () => number;
  private readonly startedAt: number;
  private sequence = 0;
  private operationSequence = 0;
  private droppedCount = 0;
  private destroyed = false;

  constructor(options: DiagnosticsOptions = {}) {
    this.limit = options.limit ?? 4000;
    this.now = options.now ?? (() => performance.now());
    this.startedAt = this.now();
  }

  get dropped(): number {
    return this.droppedCount;
  }

  nextOperation(
    category: DiagnosticCategory,
    action: DiagnosticAction,
    fields: Partial<DiagnosticEvent> = {},
  ): number {
    const operation = ++this.operationSequence;
    this.record({ ...fields, category, action, operation, outcome: 'start' });
    return operation;
  }

  record(input: DiagnosticEvent): void {
    if (this.destroyed) return;
    if (!has(DIAGNOSTIC_CATEGORIES, input.category) || !has(DIAGNOSTIC_ACTIONS, input.action)) return;
    if (this.events.length >= this.limit) {
      this.droppedCount++;
      return;
    }
    const event: DiagnosticEntry = {
      seq: ++this.sequence,
      elapsedMs: Math.max(0, Math.round(this.now() - this.startedAt)),
      category: input.category,
      action: input.action,
    };
    if (has(DIAGNOSTIC_OUTCOMES, input.outcome)) event.outcome = input.outcome;
    if (has(DIAGNOSTIC_REASONS, input.reason)) event.reason = input.reason;
    if (input.box === 'odebrane' || input.box === 'wyslane' || input.box === 'nieprzeczytane' || input.box === 'niewyslane') {
      event.box = input.box;
    }
    if (input.source === 'arkmail' || input.source === 'user' || input.source === 'live' || input.source === 'archive') {
      event.source = input.source;
    }
    if (has(DIAGNOSTIC_COMMANDS, input.command)) event.command = input.command;
    if (has(DIAGNOSTIC_LINE_KINDS, input.lineKind)) event.lineKind = input.lineKind;
    if (input.lineClass === 'mail' || input.lineClass === 'prompt' || input.lineClass === 'command' || input.lineClass === 'other') {
      event.lineClass = input.lineClass;
    }
    for (const key of NUMBER_FIELDS) {
      const value = input[key];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
        (event as unknown as Record<string, number>)[key] = value;
      }
    }
    for (const key of BOOLEAN_FIELDS) {
      const value = input[key];
      if (typeof value === 'boolean') event[key] = value;
    }
    this.events.push(event);
  }

  snapshot(): readonly DiagnosticEntry[] {
    return this.events.map((event) => ({ ...event }));
  }

  renderText(): string {
    const lines = this.events.map((event) => {
      const fields = [`#${event.seq}`, `+${event.elapsedMs}ms`, `${event.category}/${event.action}`];
      for (const [key, value] of Object.entries(event)) {
        if (key === 'seq' || key === 'elapsedMs' || key === 'category' || key === 'action') continue;
        fields.push(`${key}=${String(value)}`);
      }
      return fields.join(' ');
    });
    if (this.droppedCount > 0) lines.push(`Odrzucone zdarzenia: ${this.droppedCount}`);
    return lines.length > 0 ? lines.join('\n') : 'Brak zdarzen diagnostycznych.';
  }

  clear(): void {
    this.events.length = 0;
    this.sequence = 0;
    this.operationSequence = 0;
    this.droppedCount = 0;
  }

  destroy(): void {
    this.clear();
    this.destroyed = true;
  }
}
