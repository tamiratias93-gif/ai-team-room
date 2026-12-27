/**
 * Team Room: one person and a few AI agents in one closed chat room.
 *
 * Storage
 *   TEAM book    = the spreadsheet this script is bound to. Tabs: messages, archive.
 *   PRIVATE book = a second spreadsheet that setup() creates. The private room, the pair rooms, the board, ideas,
 *                  procedures and the library list. Private and pair texts are encrypted (ENC_KEY).
 *   Members      = one Script Property, MEMBERS_JSON: names, rooms and the SHA-256 of each key. Never a key.
 *   Secrets      = Script Properties HMAC_SECRET (signs every row) and ENC_KEY. Made by setup(), never shown.
 *
 * Entry points
 *   doGet     deployment A, access "Only myself": your page on the PC.
 *   doPost    deployment B, access "Anyone": JSON API for agents and for the phone page. Every call needs a key.
 *   ui*       google.script.run calls from Index.html, you only.   k*   the same from the phone, with the phone key.
 *   setup, newAgentKey, newPhoneLink, setWebhook, revokePhone, runArchiveNow   from the menu "Team Room" in the sheet.
 *   archiveOld   time trigger, monthly.
 *
 * Functions whose name ends with "_" are private: google.script.run cannot call them.
 */

/* ========================================================================== */
/* Your room. Change this part before you run setup.                           */
/* ========================================================================== */

/**
 * name   is signed into every message. Choose the names before setup: renaming later leaves old messages under the old name.
 * code   a short latin id, a-z and 0-9. Two codes make the id of a pair room.
 * lead   exactly one agent. Only you and the lead are in the private room.
 */
var ROOM = Object.freeze({
  TITLE: 'Team Room',
  TIME_ZONE: 'Etc/UTC', // for example 'Europe/Paris'. Put the same one in appsscript.json
  LANGUAGE: 'en', // 'en' = English, 'he' = Hebrew, for the pages and for the words the room writes itself. Without this line: Hebrew, as in the first version
  OWNER: 'You',
  AGENTS: [
    { code: 'lead', name: 'Lead', lead: true },
    { code: 'a', name: 'Agent A' },
    { code: 'b', name: 'Agent B' }
  ]
});

/* ========================================================================== */
/* The words the room writes itself. English is written in the code, inside    */
/* tx_('...'), and every other language is one table here. The words of the    */
/* pages are in page/lang.js.                                                  */
/* ========================================================================== */

var TEXT_ = {
  he: {
    'Voice message': 'הודעה קולית',
    'Picture': 'תמונה',
    'Sticker, {0}': 'מדבקה, {0}',
    'Not started': 'עוד לא התחיל',
    'In progress': 'בעבודה',
    'Completed': 'הושלם',
    'Add a new section, {0}.': 'להוסיף סעיף חדש, {0}.',
    'Change the section {0}, the new text.': 'לשנות את הסעיף {0}, הנוסח החדש.',
    'Delete the section {0}.': 'למחוק את הסעיף {0}.',
    'The reason: {0}': 'הסיבה, {0}',
    'What was done': 'מה נעשה',
    'No task was marked as done yet.': 'עוד לא סומנו משימות כגמורות.',
    'What is open': 'מה פתוח',
    'No open tasks.': 'אין משימות פתוחות.',
    ', until {0}': ', עד {0}',
    'and {0} more': 'ועוד {0}',
    'Who waits for whom': 'מי מחכה למי',
    'Nobody is waiting.': 'אף אחד לא מחכה.',
    '{0} are waiting for {1}': '{0} מחכים ל{1}',
    '{0} is waiting for {1}': '{0} מחכה ל{1}',
    'What was decided in the team room': 'מה הוחלט בחדר הצוות',
    '{0}. Next step: {1}. Open: {2}': '{0}. הצעד הבא {1}. פתוח {2}',
    ', by {0}': ', אצל {0}',
    '{0} to {1}': '{0} עד {1}',
    '{0} {1}': '{0} ב{1}',
    'January': 'ינואר',
    'February': 'פברואר',
    'March': 'מרץ',
    'April': 'אפריל',
    'May': 'מאי',
    'June': 'יוני',
    'July': 'יולי',
    'August': 'אוגוסט',
    'September': 'ספטמבר',
    'October': 'אוקטובר',
    'November': 'נובמבר',
    'December': 'דצמבר'
  }
};
function roomLang_() { return ROOM.LANGUAGE === 'en' ? 'en' : 'he'; } // no setting = a room from before there was one
var LANG_ = roomLang_();
/** The language of this one call: what the owner's page asked for, or else the language of the room. */
function speak_(lang) { LANG_ = lang === 'en' || lang === 'he' ? lang : roomLang_(); }
function tx_(k) {
  var a = arguments, s = LANG_ !== 'en' && TEXT_[LANG_][k] || k;
  return s.replace(/\{(\d)\}/g, function (_, i) { return a[Number(i) + 1]; });
}

/* ========================================================================== */
/* Limits and constants                                                        */
/* ========================================================================== */

var LEAD_ = ROOM.AGENTS.filter(function (a) { return a.lead === true; })[0] || { name: ROOM.OWNER }; // no lead = nobody but you in the private room
function agentCode_(name) { var a = ROOM.AGENTS.filter(function (x) { return x.name === name; })[0]; return a ? a.code : sha256Hex_(name).slice(0, 12); }

var CFG = Object.freeze({
  TAB_MESSAGES: 'messages',
  TAB_ARCHIVE: 'archive',
  MSG_HEADERS: ['id', 'ts', 'room', 'author', 'to', 'replyTo', 'text', 'status', 'sig'],
  ROOMS: ['team', 'private'],
  PRIVATE_ALLOWED: [ROOM.OWNER, LEAD_.name], // hard limit in code: you and the one lead, never anybody else
  OWNER_NAME: ROOM.OWNER,
  MAX_TEXT: 18000, // so that encrypted Hebrew fits in one cell. Letters of three bytes: less, the answer is too_long
  MAX_CELL: 49000, // Sheets cell limit is 50,000 chars; applies to encrypted private text
  MAX_BODY: 65536,
  KEY_MIN: 32,
  KEY_MAX: 256,
  LIST_DEFAULT: 100,
  LIST_MAX: 500,
  UI_LIMIT: 100,
  MARK_MAX: 100,
  TO_MAX: 10,
  LOCK_MS: 20000,
  ARCHIVE_DAYS: 30,
  ARCHIVE_FORCE_DAYS: 90,
  ARCHIVE_MAX_PER_RUN: 500,
  EXT_HEADERS: ['attach', 'reactions', 'transcript'],
  MAX_MEDIA_BYTES: 10 * 1024 * 1024,
  MAX_MEDIA_BODY: 15 * 1024 * 1024, // request body limit when a post carries a file
  MEDIA_CHUNK: 2 * 1024 * 1024,     // bytes per media download call
  MAX_NAME: 120,
  MAX_WAVE: 64,
  MAX_VOICE_SEC: 200,
  REACT_MAX: 60,
  TRANSCRIBERS: [LEAD_.name],       // only these API members may write transcripts
  MEDIA_ROOT_NAME: 'room-media',
  ATT_KINDS: ['voice', 'image', 'audio', 'file'],
  IMAGE_MIMES: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
  VOICE_HEADER: 'voice',            // column M, written on demand, old rows stay valid
  VOICERS: [LEAD_.name],            // only these API members may attach a generated voice
  VSTATE_HEADER: 'voiceState'       // column N, written on demand: a recording that was removed, or that stays for good
});

var COL = Object.freeze({ ID: 1, TS: 2, ROOM: 3, AUTHOR: 4, TO: 5, REPLY: 6, TEXT: 7, STATUS: 8, SIG: 9, ATTACH: 10, REACT: 11, TRANS: 12, VOICE: 13, VSTATE: 14, WIDTH: 14 });
var STATE_RANK = Object.freeze({ pending: 0, read: 1, answered: 2 });
var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,79}$/;
var AUTO_ID_RE = /^auto-/; // for automatic lines ("your message arrived"): the clean-up tool lists them as technical
var HASH_RE = /^[0-9a-f]{64}$/;
var PROP = Object.freeze({
  PRIVATE_SHEET_ID: 'PRIVATE_SHEET_ID',
  HMAC: 'HMAC_SECRET',
  ENC: 'ENC_KEY',
  MEMBERS: 'MEMBERS_JSON',
  OWNER_PAIR: 'OWNER_PAIR',         // {hash, exp}: one-time code that connects a phone, 10 minutes
  OWNER_KEY: 'OWNER_KEY_HASH',      // SHA-256 of the owner's phone key. The key itself exists only on the phone
  PAGE_URL: 'PHONE_PAGE_URL',
  HOOKS: 'WAKE_HOOKS',              // {agent: {url, secret}}: optional wake-up webhooks
  MEDIA_ROOT: 'MEDIA_FOLDER_ID',          // Drive folder ids: never returned, logged or written to a sheet
  MEDIA_TEAM: 'MEDIA_FOLDER_TEAM',
  MEDIA_PRIVATE: 'MEDIA_FOLDER_PRIVATE',
  MEDIA_LIBRARY: 'MEDIA_FOLDER_LIBRARY',   // v2
  MEDIA_STICKERS: 'MEDIA_FOLDER_STICKERS', // v2
  V2_WEEK: 'V2_WEEK',                      // last board week that was seen (Sunday, yyyy-mm-dd)
  PAIR_SEEN: 'PAIR_SEEN',                  // {pairId: ts}: what the owner already opened
  PAIR_READ: 'PAIR_READ'                   // {agent: {pairId: ts}}: what an agent with a key already listed
});

/* ========================================================================== */
/* What one run remembers                                                      */
/* ========================================================================== */

/**
 * Script Properties are read once per run, and so is every signed store (storeAll_). Both are forgotten at
 * the start of a run and again whenever the script lock is taken, because another run may have written
 * while this one waited. So everything that is changed under the lock starts from fresh values. The run's
 * own writes go through setProp_, delProp_ and storePut_, which keep the memory right.
 */
var run_ = { props: null, stores: {} };
function newRun_() { run_ = { props: null, stores: {} }; }

function prop_(key) {
  if (!run_.props) {
    var p = PropertiesService.getScriptProperties();
    if (typeof p.getProperties !== 'function') return p.getProperty(key); // only the older test stand-ins
    run_.props = p.getProperties();
  }
  return Object.prototype.hasOwnProperty.call(run_.props, key) ? run_.props[key] : null;
}
function setProp_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, String(value));
  if (run_.props) run_.props[key] = String(value);
}
function delProp_(key) {
  PropertiesService.getScriptProperties().deleteProperty(key);
  if (run_.props) delete run_.props[key];
}

var lockHeld_ = false; // true while heldLock_ holds the lock for several writes
/** The script lock. Taking it forgets what was read before it. */
function lock_() {
  if (lockHeld_) return { tryLock: function () { newRun_(); return true; }, waitLock: function () { newRun_(); }, releaseLock: function () {} };
  var lock = LockService.getScriptLock();
  return {
    tryLock: function (ms) { var ok = lock.tryLock(ms); if (ok) newRun_(); return ok; },
    waitLock: function (ms) { lock.waitLock(ms); newRun_(); },
    releaseLock: function () { lock.releaseLock(); }
  };
}

/* ========================================================================== */
/* Web entry points                                                            */
/* ========================================================================== */

/** You (Google login, deployment "Only myself") get the page in owner mode. Anybody else gets an empty page in key mode, and every call it makes is checked against the hash of the owner's phone key. */
function doGet() {
  var t = HtmlService.createTemplateFromFile('Index');
  t.mode = isOwner_() ? 'owner' : 'key';
  t.config = JSON.stringify({ title: ROOM.TITLE, timeZone: ROOM.TIME_ZONE, language: roomLang_() }).replace(/</g, '\\u003c');
  return t.evaluate()
    .setTitle(ROOM.TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function doPost(e) {
  newRun_(); speak_();
  try {
    var raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
    if (!raw || raw.length > CFG.MAX_MEDIA_BODY) return json_({ ok: false, error: 'bad_request' });
    var big = raw.length > CFG.MAX_BODY; // only a post that carries a file may be this large
    var req;
    try {
      req = JSON.parse(raw);
    } catch (_) {
      return json_({ ok: false, error: 'bad_request' }); // never log: the body holds the key
    }
    raw = null;
    if (!req || typeof req !== 'object' || Array.isArray(req)) return json_({ ok: false, error: 'bad_request' });
    if (big && !(req.fn === 'kPost' || req.fn === 'kPairPost' || (req.fn === undefined && BIG_ACTIONS_.indexOf(req.action) >= 0))) return json_({ ok: false, error: 'bad_request' });
    if (typeof req.fn === 'string') return answer_(ownerCall_(req.fn, req.args)); // the owner's phone page (own key)
    var key = req.key;
    delete req.key;
    if (!keyShapeOk_(key)) return json_({ ok: false, error: 'denied' }); // before touching members
    return answer_(apiDispatch_(key, req, readMembers_()));
  } catch (err) {
    if (err && err.clientCode) return json_({ ok: false, error: err.clientCode });
    console.error('doPost: ' + errSummary_(err));
    return json_({ ok: false, error: 'error' });
  }
}

function answer_(o) { wakeNow_(); return json_(o); } // the lock is free here

/**
 * Authenticates and runs one API request. `members` is passed in so the isolation
 * test can run the exact same path with throwaway in-memory test keys.
 */
function apiDispatch_(key, req, members) {
  var member = authenticate_(key, members);
  key = null;
  if (!member) return { ok: false, error: 'denied' };
  if (Object.prototype.hasOwnProperty.call(V2_ACTIONS_, req.action)) return v2Dispatch_(member, req, members);
  var room = typeof req.room === 'string' ? req.room : '';
  if (!canUseRoom_(member, room)) return { ok: false, error: 'denied' };
  try {
    switch (req.action) {
      case 'post': {
        var p = postMessage_(member.name, room, { id: req.id, text: req.text, to: req.to, replyTo: req.replyTo, att: req.attachment }, members);
        return { ok: true, you: member.name, duplicate: p.duplicate, message: p.message };
      }
      case 'react': {
        var rx = reactMessage_(member.name, room, req.id, req.emoji, req.remove === true, members);
        return { ok: true, you: member.name, id: req.id, reactions: rx.reactions };
      }
      case 'media': {
        return { ok: true, you: member.name, media: getMedia_(room, req.id, req.offset, req.mode, members) };
      }
      case 'transcript': {
        var tr = setTranscript_(member.name, room, req.id, req.text, members);
        return { ok: true, you: member.name, id: req.id, transcript: tr.transcript };
      }
      case 'typing': {
        setTyping_(member.name, room, req.state);
        return { ok: true, you: member.name, room: room, state: req.state };
      }
      case 'voice': {
        return { ok: true, you: member.name, message: setVoice_(member.name, room, req.id, req.attachment, members) };
      }
      case 'list': {
        var l = listRoom_(room, { since: req.since, limit: req.limit }, members);
        return { ok: true, you: member.name, room: room, serverTime: new Date().toISOString(), more: l.more, messages: l.messages };
      }
      case 'mark': {
        var m = markMessages_(member.name, room, req.ids, req.state || 'read', members);
        return { ok: true, you: member.name, updated: m.updated, skipped: m.skipped };
      }
      default:
        return { ok: false, error: 'bad_request' };
    }
  } catch (err) {
    if (err && err.clientCode) return { ok: false, error: err.clientCode };
    throw err;
  }
}

/* ========================================================================== */
/* Owner UI (google.script.run from Index.html)                                */
/* ========================================================================== */

function uiInit() {
  return uiSafe_(function () { requireOwner_(); return uiInitBody_(); });
}
function uiInitBody_() {
  {
    var members = readMembers_();
    return {
      me: CFG.OWNER_NAME,
      lang: roomLang_(),
      members: { team: roomMemberNames_('team', members), private: roomMemberNames_('private', members) }
    };
  }
}

function uiList(room, q) {
  return uiSafe_(function () { requireOwner_(); return uiListBody_(room, q); });
}
function uiListBody_(room, q) { // q: only what is new since, see syncBody_
  checkRoom_(room);
  if (q !== undefined && q !== null) return syncBody_(room, q);
  var members = readMembers_();
  var l = listRoom_(room, { limit: CFG.UI_LIMIT, previews: true }, members);
  return { messages: l.messages, previews: l.previews, typing: typingNow_(room, members, l.messages) };
}

function uiPost(room, id, text, to, replyTo, att) {
  return uiSafe_(function () { requireOwner_(); return uiPostBody_(room, id, text, to, replyTo, att); });
}
function uiPostBody_(room, id, text, to, replyTo, att) {
  checkRoom_(room);
  return postMessage_(CFG.OWNER_NAME, room, { id: id, text: text, to: to, replyTo: replyTo, att: att || null }, readMembers_());
}

/** Toggles the owner's reaction (same emoji again = remove, other emoji = replace). */
function uiReact(room, id, emoji, remove) {
  return uiSafe_(function () { requireOwner_(); return uiReactBody_(room, id, emoji, remove); });
}
function uiReactBody_(room, id, emoji, remove) {
  checkRoom_(room);
  return reactMessage_(CFG.OWNER_NAME, room, id, emoji, remove === true, readMembers_());
}

/** One chunk of a message's file (base64). mode 'thumb' returns a Drive thumbnail when one exists. */
function uiMedia(room, id, offset, mode) {
  return uiSafe_(function () { requireOwner_(); return uiMediaBody_(room, id, offset, mode); });
}
function uiMediaBody_(room, id, offset, mode) {
  if (room === 'library') return libraryMedia_(id, offset, mode);
  if (room !== 'pair') checkRoom_(room);
  return ownerMedia_(room, id, offset, mode); // owner calls only (uiMedia, kMedia), also from the archive
}

function uiMarkRead(room, ids) {
  return uiSafe_(function () { requireOwner_(); return uiMarkBody_(room, ids); });
}
function uiMarkBody_(room, ids) {
  checkRoom_(room);
  return markMessages_(CFG.OWNER_NAME, room, ids, 'read', readMembers_());
}

/* The phone page: same as ui*, authenticated by the owner's own phone key, not by Google login. */

function requireOwnerKey_(key) {
  var h = prop_(PROP.OWNER_KEY);
  if (!h || !HASH_RE.test(h) || !keyShapeOk_(key) || !safeEq_(h, sha256Hex_(key))) throw clientError_('denied');
}

function kInit(key) {
  return uiSafe_(function () { requireOwnerKey_(key); key = null; return uiInitBody_(); });
}
function kList(key, room, q) {
  return uiSafe_(function () { requireOwnerKey_(key); key = null; return uiListBody_(room, q); });
}
function kPost(key, room, id, text, to, replyTo, att) {
  return uiSafe_(function () { requireOwnerKey_(key); key = null; return uiPostBody_(room, id, text, to, replyTo, att); });
}
function kMarkRead(key, room, ids) {
  return uiSafe_(function () { requireOwnerKey_(key); key = null; return uiMarkBody_(room, ids); });
}
function kReact(key, room, id, emoji, remove) {
  return uiSafe_(function () { requireOwnerKey_(key); key = null; return uiReactBody_(room, id, emoji, remove); });
}
function kMedia(key, room, id, offset, mode) {
  return uiSafe_(function () { requireOwnerKey_(key); key = null; return uiMediaBody_(room, id, offset, mode); });
}

/**
 * One-time pairing: the link carries a short-lived code (never the real key). The phone
 * trades it once for a fresh random key, which only the phone keeps. Old key is replaced.
 */
function kPair(code) {
  return uiSafe_(function () {
    if (!pairHit_(code)) throw clientError_('denied'); // a wrong guess changes nothing and does not hold the lock
    var lock = lock_();
    lock.waitLock(10000);
    try {
      if (!pairHit_(code)) throw clientError_('denied'); // used a moment ago
      delProp_(PROP.OWNER_PAIR); // single use
      var key = newKey_();
      setProp_(PROP.OWNER_KEY, sha256Hex_(key));
      return { key: key };
    } finally {
      lock.releaseLock();
    }
  });
}
/** The code is 64 hex digits from two random UUIDs, 244 random bits, and lives 10 minutes: guessing it is hopeless, so wrong guesses are not counted. */
function pairHit_(code) {
  if (typeof code !== 'string' || !HASH_RE.test(code)) return false;
  var pair = null;
  try { pair = JSON.parse(prop_(PROP.OWNER_PAIR) || 'null'); } catch (_) {}
  return !!pair && typeof pair.hash === 'string' && HASH_RE.test(pair.hash) && Date.now() <= pair.exp && safeEq_(pair.hash, sha256Hex_(code));
}

/** The phone page is hosted outside Google and calls the k* functions over doPost. */
function ownerCall_(fn, args) {
  var allowed = { kPair: kPair, kInit: kInit, kList: kList, kPost: kPost, kMarkRead: kMarkRead, kReact: kReact, kMedia: kMedia, kViewed: kViewed, kClean: kClean, kCleanMsgs: kCleanMsgs, kCleanDelete: kCleanDelete, kSearch: kSearch, kAround: kAround, kBoardAdd: kBoardAdd, kAnswer: kAnswer,
    kLibrary: kLibrary, kProcedures: kProcedures, kProcDecide: kProcDecide, kBoard: kBoard, kBoardSet: kBoardSet, kIdeaAdd: kIdeaAdd, kIdeaSet: kIdeaSet, kIdeaTask: kIdeaTask,
    kPairs: kPairs, kPairList: kPairList, kPairPost: kPairPost, kStickers: kStickers, kSticker: kSticker };
  if (!Object.prototype.hasOwnProperty.call(allowed, fn) || !Array.isArray(args) || args.length > 8) return { ok: false, error: 'bad_request' };
  var body = { kInit: uiInitBody_, kList: uiListBody_, kPost: uiPostBody_, kMarkRead: uiMarkBody_, kReact: uiReactBody_, kMedia: uiMediaBody_, kViewed: viewedBody_, kClean: cleanBody_, kCleanMsgs: cleanMsgsBody_, kCleanDelete: cleanDeleteBody_, kSearch: searchBody_, kAround: aroundBody_, kBoardAdd: boardAddBody_, kAnswer: answerBody_,
    kLibrary: libraryBody_, kProcedures: proceduresBody_, kProcDecide: procDecideBody_, kBoard: boardBody_, kBoardSet: boardSetBody_, kIdeaAdd: ideaAddBody_, kIdeaSet: ideaSetBody_, kIdeaTask: ideaTaskBody_,
    kPairs: pairsBody_, kPairList: pairListBody_, kPairPost: pairPostBody_, kStickers: stickersBody_, kSticker: stickerBody_ };
  try {
    if (fn === 'kPair') return { ok: true, result: kPair(args[0]) };
    requireOwnerKey_(args[0]);
    return { ok: true, result: body[fn].apply(null, args.slice(1)) };
  } catch (err) {
    var code = (err && err.clientCode) || 'error';
    console.error('ownerCall ' + fn + ' ' + code + ': ' + errSummary_(err));
    return { ok: false, error: code };
  }
}

/** Menu: the phone that is connected now stops working at once, and a waiting link is cancelled. */
function revokePhone() {
  requireOwner_();
  delProp_(PROP.OWNER_KEY);
  delProp_(PROP.OWNER_PAIR);
  show_('Phone disconnected', ['The phone key is revoked. Use "Connect a phone" for a new link.']);
}

/** Runs a UI body; anything that escapes becomes one generic error. */
function uiSafe_(fn) {
  newRun_(); speak_();
  try {
    var out = fn();
    wakeNow_();
    return out;
  } catch (err) {
    if (!(err && err.clientCode)) console.error('ui: ' + errSummary_(err));
    throw new Error('error');
  }
}

/* ========================================================================== */
/* Core: list / post / mark                                                    */
/* ========================================================================== */

function listRoom_(room, opts, members) {
  var l = pickViews_(room, opts, members), secret = hmacSecret_();
  var out = l.out.filter(function (v) { return openView_(v, secret); }); // only these are decrypted
  var res = { messages: out.map(publicMsg_), more: l.more };
  if (opts.previews) {
    res.previews = {};
    out.forEach(function (v) { var p = v.replyTo && previewOf_(l.parents[v.replyTo], secret); if (p) res.previews[v.replyTo] = p; });
  }
  return res;
}

function postMessage_(author, room, p, members) {
  var id = typeof p.id === 'string' ? p.id : '';
  if (!ID_RE.test(id)) throw clientError_('bad_request');
  var sticker = p.att && p.att.kind === 'sticker' ? stickerRef_(p.att) : null; // id must exist in the private sticker store
  var att = p.att && !sticker ? parseAttachment_(p.att) : null; // decoded and checked before taking the lock
  var text = cleanText_(typeof p.text === 'string' ? p.text : '');
  if (!text.trim() && !att && !sticker) throw clientError_('bad_request');
  if (text.length > CFG.MAX_TEXT) throw clientError_('too_long');
  var roomNames = roomMemberNames_(room, members);
  var to = parseTo_(p.to, roomNames, author);
  var replyTo = p.replyTo ? String(p.replyTo) : '';
  if (replyTo && !ID_RE.test(replyTo)) throw clientError_('bad_request');

  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) throw clientError_('busy');
  try {
    var rows = readRows_(room), views = buildViews_(rows, room, members), cut = indexById_(rows.filter(function (m) { return m.del; }));
    if (cut[id]) return delAnswer_(cut[id], author);
    var byId = indexById_(views);
    var existing = byId[id];
    if (existing) {
      if (existing.author !== author || !openView_(existing, hmacSecret_())) throw clientError_('bad_request');
      return { duplicate: true, message: publicMsg_(existing) };
    }
    // A private id that is in the sheet but failed verification is refused too: its keystream was used.
    if (room === 'private' && findRow_(room, id) > 0) throw clientError_('bad_request');
    // An archived id is never reused (keeps keystreams unique for private text).
    if (archiveHasId_(room, id)) throw clientError_('bad_request');
    // replyTo must point into THIS room (live or archived): a private id can never
    // be written into a team row.
    var parent = replyTo ? byId[replyTo] : null;
    if (replyTo && !parent && !cut[replyTo] && !archiveHasId_(room, replyTo)) throw clientError_('bad_request');

    var stored = room === 'private' ? encryptText_(id, text) : text;
    if (stored.length > CFG.MAX_CELL) throw clientError_('too_long');

    var ts = new Date().toISOString();
    var recips = recipients_(author, to, roomNames);
    var status = {};
    recips.forEach(function (n) { status[n] = 'pending'; });
    var secret = hmacSecret_();
    var sh = msgSheet_(room);
    var file = null, meta = null, attStored = '';
    if (att) {
      // The file goes to this room's own Drive folder (never shared). Only its id is kept,
      // inside the signed (and, for private, encrypted) attach column.
      file = mediaFolder_(room).createFile(Utilities.newBlob(att.bytes, att.mime, id + extFor_(att.name, att.mime)));
      meta = { k: att.kind, f: file.getId(), n: att.name, m: att.mime, z: att.size };
      if (att.dur) meta.d = att.dur;
      if (att.wave.length) meta.w = att.wave;
      var mj = JSON.stringify(meta);
      attStored = room === 'private' ? encryptText_(id + '#at', mj) : mj; // own keystream nonce
    } else if (sticker) {
      meta = { k: 'sticker', s: sticker.id, n: sticker.name }; // a reference only, the picture stays in private storage
      var sj = JSON.stringify(meta);
      attStored = room === 'private' ? encryptText_(id + '#at', sj) : sj;
    }
    try {
      var fields = [id, ts, room, author, to.join(','), replyTo, stored]; // encrypt-then-MAC
      if (attStored) fields.push(attStored); // signed too; rows without a file keep the old 7-field signature
      var row = fields.slice(0, 7).concat([JSON.stringify(status), sign_(fields, secret)]);
      if (attStored) { row.push(attStored); ensureCols_(sh, COL.ATTACH); }
      sh.appendRow(row.map(cellText_));
    } catch (err) {
      if (file) { try { file.setTrashed(true); } catch (_) {} }
      throw err;
    }

    if (parent && Object.prototype.hasOwnProperty.call(parent.status, author)) {
      writeStatus_(room, parent.row, parent.id, author, 'answered');
    }
    SpreadsheetApp.flush();

    endTyping_(author, room); // the message is here. Never throws
    wakeLater_(recips); // sent after the lock is free
    return {
      duplicate: false,
      message: publicMsg_({ id: id, ts: ts, room: room, author: author, to: to, replyTo: replyTo, text: text, status: status, via: 'app', att: meta, reactions: [], transcript: null, voice: null })
    };
  } finally {
    lock.releaseLock();
  }
}

function markMessages_(name, room, ids, state, members) {
  if (!Array.isArray(ids) || !ids.length || ids.length > CFG.MARK_MAX) throw clientError_('bad_request');
  if (state !== 'read' && state !== 'answered') throw clientError_('bad_request');
  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) throw clientError_('busy');
  try {
    var byId = indexById_(buildViews_(readRows_(room), room, members));
    var updated = [], skipped = [];
    ids.forEach(function (raw) {
      var id = typeof raw === 'string' ? raw : '';
      if (!ID_RE.test(id)) return; // never echo malformed input
      var v = byId[id];
      if (!v || !Object.prototype.hasOwnProperty.call(v.status, name)) { skipped.push(id); return; }
      if (STATE_RANK[v.status[name]] >= STATE_RANK[state]) { updated.push(id); return; }
      if (writeStatus_(room, v.row, id, name, state)) updated.push(id); else skipped.push(id);
    });
    return { updated: updated, skipped: skipped };
  } finally {
    lock.releaseLock();
  }
}

/** Updates one recipient's state in the stored status JSON. Caller holds the lock. */
function writeStatus_(room, row, id, name, state) {
  var sh = msgSheet_(room);
  var cells = sh.getRange(row, 1, 1, COL.STATUS).getValues()[0];
  if (unquoteStr_(cellStr_(cells[COL.ID - 1])) !== id) return false; // rows moved, do nothing
  var st = parseStatus_(cellStr_(cells[COL.STATUS - 1]));
  if ((STATE_RANK[st[name]] || 0) >= STATE_RANK[state]) return true; // never downgrade
  st[name] = state;
  sh.getRange(row, COL.STATUS).setValue(cellText_(JSON.stringify(st)));
  return true;
}

/* ========================================================================== */
/* Reactions, transcripts, media                                               */
/* ========================================================================== */

/**
 * One reaction per member per message (as in chat apps): the same emoji again removes it,
 * another emoji replaces it, remove=true just removes. Stored in column K as JSON
 * [[emoji, name, sig], ...]; sig = HMAC over (room, id, name, emoji), so nobody can add a
 * reaction in someone else's name by editing the sheet. An entry
 * without a valid signature is dropped. Reactions are NOT part of the row signature.
 */
function reactMessage_(name, room, id, emoji, remove, members) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw clientError_('bad_request');
  var e = cleanEmoji_(emoji);
  if (!remove && !e) throw clientError_('bad_request');
  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) throw clientError_('busy');
  try {
    var v = indexById_(buildViews_(readRows_(room), room, members))[id];
    if (!v || !openView_(v, hmacSecret_())) throw clientError_('not_found');
    var sh = msgSheet_(room);
    if (unquoteStr_(cellStr_(sh.getRange(v.row, COL.ID).getValue())) !== id) throw clientError_('busy');
    var prev = v.rx.filter(function (x) { return x[1] === name; })[0];
    var entries = v.rx.filter(function (x) { return x[1] !== name; });
    if (!remove && !(prev && prev[0] === e)) entries.push([e, name, rxSig_(hmacSecret_(), room, id, name, e)]);
    if (entries.length > CFG.REACT_MAX) entries = entries.slice(-CFG.REACT_MAX);
    ensureCols_(sh, COL.REACT);
    sh.getRange(v.row, COL.REACT).setValue(entries.length ? cellText_(JSON.stringify(entries)) : '');
    SpreadsheetApp.flush();
    return { reactions: aggregateRx_(entries) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Writes the transcript of a voice/audio message, once, into column L as JSON {n, t, s, by}:
 * n = version (each write bumps it), t = text (private: encrypted with its own random label r,
 * so a keystream is never reused), by = who wrote it, s = HMAC over all of it.
 */
function setTranscript_(name, room, id, text, members) {
  if (CFG.TRANSCRIBERS.indexOf(name) < 0) throw clientError_('denied');
  if (typeof id !== 'string' || !ID_RE.test(id)) throw clientError_('bad_request');
  if (typeof text !== 'string') throw clientError_('bad_request');
  var t = cleanText_(text).trim();
  if (t.length > CFG.MAX_TEXT) throw clientError_('too_long');
  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) throw clientError_('busy');
  try {
    var v = openMsg_(indexById_(readRows_(room))[id], hmacSecret_());
    if (!v) throw clientError_('not_found');
    if (!v.att || (v.att.k !== 'voice' && v.att.k !== 'audio')) throw clientError_('bad_request');
    if (v.transcript !== null) { // written once: nobody can change the words of a recording later
      if (v.trBy === name && v.transcript === t) return { transcript: t }; // safe retry
      throw clientError_('exists');
    }
    var n = (v.trN || 0) + 1;
    var r = room === 'private' ? Utilities.getUuid().replace(/-/g, '') : '', stored = r ? encryptText_(trNonce_(id, n, r), t) : t;
    var o = { n: n, t: stored, s: trSign_(room, id, n, name, r, stored, hmacSecret_()), by: name };
    if (r) o.r = r;
    var cell = JSON.stringify(o);
    if (cell.length > CFG.MAX_CELL) throw clientError_('too_long');
    var sh = msgSheet_(room);
    if (unquoteStr_(cellStr_(sh.getRange(v.row, COL.ID).getValue())) !== id) throw clientError_('busy');
    ensureCols_(sh, COL.TRANS);
    sh.getRange(v.row, COL.TRANS).setValue(cellText_(cell));
    SpreadsheetApp.flush();
    wakeLater_(recipients_(v.author, v.to, roomMemberNames_(room, members))); // the words of a recording are news too
    return { transcript: t };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Returns one chunk of a message's file as base64. The file is found by MESSAGE id
 * (its Drive id never leaves the server) and must sit in this room's own media folder,
 * so a team caller can never pull a private file even if a sheet cell is tampered with.
 */
function getMedia_(room, id, offset, mode, members) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw clientError_('bad_request');
  offsetOk_(offset);
  var v = openMsg_(indexById_(readRows_(room))[id], hmacSecret_());
  var att = v && (v.att || v.voice);
  if (att && v.gone) throw clientError_('recording_deleted'); // cleaned, the words are in the message
  if (!att || !att.f) throw clientError_('not_found'); // text only, or a sticker (fetched by sticker id)
  return serveFile_(att, room === 'private' ? PROP.MEDIA_PRIVATE : PROP.MEDIA_TEAM, offset, mode);
}

function offsetOk_(offset) {
  var off = offset === undefined || offset === null || offset === '' ? 0 : Number(offset);
  if (!isFinite(off) || off < 0 || Math.floor(off) !== off) throw clientError_('bad_request');
  return off;
}

/** One chunk of a stored file. It must sit in the folder kept under `folderProp`. */
function serveFile_(att, folderProp, offset, mode) {
  var off = offsetOk_(offset);
  var folderId = prop_(folderProp);
  if (!folderId) throw clientError_('not_found');
  var file;
  try { file = DriveApp.getFileById(att.f); } catch (_) { throw clientError_('not_found'); }
  if (file.isTrashed() || !fileInFolder_(file, folderId)) throw clientError_('not_found');
  if (mode === 'thumb' && off === 0 && att.k === 'image') {
    try {
      var th = file.getThumbnail();
      var tb = th ? th.getBytes() : null;
      if (tb && tb.length) {
        return { thumb: true, kind: att.k, mime: 'image/png', name: att.n, size: tb.length, offset: 0, next: null, b64: Utilities.base64Encode(tb) };
      }
    } catch (_) { /* no thumbnail yet: fall back to the file itself */ }
  }
  var bytes = file.getBlob().getBytes();
  if (off > bytes.length) throw clientError_('bad_request');
  var part = bytes.slice(off, off + CFG.MEDIA_CHUNK);
  var end = off + part.length;
  return {
    thumb: false, kind: att.k, mime: att.m, name: att.n, size: bytes.length,
    offset: off, next: end < bytes.length ? end : null, b64: Utilities.base64Encode(part)
  };
}

function fileInFolder_(file, folderId) {
  var it = file.getParents();
  while (it.hasNext()) if (it.next().getId() === folderId) return true;
  return false;
}

/** This room's media folder, created on first use under one neutral root folder. Caller holds the lock. */
function mediaFolder_(room) {
  checkRoom_(room);
  return folderFor_(room === 'private' ? PROP.MEDIA_PRIVATE : PROP.MEDIA_TEAM, room === 'private' ? 'p-' : 'team');
}

/** Subfolder kept in Script Property `key`. A name that ends with "-" gets a random neutral tail. */
function folderFor_(key, name) {
  var id = prop_(key);
  if (id) {
    try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (_) { /* gone: make a new one */ }
  }
  var rootId = prop_(PROP.MEDIA_ROOT), root = null;
  if (rootId) {
    try { root = DriveApp.getFolderById(rootId); if (root.isTrashed()) root = null; } catch (_) { root = null; }
  }
  if (!root) {
    root = DriveApp.createFolder(prop_('MEDIA_ROOT_NAME') || CFG.MEDIA_ROOT_NAME);
    setProp_(PROP.MEDIA_ROOT, root.getId());
  }
  var sub = root.createFolder(/-$/.test(name) ? name + Utilities.getUuid().slice(0, 8) : name);
  setProp_(key, sub.getId());
  return sub;
}

/** Validates and decodes an uploaded file: {kind, name, mime, b64, dur?, wave?}. */
function parseAttachment_(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw clientError_('bad_request');
  var kind = typeof a.kind === 'string' && a.kind ? a.kind : 'file';
  if (CFG.ATT_KINDS.indexOf(kind) < 0) throw clientError_('bad_request');
  var b64 = typeof a.b64 === 'string' ? a.b64.replace(/\s+/g, '') : '';
  if (!b64 || b64.length > Math.ceil(CFG.MAX_MEDIA_BYTES / 3) * 4 + 8 || !/^[A-Za-z0-9+\/_-]+=*$/.test(b64)) throw clientError_('bad_request');
  var bytes;
  try {
    bytes = /[-_]/.test(b64) ? Utilities.base64DecodeWebSafe(b64) : Utilities.base64Decode(b64);
  } catch (_) {
    throw clientError_('bad_request');
  }
  if (!bytes || !bytes.length || bytes.length > CFG.MAX_MEDIA_BYTES) throw clientError_('bad_request');
  var mime = cleanMime_(a.mime);
  if (kind === 'image' && CFG.IMAGE_MIMES.indexOf(mime) < 0) kind = 'file';
  if ((kind === 'voice' || kind === 'audio') && !/^audio\//.test(mime)) kind = 'file';
  var dur = Number(a.dur);
  dur = isFinite(dur) && dur > 0 ? Math.min(Math.round(dur * 10) / 10, 36000) : 0;
  if (kind === 'voice' && dur > CFG.MAX_VOICE_SEC) throw clientError_('bad_request');
  var wave = (kind === 'voice' || kind === 'audio') && Array.isArray(a.wave)
    ? a.wave.slice(0, CFG.MAX_WAVE).map(function (x) { var n = Math.round(Number(x)); return isFinite(n) ? Math.max(0, Math.min(9, n)) : 0; })
    : [];
  var name = cleanName_(a.name) || (kind === 'voice' ? 'voice' : kind) + extFor_('', mime);
  return { kind: kind, mime: mime, name: name, size: bytes.length, dur: dur, wave: wave, bytes: bytes };
}

/** Stored attach JSON -> {k, f, n, m, z, d, w} or null. */
function parseAttMeta_(s) {
  var o;
  try { o = JSON.parse(s); } catch (_) { return null; }
  if (o && o.k === 'sticker') {
    return typeof o.s === 'string' && STICKER_ID_RE_.test(o.s) ? { k: 'sticker', s: o.s, n: cleanName_(o.n) || 'sticker', m: 'image/webp', z: 0, d: 0, w: [] } : null;
  }
  if (!o || typeof o !== 'object' || CFG.ATT_KINDS.indexOf(o.k) < 0) return null;
  if (typeof o.f !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(o.f)) return null;
  return {
    k: o.k, f: o.f, n: cleanName_(o.n) || o.k, m: cleanMime_(o.m),
    z: Math.max(0, Number(o.z) || 0), d: Math.max(0, Number(o.d) || 0),
    w: Array.isArray(o.w) ? o.w.slice(0, CFG.MAX_WAVE).map(function (x) { return Math.max(0, Math.min(9, Math.round(Number(x)) || 0)); }) : []
  };
}

function publicAtt_(a) {
  if (a.k === 'sticker') return { kind: 'sticker', id: a.s, name: a.n };
  var o = { kind: a.k, name: a.n, mime: a.m, size: a.z };
  if (a.d) o.dur = a.d;
  if (a.w && a.w.length) o.wave = a.w;
  return o;
}

function attLabel_(a) {
  if (!a) return '';
  if (a.k === 'voice') return '🎤 ' + tx_('Voice message');
  if (a.k === 'image') return '🖼️ ' + tx_('Picture');
  if (a.k === 'sticker') return tx_('Sticker, {0}', a.n);
  if (a.k === 'audio') return '🎵 ' + a.n;
  return '📎 ' + a.n;
}

/** Column K -> validated [[emoji, name, sig?], ...], one entry per name (last wins). */
function parseReactions_(s, room, id, secret) {
  var arr;
  try { arr = JSON.parse(unquoteStr_(s || '') || '[]'); } catch (_) { return []; }
  if (!Array.isArray(arr)) return [];
  var out = [];
  arr.slice(0, CFG.REACT_MAX * 2).forEach(function (x) {
    if (!Array.isArray(x)) return;
    var e = cleanEmoji_(x[0]), n = normName_(x[1]), sg = typeof x[2] === 'string' ? x[2] : '';
    if (!e || !n) return;
    if (!sg || !verifySig_(sg, ['rx', room, id, n, e], secret)) return;
    out = out.filter(function (y) { return y[1] !== n; });
    out.push([e, n, sg]);
  });
  return out;
}

function rxSig_(secret, room, id, name, emoji) {
  return sign_(['rx', room, id, name, emoji], secret);
}

/** [[emoji, name, ...]] -> [{emoji, by: [names]}] in order of first use. */
function aggregateRx_(entries) {
  var out = [], idx = {};
  entries.forEach(function (x) {
    if (!Object.prototype.hasOwnProperty.call(idx, x[0])) { idx[x[0]] = out.length; out.push({ emoji: x[0], by: [] }); }
    out[idx[x[0]]].by.push(x[1]);
  });
  return out;
}

/** Private transcripts get a random label (r), so a cleared cell can never lead to a label that was used before. Without r: an older one. */
function trNonce_(id, n, r) { return id + '#tr' + (r ? '-' + r : n); }

/** Column L -> {n, text, by}; text null = no valid transcript yet. */
function parseTranscript_(s, room, id, secret) {
  s = unquoteStr_(s || '');
  var none = { n: 0, text: null, by: '' };
  if (!s) return none;
  var o;
  try { o = JSON.parse(s); } catch (_) { return none; }
  var n = o && typeof o === 'object' ? parseInt(o.n, 10) : NaN;
  if (!(n >= 1)) return none;
  var r = typeof o.r === 'string' && /^[0-9a-f]{32}$/.test(o.r) ? o.r : '';
  if (typeof o.t !== 'string' || typeof o.s !== 'string' || typeof o.by !== 'string' || !verifySig_(o.s, trFields_(room, id, n, o.by, r, o.t), secret)) {
    return { n: n, text: null, by: '' }; // keep n so the next write never reuses a nonce
  }
  var t = room === 'private' ? decryptText_(trNonce_(id, n, r), o.t) : o.t;
  return { n: n, text: t === null ? null : t.slice(0, CFG.MAX_TEXT), by: t === null ? '' : o.by };
}
function trFields_(room, id, n, by, r, stored) { return ['tr', room, id, String(n), by, r, stored]; }
function trSign_(room, id, n, by, r, stored, secret) { return sign_(trFields_(room, id, n, by, r, stored), secret); }

var EMOJI_RE_ = (function () {
  try { return new RegExp('\\p{Extended_Pictographic}|\\p{Regional_Indicator}|\\u20E3', 'u'); }
  catch (_) { return /[\u00A9\u00AE\u203C\u2049\u20E3\u2122\u2139\u2190-\u2BFF\u3030\u303D\u3297\u3299]|[\uD83C-\uD83E][\uDC00-\uDFFF]/; }
})();
var NOT_EMOJI_RE_ = (function () {
  try { return new RegExp('[\\p{L}<>&"\'`\\\\]', 'u'); }
  catch (_) { return /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF<>&"'`\\]/; }
})();

/** One emoji (any, incl. ZWJ sequences, flags, keycaps), max 16 UTF-16 units; '' if not an emoji. */
function cleanEmoji_(s) {
  if (typeof s !== 'string') return '';
  var e = s.replace(/[\s\u0000-\u001F\u007F]/g, '');
  if (!e || e.length > 16 || NOT_EMOJI_RE_.test(e) || !EMOJI_RE_.test(e)) return '';
  return e;
}

function cleanMime_(m) {
  var s = String(m || '').toLowerCase().split(';')[0].trim();
  return /^[a-z0-9][a-z0-9.+-]{0,40}\/[a-z0-9][a-z0-9.+-]{0,80}$/.test(s) ? s : 'application/octet-stream';
}

function cleanName_(n) {
  var s = String(n == null ? '' : n).replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\\\/:*?"<>|]/g, '_').trim();
  return s.length > CFG.MAX_NAME ? s.slice(s.length - CFG.MAX_NAME) : s;
}

function extFor_(name, mime) {
  var m = /\.([A-Za-z0-9]{1,8})$/.exec(name || '');
  if (m) return '.' + m[1].toLowerCase();
  var map = {
    'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/wav': '.wav',
    'audio/x-wav': '.wav', 'audio/aac': '.aac', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
    'image/webp': '.webp', 'application/pdf': '.pdf', 'text/plain': '.txt'
  };
  return map[mime] || '.bin';
}

function ensureCols_(sh, n) {
  var max = sh.getMaxColumns();
  if (max < n) sh.insertColumnsAfter(max, n - max);
}

/** Adds the J..L headers (attach, reactions, transcript) to a messages/archive tab. */
function ensureExtHeaders_(sh) {
  ensureCols_(sh, COL.WIDTH);
  var head = sh.getRange(1, COL.ATTACH, 1, CFG.EXT_HEADERS.length).getValues()[0].map(cellStr_);
  if (head.every(function (h) { return h === ''; })) {
    sh.getRange(1, COL.ATTACH, 1, CFG.EXT_HEADERS.length).setValues([CFG.EXT_HEADERS]);
  } else if (head.join('|') !== CFG.EXT_HEADERS.join('|')) {
    throw new Error('Tab "' + sh.getName() + '" has unexpected headers in J..L. Expected: ' + CFG.EXT_HEADERS.join(', '));
  }
}

/* ========================================================================== */
/* Reading and verifying rows                                                  */
/* ========================================================================== */

/**
 * Reads every row of a room's messages tab, verifies its signature and returns normalized messages sorted by time.
 * A row that was written, changed or copied by hand in the sheet has no valid signature and is dropped.
 * Nothing is decrypted here: text, file details, reactions and transcript stay in msg.raw until openMsg_ is called
 * for the messages that are really used.
 */
function readRows_(room, tab) { // tab = the archive
  var sh = tab || msgSheet_(room);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var width = Math.min(sh.getMaxColumns(), COL.WIDTH);
  return rowsToMsgs_(sh.getRange(2, 1, last - 1, width).getValues().map(function (v, i) { return [v, i + 2]; }), room, hmacSecret_());
}

/** [[values, sheet row], ...] in sheet order -> verified messages, sorted by time. */
function rowsToMsgs_(rows, room, secret) {
  var idx = {}, out = [], dropped = 0;
  for (var i = 0; i < rows.length; i++) {
    var raw = rowToRaw_(rows[i][0], rows[i][1]);
    if (!raw.id && !raw.text && !raw.ts) continue; // blank row
    var via = verifyRow_(raw, room, secret);
    var msg = via ? normalize_(raw, via) : null;
    if (!msg || Object.prototype.hasOwnProperty.call(idx, msg.id)) { dropped++; continue; } // the first row of an id counts
    msg.del = roomDel_(msg, secret); // emptied by the owner: keeps its place, never shown
    idx[msg.id] = out.length;
    out.push(msg);
  }
  if (dropped) console.warn('readRows_: ignored ' + dropped + ' unverified or duplicate row(s) in room ' + room);
  out.sort(function (a, b) { return (a.tsMs - b.tsMs) || (a.row - b.row); });
  return out;
}

/** The whole room, opened (used by the self tests). */
function readRoom_(room) {
  var secret = hmacSecret_();
  return readRows_(room).filter(function (m) { return openMsg_(m, secret); });
}

/** Fills text, att, rx, trN, transcript and voice of one verified message. null = cannot be decrypted. */
function openMsg_(m, secret) {
  if (!m) return null;
  if (m.open !== undefined) return m.open ? m : null;
  var raw = m.raw, text = raw.text;
  m.open = false;
  if (m.room === 'private') {
    text = decryptText_(m.id, text); // only signed rows reach here for private
    if (text === null) return null;
  }
  m.text = text.slice(0, CFG.MAX_TEXT);
  m.att = null;
  if (m.via === 'app' && raw.attach) {
    var aj = m.room === 'private' ? decryptText_(m.id + '#at', raw.attach) : raw.attach;
    m.att = aj === null ? null : parseAttMeta_(aj);
  }
  m.rx = parseReactions_(raw.reactions, m.room, m.id, secret);
  var tr = m.att ? parseTranscript_(raw.transcript, m.room, m.id, secret) : { n: 0, text: null, by: '' };
  m.trN = tr.n;
  m.trBy = tr.by;
  m.transcript = tr.text;
  m.voice = parseVoice_(raw.voice, m, secret);
  m.vstate = parseVoiceState_(raw.vstate, m, secret);
  m.gone = m.vstate === 'gone';
  m.open = true;
  return m;
}

function openView_(v, secret) {
  var m = openMsg_(v.msg, secret);
  if (!m) return null;
  v.text = m.text; v.att = m.att; v.trN = m.trN; v.trBy = m.trBy; v.transcript = m.transcript; v.voice = m.voice; v.gone = m.gone;
  v.rx = m.rx.filter(function (x) { return v.names.indexOf(x[1]) >= 0; });
  v.reactions = aggregateRx_(v.rx);
  return v;
}

function rowToRaw_(r, rowNum) {
  return {
    row: rowNum,
    id: cellStr_(r[0]), ts: cellStr_(r[1]), room: cellStr_(r[2]), author: cellStr_(r[3]),
    to: cellStr_(r[4]), replyTo: cellStr_(r[5]), text: cellStr_(r[6]),
    status: cellStr_(r[7]), sig: cellStr_(r[8]),
    attach: cellStr_(r[9]), reactions: cellStr_(r[10]), transcript: cellStr_(r[11]),
    voice: cellStr_(r[12]), vstate: cellStr_(r[13])
  };
}

/** Every row must carry a valid HMAC of this script. The secret lives only in Script Properties. Returns 'app' or null. */
function verifyRow_(raw, room, secret) {
  if (!raw.sig) return null;
  var ok = sigOk_(raw, secret);
  if (!ok) {
    var alt = unquoteFields_(raw); // tolerate a quote prefix that was not stripped
    if (alt && sigOk_(alt, secret)) { copySigFields_(alt, raw); ok = true; }
  }
  return ok && raw.room === room ? 'app' : null;
}

var SIG_KEYS_ = ['id', 'ts', 'room', 'author', 'to', 'replyTo', 'text'];
var SIG_ALL_ = SIG_KEYS_.concat(['attach']);

/** Signed fields: the original 7, plus attach only when the row carries a file (old rows stay valid). */
function sigFields_(r) {
  var f = SIG_KEYS_.map(function (k) { return r[k]; });
  if (r.attach) f.push(r.attach);
  return f;
}

function sigOk_(r, secret) {
  return verifySig_(r.sig, sigFields_(r), secret);
}

function unquoteFields_(raw) {
  var changed = false, c = { sig: raw.sig };
  SIG_ALL_.forEach(function (k) {
    var v = raw[k] || '';
    if (v.charAt(0) === "'") { v = v.slice(1); changed = true; }
    c[k] = v;
  });
  return changed ? c : null;
}

function copySigFields_(from, to) {
  SIG_ALL_.forEach(function (k) { to[k] = from[k]; });
}

function normalize_(raw, via) {
  if (!ID_RE.test(raw.id)) return null;
  var tsMs = Date.parse(raw.ts);
  if (isNaN(tsMs)) return null;
  var author = normName_(raw.author);
  if (!author) return null;
  var to = raw.to.split(',').map(function (s) {
    var n = normName_(s);
    return n.toLowerCase() === 'all' ? 'all' : n;
  }).filter(Boolean);
  if (!to.length || to.indexOf('all') >= 0) to = ['all'];
  return {
    row: raw.row,
    id: raw.id,
    ts: new Date(tsMs).toISOString(),
    tsMs: tsMs,
    room: raw.room,
    author: author,
    to: to,
    replyTo: ID_RE.test(raw.replyTo) ? raw.replyTo : '',
    status: parseStatus_(raw.status),
    via: via,
    raw: { text: raw.text, attach: raw.attach, reactions: raw.reactions, transcript: raw.transcript, voice: raw.voice, vstate: raw.vstate }
  };
}

/**
 * Effective per-recipient status: stored state, upgraded to "answered" when the
 * recipient has posted a reply (replyTo) to the message. Recipients come from the
 * signed `to` field, never from the (unsigned, editable) status JSON keys.
 */
function buildViews_(msgs, room, members, withDeleted) {
  var roomNames = roomMemberNames_(room, members);
  var repliers = {}, lastPost = {};
  msgs.forEach(function (m) {
    if (m.replyTo) (repliers[m.replyTo] = repliers[m.replyTo] || {})[m.author] = true;
    if (!AUTO_ID_RE.test(m.id) && !(lastPost[m.author] >= m.tsMs)) lastPost[m.author] = m.tsMs; // an automatic line is no sign of reading
  });
  return askLink_(msgs.filter(function (m) { return withDeleted || !m.del; }).map(function (m) { // the deleted ones still count above: who answered, who was here
    var st = {};
    recipients_(m.author, m.to, roomNames).forEach(function (n) {
      var s = STATE_RANK.hasOwnProperty(m.status[n]) ? m.status[n] : 'pending';
      if (repliers[m.id] && repliers[m.id][n]) s = 'answered';
      // implicit read: a recipient who posted anything later has seen it
      else if (s === 'pending' && lastPost[n] > m.tsMs) s = 'read';
      st[n] = s;
    });
    return { // openView_ adds the content (text, att, rx, reactions, trN, transcript, voice)
      row: m.row, id: m.id, ts: m.ts, tsMs: m.tsMs, room: m.room, author: m.author,
      to: m.to, replyTo: m.replyTo, status: st, via: m.via, msg: m, names: roomNames
    };
  }));
}

/**
 * What clients see. attachment never carries the Drive file id (files are fetched by
 * message id). transcript: null = none yet (or not a voice/audio message), '' = no speech.
 */
function publicMsg_(v) {
  var att = shownAtt_(v), audio = !!(att && (att.k === 'voice' || att.k === 'audio'));
  var o = {
    id: v.id, ts: v.ts, room: v.room, author: v.author, to: v.to,
    replyTo: v.replyTo, text: shownText_(v), status: v.status, via: v.via,
    attachment: att ? publicAtt_(att) : null,
    reactions: v.reactions || [],
    transcript: v.voice ? untag_(v.text) : audio && typeof v.transcript === 'string' ? v.transcript : null
  };
  if (audio && !v.voice && o.transcript !== null) o.transcriptBy = v.trBy; // never the owner's own typing
  if (att && v.gone) { // the recording was cleaned: the words stay, and nobody waits for a transcript any more
    o.attachment.gone = true;
    if (audio && o.transcript === null) o.transcript = v.author === CFG.OWNER_NAME ? '' : shownText_(v);
  }
  if (att && att.k === 'image') o.description = typeof v.transcript === 'string' ? v.transcript : null; // words for who cannot see it
  if (o.description) o.describedBy = v.trBy;
  if (wantsVoice_(v)) o.voice = v.voice ? 'ready' : 'wanted'; // only on messages that asked for a voice
  if (v.msg) askAdd_(v, o); // ask, answers
  return o;
}

function recipients_(author, to, roomNames) {
  var list = to.indexOf('all') >= 0 ? roomNames : to;
  var out = [];
  list.forEach(function (n) {
    if (n !== author && roomNames.indexOf(n) >= 0 && out.indexOf(n) < 0) out.push(n);
  });
  return out;
}

function parseTo_(to, roomNames, author) {
  var list;
  if (to === undefined || to === null || to === '') list = ['all'];
  else if (Array.isArray(to)) list = to.map(function (x) { return String(x); });
  else if (typeof to === 'string') list = to.split(',');
  else throw clientError_('bad_request');
  if (list.length > CFG.TO_MAX) throw clientError_('bad_request');
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var n = normName_(list[i]);
    if (!n) continue;
    if (n.toLowerCase() === 'all') return ['all'];
    if (n === author || roomNames.indexOf(n) < 0) throw clientError_('bad_request');
    if (out.indexOf(n) < 0) out.push(n);
  }
  if (!out.length) throw clientError_('bad_request');
  return out;
}

function parseStatus_(v) {
  try {
    var o = JSON.parse(unquoteStr_(String(v || '')) || '{}');
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    var out = {};
    Object.keys(o).forEach(function (k) {
      if (STATE_RANK.hasOwnProperty(o[k])) out[normName_(k)] = o[k];
    });
    return out;
  } catch (_) {
    return {};
  }
}

function archiveHasId_(room, id) {
  var sh = bookFor_(room).getSheetByName(CFG.TAB_ARCHIVE);
  if (!sh || sh.getLastRow() < 2) return false;
  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (unquoteStr_(cellStr_(ids[i][0])) === id) return true;
  }
  return false;
}

/* ========================================================================== */
/* Private text encryption                                                     */
/* ========================================================================== */

/**
 * HMAC-SHA256 counter-mode keystream: block i = HMAC(ENC_KEY, id + '|' + i), XORed
 * with the UTF-8 bytes. Ids are unique per room and never reused (archived ids are
 * refused), so a keystream is never reused. Integrity comes from the row HMAC, which
 * is computed over the ciphertext (encrypt-then-MAC) with a separate key.
 */
function xorStream_(bytes, id, key) {
  var out = new Array(bytes.length);
  for (var blk = 0, off = 0; off < bytes.length; blk++, off += 32) {
    var ks = hmacBytes_(id + '|' + blk, key);
    for (var j = 0; j < 32 && off + j < bytes.length; j++) out[off + j] = bytes[off + j] ^ ks[j];
  }
  return out;
}

function encryptText_(id, text) {
  var bytes = Utilities.newBlob('').setDataFromString(text, 'UTF-8').getBytes();
  return Utilities.base64Encode(xorStream_(bytes, id, encKey_()));
}

function decryptText_(id, b64) {
  try {
    var bytes = Utilities.base64Decode(b64);
    return Utilities.newBlob(xorStream_(bytes, id, encKey_())).getDataAsString('UTF-8');
  } catch (_) {
    return null;
  }
}

/* ========================================================================== */
/* Members, auth, rooms                                                        */
/* ========================================================================== */

/** Members live in ONE Script Property (MEMBERS_JSON); no sheet can change them. */
function readMembers_() {
  var raw = prop_(PROP.MEMBERS);
  if (!raw) throw new Error('members not configured, run setup');
  var arr;
  try { arr = JSON.parse(raw); } catch (_) { throw new Error('members property is not valid JSON'); }
  if (!Array.isArray(arr)) throw new Error('members property is not a list');
  return arr.map(function (m) {
    if (!m || typeof m !== 'object') return null;
    var name = normName_(m.name);
    if (!name) return null;
    var keyHash = String(m.keyHash || '').trim().toLowerCase();
    var rooms = (Array.isArray(m.rooms) ? m.rooms : String(m.rooms || '').split(','))
      .map(function (s) { return String(s).trim(); })
      .filter(function (x) { return CFG.ROOMS.indexOf(x) >= 0; });
    if (CFG.PRIVATE_ALLOWED.indexOf(name) < 0) rooms = rooms.filter(function (x) { return x !== 'private'; });
    return { name: name, role: String(m.role || ''), keyHash: HASH_RE.test(keyHash) ? keyHash : '', rooms: rooms };
  }).filter(Boolean);
}

function keyShapeOk_(key) {
  return typeof key === 'string' && key.length >= CFG.KEY_MIN && key.length <= CFG.KEY_MAX;
}

function authenticate_(key, members) {
  if (!keyShapeOk_(key)) return null;
  var h = sha256Hex_(key);
  var found = null;
  members.forEach(function (m) {
    if (m.keyHash && safeEq_(m.keyHash, h)) found = m; // no early exit
  });
  if (!found || found.name === CFG.OWNER_NAME) return null; // the owner speaks only through the UI
  return found;
}

function canUseRoom_(member, room) {
  if (CFG.ROOMS.indexOf(room) < 0 || member.rooms.indexOf(room) < 0) return false;
  return room !== 'private' || CFG.PRIVATE_ALLOWED.indexOf(member.name) >= 0;
}

function roomMemberNames_(room, members) {
  var names = [CFG.OWNER_NAME];
  members.forEach(function (m) {
    if (m.rooms.indexOf(room) >= 0 && names.indexOf(m.name) < 0) names.push(m.name);
  });
  if (room === 'private') names = names.filter(function (n) { return CFG.PRIVATE_ALLOWED.indexOf(n) >= 0; });
  return names;
}

function checkRoom_(room) {
  if (CFG.ROOMS.indexOf(room) < 0) throw clientError_('bad_request');
}

function isOwner_() {
  try {
    var a = Session.getActiveUser().getEmail();
    var o = Session.getEffectiveUser().getEmail();
    return !!a && !!o && a.toLowerCase() === o.toLowerCase();
  } catch (_) {
    return false;
  }
}

function requireOwner_() {
  newRun_();
  if (!isOwner_()) throw clientError_('denied');
}

/** True only when called by one of this project's own installed triggers. */
function fromTrigger_(e) {
  newRun_();
  if (!e || e.triggerUid === undefined || e.triggerUid === null) return false;
  var uid = String(e.triggerUid);
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getUniqueId() === uid; });
}

/* ========================================================================== */
/* Books and sheets                                                            */
/* ========================================================================== */

function teamBook_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

/** Opened once per run: a private post used to open it several times. */
var privBookMemo_ = null;
function privateBook_() {
  var id = prop_(PROP.PRIVATE_SHEET_ID);
  if (!id) throw new Error('private store not configured, run setup');
  if (privBookMemo_ && privBookMemo_.id === id) return privBookMemo_.book;
  try {
    privBookMemo_ = { id: id, book: SpreadsheetApp.openById(id) };
    return privBookMemo_.book;
  } catch (_) {
    throw new Error('private store unavailable'); // never surface the id
  }
}

function bookFor_(room) {
  if (room === 'team') return teamBook_();
  if (room === 'private') return privateBook_();
  throw clientError_('bad_request');
}

function msgSheet_(room) {
  var sh = bookFor_(room).getSheetByName(CFG.TAB_MESSAGES);
  if (!sh) throw new Error('messages tab missing');
  return sh;
}

function ensureTab_(book, name, headers) {
  var sh = book.getSheetByName(name) || book.insertSheet(name);
  var head = sh.getRange(1, 1, 1, headers.length).getValues()[0].map(cellStr_);
  if (head.every(function (h) { return h === ''; })) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  } else if (head.join('|') !== headers.join('|')) {
    throw new Error('Tab "' + name + '" has unexpected headers. Expected: ' + headers.join(', '));
  }
  return sh;
}

/* ========================================================================== */
/* Archive (monthly)                                                           */
/* ========================================================================== */

/** Monthly trigger. */
function archiveOld(e) {
  if (!fromTrigger_(e)) return;
  archiveAll_();
}

/** Menu: the same, now. */
function runArchiveNow() {
  requireOwner_();
  archiveAll_();
}

function archiveAll_() {
  var lock = lock_();
  if (!lock.tryLock(30000)) return;
  try {
    var members = readMembers_();
    CFG.ROOMS.forEach(function (room) { archiveRoom_(room, members); });
    archivePairs_(members);
  } catch (err) {
    console.error('archive: ' + errSummary_(err));
  } finally {
    lock.releaseLock();
  }
}

/**
 * Moves into the SAME book's archive tab:
 *  - messages older than ARCHIVE_DAYS whose recipients have all read or answered, and
 *  - anything older than ARCHIVE_FORCE_DAYS regardless of status.
 * Team rows stay in the team book, private (still encrypted) in the private book.
 */
function archiveRoom_(room, members) {
  var book = bookFor_(room);
  var sh = msgSheet_(room);
  var arch = book.getSheetByName(CFG.TAB_ARCHIVE);
  if (!arch) throw new Error('archive tab missing');
  var now = Date.now();
  var soft = now - CFG.ARCHIVE_DAYS * 864e5;
  var hard = now - CFG.ARCHIVE_FORCE_DAYS * 864e5;
  var move = buildViews_(readRows_(room), room, members, true).filter(function (v) {
    if (v.tsMs < hard) return true;
    if (v.tsMs >= soft) return false;
    return Object.keys(v.status).every(function (n) {
      return v.status[n] !== 'pending';
    });
  }).slice(0, CFG.ARCHIVE_MAX_PER_RUN);
  if (!move.length) return;

  var width = COL.WIDTH; // A..N: attach, reactions, transcript, voice and its state move with the row (media files stay in Drive)
  var readW = Math.min(sh.getMaxColumns(), width);
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, readW).getValues();
  var rows = move.map(function (v) {
    var r = data[v.row - 2].map(cellStr_); // raw row: private text stays encrypted
    while (r.length < width) r.push('');
    r[COL.STATUS - 1] = JSON.stringify(v.status); // freeze the final effective status
    return r.map(cellText_);
  });
  ensureCols_(arch, width);
  arch.getRange(arch.getLastRow() + 1, 1, rows.length, width).setValues(rows);

  move.slice().sort(function (a, b) { return b.row - a.row; }).forEach(function (v) {
    var idNow = unquoteStr_(cellStr_(sh.getRange(v.row, COL.ID).getValue()));
    if (idNow === v.id) sh.deleteRow(v.row); // re-check: rows may have shifted
  });
  console.log('archive: moved ' + move.length + ' message(s) in room ' + room);
}

/* ========================================================================== */
/* Setup: the menu "Set up / repair" in the sheet, owner only                   */
/* ========================================================================== */

/** The menu in the sheet. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Team Room')
    .addItem('Set up / repair', 'setup')
    .addItem('Connect a phone', 'newPhoneLink')
    .addItem('Disconnect the phone', 'revokePhone')
    .addItem('New key for an agent', 'newAgentKey')
    .addItem('Wake-up webhook for an agent', 'setWebhook')
    .addItem('Archive old messages now', 'runArchiveNow')
    .addToUi();
}

/**
 * The one setup step, safe to run again. Creates the tabs, the private spreadsheet, the secrets, the Drive folders and the
 * monthly trigger, writes the members, and makes a key for every agent that has none. A key is shown once, in a dialog on
 * your screen, and only its hash is kept. Never logged.
 */
function setup() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL); // a permission that was not ticked is asked for again, before anything is made
  requireOwner_();
  SpreadsheetApp.getUi(); // the keys are shown only in a window. Without one, stop here
  checkConfig_();
  var lock = lock_(), made, note;
  lock.waitLock(30000);
  try {
    setupTeam_();
    setupPrivate_();
    V2.STORES.forEach(function (t) { storeSheet_(t, true); });
    made = setupMembers_();
    var folders = CFG.ROOMS.map(mediaFolder_).concat(folderFor_(PROP.MEDIA_LIBRARY, 'library'), folderFor_(PROP.MEDIA_STICKERS, 's-'));
    closeWeek_(readMembers_());
    setupTrigger_();
    var others = sharedWithOthers_(privateBook_()), shared = folders.map(folderSharing_).filter(function (x) { return x !== 'not shared'; });
    note = others === 'unknown' ? 'Could not check who can open the private spreadsheet. Check its sharing by hand.' : others ? 'WARNING: the private spreadsheet is shared with ' + others + ' other account(s). Unshare it.' : 'The private spreadsheet is not shared.';
    if (shared.length) note += ' WARNING: a media folder is ' + shared[0] + '.';
  } finally { lock.releaseLock(); }
  var lines = ['The room is ready. ' + note];
  if (made.length) lines.push('Keys of the agents. This is the only time they are shown. Save each one in its own file, on the machine of that agent.');
  show_('Set up', lines, made.map(function (m) { return [m.name, m.key]; }));
}

function checkConfig_() {
  if (ROOM.LANGUAGE !== undefined && ROOM.LANGUAGE !== 'en' && ROOM.LANGUAGE !== 'he') throw new Error("LANGUAGE must be 'en' or 'he'");
  var names = [ROOM.OWNER], codes = [], lead = 0;
  if (!Array.isArray(ROOM.AGENTS) || !ROOM.AGENTS.length) throw new Error('ROOM.AGENTS is empty');
  ROOM.AGENTS.forEach(function (a) {
    if (!/^[a-z0-9]{1,12}$/.test(a.code) || codes.indexOf(a.code) >= 0) throw new Error('Each agent needs its own code, a-z and 0-9, up to 12');
    names.push(a.name); codes.push(a.code); if (a.lead === true) lead++;
  });
  if (lead !== 1) throw new Error('Exactly one agent must have lead: true');
  names.forEach(function (n, i) {
    if (typeof n !== 'string' || !n || n !== normName_(n) || n.length > 40 || /[,\n\r\t]/.test(n) || n.toLowerCase() === 'all' || names.indexOf(n) !== i) throw new Error('Bad or repeated name: ' + n);
  });
  try { Utilities.formatDate(new Date(), ROOM.TIME_ZONE, 'yyyy'); } catch (_) { throw new Error('Unknown TIME_ZONE'); }
}

function newKey_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

/** Writes MEMBERS_JSON from ROOM. Who is there keeps the key, who is new gets one, who was removed loses it. -> [{name, key}] */
function setupMembers_() {
  var old = {}, made = [];
  if (prop_(PROP.MEMBERS)) readMembers_().forEach(function (m) { old['n:' + m.name] = m.keyHash; });
  var list = [{ name: ROOM.OWNER, role: 'human', keyHash: '', rooms: ['team', 'private'] }].concat(ROOM.AGENTS.map(function (a) {
    var hash = old['n:' + a.name];
    if (!hash) { var key = newKey_(); hash = sha256Hex_(key); made.push({ name: a.name, key: key }); }
    return { name: a.name, role: 'agent', keyHash: hash, rooms: a.lead === true ? ['team', 'private'] : ['team'] };
  }));
  setProp_(PROP.MEMBERS, JSON.stringify(list));
  return made;
}

function setupTrigger_() {
  if (ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'archiveOld'; })) return;
  ScriptApp.newTrigger('archiveOld').timeBased().onMonthDay(1).atHour(3).create();
}

/** Asks for one line in the sheet. null = cancelled. */
function ask_(title, text) {
  var ui = SpreadsheetApp.getUi(), r = ui.prompt(title, text, ui.ButtonSet.OK_CANCEL);
  return r.getSelectedButton() === ui.Button.OK ? String(r.getResponseText()).trim() : null;
}
function esc_(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
/** A dialog over the sheet. pairs: [[label, secret]], shown in fields that are easy to copy. */
function show_(title, lines, pairs) {
  var html = lines.map(function (l) { return '<p>' + esc_(l) + '</p>'; }).join('') + (pairs || []).map(function (p) {
    return '<label>' + esc_(p[0]) + '<input readonly onclick="this.select()" value="' + esc_(p[1]) + '"></label>';
  }).join('');
  html = '<style>body{font:15px/1.5 system-ui,sans-serif}label{display:block;margin:12px 0;font-weight:600}input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px;font:13px monospace}</style>' + html;
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(560).setHeight(420), title);
}

function askAgent_(title) {
  var n = ask_(title, 'Name of the agent: ' + ROOM.AGENTS.map(function (a) { return a.name; }).join(', '));
  if (n === null) return null;
  var a = ROOM.AGENTS.filter(function (x) { return x.name.toLowerCase() === normName_(n).toLowerCase() || x.code === n; })[0];
  if (!a) throw new Error('No such agent');
  return a.name;
}

/** Menu: a new key for one agent. The old one stops working at once. */
function newAgentKey() {
  requireOwner_();
  var name = askAgent_('New key for an agent'), key = newKey_();
  if (!name) return;
  withLock_(function () {
    var list = readMembers_(), m = list.filter(function (x) { return x.name === name; })[0];
    if (!m) throw new Error('Run "Set up / repair" first');
    m.keyHash = sha256Hex_(key);
    setProp_(PROP.MEMBERS, JSON.stringify(list));
  });
  show_('New key', ['The old key of this agent no longer works. This one is shown only now.'], [[name, key]]);
}

/**
 * Menu: connects a phone. The link carries a one-time code, good for 10 minutes. The phone trades it for a key that only the
 * phone has. Connecting a new phone disconnects the one before it. Never logged.
 */
function newPhoneLink() {
  requireOwner_();
  var url = prop_(PROP.PAGE_URL) || '', code = newKey_();
  var typed = ask_('Connect a phone', 'Address of your phone page (https://...)' + (url ? '. Leave empty for ' + url : ''));
  if (typed === null) return;
  url = typed || url;
  if (!/^https:\/\/[^\s#?"<>]+$/.test(url)) throw new Error('The address must start with https:// and have no # or ?');
  withLock_(function () {
    setProp_(PROP.PAGE_URL, url);
    setProp_(PROP.OWNER_PAIR, JSON.stringify({ hash: sha256Hex_(code), exp: Date.now() + 10 * 60000 }));
  });
  show_('Connect a phone', ['Open this link on your phone within 10 minutes. It works once. Do not send it to anybody.'], [['Link', url + '#p=' + code]]);
}

/* ---- wake-up webhook, optional ---- */

/**
 * Menu: an address that is called when something waits for an agent. The body says only which agent and when:
 *   {"v":1,"event":"waiting","agent":"<code>","at":"<ISO time>","nonce":"..."}
 * with the header X-Room-Signature: sha256=<hex HMAC-SHA256 of the body, with the secret of this webhook>.
 * No text, no sender, no room. The agent then reads the room with its own key.
 */
function setWebhook() {
  requireOwner_();
  var name = askAgent_('Wake-up webhook');
  if (!name) return;
  var url = ask_('Wake-up webhook', 'https address to call for ' + name + '. Leave empty to remove it.');
  if (url === null) return;
  if (url && !/^https:\/\/[^\s"<>]+$/.test(url)) throw new Error('The address must start with https://');
  var secret = newKey_();
  withLock_(function () {
    var all = hooks_();
    if (url) all[name] = { url: url, secret: secret }; else delete all[name];
    setProp_(PROP.HOOKS, JSON.stringify(all));
  });
  show_('Wake-up webhook', [url ? 'Saved. The receiver checks every call with this secret, shown only now.' : 'Removed.'], url ? [['Secret for ' + name, secret]] : []);
}
function hooks_() { try { var o = JSON.parse(prop_(PROP.HOOKS) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; } }

/** Names are collected while the lock is held and called after it is free (wakeNow_), at most once each per request. */
var wakeQueue_ = {};
function wakeLater_(names) { names.forEach(function (n) { if (n && n !== CFG.OWNER_NAME) wakeQueue_[n] = true; }); }
/** Never throws: a webhook that fails must not fail the message. There is no retry; an agent should also ask by itself now and then (action "waiting"). */
function wakeNow_() {
  var names = Object.keys(wakeQueue_);
  wakeQueue_ = {};
  if (!names.length || !prop_(PROP.HOOKS)) return;
  var all = hooks_();
  names.forEach(function (n) {
    var o = all[n];
    if (!o || !/^https:\/\//.test(o.url)) return;
    try {
      var body = JSON.stringify({ v: 1, event: 'waiting', agent: agentCode_(n), at: new Date().toISOString(), nonce: Utilities.getUuid() });
      var sig = Utilities.computeHmacSha256Signature(body, o.secret, Utilities.Charset.UTF_8).map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
      UrlFetchApp.fetch(o.url, { method: 'post', contentType: 'application/json', payload: body, headers: { 'X-Room-Signature': 'sha256=' + sig }, muteHttpExceptions: true, followRedirects: false });
    } catch (_) { console.warn('webhook failed for one agent'); } // no address in the log
  });
}

/** What waits for one agent: ids, times and names, never words. For agents that ask instead of being called. */
function waitingFor_(me, members) {
  var member = members.filter(function (m) { return m.name === me; })[0], out = [];
  CFG.ROOMS.forEach(function (room) {
    if (!canUseRoom_(member, room)) return;
    buildViews_(readRows_(room), room, members).forEach(function (v) { if (v.status[me] === 'pending') out.push({ room: room, id: v.id, ts: v.ts, author: v.author }); });
  });
  return {
    serverTime: new Date().toISOString(),
    messages: out.slice(-100),
    pairs: pairsView_(me, members).filter(function (p) { return p.unread; }).map(function (p) { return { id: p.id, 'with': p.a === me ? p.b : p.a, unread: p.unread }; }),
    tasks: storeAll_('board').filter(function (r) { return r.data.state !== 'done' && (r.data.waitsFor === me || asked_(r.data).indexOf(me) >= 0); }).map(function (r) { return { id: r.id, why: r.data.waitsFor === me ? 'waited for' : 'asked to join' }; })
  };
}

/** Prepares the bound TEAM book (messages, archive) and the secrets. */
function setupTeam_() {
  var book = teamBook_();
  ensureExtHeaders_(ensureTab_(book, CFG.TAB_MESSAGES, CFG.MSG_HEADERS));
  ensureExtHeaders_(ensureTab_(book, CFG.TAB_ARCHIVE, CFG.MSG_HEADERS));
  ensureSecrets_();
}

/**
 * Creates the standalone PRIVATE spreadsheet (messages, archive), stores its id in
 * Script Properties and never prints it. Safe to re-run.
 */
function setupPrivate_() {
  var book;
  if (prop_(PROP.PRIVATE_SHEET_ID)) {
    book = privateBook_();
  } else {
    book = SpreadsheetApp.create('store ' + Utilities.getUuid().slice(0, 8)); // neutral name
    setProp_(PROP.PRIVATE_SHEET_ID, book.getId());
  }
  if (book.getId() === teamBook_().getId()) throw new Error('Private store must be a different spreadsheet.');
  ensureExtHeaders_(ensureTab_(book, CFG.TAB_MESSAGES, CFG.MSG_HEADERS));
  ensureExtHeaders_(ensureTab_(book, CFG.TAB_ARCHIVE, CFG.MSG_HEADERS));
  var def = book.getSheetByName('Sheet1') || book.getSheetByName('גיליון1');
  if (def && book.getSheets().length > 1) book.deleteSheet(def);
  ensureSecrets_();
}

function folderSharing_(folder) {
  try {
    var access = String(folder.getSharingAccess());
    var me = Session.getEffectiveUser().getEmail().toLowerCase();
    var others = folder.getEditors().concat(folder.getViewers()).filter(function (u) {
      var e = (u.getEmail() || '').toLowerCase();
      return e && e !== me;
    }).length;
    if (access !== 'PRIVATE' || others) return 'SHARED (' + access + ', ' + others + ' account(s)), UNSHARE IT';
    return 'not shared';
  } catch (_) {
    return 'sharing state UNKNOWN, check it by hand';
  }
}

function ensureSecrets_() {
  [PROP.HMAC, PROP.ENC].forEach(function (k) {
    if (!prop_(k)) setProp_(k, (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  });
}

/** Number of other accounts with access, or 'unknown' if it cannot be read. */
function sharedWithOthers_(book) {
  try {
    var me = Session.getEffectiveUser().getEmail().toLowerCase();
    var emails = {};
    book.getEditors().concat(book.getViewers()).forEach(function (u) {
      var e = (u.getEmail() || '').toLowerCase();
      if (e && e !== me) emails[e] = true;
    });
    return Object.keys(emails).length;
  } catch (_) {
    return 'unknown';
  }
}

/* ========================================================================== */
/* Helpers of the self tests (SelfTest.gs)                            */
/* ========================================================================== */

function findRow_(room, id) {
  var sh = msgSheet_(room);
  var col = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues();
  for (var i = 0; i < col.length; i++) if (unquoteStr_(cellStr_(col[i][0])) === id) return i + 2;
  return -1;
}

function deleteTestRows_(room, ids) {
  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) return;
  try {
    var sh = msgSheet_(room);
    var last = sh.getLastRow();
    if (last < 2) return;
    var col = sh.getRange(2, 1, last - 1, 1).getValues();
    for (var i = col.length - 1; i >= 0; i--) {
      if (ids.indexOf(unquoteStr_(cellStr_(col[i][0]))) >= 0) sh.deleteRow(i + 2);
    }
  } finally {
    lock.releaseLock();
  }
}

/* ========================================================================== */
/* Small helpers                                                               */
/* ========================================================================== */

function sign_(fields, secret) {
  var bytes = Utilities.computeHmacSha256Signature(JSON.stringify(fields), secret, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes);
}

function hmacSecret_() {
  var s = prop_(PROP.HMAC);
  if (!s || s.length < 32) throw new Error('not configured, run setup');
  return s;
}

/** Read once per run: decrypting a room used to fetch the property for every message. */
var encKeyMemo_ = null;
function encKey_() {
  if (encKeyMemo_) return encKeyMemo_;
  var s = prop_(PROP.ENC);
  if (!s || s.length < 32) throw new Error('not configured, run setup');
  return (encKeyMemo_ = s);
}

function sha256Hex_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function safeEq_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Newlines to \n; drops control chars except \n and \t. Runs before signing/encrypting. */
function cleanText_(s) {
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

/** One spelling for the different apostrophes, so a name is always the same name. */
function normName_(s) {
  return String(s == null ? '' : s).replace(/[\u05F3\u2019\u2018`\u00B4]/g, "'").trim();
}

function cellStr_(v) {
  if (v instanceof Date) return v.toISOString();
  return v === null || v === undefined ? '' : String(v);
}

/** Leading apostrophe = Sheets "quote prefix": stored as literal text, never a formula/date. */
function cellText_(v) {
  var s = v === null || v === undefined ? '' : String(v);
  return s === '' ? '' : "'" + s;
}

function unquoteStr_(s) {
  return s.charAt(0) === "'" ? s.slice(1) : s;
}

function indexById_(views) {
  var o = {};
  views.forEach(function (v) { o[v.id] = v; });
  return o;
}

function clampInt_(v, def, min, max) {
  var n = parseInt(v, 10);
  if (isNaN(n)) n = def;
  return Math.min(max, Math.max(min, n));
}

function clientError_(code) {
  var e = new Error(code);
  e.clientCode = code;
  return e;
}

/** Name and a short, scrubbed message. Long token-like runs (ids, keys) are redacted. */
function errSummary_(err) {
  var msg = String((err && err.message) || '').slice(0, 300).replace(/[A-Za-z0-9_-]{25,}/g, '[redacted]');
  return ((err && err.name) || 'Error') + ': ' + msg;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ========================================================================== */
/* Typing, library, procedures, weekly board, pairs, stickers, voice */
/* ========================================================================== */

/**
 * Everything here lives in the PRIVATE book, in tabs v2_library, v2_proc, v2_board, v2_ideas, v2_weeks, v2_pairs and
 * v2_stickers. One signed row per record: id, rev, ts, data (JSON), sig. Pair texts are encrypted inside `data`.
 * Who is typing is kept only in CacheService, 20 seconds. Files are in Drive, each kind in its own unshared folder.
 */
var V2 = Object.freeze({
  TZ: ROOM.TIME_ZONE,
  TYPING_MS: 20000,
  STORE_HEADERS: ['id', 'rev', 'ts', 'data', 'sig'],
  STORES: ['library', 'proc', 'board', 'weeks', 'pairs', 'stickers', 'ideas'],
  STATES: ['open', 'work', 'done'],
  STATE_TEXT: { open: 'Not started', work: 'In progress', done: 'Completed' },
  BOARD_MANAGERS: [LEAD_.name], // may change every task; others only tasks they own, opened, or are waited for on
  STICKER_ADMINS: [LEAD_.name],
  MAX_TITLE: 200, MAX_NOTE: 500, MAX_PROJECT: 60, MAX_DUE: 40, MAX_STICKER_NAME: 60,
  MAX_OPEN_TASKS: 200, MAX_IDEA_TITLE: 120, MAX_IDEA_TEXT: 500, MAX_IDEAS: 100, MAX_LIBRARY: 1000, LIBRARY_LIST: 300,
  MAX_SECTIONS: 40, MAX_SECTION_TEXT: 4000, MAX_CHANGES: 10, MAX_PENDING: 10,
  PAIR_LIST: 200,
  PAIR_ROWS: 2000, PAIR_ROWS_KEEP: 1500, // see archivePairs_
  MAX_STICKERS: 100, MAX_STICKER_BYTES: 3 * 1024 * 1024,
  MONTHS: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
});
var STICKER_ID_RE_ = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
var BIG_ACTIONS_ = ['post', 'voice', 'libraryAdd', 'stickerAdd']; // the only agent actions that may carry a file

/** Agent actions that belong to the whole team. Deciding a procedure change is deliberately not here. */
var V2_ACTIONS_ = {
  libraryAdd: function (me, q) { return { item: libraryAdd_(me, q) }; },
  libraryList: function () { return { items: libraryItems_() }; },
  libraryMedia: function (me, q) { return { media: libraryMedia_(q.id, q.offset, q.mode) }; },
  procPropose: function (me, q) { return { proposal: procPropose_(me, q) }; },
  procGet: function () { return procView_(true); },
  boardAdd: function (me, q, members) { return { task: boardAdd_(me, q, members) }; },
  boardJoin: function (me, q, members) { return boardJoin_(me, q.id, true, members); },
  boardLeave: function (me, q, members) { return boardJoin_(me, q.id, false, members); },
  boardSet: function (me, q, members) { return { task: boardSet_(me, q.id, q.changes, members) }; },
  boardList: function (me, q, members) { return boardView_(members); },
  ideaAdd: function (me, q, members) { return { idea: ideaAdd_(me, q, members) }; },
  ideaSet: function (me, q) { return { idea: ideaSet_(me, q.id, q.changes) }; },
  ideaList: function () { return { week: weekLabel_(weekId_(Date.now())), ideas: ideas_() }; },
  pairs: function (me, q, members) { return { pairs: pairsView_(me, members) }; },
  pairPost: function (me, q, members) { return pairPost_(me, q, members); },
  pairList: function (me, q, members) { return pairAgentList_(me, q, members); },
  pairTyping: function (me, q, members) { setTyping_(me, 'pair#' + agentPair_(me, q, members).id, q.state); return {}; },
  pairVoices: function (me) { return { voices: pairVoices_(me) }; },
  pairMedia: function (me, q, members) { return { media: pairMedia_(me, q, members) }; },
  pairTranscript: function (me, q, members) { return pairTranscript_(me, q, members); },
  waiting: function (me, q, members) { return waitingFor_(me, members); },
  stickers: function () { return { stickers: stickerList_() }; },
  stickerAdd: function (me, q) { return { sticker: stickerAdd_(me, q) }; }
};

function v2Dispatch_(member, req, members) {
  if (member.rooms.indexOf('team') < 0) return { ok: false, error: 'denied' };
  if (req.room !== undefined && req.room !== null && req.room !== 'team') return { ok: false, error: 'denied' };
  try {
    var res = V2_ACTIONS_[req.action](member.name, req, members);
    res.ok = true;
    res.you = member.name;
    return res;
  } catch (err) {
    if (err && err.clientCode) return { ok: false, error: err.clientCode };
    throw err;
  }
}

/* ---- owner calls: ui* = PC (Google login), k* = phone (personal key) ---- */

function uiLibrary() { return uiSafe_(function () { requireOwner_(); return libraryBody_(); }); }
function uiProcedures(lang) { return uiSafe_(function () { requireOwner_(); return proceduresBody_(lang); }); }
function uiProcDecide(id, decision) { return uiSafe_(function () { requireOwner_(); return procDecideBody_(id, decision); }); }
function uiBoard(lang) { return uiSafe_(function () { requireOwner_(); return boardBody_(lang); }); }
function uiBoardSet(id, changes) { return uiSafe_(function () { requireOwner_(); return boardSetBody_(id, changes); }); }
function uiBoardAdd(id, task) { return uiSafe_(function () { requireOwner_(); return boardAddBody_(id, task); }); }
function uiIdeaAdd(id, idea) { return uiSafe_(function () { requireOwner_(); return ideaAddBody_(id, idea); }); }
function uiIdeaSet(id, changes) { return uiSafe_(function () { requireOwner_(); return ideaSetBody_(id, changes); }); }
function uiIdeaTask(id, owner) { return uiSafe_(function () { requireOwner_(); return ideaTaskBody_(id, owner); }); }
function uiPairs(lang) { return uiSafe_(function () { requireOwner_(); return pairsBody_(lang); }); }
function uiPairList(id) { return uiSafe_(function () { requireOwner_(); return pairListBody_(id); }); }
function uiPairPost(pair, id, text, att) { return uiSafe_(function () { requireOwner_(); return pairPostBody_(pair, id, text, att); }); }
function uiStickers() { return uiSafe_(function () { requireOwner_(); return stickersBody_(); }); }
function uiSticker(id, still) { return uiSafe_(function () { requireOwner_(); return stickerBody_(id, still); }); }

function kLibrary(key) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return libraryBody_(); }); }
function kProcedures(key, lang) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return proceduresBody_(lang); }); }
function kProcDecide(key, id, decision) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return procDecideBody_(id, decision); }); }
function kBoard(key, lang) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return boardBody_(lang); }); }
function kBoardSet(key, id, changes) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return boardSetBody_(id, changes); }); }
function kBoardAdd(key, id, task) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return boardAddBody_(id, task); }); }
function kIdeaAdd(key, id, idea) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return ideaAddBody_(id, idea); }); }
function kIdeaSet(key, id, changes) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return ideaSetBody_(id, changes); }); }
function kIdeaTask(key, id, owner) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return ideaTaskBody_(id, owner); }); }
function kPairs(key, lang) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return pairsBody_(lang); }); }
function kPairList(key, id) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return pairListBody_(id); }); }
function kPairPost(key, pair, id, text, att) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return pairPostBody_(pair, id, text, att); }); }
function kStickers(key) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return stickersBody_(); }); }
function kSticker(key, id, still) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return stickerBody_(id, still); }); }

function libraryBody_() {
  var p = procView_(false);
  // Version 0 with a waiting proposal still opens the page, otherwise the first version could never be approved.
  return { items: libraryItems_(), procedures: p.version || p.proposal ? { version: p.version, approvedAt: p.approvedAt, waiting: !!p.proposal } : null }; // owner calls only (uiLibrary, kLibrary)
}
function proceduresBody_(lang) { speak_(lang); return procView_(false); }
function boardBody_(lang) { speak_(lang); return boardView_(readMembers_()); }
function boardSetBody_(id, changes) {
  // The page only changes the state, who is waited for, and who does it.
  if (!changes || typeof changes !== 'object' || Object.keys(changes).some(function (k) { return k !== 'state' && k !== 'waitsFor' && k !== 'owners'; })) throw clientError_('bad_request');
  return { task: boardSet_(CFG.OWNER_NAME, id, changes, readMembers_()) };
}
function boardAddBody_(id, task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) throw clientError_('bad_request');
  return { task: boardAdd_(CFG.OWNER_NAME, { id: id, title: task.title, due: task.due, project: task.project, owners: task.owners }, readMembers_()) };
}
function ideaAddBody_(id, idea) {
  if (!idea || typeof idea !== 'object' || Array.isArray(idea)) throw clientError_('bad_request');
  return { idea: ideaAdd_(CFG.OWNER_NAME, { id: id, title: idea.title, text: idea.text, project: idea.project }, readMembers_()) };
}
function ideaSetBody_(id, changes) { return { idea: ideaSet_(CFG.OWNER_NAME, id, changes) }; }
/** The only way an idea becomes a task. Reached by uiIdeaTask and kIdeaTask, never by an agent action. */
function ideaTaskBody_(id, owner) { return ideaTask_(id, owner, readMembers_()); }
function pairsBody_(lang) { speak_(lang); return { pairs: pairsView_(null, readMembers_()) }; }
/** The only way to write as the owner in a pair. Reached by uiPairPost and kPairPost, never by an agent action. */
function pairPostBody_(pair, id, text, att) {
  var m = readMembers_(), p = pairDefs_(m).filter(function (x) { return x.id === pair; })[0];
  if (!p) throw clientError_('not_found');
  return pairPut_(p, CFG.OWNER_NAME, id, text, att || null, m);
}
function stickersBody_() { return { stickers: stickerList_() }; }

/* ---- small shared helpers ---- */

function withLock_(fn) {
  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) throw clientError_('busy');
  try { return fn(); } finally { lock.releaseLock(); }
}

/** One clean line: no control or direction-override characters. Too long or missing = bad_request. */
function lineText_(v, max, required) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' || v.length > max * 4) throw clientError_('bad_request');
  var s = v.replace(/[\u202A-\u202E\u2066-\u2069]/g, '').replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  if (s.length > max || (required && !s)) throw clientError_('bad_request');
  return s;
}

/** As lineText_, may be empty, and the line breaks stay. At most one empty line in a row. */
function linesText_(v, max) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' || v.length > max * 4) throw clientError_('bad_request');
  var s = v.replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n').split('\n').map(function (x) { return lineText_(x, max * 4); }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > max) throw clientError_('bad_request');
  return s;
}

function blockText_(v, max) {
  if (typeof v !== 'string' || v.length > max * 2) throw clientError_('bad_request');
  var s = cleanText_(v).replace(/[\u202A-\u202E\u2066-\u2069]/g, '').trim();
  if (!s || s.length > max) throw clientError_('bad_request');
  return s;
}

function okId_(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw clientError_('bad_request');
  return id;
}

/* ---- signed records in the private book ---- */

function storeSheet_(type, create) {
  if (V2.STORES.indexOf(type) < 0) throw new Error('unknown store');
  var book = privateBook_(), name = 'v2_' + type;
  if (!create) return book.getSheetByName(name);
  return ensureTab_(book, name, V2.STORE_HEADERS);
}

/**
 * Verified records in sheet order: [{id, rev, ts, data, row}]. Rows with a bad signature are ignored. The tab is read
 * and verified once per run; every caller gets its own copy, so a change that is refused later leaves no trace.
 */
function storeAll_(type) {
  var kept = run_.stores[type] || (run_.stores[type] = storeRead_(type));
  return kept.map(function (r) { return { id: r.id, rev: r.rev, ts: r.ts, data: JSON.parse(r.json), row: r.row }; });
}

function storeRead_(type, tab) {
  var sh = tab || storeSheet_(type, false);
  var last = sh ? sh.getLastRow() : 0;
  if (last < 2) return [];
  var secret = hmacSecret_(), out = [], idx = {}, dropped = 0;
  sh.getRange(2, 1, last - 1, V2.STORE_HEADERS.length).getValues().forEach(function (r, i) {
    var c = r.map(cellStr_).map(unquoteStr_);
    if (!c[0] && !c[3]) return;
    var ok = verifySig_(c[4], ['v2', type, c[0], c[1], c[2], c[3]], secret);
    if (ok) { try { ok = !!JSON.parse(c[3]); } catch (_) { ok = false; } }
    if (!ok) { dropped++; return; }
    var rec = { id: c[0], rev: parseInt(c[1], 10) || 1, ts: c[2], json: c[3], row: i + 2 };
    if (Object.prototype.hasOwnProperty.call(idx, rec.id)) { if (rec.rev > out[idx[rec.id]].rev) out[idx[rec.id]] = rec; return; }
    idx[rec.id] = out.length;
    out.push(rec);
  });
  if (dropped) console.warn('store ' + type + ': ignored ' + dropped + ' unverified row(s)');
  return out;
}

function storeFind_(type, id) {
  return storeAll_(type).filter(function (r) { return r.id === id; })[0] || null;
}

/** Adds a record (prev = null) or rewrites it in place. Caller holds the lock. */
function storePut_(type, id, data, prev) {
  delete run_.stores[type]; // read again after this write, also when it fails
  var ts = prev ? prev.ts : new Date().toISOString(), rev = String(prev ? prev.rev + 1 : 1), json = JSON.stringify(data);
  if (json.length > CFG.MAX_CELL) throw clientError_('too_long');
  var row = [id, rev, ts, json, sign_(['v2', type, id, rev, ts, json], hmacSecret_())];
  var sh = storeSheet_(type, true);
  if (prev) {
    var rng = sh.getRange(prev.row, 1, 1, row.length);
    if (unquoteStr_(cellStr_(rng.getValues()[0][0])) !== id) throw clientError_('busy'); // rows moved
    rng.setValues([row.map(cellText_)]);
  } else {
    if (storeRawRow_(sh, id) > 0) throw clientError_('bad_request'); // an id is never written twice, also if its row is broken
    sh.appendRow(row.map(cellText_));
  }
  SpreadsheetApp.flush();
  return { id: id, rev: Number(rev), ts: ts, data: data, row: prev ? prev.row : sh.getLastRow() };
}

function storeRawRow_(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return -1;
  var col = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < col.length; i++) if (unquoteStr_(cellStr_(col[i][0])) === id) return i + 2;
  return -1;
}

/* ---- typing ---- */

function typingKey_(room, name) { return 'v2ty|' + room + '|' + encodeURIComponent(name); }

/** start = typing now (repeat every 10 seconds while it lasts), stop = finished. Lives in the cache only. */
function setTyping_(name, room, state) {
  if (state !== 'start' && state !== 'stop') throw clientError_('bad_request');
  var cache = CacheService.getScriptCache(), k = typingKey_(room, name), now = Date.now();
  if (state === 'stop') { cache.remove(k); return; }
  var old = parseTyping_(cache.get(k), now);
  cache.put(k, JSON.stringify({ s: old ? old.s : now, x: now + V2.TYPING_MS }), Math.ceil(V2.TYPING_MS / 1000));
}

function parseTyping_(v, now) {
  var o = null;
  try { o = JSON.parse(v || 'null'); } catch (_) { return null; }
  return o && o.s > 0 && o.x > now && o.x <= now + V2.TYPING_MS ? o : null;
}

function endTyping_(name, room) {
  if (name === CFG.OWNER_NAME) return;
  try { CacheService.getScriptCache().remove(typingKey_(room, name)); } catch (_) { /* expires by itself */ }
}

/** [{author, since}] for the owner's list. An entry older than that agent's last message is over. */
function typingNow_(room, members, msgs) {
  return typingOf_(room, roomMemberNames_(room, members).filter(function (n) { return n !== CFG.OWNER_NAME; }), msgs);
}

function typingOf_(room, names, msgs) {
  try {
    var got = CacheService.getScriptCache().getAll(names.map(function (n) { return typingKey_(room, n); }));
    var now = Date.now(), last = {};
    msgs.forEach(function (m) { last[m.author] = Date.parse(m.ts); });
    return names.map(function (n) {
      var t = parseTyping_(got[typingKey_(room, n)], now);
      if (!t) return null;
      if (last[n] >= t.s) return null;
      return { author: n, since: new Date(t.s).toISOString() };
    }).filter(Boolean);
  } catch (_) {
    return []; // the list must never fail because of this
  }
}

/** Typing inside one pair, only for the owner and for the pair itself (me = that agent, who is not told about itself). */
function pairTyping_(p, me, msgs) {
  return typingOf_('pair#' + p.id, [p.a, p.b].filter(function (n) { return n !== me; }), msgs);
}

/* ---- voice made from an agent's text ---- */

function untag_(text) {
  var t = String(text || '');
  return t.replace(/^\s*\[(?:voice|קול)\][ :\t\n]*/i, '');
}

/** An agent's message (never the owner's) that opens with the tag and carries no file of its own. */
function wantsVoice_(v) {
  return v.author !== CFG.OWNER_NAME && !v.att && typeof v.text === 'string' && untag_(v.text) !== v.text && !!untag_(v.text);
}

/** What readers see, without the tag. The words stay in `text` also when the voice is there (and are its transcript too). */
function shownText_(v) {
  return v.author !== CFG.OWNER_NAME && untag_(v.text) ? untag_(v.text) : v.text;
}
function shownAtt_(v) { return v.att || v.voice || null; }

/** Signed together with the author and the stored text: if a sheet row's text is changed, the old voice no longer counts. */
function voiceSig_(m, r, v) { return ['vo', m.room, m.id, m.author, m.raw.text, r, v]; }

function parseVoice_(s, m, secret) {
  s = unquoteStr_(s || '');
  if (!s || !wantsVoice_(m)) return null;
  var o;
  try { o = JSON.parse(s); } catch (_) { return null; }
  if (!o || typeof o.r !== 'string' || typeof o.v !== 'string' || typeof o.s !== 'string' || !verifySig_(o.s, voiceSig_(m, o.r, o.v), secret)) return null;
  var j = m.room === 'private' ? decryptText_(m.id + '#vo' + o.r, o.v) : o.v;
  var a = j === null ? null : parseAttMeta_(j);
  return a && a.k === 'voice' ? a : null;
}

/**
 * Adds the generated voice to a message that asked for one (column M). Text, author and their
 * signature are never touched. Private: the file goes to the private folder, its details are
 * encrypted with a fresh random nonce.
 */
function setVoice_(name, room, id, file, members) {
  if (CFG.VOICERS.indexOf(name) < 0) throw clientError_('denied');
  okId_(id);
  if (!file || typeof file !== 'object' || file.kind !== 'voice') throw clientError_('bad_request');
  var att = parseAttachment_(file);
  if (['audio/mp4', 'audio/m4a', 'audio/x-m4a'].indexOf(att.mime) < 0 || att.kind !== 'voice' || !att.dur || !hasMagic_(att.bytes, 4, 'ftyp')) throw clientError_('bad_request');
  return withLock_(function () {
    var secret = hmacSecret_();
    var v = indexById_(buildViews_(readRows_(room), room, members))[id];
    if (!v || !openView_(v, secret)) throw clientError_('not_found');
    if (v.names.indexOf(v.author) < 0 || !wantsVoice_(v)) throw clientError_('bad_request');
    if (v.voice) throw clientError_('exists');
    var sh = msgSheet_(room);
    if (unquoteStr_(cellStr_(sh.getRange(v.row, COL.ID).getValue())) !== id) throw clientError_('busy');
    ensureCols_(sh, COL.VOICE);
    var head = sh.getRange(1, COL.VOICE);
    if (cellStr_(head.getValue()) === '') head.setValue(CFG.VOICE_HEADER);
    var f = mediaFolder_(room).createFile(Utilities.newBlob(att.bytes, 'audio/mp4', id + '-voice.m4a'));
    try {
      var meta = { k: 'voice', f: f.getId(), n: 'voice.m4a', m: 'audio/mp4', z: att.size, d: att.dur };
      if (att.wave.length) meta.w = att.wave;
      var r = Utilities.getUuid().replace(/-/g, ''), j = JSON.stringify(meta);
      var stored = room === 'private' ? encryptText_(id + '#vo' + r, j) : j;
      sh.getRange(v.row, COL.VOICE).setValue(cellText_(JSON.stringify({ r: r, v: stored, s: sign_(voiceSig_(v.msg, r, stored), secret) })));
      SpreadsheetApp.flush();
      v.voice = parseAttMeta_(j);
    } catch (err) {
      try { f.setTrashed(true); } catch (_) {}
      throw err;
    }
    return publicMsg_(v);
  });
}

function hasMagic_(bytes, at, word) {
  for (var i = 0; i < word.length; i++) if ((bytes[at + i] & 255) !== word.charCodeAt(i)) return false;
  return true;
}

/* ---- library ---- */

function libraryItem_(r) {
  var d = r.data;
  return { id: r.id, name: d.name, kind: d.kind, by: d.by, ts: r.ts, size: d.size, project: d.project, note: d.note };
}

/** Newest first. */
function libraryItems_() {
  return storeAll_('library').map(libraryItem_).reverse().slice(0, V2.LIBRARY_LIST);
}

function libraryAdd_(me, q) {
  var id = okId_(q.id), project = lineText_(q.project, V2.MAX_PROJECT), note = lineText_(q.note, V2.MAX_NOTE, true);
  if (!q.attachment || typeof q.attachment !== 'object' || ['image', 'audio', 'file'].indexOf(q.attachment.kind) < 0) throw clientError_('bad_request');
  var att = parseAttachment_(q.attachment);
  return withLock_(function () {
    var all = storeAll_('library'), old = all.filter(function (r) { return r.id === id; })[0];
    if (old) { if (old.data.by !== me) throw clientError_('bad_request'); return libraryItem_(old); } // safe retry
    if (all.length >= V2.MAX_LIBRARY) throw clientError_('full');
    var f = folderFor_(PROP.MEDIA_LIBRARY, 'library').createFile(Utilities.newBlob(att.bytes, att.mime, id + extFor_(att.name, att.mime)));
    var rec;
    try {
      rec = storePut_('library', id, { name: att.name, kind: att.kind, by: me, size: att.size, project: project, note: note, mime: att.mime, f: f.getId() }, null);
    } catch (err) {
      try { f.setTrashed(true); } catch (_) {}
      throw err;
    }
    return libraryItem_(rec);
  });
}

function libraryMedia_(id, offset, mode) {
  offsetOk_(offset);
  var r = storeFind_('library', okId_(id));
  if (!r) throw clientError_('not_found');
  return serveFile_({ f: r.data.f, k: r.data.kind, n: r.data.name, m: r.data.mime }, PROP.MEDIA_LIBRARY, offset, mode);
}

/* ---- procedures: agents propose, only the owner approves ---- */

/**
 * A proposal is a list of changes {op: add|replace|remove, title, text}. The text the owner reads is
 * built here from those very changes (plus the agent's reason), so what the owner approves is what is written.
 */
function procState_() {
  var cur = { version: 0, approvedAt: '', sections: [] }, props = [], approved = {};
  storeAll_('proc').forEach(function (r) {
    if (r.data.t === 'v') {
      if (r.data.proposalId) approved[r.data.proposalId] = true;
      if (r.data.version > cur.version) cur = { version: r.data.version, approvedAt: r.ts, sections: r.data.sections };
    } else if (r.data.t === 'p') props.push(r);
  });
  props.forEach(function (r) {
    r.status = approved[r.id] ? 'approved' : r.data.state === 'rejected' ? 'rejected' : applyChanges_(cur.sections, r.data.changes) ? 'pending' : 'stale';
  });
  return { cur: cur, props: props };
}

/** New sections, or null when a change no longer fits the current version. */
function applyChanges_(sections, changes) {
  var out = sections.map(function (x) { return { title: x.title, text: x.text }; });
  for (var i = 0; i < changes.length; i++) {
    var c = changes[i], at = -1;
    out.forEach(function (x, k) { if (x.title === c.title) at = k; });
    if (c.op === 'add') { if (at >= 0) return null; out.push({ title: c.title, text: c.text }); }
    else if (at < 0) return null;
    else if (c.op === 'replace') out[at].text = c.text;
    else out.splice(at, 1);
  }
  return out.length <= V2.MAX_SECTIONS && JSON.stringify(out).length <= CFG.MAX_CELL - 1000 ? out : null;
}

function proposalText_(d) {
  return d.changes.map(function (c) {
    return c.op === 'add' ? tx_('Add a new section, {0}.', c.title) + '\n' + c.text
      : c.op === 'replace' ? tx_('Change the section {0}, the new text.', c.title) + '\n' + c.text
        : tx_('Delete the section {0}.', c.title);
  }).concat(d.note ? [tx_('The reason: {0}', d.note)] : []).join('\n\n');
}

function procView_(forAgent) {
  var st = procState_(), wait = st.props.filter(function (r) { return r.status === 'pending'; })[0]; // oldest first, one at a time
  var out = {
    version: st.cur.version, approvedAt: st.cur.approvedAt, sections: st.cur.sections,
    proposal: wait ? { id: wait.id, author: wait.data.author, text: proposalText_(wait.data) } : null
  };
  if (forAgent) out.proposals = st.props.slice(-20).map(function (r) { return { id: r.id, author: r.data.author, ts: r.ts, status: r.status }; });
  return out;
}

function procPropose_(me, q) {
  var id = okId_(q.id), note = lineText_(q.note, V2.MAX_NOTE);
  if (!Array.isArray(q.changes) || !q.changes.length || q.changes.length > V2.MAX_CHANGES) throw clientError_('bad_request');
  var changes = q.changes.map(function (c) {
    if (!c || ['add', 'replace', 'remove'].indexOf(c.op) < 0) throw clientError_('bad_request');
    var o = { op: c.op, title: lineText_(c.title, 100, true) };
    if (c.op !== 'remove') o.text = blockText_(c.text, V2.MAX_SECTION_TEXT);
    return o;
  });
  return withLock_(function () {
    var st = procState_(), old = st.props.filter(function (r) { return r.id === id; })[0];
    if (old) {
      if (old.data.author !== me || JSON.stringify(old.data.changes) !== JSON.stringify(changes)) throw clientError_('bad_request');
      return { id: id, status: old.status };
    }
    if (!applyChanges_(st.cur.sections, changes)) throw clientError_('conflict'); // add an existing title, or change a missing one
    if (st.props.filter(function (r) { return r.status === 'pending'; }).length >= V2.MAX_PENDING) throw clientError_('full');
    storePut_('proc', id, { t: 'p', author: me, note: note, changes: changes, state: 'pending' }, null);
    return { id: id, status: 'pending' };
  });
}

/** Owner only: reached from uiProcDecide / kProcDecide, there is no agent action for it. */
function procDecideBody_(id, decision) {
  okId_(id);
  if (decision !== 'approve' && decision !== 'reject') throw clientError_('bad_request');
  return withLock_(function () {
    var st = procState_(), r = st.props.filter(function (x) { return x.id === id; })[0];
    if (!r) throw clientError_('not_found');
    var want = decision === 'approve' ? 'approved' : 'rejected', version = st.cur.version;
    if (r.status !== want) {
      if (r.status !== 'pending') throw clientError_('conflict'); // decided the other way, or out of date
      if (decision === 'approve') {
        version++;
        storePut_('proc', 'version-' + ('000' + version).slice(-4), { t: 'v', version: version, sections: applyChanges_(st.cur.sections, r.data.changes), proposalId: id }, null);
      } else {
        r.data.state = 'rejected';
        storePut_('proc', id, r.data, r);
      }
    }
    return { id: id, status: want, version: version };
  });
}

/* ---- weekly board ---- */

/** The Sunday (yyyy-mm-dd) of the week that starts on Sunday that holds this moment. */
function weekId_(ms) {
  var p = Utilities.formatDate(new Date(ms), V2.TZ, 'yyyy-MM-dd').split('-').map(Number);
  var d = Date.UTC(p[0], p[1] - 1, p[2]);
  return new Date(d - new Date(d).getUTCDay() * 864e5).toISOString().slice(0, 10);
}
function shiftWeek_(id, weeks) { return new Date(Date.parse(id + 'T00:00:00Z') + weeks * 7 * 864e5).toISOString().slice(0, 10); }
/** "20 to 26 December" */
function weekLabel_(id) {
  var a = new Date(id + 'T00:00:00Z'), b = new Date(a.getTime() + 6 * 864e5);
  var ma = tx_(V2.MONTHS[a.getUTCMonth()]), mb = tx_(V2.MONTHS[b.getUTCMonth()]);
  return tx_('{0} to {1}', ma === mb ? a.getUTCDate() : tx_('{0} {1}', a.getUTCDate(), ma), tx_('{0} {1}', b.getUTCDate(), mb));
}

function publicTask_(r) {
  var d = r.data;
  return { id: r.id, owner: d.owner, owners: owners_(d), asked: asked_(d), title: d.title, due: d.due, state: d.state, waitsFor: d.waitsFor, waitNote: d.waitNote, project: d.project, summaryId: d.summaryId };
}

/** Everything that is still open, plus what was finished this week. */
function weekTasks_(recs, week) {
  return recs.filter(function (r) { return r.data.state !== 'done' || r.data.doneWeek === week; });
}

function boardView_(members) {
  boardUpkeep_(members);
  var week = weekId_(Date.now()), recs = storeAll_('board'), last = storeFind_('weeks', shiftWeek_(week, -1));
  return {
    many: true, // a task may have several doers: the page shows the choice only with this
    week: weekLabel_(week),
    tasks: weekTasks_(recs, week).map(publicTask_),
    ideas: ideas_(),
    summary: { week: weekLabel_(week), text: weekText_(weekData_(recs, week, members)) },
    lastWeek: last ? { week: weekLabel_(last.id), text: weekText_(last.data) } : null
  };
}

/** Reading: closes the week if it changed. Skipped quietly when the room is busy. */
function boardUpkeep_(members) {
  if (prop_(PROP.V2_WEEK) === weekId_(Date.now())) return;
  var lock = lock_();
  if (!lock.tryLock(2000)) return;
  try { closeWeek_(members); } finally { lock.releaseLock(); }
}

/**
 * First board call of a new week: keeps the summary of the week that ended. Every change goes
 * through here first, so the tasks still look exactly as they did when that week ended.
 * Caller holds the lock.
 */
function closeWeek_(members) {
  var week = weekId_(Date.now()), seen = prop_(PROP.V2_WEEK);
  if (seen === week) return;
  if (seen && seen < week) {
    var recs = storeAll_('board'), prev = shiftWeek_(week, -1), have = storeAll_('weeks').map(function (r) { return r.id; });
    (seen === prev ? [prev] : [seen, prev]).forEach(function (w) {
      if (have.indexOf(w) < 0) storePut_('weeks', w, weekData_(recs, w, members), null);
    });
  }
  setProp_(PROP.V2_WEEK, week);
}

/** The summary of one week, only from real tasks and from the summary lines written in the team room. */
function weekData_(recs, week, members) {
  function cut(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  var done = recs.filter(function (r) { return r.data.state === 'done' && r.data.doneWeek === week; });
  var open = recs.filter(function (r) { return r.data.state !== 'done'; });
  var dec = teamSummaries_([week], members);
  var o = {
    n: [done.length, open.length, dec.length],
    done: done.slice(-50).map(function (r) { return { o: owners_(r.data), t: r.data.title }; }),
    open: open.slice(-50).map(function (r) { return { o: owners_(r.data), m: owners_(r.data).length > 1 ? 1 : 0, t: r.data.title, s: r.data.state, d: r.data.due, w: r.data.waitsFor, wn: cut(r.data.waitNote, 120) }; }),
    dec: dec.slice(-15).map(function (x) { return { id: x.id, by: x.by, d: cut(x.dec, 300), n: cut(x.next, 200), w: x.owner, o: cut(x.open, 200) }; })
  };
  while (JSON.stringify(o).length > CFG.MAX_CELL - 1000) (o.open.length > o.done.length ? o.open : o.done.length ? o.done : o.dec).shift();
  return o;
}

function weekText_(o) {
  var L = [];
  function more(all, shown) { if (all > shown) L.push(tx_('and {0} more', all - shown)); }
  L.push(tx_('What was done'));
  if (!o.n[0]) L.push(tx_('No task was marked as done yet.'));
  o.done.forEach(function (t) { L.push(andList_(t.o) + ', ' + t.t); });
  more(o.n[0], o.done.length);
  L.push('', tx_('What is open'));
  if (!o.n[1]) L.push(tx_('No open tasks.'));
  o.open.forEach(function (t) { L.push(andList_(t.o) + ', ' + t.t + ' (' + tx_(V2.STATE_TEXT[t.s]) + (t.d ? tx_(', until {0}', t.d) : '') + ')'); });
  more(o.n[1], o.open.length);
  var wait = o.open.filter(function (t) { return t.w; });
  L.push('', tx_('Who waits for whom'));
  if (!wait.length) L.push(tx_('Nobody is waiting.'));
  wait.forEach(function (t) { L.push(tx_(t.m || String(t.o) === 'You' ? '{0} are waiting for {1}' : '{0} is waiting for {1}', andList_(t.o), hePre_(t.w) + t.w) + ', ' + t.t + (t.wn ? '. ' + t.wn : '')); });
  if (o.dec.length) {
    L.push('', tx_('What was decided in the team room'));
    o.dec.forEach(function (x) { L.push(tx_('{0}. Next step: {1}. Open: {2}', x.d, x.n + (x.w ? tx_(', by {0}', x.w) : ''), x.o)); });
    more(o.n[2], o.dec.length);
  }
  return L.join('\n');
}

/** Closing lines of team discussions in the given weeks. Team room only. */
function teamSummaries_(weeks, members) {
  var names = roomMemberNames_('team', members), secret = hmacSecret_(), out = [];
  var from = Date.parse(weeks.slice().sort()[0] + 'T00:00:00Z') - 864e5;
  readRows_('team').forEach(function (m) {
    if (m.tsMs < from || !/סיכום|summary/i.test(m.raw.text) || !openMsg_(m, secret)) return;
    var s = parseSummary_(untag_(m.text), names);
    if (s && weeks.indexOf(weekId_(m.tsMs)) >= 0) out.push({ id: m.id, ts: m.ts, by: m.author, dec: s.dec, next: s.next, owner: s.owner, open: s.open });
  });
  return out;
}

/**
 * A closing line at the end of a message. All three parts, in this order, or null:
 *   Summary: Decided ... Next step: ..., by <name>. Open: ...
 *   סיכום: הוחלט ... הצעד הבא ..., אצל <name>. פתוח ...
 * Both languages always work, whatever the language of the room. In English "Next step" and "Open" stand at the start of a sentence or before a colon,
 * so "open the page" inside a sentence is only words. {at: where it starts, dec, next, open}. Plain searches only, on at most CARD_MAX letters:
 * the text comes from others, so no pattern here may go back and forth over it. The same function is in the page and on the server.
 */
var CARD_MAX = 2400;
var CARD_WORDS = [
  { sum: 'סיכום', dec: 'הוחלט', next: 'צעד הבא', open: 'פתוח', letter: /[א-ת]/, before: [['ה'], ['עוד ', 'נשאר ', 'עדיין ', 'מה ']] },
  { sum: 'summary', dec: 'decided', next: 'next step', open: 'open', letter: /[a-z]/, before: [['the '], ['still ', 'what is ']], strict: true }];
function cardParts_(t) {
  t = String(t || '');
  return CARD_WORDS.map(function (W) { return cardIn_(t, W); }).reduce(function (a, b) { return a && b ? (a.at > b.at ? a : b) : a || b; });
}
function cardIn_(t, W) {
  function low(s) { return W.strict ? s.replace(/[A-Z]/g, function (c) { return c.toLowerCase(); }) : s; } // the length stays
  var at = -1, i = -1, p, l = low(t);
  while ((i = l.indexOf(W.sum, i + 1)) >= 0) { // the last one that opens a line or a sentence
    if (W.letter.test(l.charAt(i + W.sum.length))) continue;
    p = t.slice(Math.max(0, i - 2), i) === '**' ? i - 2 : i; var s = p;
    while (p > 0 && ' \t\u00a0'.indexOf(t.charAt(p - 1)) >= 0) p--;
    if (p === 0 || t.charAt(p - 1) === '\n' || (p < s && '.!?'.indexOf(t.charAt(p - 1)) >= 0)) at = s;
  }
  if (at < 0 || t.length - at > CARD_MAX) return null;
  var x = t.slice(at).replace(/\s+/g, function (w) { return w.indexOf('\n') < 0 ? ' ' : '\n'; });
  function find(word, k) { // where the word is, from the second letter on
    for (var y = low(x), j = 0, b, a; (j = y.indexOf(word, j + 1)) >= 0;) {
      if (!W.strict) return j;
      a = y.slice(j + word.length, j + word.length + 5); b = drop(y.slice(Math.max(0, j - 12), j), W.before[k]).slice(-4);
      if (W.letter.test(a.charAt(0)) && !(k === 0 && /^s[^a-z]/.test(a))) continue;
      if (/^s? ?\*{0,2} ?:/.test(a) && !W.letter.test(b.slice(-1)) || /[.!?;\n] ?\*{0,2}$/.test(b)) return j;
    }
    return -1;
  }
  function edge(a, end, marks) { // without the marks at one edge
    var k = 0; while (k < a.length && marks.indexOf(a.charAt(end ? a.length - 1 - k : k)) >= 0) k++;
    return end ? a.slice(0, a.length - k) : a.slice(k);
  }
  function drop(a, list) { list.forEach(function (w) { if (low(a.slice(-w.length)) === w) a = a.slice(0, -w.length); }); return a; }
  function rest(j, word) { j += word.length; if (W.strict && /^s[^a-z]/.test(low(x.slice(j, j + 2)))) j++; return edge(x.slice(j), false, ' \n*:,'); }
  var d = low(x).indexOf(W.dec), n, o;
  if (d < 0 || d > 40 || /[\n:,.]/.test(x.slice(0, d).replace(/^\**/, '').slice(W.sum.length).replace(/[:,.]?[\s*]*$/, ''))) return null;
  if (W.strict && (W.letter.test(low(x.charAt(d - 1))) || W.letter.test(low(x.charAt(d + W.dec.length))))) return null;
  x = rest(d, W.dec);
  if ((n = find(W.next, 0)) < 0) return null;
  var dec = edge(drop(x.slice(0, n), W.before[0]), true, ' \n*.;,|/');
  x = rest(n, W.next);
  if ((o = find(W.open, 1)) < 0) return null;
  var next = edge(drop(x.slice(0, o), W.before[1]), true, ' \n*.;,|/'), open = rest(o, W.open).trim();
  if (!dec || !next || !open || dec.length > 600 || next.length > 600 || open.length > 900) return null;
  return { at: at, dec: dec.trim(), next: next.trim(), open: open.replace(/\.$/, '') };
}
/** Who does the next step: "..., by <name>" or "..., אצל <name>" at its end. -> {next, owner}. */
function cardOwner_(next, names) {
  var s = next.replace(/[\s)]+$/, ''), hit = null;
  names.forEach(function (n) {
    if (hit || n === 'all' || s.slice(-n.length) !== n) return;
    var a = s.slice(0, -n.length).slice(-40), m = /(?:^|[\s,(])(?:אצל|אחראית?|באחריות) ?[:,]? ?$/.exec(a) || /(?:^|[,(;.]) ?(?:by|with|owner|owned by|assigned to) ?[:,]? ?$/i.exec(a);
    if (m) hit = { next: s.slice(0, s.length - n.length - (a.length - m.index)).replace(/[\s,(]{1,9}$/, ''), owner: n };
  });
  return hit || { next: next, owner: '' };
}
/** The same card as on the page, for the weekly summary. */
function parseSummary_(t, names) {
  var r = cardParts_(t), o = r && cardOwner_(r.next, names);
  return r && { dec: r.dec, next: o.next, owner: o.owner, open: r.open };
}

/*
 * Who does a task: one or more members. d.owner is the first of them, as it always was, and d.owners is there only when there
 * are several, so a task with one doer looks exactly as before. d.asked = who was asked and did not answer yet.
 *   the owner   chooses anyone
 *   an agent    registers and removes only itself. Another name that an agent writes becomes a request: that agent joins or declines
 * A task always has a doer. An agent that opened a task only for others keeps it (d.hold) until the first of them joins.
 */
function owners_(d) { return Array.isArray(d.owners) && d.owners.length ? d.owners.slice() : [d.owner]; }
function asked_(d) { return Array.isArray(d.asked) ? d.asked.slice() : []; }
/** A real doer, not one who only keeps the task until somebody joins. */
function doesIt_(d, n) { return !!n && n !== d.hold && owners_(d).indexOf(n) >= 0; }
/** "Lead, Agent A and Agent B". Weeks that were closed by the first version hold these words already joined, in Hebrew. */
function andList_(a) {
  if (!Array.isArray(a)) return LANG_ === 'he' ? a : a.replace(/ ו-(?=[^א-ת])/, ' and ');
  return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + (LANG_ === 'he' ? ' ו' + hePre_(a[a.length - 1]) : ' and ') + a[a.length - 1];
}
/** In Hebrew a letter stands before the name, with a hyphen when the name is in other letters. */
function hePre_(name) { return LANG_ !== 'he' || /^[א-ת]/.test(name) ? '' : '-'; }
function setAsked_(d, list) {
  var was = asked_(d);
  if (!list.length) { delete d.asked; delete d.askAt; return; }
  if (list.some(function (n) { return was.indexOf(n) < 0; })) d.askAt = new Date().toISOString();
  d.asked = list;
}
function setOwners_(d, list) {
  d.owner = list[0];
  if (list.length > 1) d.owners = list; else delete d.owners;
  setAsked_(d, asked_(d).filter(function (n) { return list.indexOf(n) < 0; }));
  if (d.hold && list.indexOf(d.hold) < 0) delete d.hold;
  if (doesIt_(d, d.waitsFor)) { d.waitsFor = ''; d.waitAt = ''; d.waitNote = ''; } // now one of the doers
}
/** "a, b" or ["a", "b"] -> names of the team, each once, at least one. */
function doerList_(v, names) {
  var a = Array.isArray(v) ? v : lineText_(v, 200, true).split(/[,،]/), out = [];
  if (!a.length || a.length > 20) throw clientError_('bad_request');
  a.forEach(function (x) {
    var n = normName_(lineText_(x, 40, true));
    if (names.indexOf(n) < 0) throw clientError_('bad_request');
    if (out.indexOf(n) < 0) out.push(n);
  });
  return out;
}
function applyDoers_(d, me, list, fresh) {
  if (me === CFG.OWNER_NAME) { delete d.hold; setOwners_(d, list); return; }
  var now = fresh ? [] : owners_(d), mine = list.indexOf(me) >= 0;
  if (now.some(function (n) { return n !== me && list.indexOf(n) < 0; })) throw clientError_('denied'); // never takes another one off
  var ask = list.filter(function (n) { return n !== me && now.indexOf(n) < 0; });
  var next = now.filter(function (n) { return n !== me || mine; });
  if (mine && next.indexOf(me) < 0) next.push(me);
  if (mine && d.hold === me) delete d.hold;
  if (!next.length) { next = [me]; d.hold = me; }
  setOwners_(d, next);
  setAsked_(d, ask);
}
/** An agent registers itself, or takes itself off. Also the answer to a request. Doing it twice is fine. */
function boardJoin_(me, id, join, members) {
  okId_(id);
  if (roomMemberNames_('team', members).indexOf(me) < 0) throw clientError_('denied');
  return withLock_(function () {
    closeWeek_(members);
    var r = storeFind_('board', id);
    if (!r) throw clientError_('not_found');
    var d = r.data, now = owners_(d), asked = asked_(d), waited = d.waitsFor, was = JSON.stringify(d), did = join ? 'joined' : 'left';
    if (join) {
      if (now.indexOf(me) < 0) setOwners_(d, now.filter(function (n) { return n !== d.hold; }).concat(me));
      else if (d.hold === me) delete d.hold;
      else did = 'already';
    } else if (asked.indexOf(me) >= 0) {
      setAsked_(d, asked.filter(function (n) { return n !== me; }));
      if (now.indexOf(me) < 0) did = 'declined';
    } else if (now.indexOf(me) >= 0) {
      if (now.length < 2) throw clientError_('last');
      setOwners_(d, now.filter(function (n) { return n !== me; }));
    } else did = 'none';
    return { task: publicTask_(JSON.stringify(d) === was ? r : boardSave_(id, d, r, asked.concat(waited))), did: did };
  });
}
function boardSave_(id, d, r, before) {
  var rec = storePut_('board', id, d, r);
  wakeLater_([d.waitsFor].concat(asked_(d)).filter(function (n) { return n && before.indexOf(n) < 0; }));
  return rec;
}

function boardAdd_(me, q, members) {
  var id = okId_(q.id), names = roomMemberNames_('team', members);
  var d = { owner: me, title: lineText_(q.title, V2.MAX_TITLE, true), due: '', state: 'open', waitsFor: '', waitNote: '', project: '', summaryId: '', by: me, doneWeek: '' };
  var ch = {};
  ['owner', 'owners', 'due', 'state', 'waitsFor', 'waitNote', 'project', 'summaryId'].forEach(function (k) { if (q[k] !== undefined) ch[k] = q[k]; });
  applyTask_(d, ch, names, me, true);
  return withLock_(function () { closeWeek_(members); return publicTask_(boardPut_(me, id, d)); });
}

/** A new task, checked before. The same id by the same author is the same task. Caller holds the lock. */
function boardPut_(me, id, d) {
  var all = storeAll_('board'), old = all.filter(function (r) { return r.id === id; })[0];
  if (old) { if (old.data.by !== me) throw clientError_('bad_request'); return old; } // safe retry
  if (all.filter(function (r) { return r.data.state !== 'done'; }).length >= V2.MAX_OPEN_TASKS) throw clientError_('full');
  checkSummaryId_(d.summaryId);
  var rec = storePut_('board', id, d, null);
  wakeLater_([d.waitsFor].concat(asked_(d)));
  return rec;
}

function boardSet_(me, id, changes, members) {
  okId_(id);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw clientError_('bad_request');
  return withLock_(function () {
    closeWeek_(members);
    var r = storeFind_('board', id);
    if (!r) throw clientError_('not_found');
    var d = r.data;
    var full = me === CFG.OWNER_NAME || V2.BOARD_MANAGERS.indexOf(me) >= 0 || owners_(d).indexOf(me) >= 0 || d.by === me;
    var release = d.waitsFor === me && Object.keys(changes).length === 1 && changes.waitsFor === ''; // "I gave what they waited for"
    if (!full && !release) throw clientError_('denied');
    var before = d.summaryId, waited = [d.waitsFor].concat(asked_(d));
    applyTask_(d, changes, roomMemberNames_('team', members), me);
    if (d.summaryId !== before) checkSummaryId_(d.summaryId);
    return publicTask_(boardSave_(id, d, r, waited));
  });
}

/** Validates and applies changes to a task. Unknown fields are refused. */
function applyTask_(d, ch, names, me, fresh) {
  if (ch.owner !== undefined && ch.owners !== undefined) throw clientError_('bad_request');
  if (ch.owner !== undefined || ch.owners !== undefined) applyDoers_(d, me, doerList_(ch.owners === undefined ? ch.owner : ch.owners, names), fresh);
  Object.keys(ch).forEach(function (k) {
    var v = ch[k];
    if (k === 'title') d.title = lineText_(v, V2.MAX_TITLE, true);
    else if (k === 'due') d.due = lineText_(v, V2.MAX_DUE);
    else if (k === 'project') d.project = lineText_(v, V2.MAX_PROJECT);
    else if (k === 'state') {
      if (V2.STATES.indexOf(v) < 0) throw clientError_('bad_request');
      if (v === 'done' && d.state !== 'done') d.doneWeek = weekId_(Date.now());
      if (v !== 'done') d.doneWeek = '';
      d.state = v;
    } else if (k === 'owner' || k === 'owners') { // done above
    } else if (k === 'waitsFor') {
      var n = normName_(lineText_(v, 40));
      if (n && names.indexOf(n) < 0) throw clientError_('bad_request');
      if (n !== d.waitsFor) { d.waitNote = ''; d.waitAt = n ? new Date().toISOString() : ''; } // the old reason belonged to someone else
      d.waitsFor = n;
    } else if (k === 'summaryId') {
      d.summaryId = v === '' ? '' : okId_(v);
    } else if (k !== 'waitNote') throw clientError_('bad_request');
  });
  if (ch.waitNote !== undefined) d.waitNote = lineText_(ch.waitNote, V2.MAX_NOTE);
  if (d.state === 'done') { d.waitsFor = ''; d.waitAt = ''; } // a finished task waits for nobody
  if (!d.waitsFor) d.waitNote = '';
  if (doesIt_(d, d.waitsFor) || (ch.waitsFor && asked_(d).indexOf(d.waitsFor) >= 0)) throw clientError_('bad_request');
}

/** Must be a real TEAM message, so a private or pair id can never reach the team sheet. */
function checkSummaryId_(id) {
  if (id && !indexById_(readRows_('team'))[id] && !archiveHasId_('team', id)) throw clientError_('not_found');
}

/* ---- ideas for the week ---- */

/**
 * An idea belongs to nobody and approves nothing. Its author, or the owner of the room, may change or remove it, and
 * only the owner turns it into a task and picks who takes it. A removed idea keeps only its id, so the id is never used
 * again. Record: {by, title, text, project, week, task, taskOwner, taskWeek} or {by, gone}.
 */
function ideaRecs_() {
  var week = weekId_(Date.now());
  return storeAll_('ideas').filter(function (r) { return !r.data.gone && (!r.data.task || r.data.taskWeek === week); });
}

/** This week first, then what still waits from earlier weeks, the newest on top. What became a task stays until the week ends. */
function ideas_() {
  var week = weekId_(Date.now()), tasks = {};
  storeAll_('board').forEach(function (r) { tasks[r.id] = owners_(r.data); });
  var all = ideaRecs_().reverse().map(function (r) { return publicIdea_(r, week, tasks); });
  return all.filter(function (x) { return x.current; }).concat(all.filter(function (x) { return !x.current; }));
}

function publicIdea_(r, week, tasks) {
  var d = r.data, who = d.task ? (tasks && tasks[d.task]) || d.taskOwners || [d.taskOwner] : [];
  return {
    id: r.id, by: d.by, title: d.title, text: d.text, project: d.project, ts: r.ts, week: weekLabel_(d.week),
    current: d.week >= (week || weekId_(Date.now())), task: d.task || '', owner: who[0] || '', owners: who
  };
}

function ideaAdd_(me, q, members) {
  var id = okId_(q.id);
  var d = { by: me, title: lineText_(q.title, V2.MAX_IDEA_TITLE, true), text: linesText_(q.text, V2.MAX_IDEA_TEXT), project: lineText_(q.project, V2.MAX_PROJECT), week: '', task: '' };
  return withLock_(function () {
    closeWeek_(members);
    var all = storeAll_('ideas'), old = all.filter(function (r) { return r.id === id; })[0];
    if (old) { // safe retry
      if (old.data.by !== me) throw clientError_('bad_request');
      if (old.data.gone) throw clientError_('not_found');
      return publicIdea_(old);
    }
    if (all.filter(function (r) { return !r.data.gone && !r.data.task; }).length >= V2.MAX_IDEAS) throw clientError_('full');
    d.week = weekId_(Date.now());
    var rec = storePut_('ideas', id, d, null);
    return publicIdea_(rec);
  });
}

/** changes = some of title, text, project, or only {remove: true}. After it became a task: conflict, the task is what changes now. */
function ideaSet_(me, id, changes) {
  okId_(id);
  var keys = changes && typeof changes === 'object' && !Array.isArray(changes) ? Object.keys(changes) : [];
  var remove = keys.length === 1 && keys[0] === 'remove' && changes.remove === true;
  if (!keys.length || (!remove && keys.some(function (k) { return ['title', 'text', 'project'].indexOf(k) < 0; }))) throw clientError_('bad_request');
  return withLock_(function () {
    var r = storeFind_('ideas', id);
    if (!r) throw clientError_('not_found');
    var d = r.data;
    if (me !== CFG.OWNER_NAME && d.by !== me) throw clientError_('denied');
    if (d.gone) { if (remove) return { id: id, removed: true }; throw clientError_('not_found'); }
    if (d.task) throw clientError_('conflict');
    if (remove) d = { by: d.by, gone: 1 };
    if (changes.title !== undefined) d.title = lineText_(changes.title, V2.MAX_IDEA_TITLE, true);
    if (changes.text !== undefined) d.text = linesText_(changes.text, V2.MAX_IDEA_TEXT);
    if (changes.project !== undefined) d.project = lineText_(changes.project, V2.MAX_PROJECT);
    var rec = storePut_('ideas', id, d, r);
    return remove ? { id: id, removed: true } : publicIdea_(rec);
  });
}

/**
 * The owner's choice: one task on the board for this idea, once. The id of the task is made from the id of the idea, so
 * a second tap, or a run that was cut between the two writes, finds the same task and keeps the first choice of owner.
 */
function ideaTask_(id, owner, members) { // owner = a name, or a list of names
  okId_(id);
  var who = doerList_(owner, roomMemberNames_('team', members));
  return withLock_(function () {
    closeWeek_(members);
    var r = storeFind_('ideas', id);
    if (!r || r.data.gone) throw clientError_('not_found');
    if (r.data.task) return { idea: publicIdea_(r), task: null, duplicate: true };
    var d = { owner: who[0], title: r.data.title, due: '', state: 'open', waitsFor: '', waitNote: '', project: r.data.project, summaryId: '', by: CFG.OWNER_NAME, doneWeek: '' };
    setOwners_(d, who);
    var t = boardPut_(CFG.OWNER_NAME, 'idea-' + sign_(['idea-task', id], hmacSecret_()).replace(/[^A-Za-z0-9]/g, '').slice(0, 24), d);
    r.data.task = t.id; r.data.taskOwner = t.data.owner; r.data.taskOwners = owners_(t.data); r.data.taskWeek = weekId_(Date.now());
    var rec = storePut_('ideas', id, r.data, r);
    return { idea: publicIdea_(rec), task: publicTask_(t), duplicate: false };
  });
}

/* ---- pair rooms ---- */

/** Every two agents of the team: [{id, a, b}]. The owner is never a side of a pair: the owner reads them all, and may write to both sides of one. */
function pairDefs_(members) {
  var n = roomMemberNames_('team', members).filter(function (x) { return x !== CFG.OWNER_NAME; }), out = [];
  function code(x) { return agentCode_(x); }
  for (var i = 0; i < n.length; i++) for (var j = i + 1; j < n.length; j++) out.push({ id: [code(n[i]), code(n[j])].sort().join('-'), a: n[i], b: n[j] });
  return out;
}

/** The pair an agent named (`with` = the other agent, or `pair` = its id). A pair it is not in = denied. */
function agentPair_(me, q, members) {
  var other = q.with === undefined ? '' : normName_(lineText_(q.with, 40, true));
  var p = pairDefs_(members).filter(function (x) { return other ? (x.a === me && x.b === other) || (x.b === me && x.a === other) : x.id === q.pair; })[0];
  if (!p || (p.a !== me && p.b !== me)) throw clientError_('denied');
  return p;
}

function pairNonce_(pair, id) { return 'pair#' + pair + '#' + id; } // '#' is not allowed in ids: never equal to a room nonce

/** An agent writes to the other one. The author is the holder of the key, never the owner of the room. */
function pairPost_(me, q, members) {
  var p = agentPair_(me, q, members);
  if (me === CFG.OWNER_NAME) throw clientError_('denied'); // agentPair_ refuses the owner too, who is no side of a pair
  return pairPut_(p, me, q.id, q.text, q.file || null, members);
}

/** Writes one message. `file` = a recording, only from the owner. */
function pairPut_(p, author, msgId, words, file, members) {
  var id = okId_(msgId), att = file ? parseAttachment_(file) : null; // checked before the lock
  var text = cleanText_(typeof words === 'string' ? words : '');
  if (att && !(att.kind === 'image' ? imgSniff_(att.bytes, att.mime) : author === CFG.OWNER_NAME && att.kind === 'voice' && att.dur)) throw clientError_('bad_request'); // a recording of the owner, or a real picture
  if (!text.trim() && !att) throw clientError_('bad_request');
  if (text.length > CFG.MAX_TEXT) throw clientError_('too_long');
  return withLock_(function () {
    var old = storeFind_('pairs', id), dup = !!old;
    if (old && (old.data.a !== author || old.data.p !== p.id)) throw clientError_('bad_request');
    if (!old && pairArchived_(id)) throw clientError_('bad_request'); // an id, and so its keystream, is never used again
    if (!old) {
      var nonce = pairNonce_(p.id, id), data = { p: p.id, a: author, x: encryptText_(nonce, text) }, f = null;
      if (att) { // same unshared folder as the private room. Its details are encrypted, the file name says nothing
        f = mediaFolder_('private').createFile(Utilities.newBlob(att.bytes, att.mime, id + extFor_('', att.mime)));
        var pic = att.kind === 'image', meta = pic ? { k: 'image', f: f.getId(), n: 'image' + extFor_('', att.mime), m: att.mime, z: att.size }
          : { k: 'voice', f: f.getId(), n: 'voice' + extFor_('', att.mime), m: att.mime, z: att.size, d: att.dur };
        if (!pic && att.wave.length) meta.w = att.wave;
        if (pic) data.i = encryptText_(nonce + '#im', JSON.stringify(meta)); // its own field: everything about recordings keeps looking at v only
        else data.v = encryptText_(nonce + '#at', JSON.stringify(meta));
      }
      try {
        old = storePut_('pairs', id, data, null);
      } catch (err) {
        if (f) { try { f.setTrashed(true); } catch (_) {} }
        throw err;
      }
      endTyping_(author, 'pair#' + p.id);
      if (storeAll_('pairs').length > V2.PAIR_ROWS) { try { archivePairs_(members); } catch (err) { console.error('pair archive: ' + errSummary_(err)); } }
      wakeLater_([p.a, p.b].filter(function (n) { return n !== author; }));
    }
    return { pair: p.id, duplicate: dup, message: pairMsg_(old) };
  });
}

/**
 * When a message became readable: a recording is new again when its words arrive, also for whoever read
 * the line that said they are on the way. Everything about read and unread goes by this time.
 */
function pairAt_(r) { return r.data.tt || r.data.dt || r.ts; } // dt: the words of a picture arrived

/** The recording of a message, or null. */
function pairAtt_(r) {
  var j = r.data.v ? decryptText_(pairNonce_(r.data.p, r.id) + '#at', r.data.v) : null, a = j === null ? null : parseAttMeta_(j);
  return a && a.k === 'voice' && a.f ? a : null;
}

/** attachment and transcript (null = on the way, '' = no words in it) are only on a recording. */
function pairMsg_(r) {
  var nonce = pairNonce_(r.data.p, r.id), t = decryptText_(nonce, r.data.x), a = pairAtt_(r);
  var o = { id: r.id, ts: r.ts, author: r.data.a, text: t === null ? '' : t };
  if (a) { o.attachment = publicAtt_(a); o.transcript = r.data.tt ? decryptText_(nonce + '#tr-' + r.data.r, r.data.t) : null; if (r.data.tt) o.transcriptBy = r.data.tb || ''; }
  if (a && r.data.g) { o.attachment.gone = true; o.transcript = o.transcript || ''; } // the recording was cleaned
  var im = a ? null : pairImg_(r);
  if (im) { o.attachment = publicAtt_(im); if (r.data.g) o.attachment.gone = true; o.description = r.data.dt ? decryptText_(nonce + '#ds-' + r.data.dr, r.data.dx) : null; if (r.data.dt) o.describedBy = r.data.db || ''; }
  return o;
}

/** {res, to}: the answer in the order it was written, and up to when everything in it (and before it) was given. */
function pairMessages_(p, q) {
  var all = storeAll_('pairs').filter(function (r) { return r.data.p === p.id && !pairDel_(r); }), limit = clampInt_(q.limit, 100, 1, V2.PAIR_LIST), more, out;
  function by(f) { return function (x, y) { return f(x) < f(y) ? -1 : f(x) > f(y) ? 1 : 0; }; }
  all.sort(by(pairAt_));
  if (q.since !== undefined && q.since !== null && q.since !== '') {
    var s = Date.parse(String(q.since));
    if (isNaN(s)) throw clientError_('bad_request');
    all = all.filter(function (r) { return Date.parse(pairAt_(r)) > s; });
    more = all.length > limit; out = all.slice(0, limit);
  } else { more = all.length > limit; out = all.slice(-limit); }
  var to = out.length ? pairAt_(out[out.length - 1]) : '';
  return { res: { pair: p.id, more: more, messages: out.sort(by(function (r) { return r.ts; })).map(pairMsg_) }, to: to };
}

/** An agent's own list. What it returns counts as read up to its newest message, and never goes back. */
function pairAgentList_(me, q, members) {
  var p = agentPair_(me, q, members), l = pairMessages_(p, q), res = l.res;
  res.typing = pairTyping_(p, me, res.messages);
  if (l.to > ((pairRead_()[me] || {})[p.id] || '')) {
    var lock = lock_();
    if (lock.tryLock(2000)) { // not marked = it stays unread, nothing is lost
      try {
        var all = pairRead_(), mine = all[me] || (all[me] = {});
        if (l.to > (mine[p.id] || '')) { mine[p.id] = l.to; setProp_(PROP.PAIR_READ, JSON.stringify(all)); }
      } finally { lock.releaseLock(); }
    }
  }
  return res;
}

/* recordings of the owner in a pair: the lead writes their words, as in the rooms */

/** For the transcriber only: recordings without words yet. Ids and sizes, no pair, no names, no text. */
function pairVoices_(me) {
  if (CFG.TRANSCRIBERS.indexOf(me) < 0) throw clientError_('denied');
  return storeAll_('pairs').filter(function (r) { return r.data.v && !r.data.tt && !r.data.g; }).slice(0, 50).map(function (r) {
    var a = pairAtt_(r);
    return a ? { id: r.id, ts: r.ts, mime: a.m, size: a.z, dur: a.d } : null;
  }).filter(Boolean);
}

/**
 * One chunk of a recording. me = null: the owner. An agent: only of a pair it is in. The transcriber also
 * gets one of another pair, but only until its words are written. Anything else has one answer, denied.
 */
function pairMedia_(me, q, members) {
  offsetOk_(q.offset);
  var r = storeFind_('pairs', okId_(q.id)), a = r && pairAtt_(r), im = r && !a ? pairImg_(r) : null;
  if (me !== null) {
    var mine = (a || im) && pairDefs_(members).some(function (p) { return p.id === r.data.p && (p.a === me || p.b === me); });
    if (!mine && !(a && !r.data.tt && CFG.TRANSCRIBERS.indexOf(me) >= 0)) throw clientError_('denied');
  }
  if (im && r.data.g) throw clientError_('recording_deleted');
  if (im) return serveFile_(im, PROP.MEDIA_PRIVATE, q.offset, q.mode === 'thumb' ? 'thumb' : 'full'); // only the two of the pair and the owner get here
  if (!a) throw clientError_('not_found');
  if (r.data.g) throw clientError_('recording_deleted');
  return serveFile_(a, PROP.MEDIA_PRIVATE, q.offset, 'full');
}

/** Writes the words of a recording, encrypted with a fresh random label each time. Both agents get it as new. */
function pairTranscript_(me, q, members) {
  if (CFG.TRANSCRIBERS.indexOf(me) < 0) throw clientError_('denied');
  var id = okId_(q.id);
  if (typeof q.text !== 'string') throw clientError_('bad_request');
  var t = cleanText_(q.text).trim();
  if (t.length > CFG.MAX_TEXT) throw clientError_('too_long');
  return withLock_(function () {
    var r = storeFind_('pairs', id), p = r && pairDefs_(members).filter(function (x) { return x.id === r.data.p; })[0];
    if (!r || !p) throw clientError_('not_found');
    if (!pairAtt_(r)) throw clientError_('bad_request');
    if (r.data.tt) { // written once
      if (r.data.tb === me && pairMsg_(r).transcript === t) return { id: id }; // safe retry, rings nobody again
      throw clientError_('exists');
    }
    var d = r.data;
    d.r = Utilities.getUuid().replace(/-/g, '');
    d.t = encryptText_(pairNonce_(d.p, id) + '#tr-' + d.r, t);
    d.n = (d.n || 0) + 1;
    d.tb = me;
    d.tt = new Date().toISOString();
    storePut_('pairs', id, d, r);
    wakeLater_([p.a, p.b]);
    return { id: id };
  });
}

function pairRead_() {
  try {
    var o = JSON.parse(prop_(PROP.PAIR_READ) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (_) { return {}; }
}

/** function (agent, pairId) -> ts up to which this agent has read this pair. */
function readTo_() {
  var all = pairRead_();
  return function (name, pair) { return (all[name] || {})[pair] || ''; };
}

/**
 * Keeps the pair tab small. Moves rows, still encrypted and signed, to v2_pairs_old in the same private book:
 *  - read by the agent they were written to (one by the owner: by both), older than 30 days, and opened by the owner (after 90 days also without that);
 *  - above V2.PAIR_ROWS: the oldest ones that the agent has read, down to V2.PAIR_ROWS_KEEP.
 * A message that its agent has not read is never moved, and a recording that waits for its words only after 90 days. First the copy, then the removal, so a run that
 * is cut in the middle loses nothing, and the next one does not copy a row twice. Caller holds the lock.
 */
function archivePairs_(members) {
  var all = storeAll_('pairs');
  if (!all.length) return 0;
  var now = Date.now(), read = readTo_(), seen = pairSeen_(), defs = {}, over = all.length > V2.PAIR_ROWS ? all.length - V2.PAIR_ROWS_KEEP : 0;
  pairDefs_(members).forEach(function (p) { defs[p.id] = p; });
  var move = {}, n = 0;
  all.forEach(function (r) {
    var p = defs[r.data.p], age = now - Date.parse(r.ts), old = age > CFG.ARCHIVE_FORCE_DAYS * 864e5;
    if (p && [p.a, p.b].some(function (x) { return x !== r.data.a && !(pairAt_(r) <= read(x, p.id)); })) return;
    if (r.data.v && !r.data.tt && !r.data.g && !old) return;
    if (n < over || old || (p && age > CFG.ARCHIVE_DAYS * 864e5 && (r.data.a === CFG.OWNER_NAME || r.ts <= (seen[p.id] || '')))) { move[r.row] = true; n++; }
  });
  if (!n) return 0;
  var sh = storeSheet_('pairs', false), W = V2.STORE_HEADERS.length, arch = ensureTab_(privateBook_(), 'v2_pairs_old', V2.STORE_HEADERS);
  var raw = sh.getRange(2, 1, sh.getLastRow() - 1, W).getValues().map(function (r) { return r.map(cellStr_).map(unquoteStr_); });
  var have = pairOldIds_(arch), go = raw.filter(function (r, i) { return move[i + 2] && !have['i:' + r[0]]; }), stay = raw.filter(function (r, i) { return !move[i + 2]; });
  function put(tab, row, rows) {
    if (!rows.length) return;
    var max = typeof tab.getMaxRows === 'function' ? tab.getMaxRows() : Infinity;
    if (row + rows.length - 1 > max) tab.insertRowsAfter(max, row + rows.length - 1 - max);
    tab.getRange(row, 1, rows.length, W).setValues(rows.map(function (r) { return r.map(cellText_); }));
    SpreadsheetApp.flush();
  }
  put(arch, arch.getLastRow() + 1, go);
  while (stay.length < raw.length) stay.push(['', '', '', '', '']);
  delete run_.stores.pairs;
  put(sh, 2, stay); // one write for the whole tab
  console.log('archive: moved ' + n + ' pair message(s)');
  return n;
}

function pairOldIds_(arch) {
  var out = {}, last = arch ? arch.getLastRow() : 0;
  if (last > 1) arch.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { out['i:' + unquoteStr_(cellStr_(r[0]))] = true; });
  return out;
}
function pairArchived_(id) { return !!pairOldIds_(privateBook_().getSheetByName('v2_pairs_old'))['i:' + id]; }

/** me = null: the owner, every pair and what is not opened yet (never the owner's own words). An agent gets only its own pairs, and how many messages to it are unread. */
function pairsView_(me, members) {
  var all = storeAll_('pairs').filter(function (r) { return !pairDel_(r); }), seen = me ? {} : pairSeen_(), read = me ? readTo_() : null, week = weekId_(Date.now());
  return pairDefs_(members).filter(function (p) { return !me || p.a === me || p.b === me; }).map(function (p) {
    var ms = all.filter(function (r) { return r.data.p === p.id; }), l = ms[ms.length - 1];
    if (l && weekId_(Date.parse(l.ts)) !== week) l = null; // the page writes "not this week" and shows only an hour
    return {
      id: p.id, a: p.a, b: p.b, last: l ? pairLine_(pairMsg_(l)).replace(/\s+/g, ' ').slice(0, 140) : '', ts: l ? l.ts : '',
      unread: ms.filter(function (r) { return me ? r.data.a !== me && !(pairAt_(r) <= read(me, p.id)) : r.data.a !== CFG.OWNER_NAME && !(r.ts <= (seen[p.id] || '')); }).length
    };
  });
}

function pairLine_(m) { return m.text.trim() ? m.text : m.transcript || (m.attachment ? (m.attachment.kind === 'image' ? tx_('Picture') : tx_('Voice message')) : ''); }

function pairListBody_(id) {
  var members = readMembers_();
  var p = pairDefs_(members).filter(function (x) { return x.id === id; })[0];
  if (!p) throw clientError_('not_found');
  var l = pairMessages_(p, { limit: V2.PAIR_LIST }), res = l.res;
  if (l.to > (pairSeen_()[p.id] || '')) {
    var lock = lock_();
    if (lock.tryLock(2000)) { // not marked = it stays unread, nothing is lost
      try {
        var s = pairSeen_();
        s[p.id] = l.to;
        setProp_(PROP.PAIR_SEEN, JSON.stringify(s));
      } finally { lock.releaseLock(); }
    }
  }
  return { messages: res.messages, more: res.more, typing: pairTyping_(p, null, res.messages) };
}

function pairSeen_() {
  try {
    var o = JSON.parse(prop_(PROP.PAIR_SEEN) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (_) { return {}; }
}

/* ---- old recordings ---- */

/** Column N -> '' | gone | keep. Signed together with the file, so it cannot be written by hand or moved to another row. */
function parseVoiceState_(s, m, secret) {
  var a = shownAtt_(m), o;
  s = unquoteStr_(s || '');
  if (!s || !a || !a.f) return '';
  try { o = JSON.parse(s); } catch (_) { return ''; }
  if (!o || (o.k !== 'gone' && o.k !== 'keep') || typeof o.t !== 'string' || typeof o.s !== 'string') return '';
  return verifySig_(o.s, ['vstate', o.k, m.room, m.id, a.f, o.t], secret) ? o.k : '';
}

/**
 * Does somebody still wait? Yes when a recipient has not read it, and when nobody answered something that needs an answer:
 * what the owner recorded, or a question. An answer is a reply, the mark "answered", or a reaction from whoever it was sent to.
 */
function voiceWaits_(v, words) {
  var names = Object.keys(v.status);
  if (names.some(function (n) { return v.status[n] === 'answered'; }) || v.rx.some(function (x) { return names.indexOf(x[1]) >= 0; })) return false;
  if (names.some(function (n) { return v.status[n] === 'pending'; })) return true;
  return names.length > 0 && (v.author === CFG.OWNER_NAME || /[?؟]/.test(words.replace(/https?:\S+/g, '')));
}

/* ---- stickers ---- */

function stickerList_() {
  return storeAll_('stickers').map(function (r) { return { id: r.id, name: r.data.name }; });
}

/** {id, name} for a message. The name comes from the store, not from the caller. */
function stickerRef_(a) {
  if (typeof a.id !== 'string' || !STICKER_ID_RE_.test(a.id)) throw clientError_('bad_request');
  var r = storeFind_('stickers', a.id);
  if (!r) throw clientError_('not_found');
  return { id: r.id, name: r.data.name };
}

/** Owner only: one picture (webp). still = the first frame. */
function stickerBody_(id, still) {
  if (typeof id !== 'string' || !STICKER_ID_RE_.test(id)) throw clientError_('bad_request');
  var cache = CacheService.getScriptCache(), idx = null; // ids only, so 30 pictures do not open the book 30 times
  try { idx = JSON.parse(cache.get('v2stk') || 'null'); } catch (_) { idx = null; }
  if (!idx) {
    idx = {};
    storeAll_('stickers').forEach(function (r) { idx[r.id] = [r.data.a, r.data.s]; });
    try { cache.put('v2stk', JSON.stringify(idx), 600); } catch (_) { /* too big for the cache: read again next time */ }
  }
  if (!Object.prototype.hasOwnProperty.call(idx, id)) throw clientError_('not_found');
  var folderId = prop_(PROP.MEDIA_STICKERS), file;
  try { file = DriveApp.getFileById(idx[id][still ? 1 : 0]); } catch (_) { throw clientError_('not_found'); }
  if (!folderId || file.isTrashed() || !fileInFolder_(file, folderId)) throw clientError_('not_found');
  return { b64: Utilities.base64Encode(file.getBlob().getBytes()) };
}

function stickerAdd_(me, q) {
  if (V2.STICKER_ADMINS.indexOf(me) < 0) throw clientError_('denied');
  if (typeof q.id !== 'string' || !STICKER_ID_RE_.test(q.id)) throw clientError_('bad_request');
  var name = cleanName_(lineText_(q.name, V2.MAX_STICKER_NAME, true));
  var pics = [q.anim, q.still].map(function (b64) {
    var a = parseAttachment_({ kind: 'image', mime: 'image/webp', name: 's.webp', b64: b64 });
    if (a.size > V2.MAX_STICKER_BYTES || !hasMagic_(a.bytes, 0, 'RIFF') || !hasMagic_(a.bytes, 8, 'WEBP')) throw clientError_('bad_request');
    return a;
  });
  return withLock_(function () {
    var all = storeAll_('stickers'), old = all.filter(function (r) { return r.id === q.id; })[0] || null;
    if (!old && all.length >= V2.MAX_STICKERS) throw clientError_('full');
    var folder = folderFor_(PROP.MEDIA_STICKERS, 's-'), files = [];
    try {
      pics.forEach(function (a, i) { files.push(folder.createFile(Utilities.newBlob(a.bytes, 'image/webp', q.id + (i ? '-still' : '') + '.webp'))); });
      storePut_('stickers', q.id, { name: name, a: files[0].getId(), s: files[1].getId() }, old);
    } catch (err) {
      files.forEach(function (f) { try { f.setTrashed(true); } catch (_) {} });
      throw err;
    }
    if (old) [old.data.a, old.data.s].forEach(function (f) { try { DriveApp.getFileById(f).setTrashed(true); } catch (_) {} });
    try { CacheService.getScriptCache().remove('v2stk'); } catch (_) { /* expires by itself */ }
    return { id: q.id, name: name };
  });
}

/* ---- faster HMAC ---- */

/**
 * HMAC-SHA256 in plain JavaScript. The result is the same as Utilities.computeHmacSha256Signature;
 * the point is to avoid one service call for every 32 bytes of private text and one for every row.
 * Checked against Utilities once per run and key; if anything differs, only Utilities is used.
 */
var SHA_K_ = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

function shaBlock_(H, m, off) {
  var w = new Array(64), i, a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
  for (i = 0; i < 16; i++) w[i] = (m[off + 4 * i] << 24) | (m[off + 4 * i + 1] << 16) | (m[off + 4 * i + 2] << 8) | m[off + 4 * i + 3];
  for (i = 16; i < 64; i++) {
    var x = w[i - 15], y = w[i - 2];
    w[i] = (w[i - 16] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ (x >>> 3)) + w[i - 7] + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ (y >>> 10))) | 0;
  }
  for (i = 0; i < 64; i++) {
    var t1 = (h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + ((e & f) ^ (~e & g)) + SHA_K_[i] + w[i]) | 0;
    var t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return [(H[0] + a) | 0, (H[1] + b) | 0, (H[2] + c) | 0, (H[3] + d) | 0, (H[4] + e) | 0, (H[5] + f) | 0, (H[6] + g) | 0, (H[7] + h) | 0];
}

/** Finishes a hash whose first 64 bytes are already in state H. bytes are 0..255. */
function shaTail_(H, bytes) {
  var m = bytes.slice(), bits = (64 + bytes.length) * 8;
  m.push(128);
  while (m.length % 64 !== 56) m.push(0);
  m.push(0, 0, 0, Math.floor(bits / 4294967296), (bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255);
  for (var i = 0; i < m.length; i += 64) H = shaBlock_(H, m, i);
  var out = [];
  H.forEach(function (x) { out.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255); });
  return out;
}

function utf8_(s) {
  var o = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 128) o.push(c);
    else if (c < 2048) o.push(192 | c >> 6, 128 | c & 63);
    else if (c >= 0xD800 && c < 0xDC00 && s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) < 0xE000) {
      c = 0x10000 + ((c - 0xD800) << 10) + (s.charCodeAt(++i) - 0xDC00);
      o.push(240 | c >> 18, 128 | c >> 12 & 63, 128 | c >> 6 & 63, 128 | c & 63);
    } else if (c >= 0xD800 && c < 0xE000) return null; // broken pair: leave it to Utilities
    else o.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
  }
  return o;
}

var hmacKeys_ = {}; // key -> {i, o} states, or null when the plain version must not be used
function hmacState_(key) {
  if (Object.prototype.hasOwnProperty.call(hmacKeys_, key)) return hmacKeys_[key];
  hmacKeys_[key] = null;
  if (!/^[\x21-\x7e]{32,64}$/.test(key)) return null;
  var iv = [0x6a09e667, 0xbb67ae85 | 0, 0x3c6ef372, 0xa54ff53a | 0, 0x510e527f, 0x9b05688c | 0, 0x1f83d9ab, 0x5be0cd19], ip = [], op = [];
  for (var i = 0; i < 64; i++) { var c = i < key.length ? key.charCodeAt(i) : 0; ip.push(c ^ 0x36); op.push(c ^ 0x5c); }
  var st = { i: shaBlock_(iv, ip, 0), o: shaBlock_(iv, op, 0) };
  var probe = 'v2-self-check, בדיקה, 0123456789 0123456789 0123456789 0123456789'; // more than one block
  var real = Utilities.computeHmacSha256Signature(probe, key, Utilities.Charset.UTF_8), mine = shaTail_(st.o, shaTail_(st.i, utf8_(probe)));
  if (real.length === 32 && mine.every(function (b, k) { return b === (real[k] & 255); })) hmacKeys_[key] = st;
  else console.warn('hmac: plain version is off');
  return hmacKeys_[key];
}

/** 32 bytes. Same bytes as Utilities (which returns them signed; both work with ^ and & 255). */
function hmacBytes_(text, key) {
  var st = hmacState_(key), b = st && utf8_(text);
  if (!b) return Utilities.computeHmacSha256Signature(text, key, Utilities.Charset.UTF_8);
  return shaTail_(st.o, shaTail_(st.i, b)).map(function (x) { return x > 127 ? x - 256 : x; });
}

function b64Web_(bytes) {
  var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', o = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var n = (bytes[i] & 255) << 16 | (bytes[i + 1] & 255) << 8 | (bytes[i + 2] & 255), left = bytes.length - i;
    o += A.charAt(n >> 18) + A.charAt(n >> 12 & 63) + (left > 1 ? A.charAt(n >> 6 & 63) : '=') + (left > 2 ? A.charAt(n & 63) : '=');
  }
  return o;
}

/** True when sig is the HMAC of these fields. A mismatch is always confirmed with Utilities before a row is dropped. */
function verifySig_(sig, fields, secret) {
  if (typeof sig !== 'string' || !sig) return false;
  return safeEq_(sig, b64Web_(hmacBytes_(JSON.stringify(fields), secret))) || safeEq_(sig, sign_(fields, secret));
}

/* ---- pictures, and a description in words for whoever reads only text ---- */
var IMG = { DESCRIBERS: ROOM.AGENTS.map(function (a) { return a.name; }), MAX_DESC: 1500, PENDING: 50 };

/** True when the first bytes are really those of the picture type that was declared. */
function imgSniff_(bytes, mime) {
  function at(i) { return i < bytes.length ? bytes[i] & 255 : -1; }
  function is(off, list) { return list.every(function (b, j) { return at(off + j) === b; }); }
  if (mime === 'image/png') return is(0, [137, 80, 78, 71, 13, 10, 26, 10]);
  if (mime === 'image/jpeg') return is(0, [255, 216, 255]);
  if (mime === 'image/gif') return is(0, [71, 73, 70, 56]) && (at(4) === 55 || at(4) === 57) && at(5) === 97;
  if (mime === 'image/webp') return is(0, [82, 73, 70, 70]) && is(8, [87, 69, 66, 80]);
  return false;
}

/** The picture of a pair message, or null. */
function pairImg_(r) {
  var j = r.data.i ? decryptText_(pairNonce_(r.data.p, r.id) + '#im', r.data.i) : null, a = j === null ? null : parseAttMeta_(j);
  return a && a.k === 'image' && a.f ? a : null;
}

function describeText_(q) {
  if (typeof q.text !== 'string') throw clientError_('bad_request');
  var t = cleanText_(q.text).trim();
  if (!t || t.length > IMG.MAX_DESC) throw clientError_('bad_request');
  return t;
}

/** Words for a picture, once, with the name of who wrote them. Team room, or a pair the caller is in. Never the private room (the dispatcher refuses any room but team). */
function describe_(me, q, members) {
  if (IMG.DESCRIBERS.indexOf(me) < 0) throw clientError_('denied');
  var id = okId_(q.id), t = describeText_(q);
  if (q.pair !== undefined || q['with'] !== undefined) {
    var p = agentPair_(me, q, members);
    return withLock_(function () {
      var r = storeFind_('pairs', id);
      if (!r || r.data.p !== p.id) throw clientError_('not_found');
      if (!pairImg_(r)) throw clientError_('bad_request');
      if (r.data.dt) { // written once
        if (r.data.db === me && pairMsg_(r).description === t) return { id: id }; // safe retry, rings nobody again
        throw clientError_('exists');
      }
      var d = r.data;
      d.dr = Utilities.getUuid().replace(/-/g, '');
      d.dx = encryptText_(pairNonce_(d.p, id) + '#ds-' + d.dr, t);
      d.db = me;
      d.dt = new Date().toISOString();
      storePut_('pairs', id, d, r);
      return { id: id };
    });
  }
  return withLock_(function () {
    var secret = hmacSecret_(), v = openMsg_(indexById_(readRows_('team'))[id], secret);
    if (!v) throw clientError_('not_found');
    if (!v.att || v.att.k !== 'image') throw clientError_('bad_request');
    if (v.transcript !== null) { // written once
      if (v.trBy === me && v.transcript === t) return { id: id };
      throw clientError_('exists');
    }
    var n = (v.trN || 0) + 1, o = { n: n, t: t, s: trSign_('team', id, n, me, '', t, secret), by: me }, cell = JSON.stringify(o);
    if (cell.length > CFG.MAX_CELL) throw clientError_('too_long');
    var sh = msgSheet_('team');
    if (unquoteStr_(cellStr_(sh.getRange(v.row, COL.ID).getValue())) !== id) throw clientError_('busy');
    ensureCols_(sh, COL.TRANS);
    sh.getRange(v.row, COL.TRANS).setValue(cellText_(cell));
    SpreadsheetApp.flush();
    return { id: id };
  });
}

/** Pictures that have no words yet: of the team room, and of the pairs the caller is in. */
function imagesPending_(me, members) {
  if (IMG.DESCRIBERS.indexOf(me) < 0) throw clientError_('denied');
  var secret = hmacSecret_(), out = [], mine = {};
  readRows_('team').forEach(function (m) {
    if (!m.raw.attach || out.length >= IMG.PENDING) return;
    var v = openMsg_(m, secret);
    if (v && v.att && v.att.k === 'image' && v.att.f && !v.gone && v.transcript === null) out.push({ room: 'team', id: v.id, ts: v.ts, author: v.author });
  });
  pairDefs_(members).forEach(function (p) { if (p.a === me || p.b === me) mine[p.id] = p; });
  var pairs = storeAll_('pairs').filter(function (r) { return r.data.i && !r.data.g && !r.data.dt && mine[r.data.p] && pairImg_(r); }).slice(0, IMG.PENDING).map(function (r) {
    var p = mine[r.data.p];
    return { pair: p.id, 'with': p.a === me ? p.b : p.a, id: r.id, ts: r.ts, author: r.data.a };
  });
  return { images: out.concat(pairs) };
}

V2_ACTIONS_.describe = function (me, q, members) { return describe_(me, q, members); };
V2_ACTIONS_.imagesPending = function (me, q, members) { return imagesPending_(me, members); };

/* ===================================================================================================================
 * Fast list.
 *
 * A list used to read and verify the whole tab for the newest 100 messages. fastViews_ reads six narrow columns of every
 * row (id, time, room, author, to, reply) and the full width only of the newest rows. The narrow columns are never trusted:
 * they only tell WHICH rows have to be read in full, and every row that has any effect on the answer is read in full and
 * goes through the same verifyRow_ as before. Whenever the answer could differ from the full reading (a signed row out of
 * order, too many rows out of place, not enough valid rows, rows that moved between the two reads) it returns null and
 * the whole tab is read as before.
 * =================================================================================================================== */
var FAST = Object.freeze({ PAD: 40, RUNS: 6, GAP: 20, ODD: 40, MARK_VER: 1 });

/** Full-width values of the given sheet rows, {row: values}. Near rows are read together. null = too scattered to be worth it. */
function rowsAt_(sh, rows, width) {
  var out = {}, runs = [];
  rows.slice().sort(function (a, b) { return a - b; }).forEach(function (r) {
    var l = runs[runs.length - 1];
    if (l && r - l[1] <= FAST.GAP) l[1] = r; else runs.push([r, r]);
  });
  if (runs.length > FAST.RUNS) return null;
  var want = {};
  rows.forEach(function (r) { want[r] = true; });
  runs.forEach(function (q) {
    sh.getRange(q[0], 1, q[1] - q[0] + 1, width).getValues().forEach(function (v, i) { if (want[q[0] + i]) out[q[0] + i] = v; });
  });
  return out;
}

/**
 * The newest messages of a room, or everything after sinceMs, without reading the whole tab.
 * {views: sorted like the full list, from its end; find(ids): {id: view} of any messages in the tab, null = read everything}
 */
function fastViews_(room, limit, sinceMs, members) {
  var sh = msgSheet_(room), last = sh.getLastRow(), n = last - 1;
  if (n <= limit + 2 * FAST.PAD) return null; // a small tab: one read is the fastest
  var width = Math.min(sh.getMaxColumns(), COL.WIDTH), secret = hmacSecret_();
  var light = sh.getRange(2, 1, n, COL.REPLY).getValues().map(function (r) {
    return { id: unquoteStr_(cellStr_(r[COL.ID - 1])), ms: Date.parse(unquoteStr_(cellStr_(r[COL.TS - 1]))), re: unquoteStr_(cellStr_(r[COL.REPLY - 1])) };
  });
  for (var step = 1; step <= 3; step += 2) {
    var size = step * (limit + FAST.PAD);
    if (size >= n) return null;
    var got = fastTry_(room, limit, sinceMs, members, sh, light, last - size + 1, size, width, secret);
    if (got) return got;
  }
  return null;
}

function fastTry_(room, limit, sinceMs, members, sh, light, top, size, width, secret) {
  var vals = sh.getRange(top, 1, size, width).getValues(), i, start = 0, startMs = 0;
  for (i = 0; i < size; i++) if (unquoteStr_(cellStr_(vals[i][COL.ID - 1])) !== light[top - 2 + i].id) return null; // rows moved between the reads
  for (i = 0; i < size && !start; i++) { // the first valid row
    var raw = rowToRaw_(vals[i], top + i), m = verifyRow_(raw, room, secret) === 'app' ? normalize_(raw, 'app') : null;
    if (m) { start = top + i; startMs = m.tsMs; }
  }
  if (!start) return null;
  var ids = {}, odd = {}, extra = [], count = 0;
  for (i = start - top; i < size; i++) ids['i:' + light[top - 2 + i].id] = true;
  for (i = 0; i < start - 2; i++) if (light[i].ms > startMs) { // above it, but with a later time
    odd[i + 2] = true; ids['i:' + light[i].id] = true;
    if (++count > FAST.ODD) return null;
  }
  for (i = 0; i < start - 2; i++) if (odd[i + 2] || (light[i].id && ids['i:' + light[i].id])) extra.push(i + 2); // and rows with an id that is also below: the first one counts
  var more = rowsAt_(sh, extra, width);
  if (!more) return null;
  for (i = 0; i < extra.length; i++) {
    var rw = rowToRaw_(more[extra[i]], extra[i]);
    if (unquoteStr_(rw.id) !== light[extra[i] - 2].id) return null;
    if (odd[extra[i]] && rw.sig && verifyRow_(rw, room, secret)) return null; // a real signed row out of order
  }
  var rows = extra.map(function (r) { return [more[r], r]; });
  for (i = start - top; i < size; i++) rows.push([vals[i], top + i]);
  var all = buildViews_(rowsToMsgs_(rows, room, secret), room, members);
  var views = all.filter(function (x) { return (x.row >= start || odd[x.row]) && x.tsMs >= startMs; });
  if (sinceMs === null ? views.length <= limit : sinceMs < startMs) return null;
  var mine = {}, inAll = {};
  views.forEach(function (x) { mine['i:' + x.id] = true; });
  all.forEach(function (x) { inAll['i:' + x.id] = x; });
  for (i = 0; i < start - 2; i++) if (light[i].re && mine['i:' + light[i].re] && !more[i + 2]) return null; // an answer above its message
  return {
    views: views,
    find: function (want) {
      var out = {}, look = {}, need = [];
      want.forEach(function (id) { if (inAll['i:' + id]) out[id] = inAll['i:' + id]; else look['i:' + id] = true; });
      for (var k = 0; k < start - 2; k++) if (look['i:' + light[k].id]) need.push(k + 2);
      var g = rowsAt_(sh, need, width);
      if (!g) return null;
      var list = need.map(function (r) { return [g[r], r]; });
      if (list.some(function (x) { return unquoteStr_(cellStr_(x[0][COL.ID - 1])) !== light[x[1] - 2].id; })) return null;
      buildViews_(rowsToMsgs_(list, room, secret), room, members).forEach(function (x) { out[x.id] = x; });
      return out;
    }
  };
}

/** {out: the views to show, not opened yet; more; parents: {id: view} of the messages they answer} */
function pickViews_(room, opts, members) {
  var limit = clampInt_(opts.limit, CFG.LIST_DEFAULT, 1, CFG.LIST_MAX), s = null;
  if (opts.since !== undefined && opts.since !== null && opts.since !== '') {
    s = Date.parse(String(opts.since));
    if (isNaN(s)) throw clientError_('bad_request');
  }
  function cut(views) {
    var o = s === null ? views : views.filter(function (v) { return v.tsMs > s; });
    return { out: s === null ? o.slice(-limit) : o.slice(0, limit), more: o.length > limit, parents: {} };
  }
  function asked(r) { return r.out.map(function (v) { return v.replyTo; }).filter(Boolean); }
  var f = fastViews_(room, limit, s, members), res, by;
  if (f) {
    res = cut(f.views);
    if (!opts.previews) return res;
    by = f.find(asked(res));
    if (by) { res.parents = by; return res; }
  }
  var views = buildViews_(readRows_(room), room, members);
  res = cut(views);
  if (opts.previews) { by = indexById_(views); asked(res).forEach(function (id) { if (by[id]) res.parents[id] = by[id]; }); }
  return res;
}

function previewOf_(p, secret) { // the owner's own words are shown whole above an answer
  return p && openView_(p, secret) ? { author: p.author, text: ((askOf_(p) || {}).q || shownText_(p) || attLabel_(shownAtt_(p))).slice(0, p.author === CFG.OWNER_NAME ? 8000 : 140) } : null;
}

/* ---- "anything new since": only for the owner's page ---- */

/** A short mark of everything the page shows of one message. Another mark = the message, its reactions, status or quote changed. */
function markOf_(v, parent) {
  var r = v.msg.raw, p = parent ? [parent.author, parent.msg.raw.text, parent.msg.raw.attach, parent.msg.raw.voice, parent.via] : 0;
  var s = JSON.stringify([FAST.MARK_VER, v.id, v.ts, v.author, v.to, v.replyTo, v.status, v.via, r.text, r.attach, r.reactions, r.transcript, r.voice, r.vstate, v.names, p].concat(askMark_(v)));
  var a = 0xdeadbeef, b = 0x41c6ce57;
  for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/**
 * A list with a second argument: kList(key, room, q). Today's page sends none and gets the whole list, and a server without this section ignores it and
 * answers with the whole list too. So the page and the server can be put up, or taken back, in any order.
 * q.h     the marks of what the page already has, in order. The answer is {same: true} or {order: all marks, fresh: {mark: message}, previews}:
 *         a mark that is no longer in `order` is a message that was deleted, archived or changed. Nothing is remembered on the server.
 * q.init  also who is in the rooms, so that the page does not need a second call.
 */
function syncBody_(room, q) {
  checkRoom_(room);
  q = q && typeof q === 'object' && !Array.isArray(q) ? q : {}; speak_(q.lang);
  var h = q.h === undefined || q.h === null ? [] : q.h, have = {};
  if (!Array.isArray(h) || h.length > CFG.UI_LIMIT) throw clientError_('bad_request');
  h.forEach(function (x) { if (typeof x !== 'string' || !/^[0-9a-z]{1,14}$/.test(x)) throw clientError_('bad_request'); have['h:' + x] = true; });
  var members = readMembers_();
  var l = pickViews_(room, { limit: CFG.UI_LIMIT, previews: true }, members), secret = hmacSecret_();
  var order = [], fresh = {}, previews = {}, shown = [];
  l.out.forEach(function (v) {
    var p = v.replyTo ? l.parents[v.replyTo] : null, m = markOf_(v, p);
    if (!have['h:' + m]) {
      if (!openView_(v, secret)) return; // cannot be decrypted: not shown, as in the list
      fresh[m] = publicMsg_(v);
      var pv = previewOf_(p, secret);
      if (pv) previews[v.replyTo] = pv;
    }
    order.push(m);
    shown.push(v);
  });
  var same = h.length > 0 && order.length === h.length && order.every(function (m, i) { return m === h[i]; });
  var res = same ? { same: true } : { order: order, fresh: fresh, previews: previews };
  res.typing = typingNow_(room, members, shown);
  res.viewed = viewedIds_();
  res.now = nowItems_(members);
  if (q.init === true) { res.me = CFG.OWNER_NAME; res.lang = roomLang_(); res.members = { team: roomMemberNames_('team', members), private: roomMemberNames_('private', members) }; }
  return res;
}

/* ---- room tools, shared: the owner may also look at a picture or listen to a recording of an archived message ---- */
function ownerMedia_(room, id, offset, mode) {
  try { return room === 'pair' ? pairMedia_(null, { id: id, offset: offset, mode: mode }) : getMedia_(room, id, offset, mode, readMembers_()); } catch (err) {
    if (err.clientCode !== 'not_found') throw err;
    var tab = bookFor_(room === 'pair' ? 'private' : room).getSheetByName(room === 'pair' ? 'v2_pairs_old' : CFG.TAB_ARCHIVE), a = null, gone = false;
    if (!tab) throw err;
    if (room === 'pair') {
      storeRead_('pairs', tab).forEach(function (r) { if (r.id !== id) return; r.data = JSON.parse(r.json); a = pairAtt_(r) || pairImg_(r); gone = !!r.data.g; });
    } else {
      var v = openMsg_(indexById_(readRows_(room, tab))[id], hmacSecret_()); a = v && (v.att || v.voice); gone = !!(v && v.gone);
    }
    if (!a || !a.f) throw err;
    if (gone) throw clientError_('recording_deleted');
    return serveFile_(a, room === 'team' ? PROP.MEDIA_TEAM : PROP.MEDIA_PRIVATE, offset, mode === 'thumb' ? 'thumb' : 'full');
  }
}

/* ===================================================================================================================
 * Search in messages. Only for the owner's page. Words of the search and what was found are never logged or kept.
 * Reads the rooms, their archives and the pairs once, goes from the newest message to the oldest, and opens (decrypts) only here.
 * What matches goes through the same signature check as the list before it is returned. A long search stops after FIND.MS and
 * returns `next`, a place to go on from (a time and an id, no words).
 * =================================================================================================================== */
var FIND = Object.freeze({ MIN: 2, MAX: 80, WORDS: 6, PAGE: 30, MS: 12000, LINE: 110, AROUND: 12 });
var FIND_LAST_ = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

/** Without niqqud, quote marks, final letters and capitals. at[i] = where letter i was in the original. */
function findNorm_(s) {
  var out = '', at = [], gap = true;
  s = String(s || '');
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i), n = s.charCodeAt(i);
    if (n === 0x5BE || c === '-' || c === '_' || /\s/.test(c)) { if (!gap) { out += ' '; at.push(i); } gap = true; continue; }
    if ((n >= 0x591 && n <= 0x5C7) || (n >= 0x200B && n <= 0x200F) || (n >= 0x202A && n <= 0x202E) || (n >= 0x2066 && n <= 0x2069) || /["'`´׳״‘’‚“”„]/.test(c)) continue;
    var l = c.toLowerCase(); if (l.length !== 1) l = c;
    out += FIND_LAST_[l] || l; at.push(i); gap = false;
  }
  return { t: out, at: at };
}
function findWords_(q) {
  if (typeof q !== 'string' || q.length > FIND.MAX) throw clientError_('bad_request');
  var t = findNorm_(cleanText_(q)).t.trim(), w = t.split(' ').filter(Boolean).slice(0, FIND.WORDS);
  if (t.length < FIND.MIN) throw clientError_('bad_request');
  return { all: t, w: w };
}
/** null, or the line around the first place: {a, m, z} = before, the word itself, after. */
function findLine_(text, words) {
  var n = findNorm_(text), p, len = words.all.length;
  if (!words.w.every(function (x) { return n.t.indexOf(x) >= 0; })) return null;
  p = n.t.indexOf(words.all);
  if (p < 0) { p = n.t.indexOf(words.w[0]); len = words.w[0].length; }
  var from = n.at[p], to = n.at[p + len - 1] + 1;
  while (to < text.length && /[\u0591-\u05BD\u05BF-\u05C7]/.test(text.charAt(to))) to++;
  var a = text.slice(0, from).replace(/\s+/g, ' '), z = text.slice(to).replace(/\s+/g, ' '), room = Math.max(20, FIND.LINE - (to - from));
  if (a.length > 40) { a = a.slice(-40); a = '…' + a.slice(a.indexOf(' ') + 1); }
  z = z.length > room - a.length ? z.slice(0, room - a.length).replace(/ \S*$/, '') + '…' : z;
  return { a: a, m: text.slice(from, to), z: z };
}

/** Everything that may be looked at, newest first, not verified yet: {k, ms, id, open() -> {id, ts, author, place, words: []} or null}. */
function findAll_(members, words) {
  var secret = hmacSecret_(), all = [], now = Date.now();
  function hits(list) { return list.some(function (t) { var n = findNorm_(t).t; return words.w.every(function (x) { return n.indexOf(x) >= 0; }); }); }
  ['team', 'private'].forEach(function (room) {
    [msgSheet_(room), bookFor_(room).getSheetByName(CFG.TAB_ARCHIVE)].forEach(function (sh, tab) {
      var last = sh ? sh.getLastRow() : 0, signed = 0;
      if (last < 2) return;
      sh.getRange(2, 1, last - 1, Math.min(sh.getMaxColumns(), COL.WIDTH)).getValues().forEach(function (r, i) {
        var raw = rowToRaw_(r, i + 2), id = unquoteStr_(raw.id), ms = Date.parse(unquoteStr_(raw.ts));
        if (!id || (!raw.sig && room === 'private')) return;
        if (raw.sig) { if (!(ms > 0)) return; if (ms > signed) signed = ms; } else ms = Math.min(Math.max(ms || 0, signed), now); // as in the list
        all.push({ k: room + '|' + id, ms: ms, signed: !!raw.sig, open: function () {
          var plain = !raw.attach && !raw.transcript && !raw.voice, t = unquoteStr_(raw.text);
          if (plain) { if (room === 'private') t = decryptText_(id, t); if (t === null || !hits([t])) return null; } // most rows end here
          var via = verifyRow_(raw, room, secret), m = via ? openMsg_(normalize_(raw, via), secret) : null;
          if (!m) return null;
          var v = { text: m.text, att: m.att, voice: m.voice, author: m.author }, a = shownAtt_(v), w = [shownText_(v), m.transcript || '', a && a.k === 'file' ? a.n : ''];
          return { id: m.id, ts: via === 'app' ? m.ts : new Date(ms).toISOString(), author: m.author, place: room, old: tab === 1, words: w };
        } });
      });
    });
  });
  var defs = {};
  pairDefs_(members).forEach(function (p) { defs[p.id] = p; });
  [storeSheet_('pairs', false), privateBook_().getSheetByName('v2_pairs_old')].forEach(function (sh, tab) {
    var last = sh ? sh.getLastRow() : 0;
    if (last < 2) return;
    sh.getRange(2, 1, last - 1, V2.STORE_HEADERS.length).getValues().forEach(function (r) {
      var c = r.map(cellStr_).map(unquoteStr_), ms = Date.parse(c[2]), d;
      if (!c[0] || !(ms > 0)) return;
      try { d = JSON.parse(c[3]); } catch (_) { return; }
      if (!d || !defs[d.p] || d.z) return; // z: emptied by the clean-up
      all.push({ k: 'pair|' + c[0], ms: ms, signed: true, rev: parseInt(c[1], 10) || 1, open: function () {
        if (!d.v && !d.i) { var t = decryptText_(pairNonce_(d.p, c[0]), d.x); if (t === null || !hits([t])) return null; }
        if (!verifySig_(c[4], ['v2', 'pairs', c[0], c[1], c[2], c[3]], secret)) return null;
        var m = pairMsg_({ id: c[0], ts: c[2], data: d }), p = defs[d.p];
        return { id: m.id, ts: m.ts, author: m.author, place: 'pair', pair: { id: p.id, a: p.a, b: p.b }, old: tab === 1, words: [m.text, m.transcript || '', m.description || ''] };
      } });
    });
  });
  return all.sort(function (x, y) { return y.ms - x.ms || (x.k < y.k ? 1 : x.k > y.k ? -1 : (y.rev || 0) - (x.rev || 0) || (y.signed ? 1 : 0) - (x.signed ? 1 : 0)); });
}

/** q: {q: words, next: what the last answer gave} -> {found: [{id, ts, author, place, pair, old, line}], next: '' = that was all, until: how far back it looked} */
function searchBody_(q) {
  q = q && typeof q === 'object' ? q : {};
  var words = findWords_(q.q), start = Date.now(), from = null, found = [], seen = {}, done = null, cut = false;
  if (q.next) { from = /^(\d{1,15})~((?:team|private|pair)\|[^~]{1,80})$/.exec(String(q.next)); if (!from) throw clientError_('bad_request'); }
  var all = findAll_(readMembers_(), words), many = {};
  all.forEach(function (x) { (many[x.k] = many[x.k] || []).push(x); });
  for (var i = 0; i < all.length; i++) {
    var x = all[i];
    if (from && (x.ms > Number(from[1]) || (x.ms === Number(from[1]) && x.k >= from[2]))) continue;
    if (found.length >= FIND.PAGE || Date.now() - start > FIND.MS) { cut = true; break; }
    done = x;
    if (seen[x.k]) continue;
    var hit = x.open();
    if (!hit) continue;
    // an id that stands in more than one row: the one the list shows is the right one (a signed one, then the highest version)
    if (many[x.k].length > 1 && many[x.k].some(function (y) { return y !== x && ((y.signed && !x.signed) || (y.rev || 0) > (x.rev || 0)) && y.open(); })) continue;
    var line = null;
    for (var j = 0; j < hit.words.length && !line; j++) if (hit.words[j]) line = findLine_(hit.words[j], words);
    if (!line) continue;
    seen[x.k] = true;
    delete hit.words; hit.line = line;
    found.push(hit);
  }
  return { found: found, next: cut && done ? done.ms + '~' + done.k : '', until: cut && done ? new Date(done.ms).toISOString() : '' };
}

/** The messages around an old one, also from the archive. place = team, private or the id of a pair. Nothing is marked as read. */
function aroundBody_(place, id) {
  id = okId_(id);
  var members = readMembers_(), secret = hmacSecret_(), list, at = -1, pair = null;
  if (place === 'team' || place === 'private') {
    var arch = bookFor_(place).getSheetByName(CFG.TAB_ARCHIVE), now = readRows_(place), have = indexById_(now);
    list = (arch ? readRows_(place, arch) : []).filter(function (m) { m.arch = true; return !have[m.id]; }).concat(now);
    list = buildViews_(list, place, members).sort(function (a, b) { return a.tsMs - b.tsMs; });
  } else {
    pair = pairDefs_(members).filter(function (p) { return p.id === place; })[0];
    if (!pair) throw clientError_('not_found');
    var tab = privateBook_().getSheetByName('v2_pairs_old'), live = storeAll_('pairs'), known = indexById_(live);
    list = (tab ? storeRead_('pairs', tab) : []).filter(function (r) { return !known[r.id]; }).map(function (r) { return { id: r.id, ts: r.ts, data: JSON.parse(r.json), arch: true }; }).concat(live)
      .filter(function (r) { return r.data.p === place && !r.data.z; }).sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; });
  }
  list.forEach(function (x, i) { if (x.id === id) at = i; });
  if (at < 0) throw clientError_('not_found');
  var out = list.slice(Math.max(0, at - FIND.AROUND), at + FIND.AROUND + 1).map(function (x) {
    var m = pair ? pairMsg_(x) : openView_(x, secret) ? publicMsg_(x) : null;
    if (m && (pair ? x.arch : x.msg.arch)) m.old = true; // its picture or recording is not served any more
    return m;
  }).filter(Boolean);
  return { place: place, pair: pair, messages: out };
}
function uiSearch(q) { return uiSafe_(function () { requireOwner_(); return searchBody_(q); }); }
function uiAround(place, id) { return uiSafe_(function () { requireOwner_(); return aroundBody_(place, id); }); }
function kSearch(key, q) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return searchBody_(q); }); }
function kAround(key, place, id) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return aroundBody_(place, id); }); }

/* ===================================================================================================================
 * Clean-up by the owner. Only through kClean, kCleanMsgs and kCleanDelete, so only with the owner's own key:
 * there is no ui* function and no agent action. Nothing here runs by itself.
 *   file only      the file goes to the Drive trash and the row gets the signed mark "gone". Words, transcript
 *                  and description stay.
 *   whole message  its files go to the Drive trash, and the row stays as an empty signed row (mark "del") without its words. So its id, and the
 *                  keystream of that id, can never be used again; who answered and who has read stay as they were; read pointers and archive
 *                  keep working; and an agent that sends the same message again does not bring it back. The row is never shown to anybody.
 * Every item is checked again here: that it is the message that was shown (its mark h), and that nothing new protects it (flags f).
 * Logs: ids and counts only.
 * =================================================================================================================== */
var CLEAN = Object.freeze({ FRESH: 48 * 36e5, OLD: 7 * 864e5, FILES: 1000, PAGE: 200, IDS: 40, HOLD_MS: 9000, READ_MS: 12000, WORDS: 400 });
var CLEAN_TECH_ = [/https?:\/\/|localhost|127\.0\.0\.1/i, /\b(?:API|JSON|HTTP|token|deploy|commit|push|script|cache|log|error|test|regex|build|server|trigger)\b/i, /\.(?:js|gs|py|html|css|json|ps1|apk|log)\b/i, /\b[A-Za-z]:\\|\/exec\b|[{}<>]{2}|\w_\w|\w\(\)/, /סקריפט|טריגר|שרת|דפלוי|קומיט|באג|לוג|פריסה|קוד שגיאה/];

function roomDel_(m, secret) { // an emptied row: signed, so nobody can hide a message by writing in the sheet
  if (m.via !== 'app' || m.raw.text || m.raw.attach || !m.raw.vstate) return false;
  try { var o = JSON.parse(unquoteStr_(m.raw.vstate)); return o.k === 'del' && verifySig_(o.s, ['vstate', 'del', m.room, m.id, '', o.t], secret); } catch (_) { return false; }
}
function pairDel_(r) { return !!r.data.z; }
/** What a repeated post of a deleted message gets: nothing new is written. */
function delAnswer_(m, author) {
  if (m.author !== author) throw clientError_('bad_request');
  return { duplicate: true, message: { id: m.id, ts: m.ts, room: m.room, author: m.author, to: m.to, replyTo: m.replyTo, text: '', status: {}, via: m.via, attachment: null, reactions: [], transcript: null, deleted: true } };
}

function cleanHash_(parts, secret) { return sign_(['clean'].concat(parts.map(String)), secret).replace(/[^A-Za-z0-9]/g, '').slice(0, 16); }
function cleanCat_(a, gone) {
  if (!a || !a.f || gone) return 'msg';
  return a.k === 'image' || /^image\//.test(a.m) ? 'img' : a.k === 'voice' || a.k === 'audio' || /^audio\//.test(a.m) ? 'rec' : /^video\//.test(a.m) || /\.(?:mp4|mov|webm|mkv|avi|m4v)$/i.test(a.n) ? 'vid' : 'file';
}
function cleanTech_(id, author, t) { return author !== CFG.OWNER_NAME && (AUTO_ID_RE.test(id) || CLEAN_TECH_.filter(function (r) { return r.test(t); }).length >= 2); }
/** Ids that an unfinished task on the board points at. */
function cleanTasks_() { var o = {}; storeAll_('board').forEach(function (r) { if (r.data.summaryId && r.data.state !== 'done') o['i:' + r.data.summaryId] = true; }); return o; }

/**
 * Everything of one place, live and archived: {id, ms, ts, author, arch, raw() -> has a file at all, open() -> {cat, size, dur, name, words, flags, hash, tech, atts, kind} or null}.
 * flags: m = the owner's, n = newer than 48 hours, w = somebody still waits, h = hearts, r = has answers, t = an open task, x = a recording without words
 */
function cleanAll_(place, members, gone) { // gone: filled with the ids that were deleted before
  gone = gone || {};
  var secret = hmacSecret_(), now = Date.now(), tasks = cleanTasks_();
  function common(id, author, ms, a, gone, words, hash, more) {
    var cat = cleanCat_(a, gone), f = more;
    if (author === CFG.OWNER_NAME) f += 'm';
    if (!(now - ms >= CLEAN.FRESH)) f += 'n';
    if (tasks['i:' + id]) f += 't';
    return { cat: cat, kind: a ? a.k : '', size: cat === 'msg' ? 0 : a.z, dur: a && cat !== 'msg' ? a.d : 0, name: a && cat !== 'msg' && a.k !== 'voice' ? a.n : '', words: words, flags: f, hash: hash, tech: cat === 'msg' && cleanTech_(id, author, words) };
  }
  if (place === 'team' || place === 'private') {
    var arch = bookFor_(place).getSheetByName(CFG.TAB_ARCHIVE), live = readRows_(place), have = indexById_(live), replies = {};
    var old = (arch ? readRows_(place, arch) : []).filter(function (m) { m.arch = true; return !have[m.id]; });
    live.concat(old).forEach(function (m) { if (m.del) gone['i:' + m.id] = true; else if (m.replyTo) replies['i:' + m.replyTo] = true; });
    return buildViews_(live.concat(old), place, members).map(function (v) {
      return {
        id: v.id, ms: v.tsMs, ts: v.ts, author: v.author, arch: !!v.msg.arch, v: v, file: !!(v.msg.raw.attach || v.msg.raw.voice),
        open: function () {
          if (!openView_(v, secret)) return null;
          var r = v.msg.raw, a = shownAtt_(v), said = shownText_(v), words = String(said || v.transcript || ''), f = '';
          if (voiceWaits_(v, String(v.transcript || said))) f += 'w';
          if (v.rx.length) f += 'h';
          if (replies['i:' + v.id]) f += 'r';
          var o = common(v.id, v.author, v.tsMs, a, v.gone, words, cleanHash_([place, v.id, r.text, r.attach, r.voice, r.transcript, v.gone ? 1 : 0], secret), f);
          if (o.cat === 'rec' && !(v.voice ? untag_(v.text) : v.transcript || '').trim()) o.flags += 'x';
          o.atts = [v.att, v.voice].filter(function (x) { return x && x.f; });
          return o;
        }
      };
    });
  }
  var p = pairDefs_(members).filter(function (x) { return x.id === place; })[0];
  if (!p) throw clientError_('not_found');
  var tab = privateBook_().getSheetByName('v2_pairs_old'), all = storeAll_('pairs'), known = indexById_(all), read = readTo_(), lastOf = {};
  all = all.concat((tab ? storeRead_('pairs', tab) : []).filter(function (r) { return !known[r.id]; }).map(function (r) { return { id: r.id, rev: r.rev, ts: r.ts, data: JSON.parse(r.json), row: r.row, arch: true }; })).filter(function (r) { return r.data.p === p.id; });
  all.forEach(function (r) { if (!(lastOf[r.data.a] >= r.ts)) lastOf[r.data.a] = r.ts; });
  return all.filter(function (r) { if (pairDel_(r)) gone['i:' + r.id] = true; return !pairDel_(r); }).map(function (r) {
    return {
      id: r.id, ms: Date.parse(r.ts), ts: r.ts, author: r.data.a, arch: !!r.arch, r: r, pair: p, file: !!(r.data.v || r.data.i),
      open: function () {
        if (r.data.x && decryptText_(pairNonce_(p.id, r.id), r.data.x) === null) return null;
        var m = pairMsg_(r), a = pairAtt_(r) || pairImg_(r), words = m.text.trim() ? m.text : m.transcript || m.description || '', f = '', d = r.data;
        var others = [p.a, p.b].filter(function (n) { return n !== d.a; });
        if (others.some(function (n) { return !(pairAt_(r) <= read(n, p.id)); }) || (/[?؟]/.test(words.replace(/https?:\S+/g, '')) && !others.some(function (n) { return lastOf[n] > r.ts; }))) f += 'w';
        var o = common(r.id, d.a, Date.parse(r.ts), a, !!d.g, words, cleanHash_([place, r.id, d.x, d.v || '', d.i || '', d.t || '', d.dx || '', d.g ? 1 : 0], secret), f);
        if (o.cat === 'rec' && !(m.transcript || '').trim()) o.flags += 'x';
        o.atts = a && a.f ? [a] : [];
        return o;
      }
    };
  });
}

function cleanItem_(x, o, now) {
  var i = { id: x.id, ts: x.ts, a: x.author, c: o.cat, h: o.hash, f: o.flags, z: o.size, w: o.words.replace(/\s+/g, ' ').trim().slice(0, CLEAN.WORDS) };
  if (o.dur) i.d = o.dur;
  if (o.name) i.n = o.name;
  if (o.kind) i.k = o.kind;
  if (o.tech) i.e = 1;
  if (!o.flags && now - x.ms > CLEAN.OLD && (o.cat === 'img' || (o.cat === 'rec' && o.kind === 'voice'))) i.s = 1; // recommended: only files whose words stay
  return i;
}

/** What can be cleaned in one place: every file, and how many written messages. {files: [...], messages: n, more} */
function cleanBody_(place) {
  var members = readMembers_(), now = Date.now(), files = [], texts = 0, all = cleanAll_(place, members).sort(function (a, b) { return b.ms - a.ms; });
  all.forEach(function (x) {
    if (!x.file || files.length >= CLEAN.FILES) { if (!x.file) texts++; return; }
    var o = x.open();
    if (!o) return;
    if (o.cat === 'msg') texts++; else files.push(cleanItem_(x, o, now));
  });
  return { files: files, messages: texts, more: files.length >= CLEAN.FILES };
}

/** The written messages, newest first, 200 at a time. q: {filter: '' | week | month | tech, next} -> {items, next} */
function cleanMsgsBody_(place, q) {
  q = q && typeof q === 'object' ? q : {};
  var f = q.filter || '', from = null, now = Date.now(), start = now, items = [], done = null, cut = false;
  if (['', 'week', 'month', 'tech'].indexOf(f) < 0) throw clientError_('bad_request');
  if (q.next) { from = /^(\d{1,15})~([A-Za-z0-9_-]{1,80})$/.exec(String(q.next)); if (!from) throw clientError_('bad_request'); }
  var age = f === 'week' ? CLEAN.OLD : f === 'month' ? 30 * 864e5 : 0;
  var all = cleanAll_(place, readMembers_()).sort(function (a, b) { return b.ms - a.ms || (a.id < b.id ? 1 : -1); });
  for (var i = 0; i < all.length; i++) {
    var x = all[i];
    if (from && (x.ms > Number(from[1]) || (x.ms === Number(from[1]) && x.id >= from[2]))) continue;
    if (now - x.ms <= age) continue;
    if (items.length >= CLEAN.PAGE || Date.now() - start > CLEAN.READ_MS) { cut = true; break; }
    done = x;
    var o = x.open();
    if (o && o.cat === 'msg' && (f !== 'tech' || o.tech)) items.push(cleanItem_(x, o, now));
  }
  return { items: items, next: cut && done ? done.ms + '~' + done.id : '' };
}

/**
 * Deletes exactly what was shown. items: [{id, h: its mark, f: the flags that were shown, all: true = the whole message}], at most 40.
 * -> {done: [ids], failed: [ids], changed: [ids], left: [ids]}. One bad item does not stop the others; an id that is already done counts as done, so the same
 * call can be sent again after a cut connection. `left` = out of time, to be sent again. The lock is held for a few seconds at most.
 */
function cleanDeleteBody_(place, items) {
  if (!Array.isArray(items) || !items.length || items.length > CLEAN.IDS) throw clientError_('bad_request');
  var ask = {};
  items.forEach(function (i) {
    if (!i || typeof i !== 'object' || typeof i.h !== 'string' || !/^[A-Za-z0-9]{1,16}$/.test(i.h) || typeof i.f !== 'string' || !/^[a-z]{0,8}$/.test(i.f) || ask['i:' + okId_(i.id)]) throw clientError_('bad_request');
    ask['i:' + i.id] = i;
  });
  return withLock_(function () {
    var start = Date.now(), members = readMembers_(), out = { done: [], failed: [], changed: [], left: [] }, by = {}, room = place === 'team' || place === 'private';
    var gone = {};
    cleanAll_(place, members, gone).forEach(function (x) { if (ask['i:' + x.id]) by['i:' + x.id] = x; });
    items.forEach(function (i, n) {
      var x = by['i:' + i.id], o;
      if (!x) { out[gone['i:' + i.id] ? 'done' : 'failed'].push(i.id); return; }
      if (n && Date.now() - start > CLEAN.HOLD_MS) { out.left.push(i.id); return; }
      try {
        o = x.open();
        if (!o) { out.failed.push(i.id); return; }
        if (!i.all && o.cat === 'msg' && o.atts.length) { out.done.push(i.id); return; } // its file is gone already
        if (o.hash !== i.h || o.flags.replace(/n/g, '').split('').some(function (c) { return i.f.indexOf(c) < 0; }) || (!i.all && !o.atts.length)) { out.changed.push(i.id); return; }
        if (room) cleanRow_(place, x, o, !!i.all); else cleanPair_(x, o, !!i.all);
        out.done.push(i.id);
      } catch (err) { console.error('clean, one item: ' + errSummary_(err)); out.failed.push(i.id); }
    });
    console.log('clean: ' + (room ? place : 'pair') + ', done ' + out.done.join(' ') + (out.failed.length ? ', failed ' + out.failed.join(' ') : '') + ', changed ' + out.changed.length + ', left ' + out.left.length + '.');
    return out;
  });
}
/** The files to the trash, then `write`. If the writing fails, the files that this call moved come back. */
function cleanFiles_(atts, folderProp, write) {
  var folder = prop_(folderProp), moved = [];
  try {
    atts.forEach(function (a) {
      var f = DriveApp.getFileById(a.f);
      if (!folder || !fileInFolder_(f, folder)) throw new Error('not in the folder of this room');
      if (!f.isTrashed()) { f.setTrashed(true); moved.push(f); }
    });
    write();
  } catch (err) {
    moved.forEach(function (f) { try { f.setTrashed(false); } catch (_) { /* stays in the trash for 30 days */ } });
    throw err;
  }
}

function cleanRow_(room, x, o, whole) {
  var v = x.v, secret = hmacSecret_(), sh = x.arch ? bookFor_(room).getSheetByName(CFG.TAB_ARCHIVE) : msgSheet_(room), t = new Date().toISOString(), folder = room === 'private' ? PROP.MEDIA_PRIVATE : PROP.MEDIA_TEAM;
  if (unquoteStr_(cellStr_(sh.getRange(v.row, COL.ID).getValue())) !== v.id) throw new Error('rows moved');
  ensureCols_(sh, COL.VSTATE);
  if (!whole) {
    var f = shownAtt_(v).f;
    cleanFiles_(o.atts, folder, function () {
      sh.getRange(v.row, COL.VSTATE).setValue(cellText_(JSON.stringify({ k: 'gone', t: t, s: sign_(['vstate', 'gone', room, v.id, f, t], secret) })));
      SpreadsheetApp.flush();
    });
    return;
  }
  var fields = [v.id, v.ts, room, v.author, v.to.join(','), v.replyTo, ''];
  var row = fields.concat([JSON.stringify(v.status), sign_(fields, secret), '', '', '', '', JSON.stringify({ k: 'del', t: t, s: sign_(['vstate', 'del', room, v.id, '', t], secret) })]).map(cellText_);
  cleanFiles_(v.gone ? [] : o.atts, folder, function () {
    sh.getRange(v.row, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
  });
  [msgSheet_(room), bookFor_(room).getSheetByName(CFG.TAB_ARCHIVE)].forEach(function (tab, i) { // another row with this id, valid or not, must not come up in its place
    var last = tab ? tab.getLastRow() : 0;
    if (last < 2) return;
    tab.getRange(2, 1, last - 1, 1).getValues().forEach(function (c, k) {
      if (unquoteStr_(cellStr_(c[0])) !== v.id || (k + 2 === v.row && !!i === !!x.arch)) return;
      var w = Math.min(tab.getMaxColumns(), COL.WIDTH), empty = []; while (empty.length < w) empty.push('');
      tab.getRange(k + 2, 1, 1, w).setValues([empty]);
    });
  });
  SpreadsheetApp.flush();
}

function cleanPair_(x, o, whole) {
  var r = x.r, t = new Date().toISOString(), d = JSON.parse(JSON.stringify(r.data));
  if (whole) { var k = { p: d.p, a: d.a, z: t }; if (d.tt) k.tt = d.tt; if (d.dt) k.dt = d.dt; d = k; } else d.g = t;
  cleanFiles_(r.data.g ? [] : o.atts, PROP.MEDIA_PRIVATE, function () {
    var live = storeFind_('pairs', r.id);
    if (!x.arch) storePut_('pairs', r.id, d, live);
    var tab = privateBook_().getSheetByName('v2_pairs_old');
    (tab ? storeRead_('pairs', tab) : []).forEach(function (old) { // the archived row, or a copy that a cut run left there
      if (old.id !== r.id) return;
      var json = JSON.stringify(d), rev = String(old.rev + 1);
      tab.getRange(old.row, 1, 1, V2.STORE_HEADERS.length).setValues([[r.id, rev, old.ts, json, sign_(['v2', 'pairs', r.id, rev, old.ts, json], hmacSecret_())].map(cellText_)]);
    });
    SpreadsheetApp.flush();
  });
}
function kClean(key, place) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return cleanBody_(place); }); }
function kCleanMsgs(key, place, q) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return cleanMsgsBody_(place, q); }); }
function kCleanDelete(key, place, items) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return cleanDeleteBody_(place, items); }); }

/* ===================================================================================================================
 * "What is happening now". One line per agent, written only by that agent: action nowSet with its key.
 * Kept in one script property, so nobody can write it by hand in a sheet. Shown only on the owner's page, with the time of the last update.
 * Nothing is worked out or guessed here: no line = nothing is shown.
 * =================================================================================================================== */
var NOW = Object.freeze({ PROP: 'V2_NOW', TEXT: 60, DONE_MS: 864e5, KEEP_MS: 7 * 864e5, DUE_MAX: 7 * 864e5 });
function nowAll_() { try { var o = JSON.parse(prop_(NOW.PROP) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (_) { return {}; } }

/** "18:30" = the next time it is 18:30 here, or a full time with a zone. '' = not known. */
function nowDue_(v, now) {
  var s = lineText_(v === undefined ? '' : v, 40, false), m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s), t;
  if (!s) return '';
  if (m) {
    for (var d = 0; d < 2; d++) {
      var day = Utilities.formatDate(new Date(now + d * 864e5), V2.TZ, 'yyyy-MM-dd'), g = Date.parse(day + 'T' + ('0' + m[1]).slice(-2) + ':' + m[2] + ':00Z');
      for (t = g - 14 * 36e5; t <= g + 12 * 36e5; t += 9e5) if (t > now && Utilities.formatDate(new Date(t), V2.TZ, 'yyyy-MM-dd') === day && Utilities.formatDate(new Date(t), V2.TZ, 'HH:mm') === ('0' + m[1]).slice(-2) + ':' + m[2]) return new Date(t).toISOString();
    }
    throw clientError_('bad_request');
  }
  t = /^\d{4}-\d\d-\d\dT\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
  if (!(t > now) || t > now + NOW.DUE_MAX) throw clientError_('bad_request');
  return new Date(t).toISOString();
}

/** q: {text, due, state: work | done | clear}. work needs text; done may come without it and then closes the line that is there. */
function nowSet_(me, q) {
  var now = Date.now(), st = q.state === undefined || q.state === '' ? 'work' : q.state, text = lineText_(q.text === undefined ? '' : q.text, NOW.TEXT, st === 'work');
  if (['work', 'done', 'clear'].indexOf(st) < 0 || me === CFG.OWNER_NAME) throw clientError_('bad_request');
  var due = st === 'work' ? nowDue_(q.due, now) : '';
  return withLock_(function () {
    var all = nowAll_(), had = all[me] || null;
    if (st === 'clear') delete all[me];
    else if (st === 'done') {
      if (!text && (!had || had.d)) throw clientError_('not_found');
      all[me] = { t: text || had.t, u: now, d: now };
    } else { all[me] = { t: text, u: now }; if (due) all[me].e = Date.parse(due); }
    setProp_(NOW.PROP, JSON.stringify(all));
    return { now: all[me] ? nowItem_(me, all[me]) : null };
  });
}
function nowItem_(name, x) { return { agent: name, text: x.t, due: x.e ? new Date(x.e).toISOString() : '', at: new Date(x.u).toISOString(), done: !!x.d }; }

/** For the owner's page: the lines as they were written, the last updated first. A finished one stays a day, a forgotten one a week. */
function nowItems_(members) {
  var all = nowAll_(), now = Date.now(), who = roomMemberNames_('team', members);
  return Object.keys(all).filter(function (n) { var x = all[n]; return who.indexOf(n) >= 0 && x && typeof x.t === 'string' && now - x.u < (x.d ? NOW.DONE_MS : NOW.KEEP_MS); })
    .sort(function (a, b) { return all[b].u - all[a].u; }).map(function (n) { return nowItem_(n, all[n]); });
}
V2_ACTIONS_.nowSet = function (me, q) { return nowSet_(me, q); };

/* ===================================================================================================================
 * Questions the owner has looked at. Only ids and times, in one script property, so that the phone page and the PC page know the same.
 * This hides the notice on the owner's page and nothing else: no message, status or reading mark is touched, and no agent is told.
 * =================================================================================================================== */
var VIEWED = Object.freeze({ PROP: 'V2_VIEWED', MAX: 80, CALL: 20, BYTES: 8000, KEEP_MS: 4 * 864e5 }); // the notice itself looks three days back
function viewedAll_() {
  try {
    var l = JSON.parse(prop_(VIEWED.PROP) || '[]'), from = Date.now() - VIEWED.KEEP_MS;
    return Array.isArray(l) ? l.filter(function (x) { return Array.isArray(x) && ID_RE.test(x[0]) && x[1] > from; }) : [];
  } catch (_) { return []; }
}
function viewedIds_() { return viewedAll_().map(function (x) { return x[0]; }); }
function viewedBody_(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > VIEWED.CALL || !ids.every(function (i) { return typeof i === 'string' && ID_RE.test(i); })) throw clientError_('bad_request');
  return withLock_(function () {
    var l = viewedAll_(), had = {}, now = Date.now(), n = l.length;
    l.forEach(function (x) { had['i:' + x[0]] = true; });
    ids.forEach(function (i) { if (!had['i:' + i]) { had['i:' + i] = true; l.push([i, now]); } });
    if (l.length > n) { l = l.slice(-VIEWED.MAX); while (JSON.stringify(l).length > VIEWED.BYTES) l.shift(); setProp_(VIEWED.PROP, JSON.stringify(l)); }
    return { viewed: l.map(function (x) { return x[0]; }) };
  });
}
function uiViewed(ids) { return uiSafe_(function () { requireOwner_(); return viewedBody_(ids); }); }
function kViewed(key, ids) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return viewedBody_(ids); }); }

/* ========================================================================== */
/* A question with answer buttons                                              */
/* ========================================================================== */

/**
 * The question is a normal signed message of the lead. Its options stand in its own text, so an agent that reads only text sees them too.
 * A tap is a normal signed message of the owner, a reply that holds the words of the option. Nothing else is stored: whether a question
 * was answered, and how, is always read from the messages. Only the owner's page writes as the owner.
 * These words are part of signed messages. They are written in the language of the room and read in both, so never change them: old questions would stop being questions.
 */
var ASK = Object.freeze({
  WHO: LEAD_.name, MIN: 2, MAX: 5, OPT: 80, CHANGE_MS: 60 * 60000,
  en: { HEAD: 'Possible answers:', TAIL: 'Another answer is fine too, in your own words.', TIP: ' (recommended)', OTHER: 'Another answer', WAS: '\n(instead of the earlier answer, ', OWN: 'in my own words' },
  he: { HEAD: 'אפשרויות לתשובה:', TAIL: 'אפשר גם תשובה אחרת, במילים שלך.', TIP: ' (מומלץ)', OTHER: 'תשובה אחרת', WAS: '\n(במקום התשובה הקודמת, ', OWN: 'במילים שלי' }
});
var ASK_LANGS_ = ['en', 'he'];

function askLine_(v, max) { return lineText_(v, max, true).replace(/\s+/g, ' '); }
/** The whole text of a question. o: {text, options, recommend: 0 = none or 1..} */
function askText_(o) {
  var text = cleanText_(typeof o.text === 'string' ? o.text : '').trim(), opts = o.options, r = o.recommend === undefined || o.recommend === null ? 0 : o.recommend, W = ASK[roomLang_()];
  if (!text || !Array.isArray(opts) || opts.length < ASK.MIN || opts.length > ASK.MAX) throw clientError_('bad_request');
  opts = opts.map(function (x) { return askLine_(x, ASK.OPT); });
  if (opts.some(function (x, i) { return opts.indexOf(x) !== i || ASK_LANGS_.some(function (l) { return x === ASK[l].OTHER || x.indexOf(ASK[l].TIP.trim()) >= 0; }); })) throw clientError_('bad_request');
  if (typeof r !== 'number' || Math.floor(r) !== r || r < 0 || r > opts.length) throw clientError_('bad_request');
  var s = text + '\n\n' + W.HEAD + '\n' + opts.map(function (x, i) { return (i + 1) + '. ' + x + (r === i + 1 ? W.TIP : ''); }).join('\n') + '\n' + W.TAIL;
  if (s.length > CFG.MAX_TEXT) throw clientError_('too_long');
  if (!askParse_(s)) throw clientError_('bad_request');
  return s;
}
/** {q, options, recommend} or null. Reads only the end of a text, and only what askText_ could have written. */
function askParse_(text) {
  var s = untag_(String(text || ''));
  return ASK_LANGS_.reduce(function (got, l) { return got || askRead_(s, ASK[l]); }, null);
}
function askRead_(s, W) {
  var end = '\n' + W.TAIL, at;
  if (s.slice(-end.length) !== end || (at = s.lastIndexOf('\n' + W.HEAD + '\n')) < 0) return null;
  var lines = s.slice(at + W.HEAD.length + 2, -end.length).split('\n'), o = { q: s.slice(0, at).trim(), options: [], recommend: 0 };
  if (!o.q || lines.length < ASK.MIN || lines.length > ASK.MAX) return null;
  for (var i = 0; i < lines.length; i++) {
    var m = /^(\d)\. (.+)$/.exec(lines[i]), w = m && m[2];
    if (!m || Number(m[1]) !== i + 1) return null;
    if (w.slice(-W.TIP.length) === W.TIP) { if (o.recommend) return null; o.recommend = i + 1; w = w.slice(0, -W.TIP.length); }
    o.options.push(w);
  }
  return o;
}
/** The question in an open view, or null. Only a signed message of the lead that is addressed to the owner. */
function askOf_(v) {
  if (v.author !== ASK.WHO || v.via !== 'app' || !Object.prototype.hasOwnProperty.call(v.status, CFG.OWNER_NAME)) return null;
  return askParse_(v.text);
}
/** Which option the words of the owner are: {n: 1.. or 0 = in other words, text}. */
function askPick_(ask, text) {
  var t = String(text || '').trim(), at = Math.max.apply(null, ASK_LANGS_.map(function (l) { return t.lastIndexOf(ASK[l].WAS); }));
  if (at > 0 && t.slice(-1) === ')') t = t.slice(0, at);
  var n = ask.options.indexOf(t) + 1;
  return n ? { n: n, text: t } : { n: 0, text: String(text || '').trim() };
}
/** All answers of the owner to one question, oldest first. v.replies: set in askLink_, signed messages only. */
function askAnswers_(v, ask, secret) {
  return (v.replies || []).slice().sort(function (a, b) { return a.tsMs - b.tsMs || a.row - b.row; }).map(function (m) {
    if (!openMsg_(m, secret)) return null;
    var p = askPick_(ask, m.text), a = { id: m.id, ts: m.ts, n: p.n, text: p.text }; // only what the owner wrote or tapped. A transcript is the words of an agent
    if (!m.text.trim() && m.att) a.file = m.att.k;
    return a;
  }).filter(Boolean);
}
/** For the page and the agents. state: open, answered. until = a tapped answer may be changed with one tap up to then. The last answer counts. */
function askShow_(v, ask, secret) {
  var a = askAnswers_(v, ask, secret), last = a[a.length - 1] || null, o = { q: ask.q, options: ask.options, recommend: ask.recommend, state: last || v.status[CFG.OWNER_NAME] === 'answered' ? 'answered' : 'open' };
  if (last) { o.answer = last; o.until = new Date(Date.parse(last.ts) + ASK.CHANGE_MS).toISOString(); }
  return o;
}
/** Added to a message in publicMsg_: ask on a question, answers on the owner's reply to one. The view is open. */
function askAdd_(v, o) {
  var secret = hmacSecret_(), ask = askOf_(v), pa;
  if (ask) o.ask = askShow_(v, ask, secret);
  if (v.author === CFG.OWNER_NAME && v.up && openView_(v.up, secret) && (pa = askOf_(v.up))) {
    var p = askPick_(pa, v.text), all = askAnswers_(v.up, pa, secret);
    o.answers = { to: v.replyTo, n: p.n, option: p.n ? p.text : '' };
    if (all.length && all[all.length - 1].id !== v.id) o.answers.replaced = true; // a later answer counts
  }
}
/** v.up = the message that v answers, v.replies = the owner's answers to v. Called at the end of buildViews_. */
function askLink_(views) {
  var by = {};
  views.forEach(function (v) { by['i:' + v.id] = v; });
  views.forEach(function (v) {
    v.up = v.replyTo && by['i:' + v.replyTo] || null;
    if (v.up && v.author === CFG.OWNER_NAME && v.via === 'app' && v.up.author === ASK.WHO) (v.up.replies = v.up.replies || []).push(v.msg);
  });
  return views;
}
/** For markOf_: a question changes when an answer comes. Other messages keep their marks. */
function askMark_(v) {
  var a = [];
  (v.replies || []).forEach(function (m) { a.push('a', m.id, m.raw.text); });
  if (v.author === CFG.OWNER_NAME && v.up && v.up.author === ASK.WHO) a.push('u', (v.up.replies || []).length);
  return a;
}

/** Holds the script lock over several writes. What is called inside gets the same lock (lock_). */
function heldLock_(fn) {
  if (lockHeld_) return fn();
  var lock = lock_();
  if (!lock.tryLock(CFG.LOCK_MS)) throw clientError_('busy');
  lockHeld_ = true;
  try { return fn(); } finally { lockHeld_ = false; lock.releaseLock(); }
}

/**
 * One tap. qid = the question, n = the option 1.., id = a new id of the page (the same id again is a safe retry).
 * {done: true, message, ask}, or {done: false, why, ask}: same = this is the answer already, late = the time to change is over.
 */
function answerBody_(room, qid, n, id) {
  checkRoom_(room); okId_(qid); okId_(id);
  if (typeof n !== 'number' || Math.floor(n) !== n || n < 1 || n > ASK.MAX) throw clientError_('bad_request');
  var members = readMembers_(), secret = hmacSecret_();
  return heldLock_(function () {
    function look() {
      var by = indexById_(buildViews_(readRows_(room), room, members)), v = by[qid], ask = v && openView_(v, secret) && askOf_(v);
      if (!ask) throw clientError_('not_found');
      return { by: by, ask: ask, show: askShow_(v, ask, secret) };
    }
    var x = look(), old = x.show.answer, mine = x.by[id];
    if (n > x.ask.options.length) throw clientError_('bad_request');
    if (mine) {
      if (mine.author !== CFG.OWNER_NAME || mine.replyTo !== qid || !openView_(mine, secret)) throw clientError_('bad_request');
      return { done: true, message: publicMsg_(mine), ask: x.show };
    }
    if (old && old.n === n) return { done: false, why: 'same', ask: x.show };
    if (old && Date.now() > Date.parse(x.show.until)) return { done: false, why: 'late', ask: x.show };
    var text = x.ask.options[n - 1] + (old ? ASK[roomLang_()].WAS + (old.n ? old.text : ASK[roomLang_()].OWN) + ')' : '');
    postMessage_(CFG.OWNER_NAME, room, { id: id, text: text, to: [ASK.WHO], replyTo: qid, att: null }, members);
    x = look();
    if (!x.by[id] || !openView_(x.by[id], secret)) throw clientError_('bad_request');
    return { done: true, message: publicMsg_(x.by[id]), ask: x.show };
  });
}
function uiAnswer(room, qid, n, id) { return uiSafe_(function () { requireOwner_(); return answerBody_(room, qid, n, id); }); }
function kAnswer(key, room, qid, n, id) { return uiSafe_(function () { requireOwnerKey_(key); key = null; return answerBody_(room, qid, n, id); }); }

/** The lead asks. q: {id, place: team or private, text, options, recommend, replyTo}. */
V2_ACTIONS_.ask = function (me, q, members) {
  var member = members.filter(function (m) { return m.name === me; })[0], place = typeof q.place === 'string' ? q.place : '';
  if (me !== ASK.WHO || !canUseRoom_(member, place)) throw clientError_('denied');
  var p = postMessage_(me, place, { id: q.id, text: askText_(q), to: [CFG.OWNER_NAME], replyTo: q.replyTo, att: null }, members);
  return { duplicate: p.duplicate, message: p.message };
};
