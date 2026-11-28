import type { DiagnosticsLog } from '../core/diagnostics.js';

export interface DiagnosticsControl {
  element: HTMLDivElement;
  dispose(): void;
}

/** Podglad RAM-only. Brak eksportu, schowka, storage, sieci i timerow. */
export function createDiagnosticsControl(
  document: Document,
  log: DiagnosticsLog,
): DiagnosticsControl {
  const element = document.createElement('div');
  element.className = 'arkmail-diagnostics';
  element.style.position = 'relative';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'arkmail-diagnostics-toggle popup-header-btn';
  toggle.textContent = 'Diag';
  toggle.title = 'Anonimowa diagnostyka, tylko w pamieci';

  const panel = document.createElement('section');
  panel.className = 'arkmail-diagnostics-panel';
  panel.hidden = true;
  panel.style.position = 'fixed';
  panel.style.top = '48px';
  panel.style.right = '12px';
  panel.style.width = 'min(760px, calc(100vw - 24px))';
  panel.style.maxHeight = 'calc(100vh - 60px)';
  panel.style.overflow = 'auto';
  panel.style.zIndex = '10000';
  panel.style.padding = '12px';
  panel.style.border = '1px solid var(--border-color, currentColor)';
  panel.style.borderRadius = '6px';
  panel.style.background = 'var(--panel-bg, Canvas)';
  panel.style.color = 'var(--text-color, CanvasText)';
  panel.style.boxShadow = '0 4px 18px rgb(0 0 0 / 35%)';

  const title = document.createElement('strong');
  title.textContent = 'Diagnostyka anonimowa - tylko RAM';
  const note = document.createElement('div');
  note.textContent = 'Bez tresci, nazw, tematow, filtrow, surowych bledow i zapisu.';

  const buttons = document.createElement('div');
  buttons.style.display = 'flex';
  buttons.style.gap = '8px';
  buttons.style.margin = '10px 0';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'popup-btn arkmail-diagnostics-refresh';
  refresh.textContent = 'Odswiez';
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'popup-btn arkmail-diagnostics-clear';
  clear.textContent = 'Wyczysc';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'popup-btn arkmail-diagnostics-close';
  close.textContent = 'Zamknij';
  buttons.append(refresh, clear, close);

  const output = document.createElement('pre');
  output.className = 'arkmail-diagnostics-output';
  output.style.whiteSpace = 'pre-wrap';
  output.style.overflowWrap = 'anywhere';
  output.style.userSelect = 'text';
  output.style.margin = '0';

  const render = (): void => {
    output.textContent = log.renderText();
  };
  const onToggle = (): void => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) render();
  };
  const onRefresh = (): void => render();
  const onClear = (): void => {
    log.clear();
    render();
  };
  const onClose = (): void => {
    panel.hidden = true;
  };

  toggle.addEventListener('click', onToggle);
  refresh.addEventListener('click', onRefresh);
  clear.addEventListener('click', onClear);
  close.addEventListener('click', onClose);
  panel.append(title, note, buttons, output);
  element.append(toggle, panel);
  render();

  return {
    element,
    dispose: () => {
      toggle.removeEventListener('click', onToggle);
      refresh.removeEventListener('click', onRefresh);
      clear.removeEventListener('click', onClear);
      close.removeEventListener('click', onClose);
      log.clear();
      element.remove();
    },
  };
}
