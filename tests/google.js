// In-memory stand-ins for the Google services that Code.gs uses, so the server runs in Node without an account.
// Node only, no packages. They cover what this project calls, not the whole of Apps Script.
'use strict';
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), path = require('path');

const signed = (b) => (b > 127 ? b - 256 : b);
const buf = (bytes) => Buffer.from(Array.from(bytes, (b) => b & 255));
const arr = (b) => Array.from(b, signed);
const uid = (p) => p + crypto.randomBytes(12).toString('hex');

function sheet(name) {
  const s = {
    name, rows: [], cols: 26,
    getName: () => name,
    getLastRow() { let n = s.rows.length; while (n && s.rows[n - 1].every((c) => c === '')) n--; return n; },
    getMaxColumns: () => s.cols,
    insertColumnsAfter(_, n) { s.cols += n; },
    setFrozenRows() {},
    put(r, c, v) {
      while (s.rows.length < r) s.rows.push([]);
      const row = s.rows[r - 1]; while (row.length < c) row.push('');
      v = v === null || v === undefined ? '' : v;
      row[c - 1] = typeof v === 'string' && v[0] === "'" ? v.slice(1) : v; // the quote prefix of Sheets
    },
    at: (r, c) => { const row = s.rows[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; },
    getRange(r, c, nr = 1, nc = 1) {
      if (c + nc - 1 > s.cols || r < 1 || nr < 1) throw new Error('range out of the sheet');
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => s.at(r + i, c + j))),
        getValue: () => s.at(r, c),
        setValue(v) { s.put(r, c, v); return this; },
        setValues(v) { if (v.length !== nr || v.some((x) => x.length !== nc)) throw new Error('wrong size'); v.forEach((row, i) => row.forEach((x, j) => s.put(r + i, c + j, x))); return this; }
      };
    },
    getDataRange: () => s.getRange(1, 1, Math.max(s.getLastRow(), 1), s.cols),
    appendRow(row) { if (row.length > s.cols) s.cols = row.length; const r = s.getLastRow() + 1; row.forEach((v, j) => s.put(r, j + 1, v)); return s; },
    deleteRow(r) { s.rows.splice(r - 1, 1); }
  };
  return s;
}

function book() {
  const id = uid('book'), tabs = {};
  return { getId: () => id, getSheetByName: (n) => tabs[n] || null, insertSheet: (n) => (tabs[n] = sheet(n)), getSheets: () => Object.values(tabs), deleteSheet(s) { delete tabs[s.name]; }, getEditors: () => [], getViewers: () => [] };
}

function blob(bytes, mime, name) {
  let data = bytes ? Array.from(bytes) : [];
  const b = { getBytes: () => data.slice(), getContentType: () => mime || null, getName: () => name || null, getDataAsString: () => buf(data).toString('utf8'), setDataFromString(s) { data = arr(Buffer.from(s, 'utf8')); return b; } };
  return b;
}

function drive() {
  const items = {};
  const iter = (l) => { let i = 0; return { hasNext: () => i < l.length, next: () => l[i++] }; };
  function item(kind, name, parent) {
    const o = { kind, id: uid('drive'), trashed: false, getId: () => o.id, getName: () => name, isTrashed: () => o.trashed, setTrashed(t) { o.trashed = !!t; return o; },
      getParents: () => iter(parent ? [items[parent]] : []), getSharingAccess: () => 'PRIVATE', getEditors: () => [], getViewers: () => [] };
    return (items[o.id] = o);
  }
  function folder(name, parent) {
    const f = item('folder', name, parent);
    f.createFolder = (n) => folder(n, f.id);
    f.createFile = (b) => { const x = item('file', b.getName(), f.id), data = b.getBytes(); x.getSize = () => data.length; x.getBlob = () => blob(data, b.getContentType(), b.getName()); x.getThumbnail = () => null; return x; };
    return f;
  }
  const get = (kind) => (id) => { const o = items[id]; if (!o || o.kind !== kind) throw new Error('not found'); return o; };
  return { items, createFolder: (n) => folder(n, null), getFolderById: get('folder'), getFileById: get('file'), Access: { PRIVATE: 'PRIVATE' } };
}

/** A fresh Google account with the project in it. opts.edit(code) may change the source, for example the names. */
function account(opts = {}) {
  const props = {}, cache = {}, triggers = [], books = {}, team = book();
  books[team.getId()] = team;
  const env = { props, team, books, drive: drive(), log: [], fetched: [], dialogs: [], answers: [], user: 'owner@example.test', triggers };
  const service = {
    getProperty: (k) => (k in props ? props[k] : null), getProperties: () => Object.assign({}, props),
    setProperty(k, v) { props[k] = String(v); return service; }, deleteProperty(k) { delete props[k]; return service; }
  };
  const sha = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? Buffer.from(v, 'utf8') : buf(v)).digest();
  const dt = (date, tz, pattern) => {
    const p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).forEach((x) => { p[x.type] = x.value; });
    return pattern.replace(/yyyy/g, p.year).replace(/MM/g, p.month).replace(/dd/g, p.day).replace(/HH/g, p.hour).replace(/mm/g, p.minute).replace(/ss/g, p.second);
  };
  const ui = {
    Button: { OK: 'OK', CANCEL: 'CANCEL' }, ButtonSet: { OK_CANCEL: 1 },
    prompt() { const a = env.answers.shift(); return { getSelectedButton: () => (a === undefined ? 'CANCEL' : 'OK'), getResponseText: () => a || '' }; },
    showModalDialog(o, title) { env.dialogs.push({ title, html: o.html }); },
    createMenu() { const m = { addItem: (_, f) => { env.menu.push(f); return m; }, addSeparator: () => m, addToUi() {} }; env.menu = []; return m; }
  };
  const g = {
    console: { log: (...a) => env.log.push(a.join(' ')), warn: (...a) => env.log.push(a.join(' ')), error: (...a) => env.log.push(a.join(' ')) },
    PropertiesService: { getScriptProperties: () => service },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => (cache[k] && cache[k].t > Date.now() ? cache[k].v : null), put(k, v, sec) { cache[k] = { v: String(v), t: Date.now() + (sec || 600) * 1000 }; }, remove(k) { delete cache[k]; },
      getAll(keys) { const o = {}; keys.forEach((k) => { if (cache[k] && cache[k].t > Date.now()) o[k] = cache[k].v; }); return o; } }) },
    Session: { getActiveUser: () => ({ getEmail: () => env.user }), getEffectiveUser: () => ({ getEmail: () => 'owner@example.test' }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => team, openById(id) { if (!books[id]) throw new Error('not found'); return books[id]; }, create() { const b = book(); books[b.getId()] = b; return b; }, flush() {}, getUi: () => { if (env.noUi) throw new Error('Cannot call SpreadsheetApp.getUi() from this context.'); return ui; } },
    DriveApp: env.drive,
    HtmlService: {
      createHtmlOutput: (html) => { const o = { html, setWidth: () => o, setHeight: () => o }; return o; },
      createTemplateFromFile: () => { const t = { evaluate: () => { env.page = { mode: t.mode, config: t.config }; const o = { setTitle: () => o, addMetaTag: () => o }; return o; } }; return t; }
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    ScriptApp: { AuthMode: { FULL: 'FULL' }, requireAllScopes() { env.asked = (env.asked || 0) + 1; if (env.notGranted) throw new Error('permission'); }, getProjectTriggers: () => triggers, newTrigger: (f) => { const b = { timeBased: () => b, onMonthDay: () => b, atHour: () => b, create() { { const u = uid('trigger'); triggers.push({ getHandlerFunction: () => f, getUniqueId: () => u }); } } }; return b; } },
    UrlFetchApp: { fetch(url, o) { env.fetched.push({ url, o }); if (env.fetchFails) throw new Error('down'); return { getResponseCode: () => 200 }; } },
    Utilities: {
      Charset: { UTF_8: 'UTF_8' }, DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeHmacSha256Signature: (v, k) => arr(crypto.createHmac('sha256', typeof k === 'string' ? Buffer.from(k, 'utf8') : buf(k)).update(typeof v === 'string' ? Buffer.from(v, 'utf8') : buf(v)).digest()),
      computeDigest: (_, v) => arr(sha(v)),
      base64Encode: (b) => (typeof b === 'string' ? Buffer.from(b, 'utf8') : buf(b)).toString('base64'),
      base64EncodeWebSafe: (b) => (typeof b === 'string' ? Buffer.from(b, 'utf8') : buf(b)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64Decode(s) { if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 === 1) throw new Error('Could not decode string.'); return arr(Buffer.from(s, 'base64')); },
      base64DecodeWebSafe(s) { if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error('Could not decode string.'); return arr(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')); },
      newBlob: (d, mime, name) => blob(typeof d === 'string' ? arr(Buffer.from(d, 'utf8')) : d, mime, name),
      getUuid: () => crypto.randomUUID(), formatDate: dt
    }
  };
  vm.createContext(g);
  g.clock = () => Date.now() + (env.shift || 0); // env.shift: milliseconds, to write messages "yesterday" in the demo
  vm.runInContext('{ const D = Date, now = clock; Date = class extends D { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } }; } delete globalThis.clock;', g);
  const dir = path.join(__dirname, '..', 'apps-script');
  ['Code.gs', 'SelfTest.gs'].forEach((f) => { let code = fs.readFileSync(path.join(dir, f), 'utf8'); if (opts.edit) code = opts.edit(code); vm.runInContext(code, g, { filename: f }); });
  env.g = g;
  env.post = (body) => JSON.parse(g.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).getContent());
  /** Runs setup() like the menu does. -> {name: key}, read from the dialog. */
  env.setup = () => {
    g.setup(); const keys = {}, html = env.dialogs[env.dialogs.length - 1].html;
    html.replace(/<label>([^<]+)<input readonly[^>]* value="([^"]+)"/g, (_, n, k) => { keys[n] = k; });
    return keys;
  };
  /** Connects a phone like the menu and the page do. -> the phone key. */
  env.pair = (url = 'https://example.test/room/') => {
    env.answers.push(url); g.newPhoneLink();
    const code = /#p=([0-9a-f]+)/.exec(env.dialogs[env.dialogs.length - 1].html)[1];
    env.code = code;
    return env.post({ fn: 'kPair', args: [code] }).result.key;
  };
  return env;
}

module.exports = { account };
