/** Anulowalne pauzy i probkowanie ETA. */

export interface CancellationFlag {
  cancelled: boolean;
  waiters?: Set<() => void>;
}

/** Anuluje flage i natychmiast zdejmuje timer kazdej oczekujacej pauzy. */
export function cancelFlag(flag: CancellationFlag): void {
  if (flag.cancelled) return;
  flag.cancelled = true;
  for (const wake of [...(flag.waiters ?? [])]) wake();
}

/**
 * Jedna pauza = jeden timer. Reconnect i anulowanie wywoluja ten sam
 * sprzatajacy koniec, wiec po opoznieniu nie ma serii nadrabiajacych timera.
 */
export function waitOrCancel(
  ms: number,
  flag: CancellationFlag,
  onCancel?: (callback: () => void) => () => void,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let offCancel: (() => void) | null = null;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      offCancel?.();
      flag.waiters?.delete(wake);
      resolve();
    };
    const wake = (): void => finish();
    flag.waiters ??= new Set();
    flag.waiters.add(wake);
    offCancel = onCancel?.(() => cancelFlag(flag)) ?? null;
    timer = setTimeout(finish, ms);
    if (flag.cancelled) wake();
  });
}

/** EMA czasu rzeczywiscie zakonczonych rekordow z jawnym resetem probki. */
export class DownloadEta {
  private emaMs: number | null = null;
  private lastAt: number;

  constructor(now: number) {
    this.lastAt = now;
  }

  reset(now: number): void {
    this.emaMs = null;
    this.lastAt = now;
  }

  sample(now: number, processed: number, total: number): number | null {
    const elapsed = Math.max(0, now - this.lastAt);
    this.lastAt = now;
    this.emaMs = this.emaMs === null ? elapsed : 0.3 * elapsed + 0.7 * this.emaMs;
    if (processed < 3) return null;
    return Math.max(1000, Math.round(this.emaMs * Math.max(0, total - processed)));
  }
}
