'use strict';
/**
 * Maus und Tastatur ins Betriebssystem einspeisen – für die Fernsteuerung im Anruf (remote-control.js).
 * Über koffi (FFI ohne Kompilieren) direkt an die Schnittstellen des Systems:
 *
 *   Windows        user32: SetCursorPos, mouse_event, keybd_event (Tasten als Scancode = physische Taste)
 *   macOS          CoreGraphics: CGEvent… – wirkt nur mit der Berechtigung „Bedienungshilfen“ für Tellr
 *   Linux (X11)    XTest (libXtst)
 *   Linux (Wayland) Portal org.freedesktop.portal.RemoteDesktop über libdbus – das System fragt selbst nach,
 *                  welcher Bildschirm gesteuert werden darf (Eingaben von außen sind unter Wayland sonst gesperrt)
 *
 * Jede Variante bietet move(p) / button(p, b, down, clicks) / wheel(dx, dy) / key(code, down) / close().
 * Punkte p: unter Windows/X11 Bildschirmpixel, unter macOS globale Punkte (wie Electrons DIP), unter Wayland
 * Bruchteile 0…1 des freigegebenen Streams (kind 'stream'). Maustasten b wie MouseEvent.button (0 links,
 * 1 Mitte, 2 rechts). Mausrad in Rasten (dy > 0 = nach unten, dx > 0 = nach rechts). Tasten als
 * KeyboardEvent.code – abgebildet auf die physische Taste, die Tastaturbelegung des Zielrechners entscheidet.
 */

/** Linux-Tastencodes (evdev, linux/input-event-codes.h); X11 = evdev + 8 */
const EVDEV = {
  Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6, Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11,
  Minus: 12, Equal: 13, Backspace: 14, Tab: 15,
  KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22, KeyI: 23, KeyO: 24, KeyP: 25,
  BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29,
  KeyA: 30, KeyS: 31, KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38,
  Semicolon: 39, Quote: 40, Backquote: 41, ShiftLeft: 42, Backslash: 43,
  KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50,
  Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58,
  F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68,
  NumLock: 69, ScrollLock: 70, Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74,
  Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83,
  IntlBackslash: 86, F11: 87, F12: 88, IntlRo: 89,
  NumpadEnter: 96, ControlRight: 97, NumpadDivide: 98, PrintScreen: 99, AltRight: 100,
  Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109,
  Insert: 110, Delete: 111, NumpadEqual: 117, Pause: 119, NumpadComma: 121, IntlYen: 124,
  MetaLeft: 125, MetaRight: 126, ContextMenu: 127,
  F13: 183, F14: 184, F15: 185, F16: 186, F17: 187, F18: 188, F19: 189, F20: 190, F21: 191, F22: 192, F23: 193, F24: 194,
};

/** Windows: Scancodes (Set 1) der Tasten mit E0-Präfix (KEYEVENTF_EXTENDEDKEY) */
const WIN_EXTENDED = {
  NumpadEnter: 0x1c, ControlRight: 0x1d, NumpadDivide: 0x35, PrintScreen: 0x37, AltRight: 0x38,
  Home: 0x47, ArrowUp: 0x48, PageUp: 0x49, ArrowLeft: 0x4b, ArrowRight: 0x4d, End: 0x4f, ArrowDown: 0x50,
  PageDown: 0x51, Insert: 0x52, Delete: 0x53, MetaLeft: 0x5b, MetaRight: 0x5c, ContextMenu: 0x5d,
};
/** Windows: Scancodes ohne Präfix, die nicht dem evdev-Code entsprechen */
const WIN_SCAN = { IntlRo: 0x73, IntlYen: 0x7d, NumpadEqual: 0x59, NumpadComma: 0x7e };
/** Windows: Tasten, die sich nur über den virtuellen Tastencode sauber auslösen lassen ({ vk, scan, ext }) */
const WIN_VK = {
  Pause: { vk: 0x13, scan: 0 },
  NumLock: { vk: 0x90, scan: 0x45, ext: true },
  F13: { vk: 0x7c }, F14: { vk: 0x7d }, F15: { vk: 0x7e }, F16: { vk: 0x7f }, F17: { vk: 0x80 }, F18: { vk: 0x81 },
  F19: { vk: 0x82 }, F20: { vk: 0x83 }, F21: { vk: 0x84 }, F22: { vk: 0x85 }, F23: { vk: 0x86 }, F24: { vk: 0x87 },
};

/** macOS: virtuelle Tastencodes (Carbon kVK_…) */
const MAC = {
  KeyA: 0x00, KeyS: 0x01, KeyD: 0x02, KeyF: 0x03, KeyH: 0x04, KeyG: 0x05, KeyZ: 0x06, KeyX: 0x07, KeyC: 0x08, KeyV: 0x09,
  IntlBackslash: 0x0a, KeyB: 0x0b, KeyQ: 0x0c, KeyW: 0x0d, KeyE: 0x0e, KeyR: 0x0f, KeyY: 0x10, KeyT: 0x11,
  Digit1: 0x12, Digit2: 0x13, Digit3: 0x14, Digit4: 0x15, Digit6: 0x16, Digit5: 0x17, Equal: 0x18, Digit9: 0x19,
  Digit7: 0x1a, Minus: 0x1b, Digit8: 0x1c, Digit0: 0x1d, BracketRight: 0x1e, KeyO: 0x1f, KeyU: 0x20, BracketLeft: 0x21,
  KeyI: 0x22, KeyP: 0x23, Enter: 0x24, KeyL: 0x25, KeyJ: 0x26, Quote: 0x27, KeyK: 0x28, Semicolon: 0x29,
  Backslash: 0x2a, Comma: 0x2b, Slash: 0x2c, KeyN: 0x2d, KeyM: 0x2e, Period: 0x2f, Tab: 0x30, Space: 0x31,
  Backquote: 0x32, Backspace: 0x33, Escape: 0x35, MetaRight: 0x36, MetaLeft: 0x37, ShiftLeft: 0x38, CapsLock: 0x39,
  AltLeft: 0x3a, ControlLeft: 0x3b, ShiftRight: 0x3c, AltRight: 0x3d, ControlRight: 0x3e, F17: 0x40,
  NumpadDecimal: 0x41, NumpadMultiply: 0x43, NumpadAdd: 0x45, NumLock: 0x47, NumpadDivide: 0x4b, NumpadEnter: 0x4c,
  NumpadSubtract: 0x4e, F18: 0x4f, F19: 0x50, NumpadEqual: 0x51, Numpad0: 0x52, Numpad1: 0x53, Numpad2: 0x54,
  Numpad3: 0x55, Numpad4: 0x56, Numpad5: 0x57, Numpad6: 0x58, Numpad7: 0x59, F20: 0x5a, Numpad8: 0x5b,
  Numpad9: 0x5c, IntlYen: 0x5d, IntlRo: 0x5e, NumpadComma: 0x5f, F5: 0x60, F6: 0x61, F7: 0x62, F3: 0x63,
  F8: 0x64, F9: 0x65, F11: 0x67, F13: 0x69, F16: 0x6a, F14: 0x6b, F10: 0x6d, ContextMenu: 0x6e, F12: 0x6f,
  F15: 0x71, Insert: 0x72, Home: 0x73, PageUp: 0x74, Delete: 0x75, F4: 0x76, End: 0x77, F2: 0x78, PageDown: 0x79,
  F1: 0x7a, ArrowLeft: 0x7b, ArrowRight: 0x7c, ArrowDown: 0x7d, ArrowUp: 0x7e,
};
/** macOS: Modifier-Flags (kCGEventFlagMask…) je Taste */
const MAC_FLAGS = {
  ShiftLeft: 0x20000, ShiftRight: 0x20000, ControlLeft: 0x40000, ControlRight: 0x40000,
  AltLeft: 0x80000, AltRight: 0x80000, MetaLeft: 0x100000, MetaRight: 0x100000,
};

/** Ältere Browser melden die Windows-/Cmd-Taste als OSLeft/OSRight */
const ALIASES = { OSLeft: 'MetaLeft', OSRight: 'MetaRight' };
const normCode = (code) => ALIASES[code] ?? code;

/** Ist die Taste bekannt (für die Prüfung der Eingaben)? */
const knownKey = (code) => Object.prototype.hasOwnProperty.call(EVDEV, normCode(code));

let koffiModule = null;
function koffi() {
  if (!koffiModule) {
    try {
      koffiModule = require('koffi');
    } catch (err) {
      throw new Error(`Die Systemschnittstelle für die Fernsteuerung fehlt in dieser Tellr-Version (${err.message}).`);
    }
  }
  return koffiModule;
}

/* ───────────────────────────── Windows ───────────────────────────── */

let winApi = null;
function windowsBackend() {
  if (!winApi) {
    const user32 = koffi().load('user32.dll');
    winApi = {
      SetCursorPos: user32.func('bool __stdcall SetCursorPos(int x, int y)'),
      mouse_event: user32.func('void __stdcall mouse_event(uint32_t flags, uint32_t dx, uint32_t dy, int32_t data, uintptr_t extra)'),
      keybd_event: user32.func('void __stdcall keybd_event(uint8_t vk, uint8_t scan, uint32_t flags, uintptr_t extra)'),
    };
  }
  const { SetCursorPos, mouse_event, keybd_event } = winApi;
  // MOUSEEVENTF_…: LEFTDOWN/UP, MIDDLEDOWN/UP, RIGHTDOWN/UP – Index wie MouseEvent.button
  const DOWN = [0x0002, 0x0020, 0x0008];
  const UP = [0x0004, 0x0040, 0x0010];
  const KEYUP = 0x0002;
  const EXTENDED = 0x0001;
  const SCANCODE = 0x0008;
  return {
    kind: 'screen',
    repeatsKeys: true,
    move(p) {
      SetCursorPos(p.x, p.y);
    },
    button(p, b, down) {
      SetCursorPos(p.x, p.y);
      mouse_event(down ? DOWN[b] : UP[b], 0, 0, 0, 0);
    },
    wheel(dx, dy) {
      // WHEEL: positiv = vom Benutzer weg (nach oben); HWHEEL: positiv = nach rechts
      if (dy) mouse_event(0x0800, 0, 0, -dy * 120, 0);
      if (dx) mouse_event(0x1000, 0, 0, dx * 120, 0);
    },
    key(code, down) {
      code = normCode(code);
      const up = down ? 0 : KEYUP;
      const vk = WIN_VK[code];
      if (vk) return keybd_event(vk.vk, vk.scan ?? 0, (vk.ext ? EXTENDED : 0) | up, 0);
      const ext = WIN_EXTENDED[code];
      if (ext) return keybd_event(0, ext, SCANCODE | EXTENDED | up, 0);
      const scan = WIN_SCAN[code] ?? (EVDEV[code] <= 88 ? EVDEV[code] : 0);
      if (scan) keybd_event(0, scan, SCANCODE | up, 0);
    },
    close() {},
  };
}

/* ───────────────────────────── macOS ───────────────────────────── */

let macApi = null;
function macBackend() {
  if (!macApi) {
    const k = koffi();
    const cg = k.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    const cf = k.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    k.struct('TellrCGPoint', { x: 'double', y: 'double' });
    macApi = {
      CGEventCreateMouseEvent: cg.func('void *CGEventCreateMouseEvent(void *source, uint32_t type, TellrCGPoint pos, uint32_t button)'),
      CGEventCreateKeyboardEvent: cg.func('void *CGEventCreateKeyboardEvent(void *source, uint16_t key, bool down)'),
      CGEventCreateScrollWheelEvent: cg.func('void *CGEventCreateScrollWheelEvent(void *source, uint32_t units, uint32_t count, int32_t wheel1, ...)'),
      CGEventSetFlags: cg.func('void CGEventSetFlags(void *event, uint64_t flags)'),
      CGEventSetIntegerValueField: cg.func('void CGEventSetIntegerValueField(void *event, uint32_t field, int64_t value)'),
      CGEventPost: cg.func('void CGEventPost(uint32_t tap, void *event)'),
      CFRelease: cf.func('void CFRelease(void *ref)'),
    };
  }
  const api = macApi;
  const modifiers = new Set();
  const buttons = new Set();
  // Gedrückte Modifier gehören als Flags an jedes Ereignis (sonst sieht macOS z. B. Cmd+Klick nicht)
  const flags = () => {
    let f = 0;
    for (const c of modifiers) f |= MAC_FLAGS[c];
    return f;
  };
  const post = (ev) => {
    if (!ev) return;
    try {
      api.CGEventSetFlags(ev, flags());
      api.CGEventPost(0 /* kCGHIDEventTap */, ev);
    } finally {
      api.CFRelease(ev);
    }
  };
  // kCGEvent…: LeftMouseDown 1, Up 2, RightMouseDown 3, Up 4, MouseMoved 5, LeftDragged 6, RightDragged 7,
  // OtherMouseDown 25, Up 26, OtherDragged 27; kCGMouseButton: Left 0, Right 1, Center 2
  const CG_BUTTON = [0, 2, 1];
  const DOWN = [1, 25, 3];
  const UP = [2, 26, 4];
  const DRAG = [6, 27, 7];
  return {
    kind: 'screen',
    repeatsKeys: true,
    move(p) {
      const b = buttons.has(0) ? 0 : buttons.has(2) ? 2 : buttons.has(1) ? 1 : -1;
      post(api.CGEventCreateMouseEvent(null, b < 0 ? 5 : DRAG[b], p, b < 0 ? 0 : CG_BUTTON[b]));
    },
    button(p, b, down, clicks) {
      if (down) buttons.add(b);
      else buttons.delete(b);
      const ev = api.CGEventCreateMouseEvent(null, down ? DOWN[b] : UP[b], p, CG_BUTTON[b]);
      if (ev) api.CGEventSetIntegerValueField(ev, 1 /* kCGMouseEventClickState */, clicks || 1);
      post(ev);
    },
    wheel(dx, dy) {
      // Zeilen-Einheiten (kCGScrollEventUnitLine), drei Zeilen je Raste; positiv = nach oben bzw. links
      post(api.CGEventCreateScrollWheelEvent(null, 1, 2, -dy * 3, 'int32_t', -dx * 3));
    },
    key(code, down) {
      code = normCode(code);
      const kc = MAC[code];
      if (kc === undefined) return;
      if (MAC_FLAGS[code]) {
        if (down) modifiers.add(code);
        else modifiers.delete(code);
      }
      post(api.CGEventCreateKeyboardEvent(null, kc, down));
    },
    close() {
      modifiers.clear();
      buttons.clear();
    },
  };
}

/* ───────────────────────────── Linux: X11 ───────────────────────────── */

let x11Api = null;
function x11Backend() {
  if (!x11Api) {
    const k = koffi();
    let x11;
    let xtst;
    try {
      x11 = k.load('libX11.so.6');
      xtst = k.load('libXtst.so.6');
    } catch {
      throw new Error('Für die Fernsteuerung unter X11 fehlt die Bibliothek libXtst (Paket libxtst6).');
    }
    x11Api = {
      XOpenDisplay: x11.func('void *XOpenDisplay(const char *name)'),
      XCloseDisplay: x11.func('int XCloseDisplay(void *dpy)'),
      XFlush: x11.func('int XFlush(void *dpy)'),
      XTestFakeMotionEvent: xtst.func('int XTestFakeMotionEvent(void *dpy, int screen, int x, int y, unsigned long delay)'),
      XTestFakeButtonEvent: xtst.func('int XTestFakeButtonEvent(void *dpy, unsigned int button, int press, unsigned long delay)'),
      XTestFakeKeyEvent: xtst.func('int XTestFakeKeyEvent(void *dpy, unsigned int keycode, int press, unsigned long delay)'),
    };
  }
  const api = x11Api;
  let dpy = api.XOpenDisplay(null);
  if (!dpy) throw new Error('Keine Verbindung zum X-Server (DISPLAY).');
  // X-Maustasten: 1 links, 2 Mitte, 3 rechts; 4/5 Rad hoch/runter, 6/7 links/rechts
  const X_BUTTON = [1, 2, 3];
  const click = (button) => {
    api.XTestFakeButtonEvent(dpy, button, 1, 0);
    api.XTestFakeButtonEvent(dpy, button, 0, 0);
  };
  return {
    kind: 'screen',
    // Der X-Server wiederholt gehaltene Tasten selbst
    repeatsKeys: false,
    move(p) {
      api.XTestFakeMotionEvent(dpy, -1, p.x, p.y, 0);
      api.XFlush(dpy);
    },
    button(p, b, down) {
      api.XTestFakeMotionEvent(dpy, -1, p.x, p.y, 0);
      api.XTestFakeButtonEvent(dpy, X_BUTTON[b], down ? 1 : 0, 0);
      api.XFlush(dpy);
    },
    wheel(dx, dy) {
      for (let i = 0; i < Math.abs(dy); i++) click(dy < 0 ? 4 : 5);
      for (let i = 0; i < Math.abs(dx); i++) click(dx < 0 ? 6 : 7);
      api.XFlush(dpy);
    },
    key(code, down) {
      const kc = EVDEV[normCode(code)];
      if (!kc) return;
      api.XTestFakeKeyEvent(dpy, kc + 8, down ? 1 : 0, 0);
      api.XFlush(dpy);
    },
    close() {
      if (dpy) api.XCloseDisplay(dpy);
      dpy = null;
    },
  };
}

/* ───────────────────────────── Linux: Wayland (Portal über D-Bus) ───────────────────────────── */

/** D-Bus-Typcodes */
const T = { ARRAY: 97, BOOLEAN: 98, DOUBLE: 100, DICT_ENTRY: 101, INT32: 105, OBJECT_PATH: 111, STRING: 115, UINT32: 117, VARIANT: 118, STRUCT: 114 };
const DBUS_MESSAGE_RETURN = 2;
const DBUS_MESSAGE_ERROR = 3;
const DBUS_MESSAGE_SIGNAL = 4;

let dbusApi = null;
function loadDbus() {
  if (dbusApi) return dbusApi;
  const k = koffi();
  let lib;
  try {
    lib = k.load('libdbus-1.so.3');
  } catch {
    throw new Error('Für die Fernsteuerung unter Wayland fehlt die Bibliothek libdbus-1.');
  }
  const f = (sig) => lib.func(sig);
  dbusApi = {
    busGet: f('void *dbus_bus_get_private(int type, void *error)'),
    uniqueName: f('const char *dbus_bus_get_unique_name(void *conn)'),
    addMatch: f('void dbus_bus_add_match(void *conn, const char *rule, void *error)'),
    setExitOnDisconnect: f('void dbus_connection_set_exit_on_disconnect(void *conn, uint32_t exit)'),
    close: f('void dbus_connection_close(void *conn)'),
    connUnref: f('void dbus_connection_unref(void *conn)'),
    newCall: f('void *dbus_message_new_method_call(const char *dest, const char *path, const char *iface, const char *method)'),
    setNoReply: f('void dbus_message_set_no_reply(void *msg, uint32_t noReply)'),
    send: f('uint32_t dbus_connection_send(void *conn, void *msg, _Out_ uint32_t *serial)'),
    flush: f('void dbus_connection_flush(void *conn)'),
    readWrite: f('uint32_t dbus_connection_read_write(void *conn, int timeout)'),
    pop: f('void *dbus_connection_pop_message(void *conn)'),
    unref: f('void dbus_message_unref(void *msg)'),
    type: f('int dbus_message_get_type(void *msg)'),
    path: f('const char *dbus_message_get_path(void *msg)'),
    iface: f('const char *dbus_message_get_interface(void *msg)'),
    member: f('const char *dbus_message_get_member(void *msg)'),
    errorName: f('const char *dbus_message_get_error_name(void *msg)'),
    replySerial: f('uint32_t dbus_message_get_reply_serial(void *msg)'),
    iterInitAppend: f('void dbus_message_iter_init_append(void *msg, void *iter)'),
    appendStr: f('uint32_t dbus_message_iter_append_basic(void *iter, int type, const char **value)'),
    appendU32: f('uint32_t dbus_message_iter_append_basic(void *iter, int type, const uint32_t *value)'),
    appendI32: f('uint32_t dbus_message_iter_append_basic(void *iter, int type, const int32_t *value)'),
    appendDouble: f('uint32_t dbus_message_iter_append_basic(void *iter, int type, const double *value)'),
    openContainer: f('uint32_t dbus_message_iter_open_container(void *iter, int type, const char *sig, void *sub)'),
    closeContainer: f('uint32_t dbus_message_iter_close_container(void *iter, void *sub)'),
    iterInit: f('uint32_t dbus_message_iter_init(void *msg, void *iter)'),
    argType: f('int dbus_message_iter_get_arg_type(void *iter)'),
    elementType: f('int dbus_message_iter_get_element_type(void *iter)'),
    recurse: f('void dbus_message_iter_recurse(void *iter, void *sub)'),
    next: f('uint32_t dbus_message_iter_next(void *iter)'),
    getBasic: f('void dbus_message_iter_get_basic(void *iter, void *value)'),
  };
  return dbusApi;
}

/**
 * Kleine D-Bus-Anbindung (Sitzungsbus, eigene Verbindung): Methoden aufrufen, auf Antworten bzw. Signale warten.
 * Eingehendes wird alle 20 ms abgeholt, solange jemand wartet bzw. die Sitzung läuft – ohne den Prozess zu blockieren.
 */
class DBus {
  constructor() {
    this.k = koffi();
    this.api = loadDbus();
    this.conn = this.api.busGet(0 /* DBUS_BUS_SESSION */, null);
    if (!this.conn) throw new Error('Keine Verbindung zum D-Bus der Sitzung.');
    // Sonst beendet libdbus den ganzen Prozess, wenn der Bus wegfällt
    this.api.setExitOnDisconnect(this.conn, 0);
    this.unique = this.api.uniqueName(this.conn) || '';
    /** Wartende Antworten je Seriennummer bzw. Signale je Objektpfad */
    this.replies = new Map();
    this.signals = new Map();
    this.timer = setInterval(() => this.pump(), 20);
  }

  /** Iterator-Speicher (DBusMessageIter ist auf 64-Bit 72 Byte groß) */
  iter() {
    return this.k.alloc('uint8_t', 128);
  }

  append(it, sig, value) {
    const a = this.api;
    switch (sig) {
      case 's':
        return a.appendStr(it, T.STRING, [String(value)]);
      case 'o':
        return a.appendStr(it, T.OBJECT_PATH, [String(value)]);
      case 'u':
        return a.appendU32(it, T.UINT32, [value >>> 0]);
      case 'i':
        return a.appendI32(it, T.INT32, [value | 0]);
      case 'b':
        return a.appendU32(it, T.BOOLEAN, [value ? 1 : 0]);
      case 'd':
        return a.appendDouble(it, T.DOUBLE, [Number(value)]);
      case 'a{sv}': {
        const arr = this.iter();
        try {
          a.openContainer(it, T.ARRAY, '{sv}', arr);
          for (const [key, [vsig, v]] of Object.entries(value ?? {})) {
            const entry = this.iter();
            const variant = this.iter();
            try {
              a.openContainer(arr, T.DICT_ENTRY, null, entry);
              a.appendStr(entry, T.STRING, [key]);
              a.openContainer(entry, T.VARIANT, vsig, variant);
              this.append(variant, vsig, v);
              a.closeContainer(entry, variant);
              a.closeContainer(arr, entry);
            } finally {
              this.k.free(entry);
              this.k.free(variant);
            }
          }
          return a.closeContainer(it, arr);
        } finally {
          this.k.free(arr);
        }
      }
      default:
        throw new Error(`D-Bus-Typ ${sig} wird nicht unterstützt`);
    }
  }

  /** Wert an der Position des Iterators als JS-Wert (Dictionaries als Objekt, Strukturen als Array) */
  decode(it) {
    const a = this.api;
    const k = this.k;
    const t = a.argType(it);
    const basic = (type) => {
      const buf = k.alloc('uint8_t', 8);
      try {
        a.getBasic(it, buf);
        return k.decode(buf, type);
      } finally {
        k.free(buf);
      }
    };
    switch (String.fromCharCode(t)) {
      case 's':
      case 'o':
      case 'g':
        return basic('const char *');
      case 'b':
        return basic('uint32_t') !== 0;
      case 'y':
        return basic('uint8_t');
      case 'n':
        return basic('int16_t');
      case 'q':
        return basic('uint16_t');
      case 'i':
        return basic('int32_t');
      case 'u':
      case 'h':
        return basic('uint32_t');
      case 'x':
        return Number(basic('int64_t'));
      case 't':
        return Number(basic('uint64_t'));
      case 'd':
        return basic('double');
      case 'v':
      case 'r':
      case 'a': {
        const sub = this.iter();
        try {
          const dict = t === T.ARRAY && a.elementType(it) === T.DICT_ENTRY;
          a.recurse(it, sub);
          if (t === T.VARIANT) return this.decode(sub);
          const out = dict ? {} : [];
          while (a.argType(sub) !== 0) {
            if (dict) {
              const entry = this.iter();
              try {
                a.recurse(sub, entry);
                const key = this.decode(entry);
                a.next(entry);
                out[key] = this.decode(entry);
              } finally {
                k.free(entry);
              }
            } else out.push(this.decode(sub));
            a.next(sub);
          }
          return out;
        } finally {
          k.free(sub);
        }
      }
      default:
        return undefined;
    }
  }

  /** Alle Argumente einer Nachricht */
  args(msg) {
    const it = this.iter();
    try {
      const out = [];
      if (!this.api.iterInit(msg, it)) return out;
      do out.push(this.decode(it));
      while (this.api.next(it));
      return out;
    } finally {
      this.k.free(it);
    }
  }

  /** Methode aufrufen; ohne Antwort (noReply) für die schnellen Eingabe-Aufrufe */
  send(dest, path, iface, method, args, noReply) {
    const a = this.api;
    const msg = a.newCall(dest, path, iface, method);
    if (!msg) throw new Error('D-Bus-Nachricht ließ sich nicht anlegen');
    try {
      const it = this.iter();
      try {
        a.iterInitAppend(msg, it);
        for (const [sig, v] of args) if (!this.append(it, sig, v)) throw new Error(`D-Bus: Argument ${sig} für ${method}`);
      } finally {
        this.k.free(it);
      }
      if (noReply) a.setNoReply(msg, 1);
      const serial = [0];
      if (!a.send(this.conn, msg, serial)) throw new Error('D-Bus: Senden fehlgeschlagen');
      a.flush(this.conn);
      return serial[0];
    } finally {
      a.unref(msg);
    }
  }

  /** Methode aufrufen und auf die Antwort warten (Argumente der Antwort; Fehler als Exception) */
  call(dest, path, iface, method, args, timeoutMs = 10_000) {
    return new Promise((resolve, reject) => {
      let serial;
      try {
        serial = this.send(dest, path, iface, method, args, false);
      } catch (err) {
        return reject(err);
      }
      const timer = setTimeout(() => {
        this.replies.delete(serial);
        reject(new Error(`D-Bus: keine Antwort auf ${method}`));
      }, timeoutMs);
      this.replies.set(serial, { resolve, reject, timer, method });
    });
  }

  /** Auf ein Signal an einem Objektpfad warten (z. B. Response eines Portal-Requests) */
  waitSignal(path, member, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.signals.delete(path);
        reject(new Error('Keine Antwort des Systems (Zeit abgelaufen)'));
      }, timeoutMs);
      this.signals.set(path, { member, resolve, reject, timer });
    });
  }

  /** Signal-Empfänger dauerhaft (z. B. Session.Closed) */
  onSignal(path, member, fn) {
    this.signals.set(path, { member, persistent: true, fn });
  }

  addMatch(rule) {
    this.api.addMatch(this.conn, rule, null);
    this.api.flush(this.conn);
  }

  pump() {
    const a = this.api;
    if (!this.conn) return;
    if (!a.readWrite(this.conn, 0)) {
      this.fail(new Error('Verbindung zum D-Bus getrennt'));
      return;
    }
    for (let msg = a.pop(this.conn); msg; msg = a.pop(this.conn)) {
      try {
        const type = a.type(msg);
        if (type === DBUS_MESSAGE_RETURN || type === DBUS_MESSAGE_ERROR) {
          const w = this.replies.get(a.replySerial(msg));
          if (!w) continue;
          this.replies.delete(a.replySerial(msg));
          clearTimeout(w.timer);
          if (type === DBUS_MESSAGE_ERROR) {
            const detail = this.args(msg)[0];
            w.reject(new Error(`${a.errorName(msg) || 'D-Bus-Fehler'}${typeof detail === 'string' ? `: ${detail}` : ''}`));
          } else w.resolve(this.args(msg));
        } else if (type === DBUS_MESSAGE_SIGNAL) {
          const path = a.path(msg);
          const w = path ? this.signals.get(path) : undefined;
          if (!w || a.member(msg) !== w.member) continue;
          if (w.persistent) w.fn(this.args(msg));
          else {
            this.signals.delete(path);
            clearTimeout(w.timer);
            w.resolve(this.args(msg));
          }
        }
      } catch (err) {
        console.error('D-Bus:', err);
      } finally {
        a.unref(msg);
      }
    }
  }

  fail(err) {
    for (const w of this.replies.values()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.replies.clear();
    for (const [path, w] of this.signals) {
      if (w.persistent) w.fn(null);
      else {
        clearTimeout(w.timer);
        w.reject(err);
      }
      this.signals.delete(path);
    }
    this.close();
  }

  close() {
    clearInterval(this.timer);
    if (!this.conn) return;
    const conn = this.conn;
    this.conn = null;
    try {
      this.api.close(conn);
      this.api.connUnref(conn);
    } catch {
      /* egal */
    }
  }
}

const PORTAL = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const RD = 'org.freedesktop.portal.RemoteDesktop';
const SC = 'org.freedesktop.portal.ScreenCast';

/**
 * Wayland: Sitzung beim Portal anlegen (Tastatur + Zeiger, ein Bildschirm als Stream für absolute Positionen).
 * Bei „Start“ fragt das System, welcher Bildschirm gesteuert werden darf – das kann dauern.
 * onClosed: das System hat die Sitzung beendet (z. B. über seine eigene Anzeige).
 */
async function portalBackend({ onClosed }) {
  const bus = new DBus();
  let session = null;
  const shutdown = () => {
    if (session) {
      try {
        bus.send(PORTAL, session, 'org.freedesktop.portal.Session', 'Close', [], true);
      } catch {
        /* egal */
      }
    }
    session = null;
    bus.close();
  };
  try {
    const sender = bus.unique.replace(/^:/, '').replace(/\./g, '_');
    const token = () => `tellr${Math.random().toString(36).slice(2, 12)}`;
    bus.addMatch("type='signal',interface='org.freedesktop.portal.Request',member='Response'");
    bus.addMatch("type='signal',interface='org.freedesktop.portal.Session',member='Closed'");

    // Portal-Anfrage: Methode aufrufen, dann auf Response(u code, a{sv} results) am Request-Objekt warten
    const request = async (iface, method, args, options, timeoutMs = 30_000) => {
      const handle = token();
      const expected = `/org/freedesktop/portal/desktop/request/${sender}/${handle}`;
      const response = bus.waitSignal(expected, 'Response', timeoutMs);
      response.catch(() => undefined);
      let reply;
      try {
        reply = await bus.call(PORTAL, PORTAL_PATH, iface, method, [...args, ['a{sv}', { handle_token: ['s', handle], ...options }]]);
      } catch (err) {
        bus.signals.delete(expected);
        throw err;
      }
      // Sehr alte Portale vergeben den Pfad selbst
      const actual = reply[0];
      if (typeof actual === 'string' && actual !== expected) {
        const w = bus.signals.get(expected);
        bus.signals.delete(expected);
        if (w) bus.signals.set(actual, w);
      }
      const [code, results] = await response;
      if (code === 1) throw Object.assign(new Error('Im Systemdialog abgebrochen.'), { code: 'cancelled' });
      if (code !== 0) throw new Error('Das System hat die Fernsteuerung abgelehnt.');
      return results ?? {};
    };

    const sessionToken = token();
    const created = await request(RD, 'CreateSession', [], { session_handle_token: ['s', sessionToken] });
    session = typeof created.session_handle === 'string' ? created.session_handle : `/org/freedesktop/portal/desktop/session/${sender}/${sessionToken}`;
    bus.onSignal(session, 'Closed', () => {
      session = null;
      bus.close();
      onClosed?.();
    });
    await request(RD, 'SelectDevices', [['o', session]], { types: ['u', 3 /* Tastatur + Zeiger */] });
    // Ein Bildschirm als Stream – nur damit gibt es absolute Mauspositionen
    await request(SC, 'SelectSources', [['o', session]], { types: ['u', 1 /* MONITOR */], multiple: ['b', false] });
    const started = await request(RD, 'Start', [['o', session], ['s', '']], {}, 5 * 60_000);
    const stream = Array.isArray(started.streams) ? started.streams[0] : null;
    const node = Array.isArray(stream) ? stream[0] : null;
    const size = Array.isArray(stream) && stream[1] && Array.isArray(stream[1].size) ? stream[1].size : null;
    if (typeof node !== 'number' || !size || !(size[0] > 0) || !(size[1] > 0)) throw new Error('Das System hat keinen Bildschirm für die Steuerung freigegeben.');
    if (!((started.devices ?? 3) & 2)) throw new Error('Das System hat die Maus nicht freigegeben.');
    const [w, h] = size;
    const notify = (method, args) => {
      if (!session) return;
      bus.send(PORTAL, PORTAL_PATH, RD, method, [['o', session], ['a{sv}', {}], ...args], true);
    };
    // BTN_LEFT, BTN_MIDDLE, BTN_RIGHT – Index wie MouseEvent.button
    const BTN = [0x110, 0x112, 0x111];
    return {
      kind: 'stream',
      // Unter Wayland wiederholt das Programm mit dem Fokus gehaltene Tasten selbst
      repeatsKeys: false,
      move(p) {
        notify('NotifyPointerMotionAbsolute', [
          ['u', node],
          ['d', p.x * w],
          ['d', p.y * h],
        ]);
      },
      button(p, b, down) {
        this.move(p);
        notify('NotifyPointerButton', [
          ['i', BTN[b]],
          ['u', down ? 1 : 0],
        ]);
      },
      wheel(dx, dy) {
        if (dy) notify('NotifyPointerAxisDiscrete', [['u', 0], ['i', dy]]);
        if (dx) notify('NotifyPointerAxisDiscrete', [['u', 1], ['i', dx]]);
      },
      key(code, down) {
        const kc = EVDEV[normCode(code)];
        if (kc) notify('NotifyKeyboardKeycode', [['i', kc], ['u', down ? 1 : 0]]);
      },
      close: shutdown,
    };
  } catch (err) {
    shutdown();
    throw err;
  }
}

/* ───────────────────────────── Auswahl ───────────────────────────── */

const isWayland = () => process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);

/** Passende Eingabe für dieses System anlegen (wirft mit verständlicher Meldung) */
async function createBackend(opts = {}) {
  switch (process.platform) {
    case 'win32':
      return windowsBackend();
    case 'darwin':
      return macBackend();
    case 'linux':
      return isWayland() ? portalBackend(opts) : x11Backend();
    default:
      throw new Error('Fernsteuerung wird auf diesem System nicht unterstützt.');
  }
}

module.exports = { createBackend, knownKey, isWayland, DBus };
