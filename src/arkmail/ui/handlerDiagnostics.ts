import type { DiagnosticAction, DiagnosticCategory, DiagnosticEvent, DiagnosticsLog } from '../core/diagnostics.js';

const HANDLERS: Record<string, { category: DiagnosticCategory; action: DiagnosticAction }> = {
  onDeletionSearch: { category: 'delete', action: 'fetch' },
  onDeletionDelete: { category: 'delete', action: 'run' },
  onSendAnimal: { category: 'compose', action: 'send' },
  onOpenLetter: { category: 'view', action: 'open' },
  onOpenArchiveLetter: { category: 'archive', action: 'open' },
  onDownloadArchiveBodies: { category: 'archive', action: 'scan' },
  onReplyAllArchive: { category: 'view', action: 'reply-all' },
  onReplyAllEmpty: { category: 'view', action: 'reply-all' },
  onIndexAll: { category: 'index', action: 'refresh' },
  onImportPeople: { category: 'contacts', action: 'people' },
  onImportAliases: { category: 'contacts', action: 'aliases' },
  onSaveGroups: { category: 'contacts', action: 'save' },
  onAddGroupMember: { category: 'contacts', action: 'add' },
  onSavePeople: { category: 'contacts', action: 'save' },
  onImportAddressBook: { category: 'contacts', action: 'import' },
  onClearAliases: { category: 'contacts', action: 'clear' },
  onClearAddressBook: { category: 'contacts', action: 'clear' },
  onExportAddressBook: { category: 'contacts', action: 'export' },
  onAddAllContacts: { category: 'contacts', action: 'add' },
  onExportLetter: { category: 'export', action: 'run' },
  onExportArchive: { category: 'export', action: 'run' },
  onSendCompose: { category: 'editor', action: 'compose' },
  onCloseLetter: { category: 'view', action: 'close' },
  onRefreshBox: { category: 'mailbox', action: 'refresh' },
  onLoadOlder: { category: 'mailbox', action: 'page' },
  onLoadAll: { category: 'mailbox', action: 'page' },
  onSearch: { category: 'filter', action: 'apply' },
  onClearSearch: { category: 'filter', action: 'clear' },
  onClearCache: { category: 'archive', action: 'clear' },
  onDeleteLetter: { category: 'delete', action: 'run' },
  onForwardLetter: { category: 'pager', action: 'forward' },
};

const isBox = (value: unknown): value is NonNullable<DiagnosticEvent['box']> =>
  value === 'odebrane' || value === 'wyslane' || value === 'nieprzeczytane' || value === 'niewyslane';

/** Odczytuje tylko ustalone, nieliczbowe lub numeryczne metadane argumentow. */
function safeFields(name: string, args: readonly unknown[]): Partial<DiagnosticEvent> {
  const fields: Partial<DiagnosticEvent> = {};
  if (isBox(args[0])) fields.box = args[0];
  if (name === 'onSearch') fields.filtered = true;
  if (name === 'onSendCompose') {
    const input = args[0] as { temat?: unknown; dw?: unknown; linie?: unknown } | undefined;
    fields.hasSubject = typeof input?.temat === 'string' && input.temat.length > 0;
    fields.hasCc = typeof input?.dw === 'string' && input.dw.length > 0;
    fields.bodyLines = Array.isArray(input?.linie) ? input.linie.length : 0;
  }
  const entry = args[1] as { number?: unknown; ctx?: { stamp?: unknown } } | undefined;
  if (typeof entry?.number === 'number') fields.number = entry.number;
  if (typeof entry?.ctx?.stamp === 'number') fields.context = entry.ctx.stamp;
  if (name === 'onOpenArchiveLetter') {
    const letter = args[0] as { number?: unknown } | undefined;
    if (typeof letter?.number === 'number') fields.number = letter.number;
  }
  if (name === 'onSavePeople' || name === 'onSaveGroups') {
    fields.count = Array.isArray(args[0]) ? args[0].length : 0;
  }
  if (name === 'onImportAddressBook') {
    const book = args[0] as { people?: unknown; groups?: unknown; aliases?: unknown } | undefined;
    fields.count = (Array.isArray(book?.people) ? book.people.length : 0) +
      (Array.isArray(book?.groups) ? book.groups.length : 0) +
      (Array.isArray(book?.aliases) ? book.aliases.length : 0);
  }
  return fields;
}

function safeResultCount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (Array.isArray(value)) return value.length;
  return undefined;
}

/** Instrumentacja nie zmienia wartosci zwrotnej ani zgloszen handlerow. */
export function instrumentDiagnosticHandlers<T extends object>(
  handlers: T,
  diagnostics: DiagnosticsLog,
): void {
  const target = handlers as unknown as Record<string, unknown>;
  for (const [name, definition] of Object.entries(HANDLERS)) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    const callback = original as (...args: unknown[]) => unknown;
    target[name] = (...args: unknown[]): unknown => {
      const operation = diagnostics.nextOperation(definition.category, definition.action, safeFields(name, args));
      const finish = (outcome: 'ok' | 'error', result?: unknown): void => {
        diagnostics.record({
          category: definition.category,
          action: 'result',
          outcome,
          reason: outcome === 'error' ? 'unknown' : undefined,
          operation,
          ...safeFields(name, args),
          count: safeResultCount(result) ?? safeFields(name, args).count,
        });
      };
      try {
        const result = callback(...args);
        if (typeof (result as { then?: unknown } | null)?.then === 'function') {
          return Promise.resolve(result).then(
            (value) => {
              finish('ok', value);
              return value;
            },
            (error: unknown) => {
              finish('error');
              throw error;
            },
          );
        }
        finish('ok', result);
        return result;
      } catch (error: unknown) {
        finish('error');
        throw error;
      }
    };
  }
}
