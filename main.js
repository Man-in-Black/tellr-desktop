'use strict';
/**
 * Tellr Desktop – schlanke Hülle um die Tellr-Weboberfläche.
 *
 * - lädt die eingestellte Tellr-Adresse in einem eigenen Fenster (neue Funktionen kommen
 *   wie im Browser direkt vom Server, die Hülle muss dafür nicht neu gebaut werden)
 * - öffnet fremde Links über das Betriebssystem im Standardbrowser (Chromium-Browser wie Vivaldi,
 *   Chrome, Edge nehmen dafür das zuletzt aktive Profil), in einer abgeschotteten Sandbox oder fragt
 *   nach – je nach Einstellung in Tellr bzw. Vorgabe des Administrators
 * - Symbol im Infobereich (Tray) mit Hinweis auf neue Nachrichten, läuft beim Schließen weiter
 * - kann als Programm für mailto:-Links dienen
 */
const { app, BaseWindow, BrowserWindow, WebContentsView, Tray, Menu, Notification, shell, nativeImage, ipcMain, session, dialog, clipboard, desktopCapturer } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const remoteControl = require('./remote-control');

const ASSETS = path.join(__dirname, 'assets');
const ICON = path.join(ASSETS, 'icon.png');
const PRELOAD = path.join(__dirname, 'preload.js');
const SETUP_PAGE = path.join(__dirname, 'setup.html');
const PICKER_PAGE = path.join(__dirname, 'picker.html');
const SANDBOX_BAR_PAGE = path.join(__dirname, 'sandbox-bar.html');
/**
 * Schemata, die an das Betriebssystem weitergereicht werden (alles andere wird ignoriert); anydesk: startet die
 * Fernwartung aus Tellr (Firmenseite, Anrufkarte) – Mails können solche Links nicht enthalten (Tellr entfernt sie)
 */
const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'anydesk:']);

/* ───────────── Einstellungen ───────────── */

const configFile = () => path.join(app.getPath('userData'), 'tellr-desktop.json');

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  } catch {
    return {};
  }
}

let config = {};

function saveConfig(patch) {
  config = { ...config, ...patch };
  try {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), JSON.stringify(config, null, 2));
  } catch (err) {
    console.error('Einstellungen konnten nicht gespeichert werden:', err);
  }
}

/** Eingabe → Ursprung der Tellr-Instanz (https://mail.example.de), null bei Unsinn */
function normalizeServer(input) {
  let s = String(input ?? '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** --server=https://… auf der Kommandozeile geht der gespeicherten Adresse vor */
function serverFromArgs(argv) {
  const arg = argv.find((a) => a.startsWith('--server='));
  return arg ? normalizeServer(arg.slice('--server='.length)) : null;
}

let serverOverride = null;
const server = () => serverOverride ?? config.server ?? null;

function isOwn(url) {
  const s = server();
  if (!s) return false;
  try {
    return new URL(url).origin === s;
  } catch {
    return false;
  }
}

const isSetupPage = (url) => typeof url === 'string' && url.startsWith('file:') && url.split(/[?#]/)[0].endsWith('/setup.html');

function openExternal(url) {
  try {
    if (EXTERNAL_SCHEMES.has(new URL(url).protocol)) void shell.openExternal(url);
  } catch {
    /* keine gültige Adresse */
  }
}

const isWebUrl = (url) => {
  try {
    const p = new URL(url).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
};

/* ───────────── Fremde Links: Browser, Sandbox oder nachfragen ───────────── */

const LINK_MODES = new Set(['ask', 'browser', 'sandbox']);
/** Bis Tellr seine Einstellung schickt, gilt die zuletzt gemeldete (anfangs: Browser wie bisher) */
const linkMode = () => (LINK_MODES.has(config.linkMode) ? config.linkMode : 'browser');
const linkModeEnforced = () => config.linkModeEnforced === true;

/** Fremden Link nach Einstellung öffnen; mailto:/tel:/anydesk: gehen immer ans System */
function openLink(url, parent) {
  if (!isWebUrl(url)) return openExternal(url);
  const mode = linkMode();
  if (mode === 'sandbox') return openSandbox(url);
  if (mode === 'browser') return openExternal(url);
  void askLink(url, parent);
}

let asking = false;
async function askLink(url, parent) {
  // Doppelklicks o. Ä. nicht mit mehreren Dialogen beantworten
  if (asking) return;
  asking = true;
  try {
    const w = parent && !parent.isDestroyed() ? parent : (win ?? undefined);
    const shown = url.length > 300 ? `${url.slice(0, 300)} …` : url;
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      /* geprüft in openLink */
    }
    const options = {
      type: 'question',
      title: 'Link öffnen',
      message: `Link zu ${host} öffnen`,
      detail: `${shown}\n\nDie Sandbox ist ein abgeschottetes Fenster ohne Cookies, Anmeldungen, Downloads und Berechtigungen; alles darin wird beim Schließen gelöscht.`,
      buttons: ['In der Sandbox öffnen', 'Im Browser öffnen', 'Abbrechen'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      ...(linkModeEnforced() ? {} : { checkboxLabel: 'Auswahl merken', checkboxChecked: false }),
    };
    const { response, checkboxChecked } = await (w ? dialog.showMessageBox(w, options) : dialog.showMessageBox(options));
    if (response === 2) return;
    const mode = response === 0 ? 'sandbox' : 'browser';
    if (checkboxChecked && !linkModeEnforced()) {
      saveConfig({ linkMode: mode });
      // Tellr speichert die Wahl als Benutzereinstellung (Einstellungen → Allgemein)
      if (win && isOwn(win.webContents.getURL())) win.webContents.send('tellr:link-mode', mode);
    }
    if (mode === 'sandbox') openSandbox(url);
    else openExternal(url);
  } finally {
    asking = false;
  }
}

/* ───────────── Sandbox ───────────── */

/**
 * Abgeschottetes Fenster für fremde Links: eigene Sitzung nur im Arbeitsspeicher (keine Cookies oder
 * Anmeldungen aus Tellr oder anderen Sandbox-Fenstern, alles weg beim Schließen), keine Berechtigungen
 * (Kamera, Standort, Benachrichtigungen …), keine Downloads, keine anderen Protokolle als http(s).
 * Die Leiste oben (sandbox-bar.html) zeigt die echte Adresse und öffnet den Link auf Wunsch im Browser.
 */
const SANDBOX_BAR_HEIGHT = 46;
/** Sitzungen der Sandbox-Fenster – web-contents-created überspringt deren Inhalte */
const sandboxSessions = new WeakSet();
/** webContents-ID der Leiste → Sandbox */
const sandboxes = new Map();
let sandboxSeq = 0;

function openSandbox(url) {
  if (!isWebUrl(url)) return;
  // Ohne „persist:" lebt die Sitzung nur im Arbeitsspeicher; eigene Partition je Fenster
  const ses = session.fromPartition(`tellr-sandbox-${++sandboxSeq}`, { cache: false });
  sandboxSessions.add(ses);
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(false);
  ses.on('will-download', (e, item) => {
    e.preventDefault();
    sb.notice = `Download blockiert: ${item.getFilename() || 'Datei'} – zum Herunterladen im Browser öffnen.`;
    sendState();
  });

  const w = new BaseWindow({
    width: 1100,
    height: 800,
    minWidth: 520,
    minHeight: 320,
    show: false,
    title: 'Sandbox – Tellr',
    icon: ICON,
    autoHideMenuBar: true,
    backgroundColor: '#f4f5f7',
  });
  const bar = new WebContentsView({ webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      safeDialogs: true,
      spellcheck: false,
      navigateOnDragDrop: false,
    },
  });
  w.contentView.addChildView(view);
  w.contentView.addChildView(bar);
  const contents = view.webContents;
  const sb = { win: w, view, bar, notice: '' };
  sandboxes.set(bar.webContents.id, sb);

  const layout = () => {
    if (w.isDestroyed()) return;
    const { width, height } = w.getContentBounds();
    bar.setBounds({ x: 0, y: 0, width, height: SANDBOX_BAR_HEIGHT });
    view.setBounds({ x: 0, y: SANDBOX_BAR_HEIGHT, width, height: Math.max(0, height - SANDBOX_BAR_HEIGHT) });
  };
  w.on('resize', layout);
  layout();

  function sendState() {
    if (w.isDestroyed() || contents.isDestroyed() || bar.webContents.isDestroyed()) return;
    const current = contents.getURL() || url;
    const title = contents.getTitle();
    w.setTitle(`${title && title !== current ? title : 'Sandbox'} – Tellr-Sandbox`);
    bar.webContents.send('sandbox:state', {
      url: current,
      secure: current.startsWith('https:'),
      loading: contents.isLoading(),
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      notice: sb.notice,
    });
  }
  for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) contents.on(ev, sendState);
  contents.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) sb.notice = '';
  });
  bar.webContents.on('did-finish-load', sendState);

  // Popups (target=_blank, window.open) bleiben in diesem Fenster
  contents.setWindowOpenHandler(({ url: next }) => {
    if (isWebUrl(next)) void contents.loadURL(next);
    else if (/^mailto:/i.test(next)) openMailto(next);
    return { action: 'deny' };
  });
  // Nur http(s); mailto: an Tellr, alles andere (file:, Programm-Protokolle …) blockieren
  const guard = (e) => {
    if (isWebUrl(e.url)) return;
    e.preventDefault();
    if (/^mailto:/i.test(e.url)) openMailto(e.url);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('context-menu', (_ev, params) => contextMenu(contents, params, w));
  // Alt+←/→ wie im Browser
  contents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !input.alt || input.control || input.meta) return;
    if (input.key === 'ArrowLeft' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
    else if (input.key === 'ArrowRight' && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
    else return;
    e.preventDefault();
  });

  w.on('closed', () => {
    sandboxes.delete(bar.webContents.id);
    if (!contents.isDestroyed()) contents.close();
    if (!bar.webContents.isDestroyed()) bar.webContents.close();
    void ses.clearStorageData().catch(() => undefined);
    void ses.clearCache().catch(() => undefined);
  });

  void bar.webContents.loadFile(SANDBOX_BAR_PAGE);
  void contents.loadURL(url);
  w.show();
}

ipcMain.on('sandbox:action', (e, action) => {
  const sb = sandboxes.get(e.sender.id);
  if (!sb || sb.win.isDestroyed()) return;
  const contents = sb.view.webContents;
  const url = contents.getURL();
  switch (action) {
    case 'back':
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      break;
    case 'forward':
      if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
      break;
    case 'reload':
      contents.reload();
      break;
    case 'stop':
      contents.stop();
      break;
    case 'copy':
      if (isWebUrl(url)) clipboard.writeText(url);
      break;
    case 'browser':
      // In den normalen Browser übergeben und die Sandbox schließen
      if (isWebUrl(url)) openExternal(url);
      sb.win.close();
      break;
    case 'close':
      sb.win.close();
      break;
  }
});

/* ───────────── mailto: ───────────── */

const mailtoArg = (argv) => argv.find((a) => /^mailto:/i.test(a)) ?? null;
/** mailto:-Link aus dem Start (macOS: open-url vor „ready") */
let launchMailto = null;

/** Neue Nachricht im laufenden Tellr öffnen – oder Tellr damit laden */
function openMailto(raw) {
  if (!win) {
    launchMailto = raw;
    return;
  }
  showWindow();
  if (isOwn(win.webContents.getURL()) && !win.webContents.isLoading()) win.webContents.send('tellr:mailto', raw);
  else if (server()) loadApp(raw);
}

function isDefaultMailClient() {
  // Windows verrät die Wahl des Nutzers nicht zuverlässig – dort führt der Eintrag immer zu den Einstellungen
  if (process.platform === 'win32') return false;
  try {
    return app.isDefaultProtocolClient('mailto');
  } catch {
    return false;
  }
}

function setDefaultMailClient() {
  if (process.platform === 'win32') {
    // Programme dürfen das unter Windows nicht selbst setzen. Der Installer meldet Tellr als
    // E-Mail-Programm an (assets/installer.nsh), die Wahl trifft der Nutzer in den Einstellungen.
    void shell.openExternal('ms-settings:defaultapps?registeredAppUser=Tellr');
    return true;
  }
  let ok = false;
  try {
    ok = app.setAsDefaultProtocolClient('mailto');
  } catch {
    ok = false;
  }
  if (!ok) {
    void dialog.showMessageBox({
      type: 'warning',
      title: 'Tellr',
      message: 'Tellr konnte nicht als E-Mail-Programm festgelegt werden.',
      detail:
        process.platform === 'linux'
          ? 'Das klappt mit dem .deb-Paket bzw. einer ins System eingebundenen AppImage. Alternativ in den Systemeinstellungen unter „Standardanwendungen" Tellr für E-Mail wählen.'
          : 'Bitte in den Systemeinstellungen Tellr als Standard-App für E-Mail wählen.',
    });
  }
  updateTrayMenu();
  return ok;
}

/* ───────────── Autostart ───────────── */

const autostartFile = () => path.join(os.homedir(), '.config', 'autostart', 'tellr.desktop');

function autostartEnabled() {
  if (process.platform === 'linux') return fs.existsSync(autostartFile());
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}

function setAutostart(on) {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
    return;
  }
  try {
    if (!on) {
      fs.rmSync(autostartFile(), { force: true });
      return;
    }
    // AppImage: der Pfad der .AppImage-Datei, nicht der des entpackten Programms
    const exe = process.env.APPIMAGE || process.execPath;
    fs.mkdirSync(path.dirname(autostartFile()), { recursive: true });
    fs.writeFileSync(
      autostartFile(),
      ['[Desktop Entry]', 'Type=Application', 'Name=Tellr', `Exec="${exe.replace(/(["`$\\])/g, '\\$1')}" --hidden`, 'Icon=tellr', 'X-GNOME-Autostart-enabled=true', ''].join('\n'),
    );
  } catch (err) {
    void dialog.showMessageBox({ type: 'error', title: 'Tellr', message: 'Autostart konnte nicht geändert werden.', detail: String(err) });
  }
}

/* ───────────── Fenster ───────────── */

/** @type {BrowserWindow | null} */
let win = null;
/** @type {Tray | null} */
let tray = null;
let quitting = false;
let unread = 0;
/** Gespeichert maximiert: erst beim ersten Anzeigen maximieren (maximize() würde ein verstecktes Fenster zeigen) */
let pendingMaximize = false;

const webPreferences = () => ({
  preload: PRELOAD,
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  spellcheck: true,
  // backgroundThrottling bleibt an: Ohne Drosselung meldet Electron die Seite immer als sichtbar
  // (Page Visibility API) – Tellr würde dann bei verstecktem Fenster weder neue Mails im Titel
  // zählen (roter Punkt im Infobereich) noch Desktop-Benachrichtigungen zeigen. Die Live-Verbindung
  // (Server-Sent Events) läuft auch gedrosselt weiter.
  additionalArguments: [`--tellr-desktop-version=${app.getVersion()}`],
});

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  if (pendingMaximize) {
    pendingMaximize = false;
    win.maximize();
  }
  win.show();
  win.focus();
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) win.hide();
  else showWindow();
}

let boundsTimer = null;
function rememberBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    const maximized = win.isMaximized();
    saveConfig({ bounds: { ...(maximized ? (config.bounds ?? {}) : win.getNormalBounds()), maximized } });
  }, 500);
}

function loadApp(mailto) {
  const s = server();
  if (!s) return showSetup();
  const url = new URL(mailto ? '/mail' : '/', s);
  if (mailto) url.searchParams.set('mailto', mailto);
  void win.loadURL(url.href);
}

function showSetup(error) {
  void win.loadFile(SETUP_PAGE, { query: { server: server() ?? '', error: error ?? '' } });
  showWindow();
}

function createWindow({ hidden }) {
  const b = config.bounds ?? {};
  win = new BrowserWindow({
    width: b.width ?? 1280,
    height: b.height ?? 820,
    x: b.x,
    y: b.y,
    minWidth: 480,
    minHeight: 400,
    show: false,
    title: 'Tellr',
    icon: ICON,
    autoHideMenuBar: true,
    backgroundColor: '#f4f5f7',
    webPreferences: webPreferences(),
  });
  pendingMaximize = !!b.maximized;

  win.once('ready-to-show', () => {
    if (!hidden || !server()) showWindow();
  });
  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);
  win.on('close', (e) => {
    if (!quitting && tray && config.closeToTray !== false) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    win = null;
  });

  // Tellr zählt Neues (Mails, Chats, Termine, Tickets) im Hintergrund im Titel: „(3) Tellr"
  win.webContents.on('page-title-updated', (_e, title) => {
    const m = /^\((\d+)\)/.exec(title);
    setUnread(m ? Number(m[1]) : 0);
  });

  win.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    // -3 = abgebrochen (z. B. Download oder neue Navigation) – kein Fehler
    if (!isMainFrame || code === -3 || !isOwn(url)) return;
    showSetup(`Tellr unter ${server()} ist nicht erreichbar (${description}).`);
  });

  if (launchMailto) {
    const raw = launchMailto;
    launchMailto = null;
    loadApp(raw);
  } else loadApp();
}

/* ───────────── Tray ───────────── */

/** macOS-Menüleiste: 18 pt hoch; sonst 32 px (Windows/Linux skalieren selbst). @2x liegt jeweils daneben. */
const trayImage = (withDot) =>
  nativeImage.createFromPath(path.join(ASSETS, `tray${process.platform === 'darwin' ? '-mac' : ''}${withDot ? '-unread' : ''}.png`));

function setUnread(n) {
  if (n === unread) return;
  unread = n;
  try {
    app.setBadgeCount(n);
  } catch {
    /* nicht überall unterstützt */
  }
  if (!tray) return;
  tray.setImage(trayImage(n > 0));
  tray.setToolTip(n > 0 ? `Tellr – ${n} neu` : 'Tellr');
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const isDefault = isDefaultMailClient();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: unread > 0 ? `Tellr öffnen (${unread} neu)` : 'Tellr öffnen', click: showWindow },
      { label: 'Neue E-Mail', enabled: !!server(), click: () => openMailto('mailto:') },
      { type: 'separator' },
      {
        label: 'Beim Anmelden starten',
        type: 'checkbox',
        checked: autostartEnabled(),
        click: (item) => {
          setAutostart(item.checked);
          updateTrayMenu();
        },
      },
      {
        label: 'Beim Schließen im Infobereich bleiben',
        type: 'checkbox',
        checked: config.closeToTray !== false,
        click: (item) => saveConfig({ closeToTray: item.checked }),
      },
      {
        label: isDefault ? 'Ist E-Mail-Programm des Systems' : 'Als E-Mail-Programm festlegen',
        enabled: !isDefault && app.isPackaged,
        click: setDefaultMailClient,
      },
      {
        label: 'Server-Adresse ändern …',
        click: () => {
          if (win) showSetup();
        },
      },
      { type: 'separator' },
      { label: 'Beenden', click: quit },
    ]),
  );
}

function createTray() {
  tray = new Tray(trayImage(false));
  tray.setToolTip('Tellr');
  // Windows: Klick zeigt/versteckt das Fenster, Rechtsklick das Menü. macOS zeigt bei Klick das Menü;
  // unter Linux (AppIndicator) kommt kein Klick an – dort gibt es „Tellr öffnen" im Menü.
  if (process.platform === 'win32') tray.on('click', toggleWindow);
  updateTrayMenu();
}

function quit() {
  quitting = true;
  app.quit();
}

/* ───────────── Menü (Tastenkürzel) ───────────── */

function createAppMenu() {
  const sep = { type: 'separator' };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Tellr',
        submenu: [
          { label: 'Neue E-Mail', enabled: true, click: () => openMailto('mailto:') },
          { label: 'Server-Adresse ändern …', click: () => win && showSetup() },
          sep,
          { label: 'Fenster schließen', accelerator: 'CmdOrCtrl+W', click: (_i, w) => w?.close() },
          { label: 'Beenden', accelerator: 'CmdOrCtrl+Q', click: quit },
        ],
      },
      {
        label: 'Bearbeiten',
        submenu: [
          { role: 'undo', label: 'Rückgängig' },
          { role: 'redo', label: 'Wiederholen' },
          sep,
          { role: 'cut', label: 'Ausschneiden' },
          { role: 'copy', label: 'Kopieren' },
          { role: 'paste', label: 'Einfügen' },
          { role: 'pasteAndMatchStyle', label: 'Als Text einfügen' },
          { role: 'selectAll', label: 'Alles auswählen' },
        ],
      },
      {
        label: 'Ansicht',
        submenu: [
          { role: 'reload', label: 'Neu laden' },
          { role: 'forceReload', label: 'Neu laden (ohne Cache)' },
          { role: 'toggleDevTools', label: 'Entwicklerwerkzeuge' },
          sep,
          { role: 'resetZoom', label: 'Originalgröße' },
          { role: 'zoomIn', label: 'Vergrößern' },
          { role: 'zoomOut', label: 'Verkleinern' },
          sep,
          { role: 'togglefullscreen', label: 'Vollbild' },
        ],
      },
    ]),
  );
}

/* ───────────── Links, Popups, Kontextmenü ───────────── */

function contextMenu(contents, p, window) {
  const items = [];
  const sep = { type: 'separator' };
  if (p.misspelledWord) {
    for (const s of p.dictionarySuggestions.slice(0, 6)) items.push({ label: s, click: () => contents.replaceMisspelling(s) });
    if (!p.dictionarySuggestions.length) items.push({ label: 'Keine Vorschläge', enabled: false });
    items.push({ label: 'Zum Wörterbuch hinzufügen', click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, sep);
  }
  if (p.linkURL && !/^javascript:/i.test(p.linkURL)) {
    if (/^https?:/i.test(p.linkURL) && !isOwn(p.linkURL)) {
      // Die Sandbox-Fenster selbst haben keinen Standard (dort ist alles schon Sandbox)
      const std = (mode) => (!window && linkMode() === mode ? ' (Standard)' : '');
      items.push(
        { label: `Link in der Sandbox öffnen${std('sandbox')}`, click: () => openSandbox(p.linkURL) },
        { label: `Link im Browser öffnen${std('browser')}`, click: () => openExternal(p.linkURL) },
      );
    }
    const mail = /^mailto:([^?]*)/i.exec(p.linkURL);
    items.push(
      mail
        ? { label: 'E-Mail-Adresse kopieren', click: () => clipboard.writeText(decodeURIComponent(mail[1])) }
        : { label: 'Link-Adresse kopieren', click: () => clipboard.writeText(p.linkURL) },
      sep,
    );
  }
  if (p.isEditable) {
    items.push(
      { role: 'undo', label: 'Rückgängig', enabled: p.editFlags.canUndo },
      { role: 'redo', label: 'Wiederholen', enabled: p.editFlags.canRedo },
      sep,
      { role: 'cut', label: 'Ausschneiden', enabled: p.editFlags.canCut },
      { role: 'copy', label: 'Kopieren', enabled: p.editFlags.canCopy },
      { role: 'paste', label: 'Einfügen', enabled: p.editFlags.canPaste },
      { role: 'pasteAndMatchStyle', label: 'Als Text einfügen', enabled: p.editFlags.canPaste },
      { role: 'selectAll', label: 'Alles auswählen', enabled: p.editFlags.canSelectAll },
    );
  } else if (p.selectionText && p.selectionText.trim()) {
    items.push({ role: 'copy', label: 'Kopieren' });
  }
  if (p.mediaType === 'image' && p.srcURL) items.push(sep, { label: 'Bild kopieren', click: () => contents.copyImageAt(p.x, p.y) });

  // Trenner am Anfang/Ende und doppelte entfernen
  const clean = items.filter((it, i, all) => it !== sep || (i > 0 && i < all.length - 1 && all[i + 1] !== sep));
  if (!clean.length) return;
  Menu.buildFromTemplate(clean).popup({ window: window ?? BrowserWindow.fromWebContents(contents) ?? undefined });
}

app.on('web-contents-created', (_e, contents) => {
  // Sandbox-Fenster regeln Links und Navigation selbst (openSandbox)
  if (sandboxSessions.has(contents.session)) return;

  // window.open / target=_blank: Tellr-eigene Seiten (Verfassen, Nachricht, Drucken) als App-Fenster,
  // alles andere je nach Einstellung im Browser, in der Sandbox oder mit Nachfrage
  contents.setWindowOpenHandler(({ url }) => {
    if (url === '' || url === 'about:blank' || isOwn(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true, backgroundColor: '#f4f5f7', webPreferences: webPreferences() },
      };
    }
    openLink(url, BrowserWindow.fromWebContents(contents));
    return { action: 'deny' };
  });

  // Navigation im Fenster: Links von Tellr nach draußen gehen in den Browser. Ist das Fenster schon
  // draußen (Anmeldung bei Microsoft/Google für ein Konto), darf es sich dort frei bewegen.
  contents.on('will-navigate', (e) => {
    const url = e.url;
    if (isOwn(url)) return;
    if (url.startsWith('file:')) {
      e.preventDefault();
      return;
    }
    const current = contents.getURL();
    if (isOwn(current) || isSetupPage(current)) {
      e.preventDefault();
      if (isSetupPage(current)) openExternal(url);
      else openLink(url, BrowserWindow.fromWebContents(contents));
    }
  });

  contents.on('context-menu', (_ev, params) => contextMenu(contents, params));
});

/* ───────────── Bildschirmfreigabe (Anrufe in Tellr) ───────────── */

/** Offene Auswahl: { win, sources, finish(id) } */
let picker = null;

/**
 * getDisplayMedia() der Seite: Electron hat keine eingebaute Auswahl. macOS ab 15 zeigt die des Systems
 * (useSystemPicker), unter Linux mit Wayland fragt das System beim Abruf der Quellen selbst (Portal) und
 * liefert genau eine – sonst wählt man in picker.html.
 */
async function pickDisplaySource(request, callback) {
  let answered = false;
  const answer = (streams) => {
    if (answered) return;
    answered = true;
    try {
      callback(streams);
    } catch {
      /* Anfrage inzwischen hinfällig */
    }
  };
  const deny = () => answer(null);
  // Ton des Systems mitschicken geht nur unter Windows
  const grant = (source) => {
    // Für die Fernsteuerung: welcher Monitor geteilt wird
    remoteControl.noteShare(source);
    answer({ video: source, ...(request.audioRequested && process.platform === 'win32' ? { audio: 'loopback' } : {}) });
  };

  if (!request.videoRequested || !isOwn(request.securityOrigin || request.frame?.url || '')) return deny();
  if (picker) {
    picker.win.focus();
    return deny();
  }

  let sources;
  try {
    sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } });
  } catch {
    return deny();
  }
  if (sources.length <= 1) return sources.length ? grant(sources[0]) : deny();

  const parent = BrowserWindow.getFocusedWindow() ?? win ?? undefined;
  const pw = new BrowserWindow({
    parent,
    modal: !!parent,
    width: 760,
    height: 560,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: 'Bildschirm freigeben',
    icon: ICON,
    autoHideMenuBar: true,
    backgroundColor: '#f4f5f7',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  pw.setMenu(null);
  picker = {
    win: pw,
    sources,
    finish(id) {
      if (picker?.win !== pw) return;
      picker = null;
      const source = sources.find((src) => src.id === id);
      if (source) grant(source);
      else deny();
      if (!pw.isDestroyed()) pw.close();
    },
  };
  pw.on('closed', () => picker?.win === pw && picker.finish(''));
  pw.once('ready-to-show', () => pw.show());
  void pw.loadFile(PICKER_PAGE);
}

const fromPicker = (e) => !!picker && e.sender === picker.win.webContents;

ipcMain.handle('picker:sources', (e) => {
  if (!fromPicker(e)) return [];
  const screens = picker.sources.filter((s) => s.id.startsWith('screen:'));
  return picker.sources.map((s) => {
    const kind = s.id.startsWith('screen:') ? 'screen' : 'window';
    const name = kind === 'screen' ? (screens.length > 1 ? `Bildschirm ${screens.indexOf(s) + 1}` : 'Ganzer Bildschirm') : s.name;
    return { id: s.id, name, kind, thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() };
  });
});

ipcMain.on('picker:choose', (e, id) => {
  if (fromPicker(e)) picker.finish(String(id ?? ''));
});

/* ───────────── Schnittstelle zur Seite (preload.js) ───────────── */

const fromOwn = (e) => isOwn(e.senderFrame?.url ?? '');
const fromSetup = (e) => isSetupPage(e.senderFrame?.url ?? '');

ipcMain.on('tellr:show', (e) => {
  if (!fromOwn(e)) return;
  const w = BrowserWindow.fromWebContents(e.sender);
  if (w === win) showWindow();
  else if (w) {
    w.show();
    w.focus();
  }
});

/** Offene Benachrichtigungen je Tag (gleiches Tag ersetzt; Referenz verhindert vorzeitiges Aufräumen) */
const notifications = new Map();
let notificationSeq = 0;

ipcMain.on('tellr:notify', (e, n) => {
  if (!fromOwn(e) || !Notification.isSupported() || !n) return;
  const title = String(n.title || 'Tellr').slice(0, 200);
  const body = String(n.body || '').slice(0, 1000);
  const tag = String(n.tag || `n${++notificationSeq}`);
  // Nur Pfade innerhalb von Tellr („/chat/…"), keine fremden Adressen
  const url = typeof n.url === 'string' && /^\/(?!\/)/.test(n.url) ? n.url : '';

  notifications.get(tag)?.close();
  const notification = new Notification({
    title,
    body,
    icon: ICON,
    // Den Ton spielt Tellr selbst (Einstellung „Ton")
    silent: true,
    timeoutType: n.requireInteraction ? 'never' : 'default',
  });
  notifications.set(tag, notification);
  const forget = () => {
    if (notifications.get(tag) === notification) notifications.delete(tag);
  };
  notification.on('click', () => {
    forget();
    showWindow();
    if (url && win) win.webContents.send('tellr:navigate', url);
  });
  notification.on('close', forget);
  notification.show();
});

/** Einstellung „Links öffnen“ aus Tellr (Benutzer bzw. Vorgabe des Administrators) */
ipcMain.on('tellr:link-mode', (e, mode, enforced) => {
  if (!fromOwn(e) || !LINK_MODES.has(mode)) return;
  const patch = { linkMode: mode, linkModeEnforced: enforced === true };
  if (patch.linkMode !== config.linkMode || patch.linkModeEnforced !== config.linkModeEnforced) saveConfig(patch);
});

/** Rechtsklick-Menü in Tellr: Link gezielt in der Sandbox, im Browser oder nach Einstellung öffnen */
ipcMain.on('tellr:open-link', (e, url, how) => {
  if (!fromOwn(e) || !isWebUrl(url) || isOwn(url)) return;
  if (how === 'sandbox') openSandbox(url);
  else if (how === 'browser') openExternal(url);
  else openLink(url, BrowserWindow.fromWebContents(e.sender));
});

ipcMain.handle('tellr:mail-default:get', (e) => fromOwn(e) && isDefaultMailClient());
ipcMain.handle('tellr:mail-default:set', (e) => fromOwn(e) && app.isPackaged && setDefaultMailClient());

ipcMain.handle('setup:save', (e, input) => {
  if (!fromSetup(e)) return { ok: false, error: 'Nicht erlaubt' };
  const s = normalizeServer(input);
  if (!s) return { ok: false, error: 'Bitte eine gültige Adresse angeben, z. B. https://mail.example.de' };
  serverOverride = null;
  saveConfig({ server: s });
  updateTrayMenu();
  loadApp();
  return { ok: true };
});

/* ───────────── Start ───────────── */

// Google & Co. lehnen Anmeldungen in eingebetteten Browsern teils ab – Electron-Kennung weglassen
app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|tellr-desktop|Tellr)\/\S+/gi, '');

if (!app.requestSingleInstanceLock()) {
  // Tellr läuft schon: Die erste Instanz übernimmt (second-instance) – inklusive mailto:-Link
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const raw = mailtoArg(argv);
    if (raw) openMailto(raw);
    else showWindow();
  });

  // macOS liefert mailto:-Links über open-url
  app.on('open-url', (e, url) => {
    e.preventDefault();
    if (/^mailto:/i.test(url)) openMailto(url);
  });

  app.on('before-quit', () => {
    quitting = true;
    remoteControl.stop('quit');
  });

  app.on('activate', () => showWindow());

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Windows: ohne AppUserModelId zeigt das System keine Benachrichtigungen an
  if (process.platform === 'win32') app.setAppUserModelId('de.tellr.desktop');

  void app.whenReady().then(() => {
    config = loadConfig();
    serverOverride = serverFromArgs(process.argv);
    launchMailto = launchMailto ?? mailtoArg(process.argv);

    try {
      session.defaultSession.setSpellCheckerLanguages(['de-DE', 'en-US']);
    } catch {
      /* macOS: Rechtschreibprüfung des Systems */
    }
    // Berechtigungen nur für die eigene Tellr-Instanz
    const allowed = new Set(['notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'media', 'display-capture', 'speaker-selection']);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
      cb(allowed.has(permission) && isOwn(details.requestingUrl ?? ''));
    });
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => void pickDisplaySource(request, callback), {
      useSystemPicker: true,
    });

    remoteControl.setup({ fromOwn, preload: PRELOAD, icon: ICON });

    createAppMenu();
    createTray();
    // Autostart: Linux/Windows übergeben --hidden, macOS meldet den Start bei der Anmeldung selbst
    const atLogin = process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
    createWindow({ hidden: atLogin && !launchMailto });
  });
}
