'use strict';
/**
 * Fernsteuerung im Anruf: Eine andere Person steuert Maus und Tastatur des Bildschirms, den man in Tellr teilt.
 *
 * Tellr (Weboberfläche) erledigt Anfrage und Zustimmung und reicht danach nur Eingaben der freigegebenen Person
 * weiter (window.tellrDesktop.remoteControl). Hier im Hauptprozess:
 * - start: geteilten Monitor bestimmen, Eingabe fürs System anlegen (remote-input.js; unter Wayland fragt das
 *   System selbst, unter macOS braucht Tellr „Bedienungshilfen“), Leiste „… steuert diesen Bildschirm – Beenden“
 *   immer im Vordergrund anzeigen
 * - input: Eingaben prüfen, begrenzen (Anzahl je Sekunde) und auf den Monitor umrechnen
 * - stop: gedrückte Tasten und Maustasten loslassen, alles abbauen – auch wenn die Seite neu lädt oder abstürzt
 * Steuern lässt sich nur der ganze Bildschirm, der zuletzt über die Auswahl der App geteilt wurde (bzw. per Größe
 * zugeordnet bzw. nachgefragt, wenn das System die Auswahl selbst zeigt).
 */
const { BrowserWindow, ipcMain, screen, dialog, systemPreferences } = require('electron');
const path = require('node:path');
const { createBackend, knownKey, isWayland } = require('./remote-input');

const BAR_PAGE = path.join(__dirname, 'control-bar.html');
/** Höchstens so viele Eingaben je Sekunde (Mausbewegungen kommen höchstens je Bild) */
const MAX_EVENTS_PER_SECOND = 400;

/** Zuletzt in der Auswahl der App geteilte Quelle: { screen: boolean, displayId: string } */
let lastShare = null;
/** Laufende Steuerung */
let current = null;
let starting = false;
let opts = null;

/** Aus pickDisplaySource: welche Quelle geteilt wird (für die Zuordnung zum Monitor) */
function noteShare(source) {
  const id = String(source?.id ?? '');
  lastShare = { screen: id.startsWith('screen:'), displayId: String(source?.display_id ?? '') };
}

/** Breite/Höhe ungefähr gleich (Freigaben werden teils herunterskaliert) */
const near = (a, b) => Math.abs(a - b) <= 2;

/**
 * Monitor zur Freigabe: einziger Monitor, die in der App gewählte Quelle, Größe bzw. Seitenverhältnis – oder nachfragen
 */
async function resolveDisplay(surface, parent) {
  const displays = screen.getAllDisplays();
  if (displays.length === 1) return displays[0];
  if (lastShare?.screen && lastShare.displayId) {
    const d = displays.find((x) => String(x.id) === lastShare.displayId);
    if (d) return d;
  }
  const w = Number(surface?.width) || 0;
  const h = Number(surface?.height) || 0;
  if (w && h) {
    const px = (d) => ({ w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) });
    let fits = displays.filter((d) => (near(px(d).w, w) && near(px(d).h, h)) || (near(d.size.width, w) && near(d.size.height, h)));
    if (fits.length !== 1) fits = displays.filter((d) => Math.abs(d.size.width / d.size.height - w / h) < 0.01);
    if (fits.length === 1) return fits[0];
  }
  const labels = displays.map((d, i) => `Bildschirm ${i + 1} (${Math.round(d.size.width * d.scaleFactor)} × ${Math.round(d.size.height * d.scaleFactor)}${d.id === screen.getPrimaryDisplay().id ? ', Hauptbildschirm' : ''})`);
  const { response } = await dialog.showMessageBox(parent, {
    type: 'question',
    title: 'Fernsteuerung',
    message: 'Welchen Bildschirm teilst du gerade?',
    detail: 'Nur dieser Bildschirm wird ferngesteuert.',
    buttons: [...labels, 'Abbrechen'],
    cancelId: labels.length,
    defaultId: 0,
    noLink: true,
  });
  return response < labels.length ? displays[response] : null;
}

/** Punkt 0…1 im Monitor → Koordinaten für die Eingabe des Systems */
function toScreen(display, x, y) {
  const b = display.bounds;
  const dip = { x: b.x + Math.min(x * b.width, b.width - 1), y: b.y + Math.min(y * b.height, b.height - 1) };
  if (process.platform === 'darwin') return dip;
  if (typeof screen.dipToScreenPoint === 'function') {
    const p = screen.dipToScreenPoint(dip);
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return { x: Math.round(dip.x * display.scaleFactor), y: Math.round(dip.y * display.scaleFactor) };
}

/** Leiste immer im Vordergrund: wer steuert, „Beenden“ */
function openBar(display, name) {
  const area = (display ?? screen.getPrimaryDisplay()).workArea;
  const width = 460;
  const height = 46;
  const bar = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 8,
    width,
    height,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    // Den gesteuerten Programmen nicht den Fokus nehmen; Klicks kommen trotzdem an
    focusable: false,
    acceptFirstMouse: true,
    show: false,
    title: 'Tellr – Fernsteuerung',
    icon: opts.icon,
    backgroundColor: '#b91c1c',
    webPreferences: { preload: opts.preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  bar.setMenu(null);
  bar.setAlwaysOnTop(true, 'screen-saver');
  try {
    bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    /* nicht überall verfügbar */
  }
  bar.once('ready-to-show', () => bar.showInactive());
  void bar.loadFile(BAR_PAGE, { query: { name } });
  return bar;
}

/** Steuerung beenden; notify = Tellr Bescheid geben (nicht, wenn Tellr selbst beendet hat) */
function stop(reason, notify = true) {
  const s = current;
  if (!s) return;
  current = null;
  try {
    if (s.last) for (const b of s.buttons) s.backend.button(s.backend.kind === 'stream' ? s.last.rel : s.last.abs, b, false, 1);
    for (const c of s.keys) s.backend.key(c, false);
  } catch {
    /* Eingabe ggf. schon weg */
  }
  try {
    s.backend.close();
  } catch {
    /* egal */
  }
  if (!s.bar.isDestroyed()) s.bar.destroy();
  for (const off of s.cleanup) off();
  if (notify && !s.sender.isDestroyed()) s.sender.send('tellr:remote-stopped', reason);
}

const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);
const num01 = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

async function start(e, raw) {
  const controller = str(raw?.controller, 300);
  const name = (str(raw?.name, 300) ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) || 'Jemand';
  const surface = raw?.surface && typeof raw.surface === 'object' ? raw.surface : {};
  if (!controller) return { ok: false, error: 'invalid', message: 'Ungültige Anfrage.' };
  if (current) {
    if (current.controller === controller && current.sender === e.sender) return { ok: true };
    return { ok: false, error: 'busy', message: 'Es läuft schon eine Fernsteuerung.' };
  }
  if (starting) return { ok: false, error: 'busy', message: 'Die Fernsteuerung wird gerade gestartet.' };
  if (typeof surface.displaySurface === 'string' && surface.displaySurface && surface.displaySurface !== 'monitor') {
    return { ok: false, error: 'window', message: 'Steuern lässt sich nur ein ganzer Bildschirm, kein einzelnes Fenster.' };
  }
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    // Öffnet die Nachfrage des Systems bzw. führt zu den Einstellungen
    systemPreferences.isTrustedAccessibilityClient(true);
    return {
      ok: false,
      error: 'accessibility',
      message:
        'macOS erlaubt Tellr noch keine Steuerung: Systemeinstellungen → Datenschutz & Sicherheit → Bedienungshilfen → Tellr einschalten, dann erneut erlauben.',
    };
  }

  starting = true;
  const parent = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  let backend = null;
  try {
    let display = null;
    if (!isWayland()) {
      display = await resolveDisplay(surface, parent);
      if (!display) return { ok: false, error: 'cancelled', message: 'Abgebrochen.' };
    }
    backend = await createBackend({ onClosed: () => stop('system') });
    if (e.sender.isDestroyed()) {
      backend.close();
      return { ok: false, error: 'gone', message: 'Tellr wurde inzwischen geschlossen.' };
    }
    const s = {
      controller,
      sender: e.sender,
      backend,
      displayId: display?.id ?? null,
      display,
      keys: new Set(),
      buttons: new Set(),
      last: null,
      budget: { second: 0, count: 0 },
      cleanup: [],
      bar: openBar(display, name),
    };
    // Seite lädt neu (nicht: Wechsel innerhalb von Tellr), stürzt ab oder wird geschlossen: Steuerung endet
    const end = () => stop('page', false);
    e.sender.once('destroyed', end);
    e.sender.once('did-navigate', end);
    e.sender.once('render-process-gone', end);
    s.cleanup.push(() => {
      e.sender.removeListener('destroyed', end);
      e.sender.removeListener('did-navigate', end);
      e.sender.removeListener('render-process-gone', end);
    });
    // Monitor geändert (Auflösung, abgesteckt): neu einlesen bzw. beenden
    if (display) {
      const refresh = () => {
        const d = screen.getAllDisplays().find((x) => x.id === s.displayId);
        if (d) s.display = d;
        else stop('display');
      };
      screen.on('display-metrics-changed', refresh);
      screen.on('display-removed', refresh);
      s.cleanup.push(() => {
        screen.removeListener('display-metrics-changed', refresh);
        screen.removeListener('display-removed', refresh);
      });
    }
    s.bar.on('closed', () => current === s && stop('bar'));
    current = s;
    return { ok: true };
  } catch (err) {
    try {
      backend?.close();
    } catch {
      /* egal */
    }
    if (err?.code === 'cancelled') return { ok: false, error: 'cancelled', message: 'Im Systemdialog abgebrochen.' };
    const msg = String(err?.message ?? err);
    if (/UnknownMethod|UnknownInterface|ServiceUnknown/.test(msg)) {
      return { ok: false, error: 'unsupported', message: 'Dieser Desktop bietet keine Fernsteuerung an (Portal „RemoteDesktop“ fehlt).' };
    }
    return { ok: false, error: 'failed', message: msg };
  } finally {
    starting = false;
  }
}

function input(e, ev) {
  const s = current;
  if (!s || e.sender !== s.sender || !ev || typeof ev !== 'object') return;
  const now = Math.floor(Date.now() / 1000);
  if (s.budget.second !== now) s.budget = { second: now, count: 0 };
  if (++s.budget.count > MAX_EVENTS_PER_SECOND) return;

  const b = s.backend;
  const point = (x, y) => {
    const p = { rel: { x, y }, abs: s.display ? toScreen(s.display, x, y) : null };
    s.last = p;
    return b.kind === 'stream' ? p.rel : p.abs;
  };
  try {
    switch (ev.t) {
      case 'm':
        if (num01(ev.x) && num01(ev.y)) b.move(point(ev.x, ev.y));
        break;
      case 'b':
        if (!num01(ev.x) || !num01(ev.y) || !int(ev.b, 0, 2) || typeof ev.d !== 'boolean') return;
        if (ev.d) s.buttons.add(ev.b);
        else if (!s.buttons.delete(ev.b)) return;
        b.button(point(ev.x, ev.y), ev.b, ev.d, int(ev.n, 1, 3) ? ev.n : 1);
        break;
      case 'w':
        if (int(ev.dx, -20, 20) && int(ev.dy, -20, 20) && (ev.dx || ev.dy)) b.wheel(ev.dx, ev.dy);
        break;
      case 'k': {
        const code = str(ev.c, 32);
        if (!code || !knownKey(code) || typeof ev.d !== 'boolean') return;
        if (ev.d) {
          // Gehaltene Taste: X11/Wayland wiederholen selbst, Windows/macOS brauchen die Wiederholung
          if (s.keys.has(code) && !b.repeatsKeys) return;
          s.keys.add(code);
        } else if (!s.keys.delete(code)) return;
        b.key(code, ev.d);
        break;
      }
    }
  } catch (err) {
    console.error('Fernsteuerung:', err);
    stop('error');
  }
}

/**
 * Schnittstelle zur Seite einrichten. fromOwn(e): Aufruf kommt von der eigenen Tellr-Instanz
 */
function setup(options) {
  opts = options;
  ipcMain.handle('remote:start', async (e, raw) => {
    if (!opts.fromOwn(e)) return { ok: false, error: 'forbidden', message: 'Nicht erlaubt.' };
    return start(e, raw);
  });
  ipcMain.on('remote:input', (e, ev) => opts.fromOwn(e) && input(e, ev));
  ipcMain.on('remote:stop', (e) => {
    if (current && e.sender === current.sender) stop('page', false);
  });
  ipcMain.on('remote-bar:stop', (e) => {
    if (current && e.sender === current.bar.webContents) stop('bar');
  });
}

module.exports = { setup, noteShare, stop: (reason = 'quit') => stop(reason) };
