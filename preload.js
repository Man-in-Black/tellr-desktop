'use strict';
/**
 * Brücke zwischen Tellr-Weboberfläche und Desktop-App. Die Seite erkennt die App an
 * window.tellrDesktop (web/src/lib/desktop.ts). main.js prüft bei jedem Aufruf, ob er
 * von der eingestellten Tellr-Adresse bzw. der Einrichtungsseite kommt.
 */
const { contextBridge, ipcRenderer } = require('electron');

const versionArg = process.argv.find((a) => a.startsWith('--tellr-desktop-version='));

// mailto:-Links und Klicks auf Benachrichtigungen, die ankommen, bevor Tellr sich angemeldet hat, puffern
function channel(name) {
  const queue = [];
  let handler = null;
  ipcRenderer.on(name, (_e, value) => {
    if (handler) handler(String(value));
    else queue.push(String(value));
  });
  return (cb) => {
    if (typeof cb !== 'function') return;
    handler = (value) => {
      try {
        cb(value);
      } catch {
        /* Fehler der Seite nicht in die Brücke tragen */
      }
    };
    while (queue.length) handler(queue.shift());
  };
}
const onMailto = channel('tellr:mailto');
const onNavigate = channel('tellr:navigate');
const onLinkModeChosen = channel('tellr:link-mode');

// Fernsteuerung beendet (Leiste, System, Fehler) – mehrere Empfänger, jeweils mit Abmeldung
const remoteStopped = new Set();
ipcRenderer.on('tellr:remote-stopped', (_e, reason) => {
  for (const cb of remoteStopped) {
    try {
      cb(String(reason));
    } catch {
      /* Fehler der Seite nicht in die Brücke tragen */
    }
  }
});
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

contextBridge.exposeInMainWorld('tellrDesktop', {
  version: versionArg ? versionArg.split('=')[1] : '',
  platform: process.platform,
  /** Fenster nach vorn holen (z. B. Klick auf eine Benachrichtigung) */
  show: () => ipcRenderer.send('tellr:show'),
  /** Neue Nachricht aus einem mailto:-Link (Systemaufruf oder „Neue E-Mail" im Infobereich) */
  onMailto,
  /** Native Systembenachrichtigung: { title, body, tag, url, requireInteraction } */
  notify: (n) => {
    if (!n || typeof n !== 'object') return;
    ipcRenderer.send('tellr:notify', {
      title: String(n.title ?? ''),
      body: n.body == null ? '' : String(n.body),
      tag: n.tag == null ? '' : String(n.tag),
      url: n.url == null ? '' : String(n.url),
      requireInteraction: !!n.requireInteraction,
    });
  },
  /** Pfad in Tellr öffnen, nachdem eine Benachrichtigung angeklickt wurde */
  onNavigate,
  isDefaultMailClient: () => ipcRenderer.invoke('tellr:mail-default:get'),
  setDefaultMailClient: () => ipcRenderer.invoke('tellr:mail-default:set'),
  /** Wie fremde Links geöffnet werden: 'ask' | 'browser' | 'sandbox'; enforced = Vorgabe des Administrators */
  setLinkMode: (mode, opts) => ipcRenderer.send('tellr:link-mode', String(mode ?? ''), !!(opts && opts.enforced)),
  /** Link gezielt öffnen (Rechtsklick-Menü in Tellr): how = 'sandbox' | 'browser' | 'default' (= nach Einstellung) */
  openLink: (url, how) => ipcRenderer.send('tellr:open-link', String(url ?? ''), String(how ?? 'default')),
  /** „Auswahl merken" im Nachfragedialog: Tellr speichert die Wahl als Benutzereinstellung */
  onLinkModeChosen,
  /** Fernsteuerung des geteilten Bildschirms durch eine andere Person im Anruf (remote-control.js) */
  remoteControl: {
    start: (o) =>
      ipcRenderer.invoke('remote:start', {
        controller: String(o?.controller ?? ''),
        name: String(o?.name ?? ''),
        surface: {
          displaySurface: String(o?.surface?.displaySurface ?? ''),
          width: num(o?.surface?.width),
          height: num(o?.surface?.height),
        },
      }),
    input: (e) => {
      if (e && typeof e === 'object') ipcRenderer.send('remote:input', { t: e.t, x: e.x, y: e.y, b: e.b, d: e.d, n: e.n, dx: e.dx, dy: e.dy, c: e.c });
    },
    stop: () => ipcRenderer.send('remote:stop'),
    onStopped: (cb) => {
      if (typeof cb !== 'function') return () => undefined;
      remoteStopped.add(cb);
      return () => void remoteStopped.delete(cb);
    },
  },
});

if (location.protocol === 'file:' && location.pathname.endsWith('/setup.html')) {
  contextBridge.exposeInMainWorld('tellrSetup', {
    save: (url) => ipcRenderer.invoke('setup:save', String(url)),
  });
}

// Leiste der Sandbox-Fenster (sandbox-bar.html)
if (location.protocol === 'file:' && location.pathname.endsWith('/sandbox-bar.html')) {
  contextBridge.exposeInMainWorld('tellrSandbox', {
    onState: (cb) => {
      if (typeof cb !== 'function') return;
      ipcRenderer.on('sandbox:state', (_e, state) => cb(state));
    },
    action: (name) => ipcRenderer.send('sandbox:action', String(name ?? '')),
  });
}

// Leiste der Fernsteuerung (control-bar.html)
if (location.protocol === 'file:' && location.pathname.endsWith('/control-bar.html')) {
  contextBridge.exposeInMainWorld('tellrControlBar', {
    stop: () => ipcRenderer.send('remote-bar:stop'),
  });
}

// Auswahl für die Bildschirmfreigabe (picker.html)
if (location.protocol === 'file:' && location.pathname.endsWith('/picker.html')) {
  contextBridge.exposeInMainWorld('tellrPicker', {
    sources: () => ipcRenderer.invoke('picker:sources'),
    choose: (id) => ipcRenderer.send('picker:choose', String(id ?? '')),
  });
}
