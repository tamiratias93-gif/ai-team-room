(function () {
  'use strict';

  var POLL_MS = 10000, POLL_AFTER_SEND = 5000, POLL_TYPING = 3000, PEEK_MS = 60000, STUCK_MS = 45000;
  var MODE = ROOM_CONFIG.mode;
  var FLAGS = {"library": true, "board": true, "pairs": true, "stickers": true}; // the places in the menu
  var IMG_HERO = '{{img:hero.webp}}';
  var KEY = '';
  var WAITS = 'הצעה מחכה לאישורך', LATER = 'נשמר כאן, יישלח לבד ברגע שאפשר.';
  var LABEL = { pending: 'ממתין', read: 'נקרא', answered: 'נענה' };
  var MAX_FILE = 10 * 1024 * 1024;
  var MAX_REC_SEC = 180;
  var NS = '';                 // storage prefix: empty in the real room, own names in a trial page
  var CACHE_KEY = 'roomTeam1', CACHE_MAX = 60, CACHE_DAYS = 14;
  var QUICK = ['❤️', '👍', '😂', '😮', '🙏'], SEED = ['👏', '🎉', '🔥', '💪', '👌', '😍', '🤔', '🎬', '🎵', '👀'];
  var IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  var DOT = 'M40 14a36 36 0 1 1 0 72a36 36 0 1 1 0-72z', HALF = 'M40 14a36 36 0 0 1 0 72z'; // empty, half or full: sent, read, answered
  var D = document.documentElement.dataset;
  var FINE_POINTER = !!(window.matchMedia && window.matchMedia('(pointer:fine)').matches);
  var $ = function (id) { return document.getElementById(id); };
  var T = $('text'), L = $('list'), BOX = $('msgs');

  /* ---------- server ---------- */

  // RUN(): google.script.run, but ui* calls go to k* with the owner's phone key in key mode.
  function RUN() {
    var r = google.script.run, o = {};
    o.withSuccessHandler = function (f) { r = r.withSuccessHandler(f); return o; };
    o.withFailureHandler = function (f) { r = r.withFailureHandler(f); return o; };
    ["Init", "List", "Post", "MarkRead", "React", "Media", "Library", "Procedures", "ProcDecide", "Board", "BoardSet", "BoardAdd", "IdeaAdd", "IdeaSet", "IdeaTask", "Pairs", "PairList", "PairPost", "Search", "Around", "Clean", "CleanMsgs", "CleanDelete", "Viewed", "Answer", "Stickers", "Sticker"].forEach(function (n) {
      o['ui' + n] = function () {
        var a = Array.prototype.slice.call(arguments);
        return MODE === 'owner' ? r['ui' + n].apply(r, a) : r['k' + n].apply(r, [KEY].concat(a));
      };
    });
    return o;
  }
  function loadKey(done) {
    if (MODE === 'owner') { done(); return; }
    try { KEY = localStorage.getItem(NS + 'roomKey') || ''; } catch (_) {}
    google.script.url.getLocation(function (loc) {
      var hs = String((loc && loc.hash) || '').replace(/^#/, '');
      var m = /(?:^|&)p=([A-Za-z0-9_-]{32,256})/.exec(hs);
      if (hs) { try { google.script.history.replace(null, {}, ''); } catch (_) {} } // no code left in the URL
      if (!m) { done(); return; }
      google.script.run
        .withSuccessHandler(function (r) {
          KEY = r.key;
          try { localStorage.setItem(NS + 'roomKey', KEY); } catch (_) {}
          done();
        })
        .withFailureHandler(function () { setNet('הקוד כבר נוצל או פג תוקף. צריך קוד חדש מהמחשב.'); if (KEY) done(); else { S.noAccess = true; render(); } })
        .kPair(m[1]);
    });
  }

  var S = {
    me: '', room: 'team', view: null, pair: null, // pair = the open pair of agents the owner writes to
    members: { team: [], private: [] },
    cache: { team: [], private: [] }, previews: { team: {}, private: {} }, sig: { team: '', private: '' },
    loaded: { team: false, private: false }, noAccess: false,
    typing: { team: [], private: [] }, lastOk: 0, fastSince: 0, sentAt: 0,
    fl: {}, inited: false, again: false, timer: null, peekAt: 0, // fl: room -> when its list was asked for
    to: { team: 'all', private: '' }, prevTo: null, reply: null, att: null, draft: { team: null, private: null },
    outbox: [], marking: {}, toBottom: true, fresh: 0, pop: '', rxHold: {}, wi: 0,
    media: {}, loading: {}, failed: {},
    player: { key: '', audio: null, dur: 0 },
    aside: null, pairText: {}, pairEnd: false, asking: false, rec: null, spin: 0, tapAt: 0, prop: false, pre: {}, listMs: 0, back: 0, resending: false
  };

  /* ---------- small helpers ---------- */

  /** One Hebrew letter anywhere makes it a Hebrew text. "auto" alone looks only at the first letter, so "QA מוכן" would open from the left. */
  function dirOf(t) { return /[\u05D0-\u05EA\uFB1D-\uFB4F]/.test(t) ? 'rtl' : 'auto'; }
  /** DOM builder. Strings become text nodes, never HTML. */
  function h(tag, a) {
    var e = document.createElement(tag);
    for (var k in a || {}) {
      var v = a[k];
      if (v == null || (v === false && !/^aria/.test(k))) continue;
      if (k === 'on') e.addEventListener('click', v);
      else if (k === 'cls') e.className = v;
      else if (k === 'style') e.style.cssText = v; // CSSOM, so the page needs no 'unsafe-inline'
      else e.setAttribute(k, v);
    }
    if (tag === 'button') e.type = 'button';
    for (var i = 2; i < arguments.length; i++) [].concat(arguments[i]).forEach(function (c) { if (c != null && c !== false) e.append(c); });
    if (a && a.dir === 'auto') e.dir = dirOf(e.textContent);
    return e;
  }
  /** Fixed drawings of ours only, never message content. */
  function svg(vb, inner, cls) { var t = document.createElement('template'); t.innerHTML = '<svg viewBox="' + vb + '" class="' + (cls || '') + '" aria-hidden="true">' + inner + '</svg>'; return t.content.firstChild; }
  function ico(p) { return svg('0 0 24 24', p, 'i'); }
  function playIcon() { return svg('0 0 24 28', '<path d="M5 4v20l16-10z"/>'); }
  /**
   * The picture of a member. You and "everybody" have fixed drawings. An agent gets a plain shape with the first letter of
   * the last word of its name; the shape goes by its place in the list, so two agents look different also without colour.
   * Own pictures: ROOM_CONFIG.avatars = { "Agent A": "data:image/webp;base64,..." } (a data: address, or a file beside the phone page).
   */
  var AV = [['#1F4FA3', '<circle cx="24" cy="24" r="20"/>'], ['#6B3FA0', '<rect x="5" y="5" width="38" height="38" rx="11"/>'], ['#0E6A76', '<path d="M21 5.500Q24 3.500 27 5.500L40 13Q43 15 43 18V30Q43 33 40 35L27 42.500Q24 44.500 21 42.500L8 35Q5 33 5 30V18Q5 15 8 13Z"/>'], ['#8A4B08', '<rect x="8" y="8" width="32" height="32" rx="8" transform="rotate(45 24 24)"/>'], ['#8F2D56', '<path d="M24 4a20 20 0 0 1 20 20v13a7 7 0 0 1-7 7H11a7 7 0 0 1-7-7V24A20 20 0 0 1 24 4z"/>']];
  function tok(n) {
    if (n === 'all' || n === S.me) return svg('0 0 48 48', '<use href="#t-' + (n === 'all' ? 'all' : 'own') + '"/>', 'tok');
    var own = (ROOM_CONFIG.avatars || {})[n];
    if (own) return h('span', { cls: 'tok ic full', 'aria-hidden': 'true' }, h('img', { src: own, alt: '' }));
    var i = Math.max(0, others('team').indexOf(n)), a = AV[i % AV.length], s = svg('0 0 48 48', '<g fill="' + a[0] + '">' + a[1] + '</g><text x="24" y="31.500" text-anchor="middle" font-size="21" font-weight="600" fill="#FFFFFF"></text>', 'tok');
    s.lastChild.textContent = String(n).trim().split(/\s+/).pop().charAt(0).toUpperCase(); // text, never markup
    return s;
  }
  var X = {
    dots: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    img: '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M5 18l5-5 3 3 3-3 4 4"/>',
    reply: '<path d="M14 5l6 6-6 6M20 11h-9a7 7 0 0 0-7 7v1"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    speak: '<path d="M4 9.5v5h3.5L12 18.500V5.500L7.500 9.500z"/><path d="M15.500 9a4.200 4.200 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>',
    quiet: '<path d="M4 9.500v5h3.500L12 18.500V5.500L7.500 9.500zM16 10l4 4M20 10l-4 4"/>',
    look: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>',
    more: '<rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><circle cx="16.75" cy="16.75" r="3.25"/>'
  };
  function store(k, v) { k = NS + k; try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) {} return null; }
  var NOCON = 'אין חיבור כרגע, מנסה שוב', netAt = 0;
  function setNet(t) { $('net').textContent = t || ''; netAt = Date.now(); }
  /** A list came. The notice about the connection goes at once, another line stays long enough to be read. */
  function netOk() { var t = $('net').textContent; if (t && (t === NOCON || Date.now() - netAt > 6000)) setNet(''); }
  function newId() {
    if (window.crypto && crypto.randomUUID) return 'tm-' + crypto.randomUUID();
    var a = new Uint8Array(16); crypto.getRandomValues(a);
    return 'tm-' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  var TZ = ROOM_CONFIG.timeZone || undefined; // undefined = the zone of this device
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: TZ }); }
  function dayKey(d) { return new Date(d).toLocaleDateString('en-CA', { timeZone: TZ }); }
  function dayName(ts) {
    var k = dayKey(ts);
    if (k === dayKey(Date.now())) return 'היום';
    if (k === dayKey(Date.now() - 864e5)) return 'אתמול';
    return new Date(ts).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
  }
  function fmtDur(sec) { sec = Math.max(0, Math.round(sec || 0)); return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2); }
  function fmtSize(n) { return !(n > 0) ? '' : n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function attLabel(a) {
    if (!a) return '';
    if (a.kind === 'voice') return 'הודעה קולית' + (a.dur ? ' ' + fmtDur(a.dur) : '');
    if (a.kind === 'image') return 'תמונה';
    if (a.kind === 'sticker') return 'מדבקה' + (a.name ? ', ' + a.name : '');
    return a.name || 'קובץ';
  }
  function label(m) { return m.ask && m.ask.q || m.text || attLabel(m.attachment); }
  function toName(n) { return n === 'all' ? 'לכולם' : pfx('ל', n); }
  /** "לכולם", "ל-Lead" : who hears this. Always on screen while typing and while recording. */
  function toLine(room, to) { var n = to === 'all' ? 'לצוות' : toName(to); return room === 'private' ? (to === 'all' ? 'פרטי' : 'פרטי, ' + n) : n; }
  function pairTo(p) { return toName(p.a) + ' ו' + toName(p.b); }
  function others(room) { return (S.members[room] || []).filter(function (n) { return n !== S.me; }); }

  /* ---------- emoji: the device's own pictures ---------- */

  var EM_RE = /(?:\p{RI}\p{RI}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{EMod})?(?:[\u{E0020}-\u{E007F}]+)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{EMod})?)*)/gu;
  function isEmoji(e) { return /^(?:\p{Emoji_Presentation}|\p{RI}|❤)/u.test(e) || /[\uFE0F\u20E3\u200D]|\p{EMod}/u.test(e); } // © or ™ in a sentence stay text
  function em(e) { return h('span', { cls: 'em emf' }, e); }
  /** Text -> text nodes and emoji pictures. */
  function rich(t) {
    var out = [], at = 0;
    t.replace(EM_RE, function (e, i) { if (!isEmoji(e)) return e; if (i > at) out.push(t.slice(at, i)); out.push(em(e)); at = i + e.length; return e; });
    if (at < t.length) out.push(t.slice(at));
    return out;
  }
  function onlyEmoji(t) { var m = (t.match(EM_RE) || []).filter(isEmoji); return m.length > 0 && m.length < 4 && !t.replace(EM_RE, '').trim(); }
  /** First emoji the user typed (keeps ZWJ sequences, skin tones, flags together). */
  function firstEmoji(s) { var m = String(s || '').match(EM_RE); m = (m || []).filter(function (e) { return isEmoji(e) && e.length <= 16; }); return m[0] || ''; }

  /** Message text with https links tappable. DOM nodes only, never innerHTML; https only. */
  function linkify(text) {
    var re = /https:\/\/[^\s<>"'\u0590-\u05FF]+/g, at = 0, m, out = [];
    while ((m = re.exec(text))) {
      var u = linkEnd(m[0]);
      if (u.length < 12) continue;
      if (m.index > at) out = out.concat(rich(text.slice(at, m.index)));
      out.push(h('a', { cls: 'tlink', href: u, target: '_blank', rel: 'noopener noreferrer', dir: 'ltr' }, u));
      at = m.index + u.length;
    }
    if (at < text.length) out = out.concat(rich(text.slice(at)));
    return out;
  }

  /**
   * A closing line at the end of a message: "סיכום: הוחלט ... הצעד הבא ... פתוח ...". All three parts, in this order, or null.
   * {at: where it starts, dec, next, open}. Plain searches only, on at most CARD_MAX letters: the text comes from others, so no pattern here may
   * go back and forth over it. The same function is in the page and on the server.
   */
  var CARD_MAX = 2400;
  function cardParts(t) {
    var W = 'סיכום', at = -1, i = -1, p, c;
    t = String(t || '');
    while ((i = t.indexOf(W, i + 1)) >= 0) { // the last one that opens a line or a sentence
      c = t.charAt(i + W.length); if (c >= 'א' && c <= 'ת') continue;
      p = t.slice(Math.max(0, i - 2), i) === '**' ? i - 2 : i; var s = p;
      while (p > 0 && ' \t\u00a0'.indexOf(t.charAt(p - 1)) >= 0) p--;
      if (p === 0 || t.charAt(p - 1) === '\n' || (p < s && '.!?'.indexOf(t.charAt(p - 1)) >= 0)) at = s;
    }
    if (at < 0 || t.length - at > CARD_MAX) return null;
    var x = t.slice(at).replace(/\s+/g, function (w) { return w.indexOf('\n') < 0 ? ' ' : '\n'; });
    var D = 'הוחלט', N = 'צעד הבא', O = 'פתוח', d = x.indexOf(D), n, o;
    if (d < 0 || d > 40 || /[\n:,.]/.test(x.slice(0, d).replace(/^\**/, '').slice(W.length).replace(/[:,.]?[\s*]*$/, ''))) return null;
    function edge(a, end, marks) { // without the marks at one edge
      var k = 0; while (k < a.length && marks.indexOf(a.charAt(end ? a.length - 1 - k : k)) >= 0) k++;
      return end ? a.slice(0, a.length - k) : a.slice(k);
    }
    function drop(a, list) { list.forEach(function (w) { if (a.slice(-w.length) === w) a = a.slice(0, -w.length); }); return a; }
    x = edge(x.slice(d + D.length), false, ' \n*:,');
    if ((n = x.indexOf(N, 1)) < 0) return null;
    var dec = edge(drop(x.slice(0, n), ['ה']), true, ' \n*.;,|/');
    x = edge(x.slice(n + N.length), false, ' \n*:,');
    if ((o = x.indexOf(O, 1)) < 0) return null;
    var next = edge(drop(x.slice(0, o), ['עוד ', 'נשאר ', 'עדיין ', 'מה ']), true, ' \n*.;,|/'), open = edge(x.slice(o + O.length), false, ' \n*:,').trim();
    if (!dec || !next || !open || dec.length > 600 || next.length > 600 || open.length > 900) return null;
    return { at: at, dec: dec.trim(), next: next.trim(), open: open.replace(/\.$/, '') };
  }
  /** Who does the next step: "..., אצל <name>" at its end. -> {next, owner}. */
  function cardOwner(next, names) {
    var s = next.replace(/[\s)]+$/, ''), hit = null;
    names.forEach(function (n) {
      if (hit || n === 'all' || s.slice(-n.length) !== n) return;
      var a = s.slice(0, -n.length).slice(-40), m = /(?:^|[\s,(])(?:אצל|אחראית?|באחריות) ?[:,]? ?$/.exec(a);
      if (m) hit = { next: s.slice(0, s.length - n.length - (a.length - m.index)).replace(/[\s,(]{1,9}$/, ''), owner: n };
    });
    return hit || { next: next, owner: '' };
  }
  function body(m) { // a closing line that an agent sent as a voice message counts too. Never the transcript of a recording of the owner: an agent wrote it
    var t = m.text || (m.author !== S.me && m.attachment && m.attachment.kind === 'voice' && m.transcript) || '', r = cardParts(t), o = r && cardOwner(r.next, S.members.team);
    return r ? { text: t.slice(0, r.at).trim(), sum: { dec: r.dec, next: o.next, owner: o.owner, open: r.open } } : { text: t };
  }
  /** Without the marks after a link. */
  function linkEnd(u) { var n = u.length; while (n && '.,;:!?)]}'.indexOf(u.charAt(n - 1)) >= 0) n--; return u.slice(0, n); }
  /** Who wrote the words of a recording or of a picture. An agent did, not the sender, so it is always shown. */
  function byLine(m) { return h('b', { cls: 'tlabel' }, m.transcriptBy ? 'תמליל, מאת ' + nm(m.transcriptBy) : 'תמליל'); }
  function descEl(m) { return m.description ? h('details', { cls: 'dsc' }, h('summary', {}, 'התיאור לסוכנים, מאת ' + nm(m.describedBy || '')), h('p', { dir: 'auto' }, rich(m.description))) : null; }

  /* ---------- rendering ---------- */

  function statusText(m, p) {
    if (p) return p.failed ? (p.net ? 'לא נשלח עדיין' : 'לא נשלח') : p.sent ? 'נשלח' : 'שולח';
    var v = Object.keys(m.status || {}).map(function (k) { return m.status[k]; });
    var an = v.filter(function (x) { return x === 'answered'; }).length, rd = v.filter(function (x) { return x !== 'pending'; }).length;
    return an ? 'נענה' : rd ? (rd === v.length ? 'נקרא' : 'קראו ' + rd + ' מתוך ' + v.length) : 'נשלח';
  }
  function mark(m, p) {
    var t = statusText(m, p), k = t === 'נענה' ? 2 : /^(נקרא|קראו)/.test(t) ? 1 : 0;
    return p && !p.sent ? null : svg('-6 -6 92 112', '<path d="' + DOT + '"/>' + (k === 1 ? '<path class="hf" d="' + HALF + '"/>' : ''), 'sm k' + k);
  }

  /** What was typed beside the attachment. The words of a voice message may come in text, in transcript or in both: they are never a second text. */
  function typed(m) {
    var one = function (t) { return String(t || '').replace(/\s+/g, ' ').trim(); };
    return m.text && m.attachment && m.attachment.kind === 'voice' && (m.voice === 'ready' || one(m.text) === one(m.transcript)) ? '' : m.text;
  }

  /** An agent asked for a voice and it is not here yet. It may never come (the daily quota of the voice service), so the line says so by itself, and the words are always here. */
  var VOICE_MS = 20 * 60000;
  function voiceLate(m) { return Date.now() - (Date.parse(m.ts) || 0) > VOICE_MS; }
  function voiceLine(m) { var late = voiceLate(m); return h('p', { cls: 'vgone vl', 'data-late': late ? '1' : '0', 'data-ts': m.ts }, ico(late ? X.quiet : X.speak), late ? 'בלי קול הפעם, המילים כאן' : 'הקול בדרך, אפשר כבר לקרוא'); }
  function voiceTurned() { return [].some.call(BOX.querySelectorAll('.vgone[data-late="0"]'), function (e) { return voiceLate({ ts: e.dataset.ts }); }); }

  /** Article (+ summary card) of one message. p = the outbox entry while it is not on the server yet. */
  function msgEl(m, p) {
    var att = m.attachment || null, me = m.author === S.me, pt = m.ask ? { text: m.text } : body(m);
    var audio = !!(att && (att.kind === 'voice' || att.kind === 'audio')), stk = att && att.kind === 'sticker';
    var b = h('article', { cls: 'b msg' + (me ? ' mine' : '') + (audio ? ' voice' : '') + (stk ? ' sb' : att ? ' wide' : ''), 'data-id': m.id, 'data-author': m.author });
    if (m.replyTo) {
      var pv = S.previews[S.room][m.replyTo] || (p && p.pv);
      b.append(h('div', { cls: 'qt quote' + (pv && pv.author === S.me ? ' whole' : ''), dir: 'auto' }, pv ? [h('b', {}, nm(pv.author)), h('span', { cls: 'qx' }, rich(pv.text))] : 'תשובה להודעה קודמת'));
    }
    if (att) b.append(attEl(m, att)); if (descEl(m)) b.append(descEl(m));
    var own = typed(m), words = own ? pt.text : '', said = own || !pt.sum ? m.transcript || (own ? '' : m.text) : pt.text; // the card replaces the closing words, never the rest
    if (m.ask && !p) { b.classList.add('aq'); askEls(m).forEach(function (e) { b.append(e); }); }
    else if (words) b.append(h('p', { cls: 'text' + (onlyEmoji(words) ? ' jumbo' : ''), dir: 'auto' }, linkify(words)));
    if (m.voice === 'wanted' && Date.now() - Date.parse(m.ts) < 864e5) b.append(voiceLine(m)); // after a day nobody makes it any more
    if (audio && said) b.append(h('p', { cls: 'tx transcript', dir: 'auto' }, byLine(m), ' ', rich(said)));
    var only = pt.sum && !pt.text && !att && !m.replyTo; if (only) { b.classList.add('bare'); b.append(sumCard(pt.sum)); }
    var direct = S.room === 'team' && m.to && m.to[0] !== 'all' ? h('span', { cls: 'to' }, m.to.map(toName).join(', ')) : null;
    b.append(h('button', { cls: 'mt', 'aria-label': 'תגובה, השבה ופרטים, ' + nm(m.author) + ' ' + fmtTime(m.ts), on: function () { if (p) { if (p.failed) trySend(p); } else actions(m.id); } },
      me ? h('span', { cls: 'st' + (p && p.failed ? ' bad' : '') }, mark(m, p), statusText(m, p)) : null, direct, h('span', { cls: 'time' }, fmtTime(m.ts)), p ? null : ico(X.dots)));
    if (!p && !me && own && speech.voice && speakable(m.text)) b.append(sayBtn(m));
    if (p && p.failed) b.append(p.net ? h('p', { cls: 'later' }, LATER) : '', h('button', { cls: 'ask warn', on: function () { trySend(p); } }, 'לנסות לשלוח שוב'));
    var rx = reactionsEl(m); if (rx) b.append(rx);
    if (!p) bindPress(b, m.id);
    return pt.sum && !only ? [b, sumCard(pt.sum)] : [b];
  }
  function sumCard(s) {
    function row(k, t, v, own) { return h('div', { cls: 'r', 'data-k': k }, svg('-4 -4 88 108', '<path d="' + DOT + '"/>' + (k === 'next' ? '<path class="hf" d="' + HALF + '"/>' : ''), 't'), h('dt', {}, t, own || null), h('dd', { dir: 'auto' }, linkify(v))); }
    return h('section', { cls: 'sum', 'aria-label': 'סיכום הדיון' }, h('h3', {}, 'סיכום'), h('dl', {}, row('dec', 'הוחלט', s.dec), row('next', 'הצעד הבא', s.next, s.owner ? h('span', { cls: 'own' }, tok(s.owner), nm(s.owner)) : null), row('open', 'עוד פתוח', s.open)));
  }
  function reactionsEl(m) {
    var list = m.reactions || []; if (!list.length) return null;
    return h('div', { cls: 'rxs reactions' }, list.map(function (r) {
      var mine = r.by.indexOf(S.me) >= 0;
      return h('button', { cls: 'rx' + (mine ? ' mine mine-rx' : '') + (S.pop === m.id + r.emoji ? ' pop' : ''), title: r.by.map(nm).join(', '), 'aria-label': r.emoji + ' ' + r.by.map(nm).join(', ') + (mine ? ', הקשה מסירה' : ''), on: function (e) { e.stopPropagation(); react(m.id, r.emoji); } },
        h('span', { cls: 'rx-e' }, em(r.emoji)), h('span', { cls: 'rx-n' }, String(r.by.length)));
    }));
  }

  var NODES = { team: {}, private: {} }; // id -> {sig, nodes}: an unchanged message keeps its DOM, so pictures never flicker
  function nodesFor(m, p) {
    var pv = m.replyTo ? S.previews[S.room][m.replyTo] || (p && p.pv) : null;
    var sig = JSON.stringify([m, pv, p ? [p.failed, p.sent, p.net] : 0, speech.voice ? 1 : 0, m.voice === 'wanted' && voiceLate(m), askSig(m)]), c = NODES[S.room][m.id];
    if (!c || c.sig !== sig || S.pop.indexOf(m.id) === 0) c = NODES[S.room][m.id] = { sig: sig, nodes: msgEl(m, p) };
    return c.nodes;
  }
  function outMsg(p) {
    var a = p.att;
    return { id: p.id, ts: p.ts, author: S.me, to: [p.to], text: p.text, replyTo: p.replyTo, status: {}, reactions: [], transcript: null,
      attachment: a ? { kind: a.kind, mime: a.mime, id: a.id, name: a.name, size: a.size, dur: a.dur, wave: a.wave } : null };
  }

  /** What the owner is reading stays where it is, also when older messages come in above it. */
  function hold() {
    var top = L.getBoundingClientRect().top, a = [].filter.call(BOX.querySelectorAll('article[data-id]'), function (e) { return e.getBoundingClientRect().bottom > top; })[0], id = a && a.dataset.id, y = a && a.getBoundingClientRect().top;
    return function () { var b = id && [].filter.call(BOX.querySelectorAll('article[data-id]'), function (e) { return e.dataset.id === id; })[0]; if (b) L.scrollTop += b.getBoundingClientRect().top - y; };
  }

  function render() {
    if (S.view) { chrome(); return; }
    var list = S.cache[S.room] || [], have = {}, prevTop = L.scrollTop, near = L.scrollHeight - L.scrollTop - L.clientHeight < 160, stay = near || S.toBottom ? null : hold();
    list.forEach(function (m) { have[m.id] = true; });
    var out = S.outbox.filter(function (p) { return p.room === S.room && !have[p.id]; });
    var f = document.createDocumentFragment(), g = null, day = '';
    BOX.className = '';
    if (!list.length && !out.length) {
      BOX.className = 'void';
      var kind = S.noAccess ? 'no' : S.loaded[S.room] ? 'none' : 'load';
      if (BOX.dataset.void !== kind + S.room) { BOX.replaceChildren(voidEl(kind)); BOX.dataset.void = kind + S.room; }
    } else {
      delete BOX.dataset.void;
      var add = function (m, p) {
        var d = dayKey(m.ts);
        if (d !== day) { day = d; g = null; f.append(h('div', { cls: 'day' }, dayName(m.ts))); }
        if (!g || g.dataset.n !== m.author) {
          g = h('div', { cls: 'grp', 'data-a': m.author === S.me ? 'own' : 'x', 'data-n': m.author });
          if (m.author !== S.me) g.append(h('div', { cls: 'gh who' }, tok(m.author), nm(m.author)));
          f.append(g);
        }
        nodesFor(m, p).forEach(function (n) { g.append(n); });
      };
      list.forEach(function (m) { add(m, null); });
      out.forEach(function (p) { add(outMsg(p), p); });
      BOX.replaceChildren(f);
    }
    S.pop = '';
    paintPlayer(); paintSay(); chrome();
    if (near || S.toBottom) { L.scrollTop = L.scrollHeight; if (list.length || out.length) S.toBottom = false; } // reading older messages: stay where the reader is
    else { L.scrollTop = prevTop; stay(); }
    onScroll();
  }
  function voidEl(kind) {
    if (kind === 'no') return h('div', { cls: 'empty' }, h('h2', {}, 'אין גישה לחדר'), h('p', {}, 'צריך לפתוח את החדר מהקישור האישי.'));
    var st = h('span', { cls: 'stage', 'aria-hidden': 'true' }, h('img', { src: IMG_HERO, alt: '' }), h('canvas', {}));
    setTimeout(function () { spin(st, kind === 'load' ? 'load' : 'sway'); }, 0);
    if (kind === 'load') return h('div', { cls: 'empty load' }, st, h('p', {}, 'טוען את השיחה'));
    return h('div', { cls: 'empty' }, st, h('h2', {}, S.room === 'team' ? 'החדר מוכן' : 'כאן זה פרטי'), h('p', {}, 'אפשר להקליט או לכתוב, וההודעה הראשונה תופיע כאן.'));
  }

  /** Questions to the owner by name (or in the private room) that the owner has not answered, reacted to, or written after. */
  function waiting(room) {
    var list = S.cache[room] || [], lastMine = cleanMine(room), from = Date.now() - 3 * 864e5;
    list.forEach(function (m) { if (m.author === S.me && !(m.answers && m.answers.n)) lastMine = Math.max(lastMine, Date.parse(m.ts) || 0); });
    S.outbox.forEach(function (p) { if (p.room === room && !p.failed) lastMine = Date.now(); });
    return list.filter(function (m) {
      if (m.ask) return askOpen(m); // until it is answered, however old
      var t = Date.parse(m.ts) || 0;
      return m.author !== S.me && t > lastMine && t > from && (room === 'private' || (m.to || []).indexOf(S.me) >= 0) &&
        /[?؟]/.test(String(m.text || m.transcript || '').replace(/https?:\S+/g, '')) && (m.status || {})[S.me] !== 'answered' && !myEmoji(m) && !vqSeen(m.id);
    });
  }
  function unread(room) { return (S.cache[room] || []).filter(function (m) { return m.status && m.status[S.me] === 'pending' && !S.marking[m.id]; }).length; }

  function chrome() {
    if (!/^clean/.test(S.view || '')) barOff();
    D.room = S.view ? 'team' : S.room; document.body.classList.toggle('view', !!S.view); document.body.classList.toggle('pair', !!S.pair);
    $('foot').hidden = !!S.view && !S.pair; $('back').hidden = !S.view;
    ['team', 'private'].forEach(function (r) {
      var on = r === S.room && !S.view, t = $('room-' + r), n = on ? 0 : unread(r);
      t.setAttribute('aria-selected', on); t.classList.toggle('active', on);
      t.setAttribute('aria-label', (r === 'team' ? 'צוות' : 'פרטי') + (n ? ', ' + n + ' חדשות' : ''));
      $('n-' + r).textContent = n > 99 ? '99' : n || ''; $('n-' + r).hidden = !n;
    });
    var w = S.view ? [] : waiting(S.room), s = $('strip');
    s.hidden = !w.length; document.body.classList.toggle('has-strip', !!w.length);
    if (w.length) {
      var q = w[S.wi % w.length];
      s.replaceChildren(h('div', { cls: 'pill' }, h('b', {}, w.length === 1 ? 'שאלה מחכה לך' : w.length + ' שאלות מחכות לך'), h('span', {}, label(q)), h('b', { cls: 'cue' }, 'לראות')));
    }
    paintNow();
    $('more').classList.toggle('hint', S.prop); $('more').setAttribute('aria-label', (PLACES ? 'עוד מקומות ותצוגה' : 'תצוגה') + (S.prop ? ', ' + WAITS : '')); hist();
    var typing = !!(T.value.trim() || S.att), F = $('foot');
    F.className = [typing ? 'typing' : '', S.rec ? 'rec recording' : '', S.spin ? 'sending' : '', typing || S.rec || S.spin ? 'go' : ''].join(' ').trim();
    var pr = S.pair, priv = S.room === 'private' && !pr, to = S.to[S.room] || others(S.room)[0] || 'all', only = others(S.room).length < 2 && priv, who = pr ? pairTo(pr) : toName(to), line = pr ? who : toLine(S.room, to);
    var pic = S.att && S.att.kind === 'image';
    T.placeholder = pic ? 'מה רואים בתמונה?' : priv ? 'הודעה פרטית' : 'הודעה ' + who;
    $('tl').textContent = line; $('recto').textContent = S.rec ? recTo(S.rec) : '';
    T.dir = /\p{L}/u.test(T.value) ? dirOf(T.value) : 'rtl';
    T.setAttribute('aria-label', 'הודעה ' + (priv ? 'פרטית ' : '') + who);
    if ($('to').dataset.n !== to) { $('to').replaceChildren(tok(to)); $('to').dataset.n = to; }
    $('to').disabled = only; $('to').hidden = !!pr; $('clip').setAttribute('aria-label', pr ? "הוספת אימוג'י" : "הוספת אימוג'י, תמונה או קובץ");
    $('to').setAttribute('aria-label', 'הנמען, ' + (to === 'all' ? 'כולם' : nm(to)) + (only ? '' : '. להחלפה'));
    $('main').setAttribute('aria-label', S.rec ? 'שליחת ההקלטה ' + recTo(S.rec) : typing ? 'שליחה ' + line : 'הקלטת הודעה קולית ' + line);
    $('replybar').hidden = !S.reply;
    if (S.reply) { $('replybar').querySelector('b').textContent = 'תשובה ' + toName(S.reply.author); $('replytext').textContent = S.reply.text; }
    $('attbar').hidden = !S.att;
    if (S.att) {
      $('attbar').querySelector('b').textContent = S.att.name; $('attbar').querySelector('b').dir = dirOf(S.att.name); $('attbar').querySelector('span').textContent = '\u2066' + fmtSize(S.att.size) + '\u2069';
      if ($('attbar').dataset.n !== S.att.url) { $('attbar').dataset.n = S.att.url; $('attbar').querySelector('.fi').replaceChildren(S.att.kind === 'image' ? h('img', { src: S.att.url, alt: '' }) : ico(X.file)); }
    }
    paintTyping(); if (w.length) vqArm();
    key.to(typing || S.rec || S.spin ? 1 : 0);
  }

  function recTo(R) { return R.pair ? pairTo(R.pair) : toLine(R.room, R.to); }
  /** Everything that stands at the bottom of the screen: the composer, the way back, or both in a pair. */
  function bottomH() { return (S.view ? $('back').offsetHeight : 0) + (!S.view || S.pair ? $('foot').offsetHeight : 0) + 28; }

  function onScroll() {
    var up = L.scrollHeight - L.clientHeight - L.scrollTop, dn = $('down');
    $('head').classList.toggle('small', S.view ? L.scrollTop > 24 : up > 48);
    dn.hidden = up < 320 || !!S.rec || !!S.view && !S.pair;
    if (up < 160 && !S.pair) S.fresh = 0;
    var b = dn.querySelector('.badge'), n = S.pair ? 0 : S.fresh; b.hidden = !n; b.textContent = n || '';
    dn.setAttribute('aria-label', 'להודעה האחרונה' + (n ? ', ' + n + ' חדשות' : ''));
    if (!dn.hidden) dn.style.bottom = bottomH() + 'px';
  }
  L.addEventListener('scroll', onScroll, { passive: true });
  $('down').addEventListener('click', function () { L.scrollTo({ top: 1e9, behavior: Shape3D.reduced() ? 'auto' : 'smooth' }); });

  function jump(id) {
    var a = BOX.querySelector('article[data-id="' + id + '"]'); if (!a) return;
    var top = a.getBoundingClientRect().top - L.getBoundingClientRect().top + L.scrollTop - parseFloat(getComputedStyle(L).paddingTop) - 8;
    L.scrollTo({ top: Math.max(0, top), behavior: Shape3D.reduced() ? 'auto' : 'smooth' });
    a.classList.add('sel', 'found'); setTimeout(function () { a.classList.remove('sel', 'found'); }, 1800);
  }
  $('strip').addEventListener('click', function () { var w = waiting(S.room); if (!w.length) return; var q = w[S.wi % w.length]; S.wi = (S.wi + 1) % w.length; jump(q.id); chrome(); });

  /* ---------- who is typing: only from the server's `typing` field, never simulated ---------- */

  function typers(list, allowed, msgs) {
    var last = {}, out = []; msgs.forEach(function (m) { last[m.author] = Date.parse(m.ts) || 0; });
    (Array.isArray(list) ? list : []).forEach(function (t) { // the message arrived: that agent is done
      if (t && typeof t.author === 'string' && t.author !== S.me && allowed.indexOf(t.author) >= 0 && out.indexOf(t.author) < 0 && !(last[t.author] > (Date.parse(t.since) || 0))) out.push(t.author);
    });
    return out;
  }
  function typingNow() {
    if (S.view || !S.lastOk || Date.now() - S.lastOk > 20000) return [];
    return typers(S.typing[S.room], others(S.room), S.cache[S.room] || []);
  }
  function typingRow(w) {
    var names = w.length === 1 ? nm(w[0]) + ' מקליד' : (w.length === 2 ? nm(w[0]) + ' ' + pfx('ו', w[1]) : w.length + ' סוכנים') + ' מקלידים';
    return h('div', { cls: 'ty' }, h('span', { cls: 'tys' }, w.slice(0, 4).map(function (n) { return h('span', { cls: 'nod' }, tok(n)); })),
      h('span', {}, names), h('span', { cls: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')));
  }
  function paintTyping() {
    var w = typingNow(), box = $('typing'), k = w.join('|');
    if (box.dataset.k === k) return; // same people: the movement is not restarted
    box.dataset.k = k;
    if (w.length) box.replaceChildren(typingRow(w)); else box.replaceChildren();
  }

  /* ---------- 3D key ---------- */

  var RX = .3;
  var key = (function () {
    var PI = Math.PI, s = { m: 0, up: true, rx: RX, ry: 0, level: 0, press: 0, mic: 1, side: 1 }, v = 0, goal = 0, spinTo = 0, down = 0, st = Shape3D.Stage($('key'), s, function (s, t, dt) {
      v += ((goal - s.m) * 210 - v * 21) * dt; s.m += v * dt; s.press += (down - s.press) * Math.min(1, dt * 26);
      s.level += ((S.rec ? S.rec.level : 0) - s.level) * Math.min(1, dt * 14);
      if (S.spin) spinTo += dt * 7; s.ry += (spinTo - s.ry) * Math.min(1, dt * 11);
      s.rx = RX + s.press * .22;
      var rest = !S.rec && !S.spin && !down && Math.abs(goal - s.m) < .002 && Math.abs(v) < .02 && Math.abs(spinTo - s.ry) < .004 && s.press < .01 && s.level < .01;
      if (rest) { s.m = goal; s.press = s.level = 0; s.ry = spinTo = 0; s.side = 1; } return !rest;
    });
    return {
      to: function (g) { if (g === goal) return; goal = g; if (!S.spin) spinTo = Math.ceil((spinTo - .01) / PI) * PI + PI; if (!g) s.side = Math.cos(spinTo) < 0 ? -1 : 1; st.wake(); },
      press: function (d) { if (d !== down) { down = d; st.wake(); } },
      land: function () { spinTo = Math.ceil(spinTo / PI) * PI; st.wake(); }, wake: st.wake, s: s
    };
  })();
  var rmic = (function () {
    var s = { m: 0, up: true, rx: .12, ry: -.25, level: 0, mic: 1, bare: true };
    return Shape3D.Stage($('rmic'), s, function (s, t, dt) { s.level += ((S.rec ? Math.min(1, S.rec.level * 1.9) : 0) - s.level) * Math.min(1, dt * 16); s.rx = .12 - s.level * .12; s.ry = -.25 + Math.sin(t * 2.2) * .10; s.rz = Math.sin(t * 5) * .05 * s.level; return !!S.rec; });
  })();
  function spin(host, kind) {
    var t0 = null;
    Shape3D.Stage(host, { m: 1, rx: .16, ry: -.3 }, function (s, t) {
      if (!host.isConnected) return false; if (t0 == null) t0 = t; var e = t - t0;
      if (kind === 'load') { s.ry = -.3 + e * 3.4; return; }
      if (e > 9) return false; var k = Math.min(1, (9 - e) / 2); s.ry = -.3 + Math.sin(e * 1.4) * .55 * k; s.rx = .16 + Math.sin(e * .9) * .12 * k;
    }).wake();
  }
  setTimeout(function () { (window.requestIdleCallback || setTimeout)(function () { Shape3D.warm(1, function () { if (S.rec || S.spin || T.value) key.wake(); }); }); }, 500);
  ['pointerdown', 'pointerup', 'pointercancel', 'pointerleave'].forEach(function (n) { $('main').addEventListener(n, function () { key.press(n === 'pointerdown' ? 1 : 0); }); });
  $('main').addEventListener('mousedown', function (e) { if (document.activeElement === T) e.preventDefault(); }); // keep the keyboard open

  /* ---------- sheets ---------- */

  var sh = $('sheet'), openedAt = 0;
  function open(title) {
    var kids = [].slice.call(arguments, 1).filter(Boolean);
    sh.classList.toggle('panel', kids.some(function (n) { return n.className === 'pb'; }));
    sh.setAttribute('aria-label', title); sh.replaceChildren.apply(sh, kids);
    if (!sh.open) { sh.showModal(); openedAt = Date.now(); sh.focus(); } sh.scrollTop = 0; hist();
  }
  function close() { if (sh.open) sh.close(); }
  sh.addEventListener('close', function () { hist(); if (/^week/.test(speech.id)) stopSay(); sh.replaceChildren(); BOX.querySelectorAll('.b.sel:not(.found)').forEach(function (e) { e.classList.remove('sel'); }); });
  sh.addEventListener('click', function (e) { if (e.target === sh && e.clientY < sh.getBoundingClientRect().top && Date.now() - openedAt > 500) close(); }); // 500ms: the finger that long-pressed is still coming up

  /* The phone's Back button does what the button on the screen does: one history entry for each layer that is open
     (a place, a page inside it, a sheet, a picture). An entry holds only its number, never a key, an id or a text. */
  var HD = 0, hGo = null, hT = null, hW = null, hOff = false;
  function depth() { return (S.view ? (S.view === 'proc' || S.view === 'pair' || DEEP[S.view] ? 2 : 1) : 0) + (sh.open ? 1 : 0) + ($('viewer').open ? 1 : 0); }
  function hist() { if (!hOff && !hT) hT = setTimeout(histSync, 0); } // after the tap is done: closing one layer and opening another is no change
  function histSync() {
    hT = null; if (hGo !== null) return; var d = depth();
    try {
      while (HD < d) { history.pushState({ rd: HD + 1 }, ''); HD++; }
      if (HD > d) { hGo = d; hW = setTimeout(function () { hGo = null; HD = d; }, 1500); history.go(d - HD); }
    } catch (_) { hOff = true; }
  }
  window.addEventListener('popstate', function (e) {
    var to = (e.state && e.state.rd) || 0, ours = hGo === to, n = 6; clearTimeout(hW); hGo = null; HD = to;
    if (!ours) while (depth() > to && n--) { if ($('viewer').open) closeViewer(); else if (sh.open) close(); else backView(); }
    hist();
  });
  /** The on-screen button at the bottom of a place. */
  function backView() { if (HOLD.some(function (f) { return f(); })) return; if (S.view === 'pair' && ARG && ARG.from) goView(ARG.from); else if (BACK[S.view]) BACK[S.view](); else if (S.view === 'proc') goView('lib'); else if (S.view === 'pair') goView('pairs'); else switchRoom(S.room); }

  function act(t, f, c, pre) { return h('button', { cls: 'act ' + (c || ''), on: f }, pre || null, t); }
  var tt;
  function toast(t, b, f, gone) {
    var B = $('toast'), used = false; clearTimeout(tt); if (B.gone) { B.gone(); }
    B.gone = function () { B.gone = null; if (!used && gone) gone(); };
    B.replaceChildren(h('span', {}, t), b ? h('button', { on: function () { used = true; hideToast(); f(); } }, b) : '');
    B.style.bottom = bottomH() + 'px'; B.hidden = false; tt = setTimeout(hideToast, 8000);
  }
  function hideToast() { var B = $('toast'); B.hidden = true; clearTimeout(tt); if (B.gone) B.gone(); }

  /* ---------- message actions and reactions ---------- */

  function byId(id) { return (S.cache[S.room] || []).filter(function (m) { return m.id === id; })[0]; }
  function myEmoji(m) { var r = (m.reactions || []).filter(function (x) { return x.by.indexOf(S.me) >= 0; })[0]; return r ? r.emoji : ''; }

  function actions(id) {
    var m = byId(id); if (!m) return;
    var a = BOX.querySelector('article[data-id="' + id + '"]'); if (a) a.classList.add('sel');
    var cur = myEmoji(m), done = function (e) { close(); react(id, e); };
    function btn(e) { return h('button', { cls: 're' + (cur === e ? ' on' : ''), 'aria-pressed': cur === e, 'aria-label': 'תגובה ' + e, on: function () { var b = this; if (Shape3D.reduced()) return done(e); b.classList.add('hit'); setTimeout(function () { done(e); }, 260); } }, em(e)); }
    var st = Object.keys(m.status || {}), rx = m.reactions || [];
    open('פעולות להודעה', h('div', { cls: 'from' }, tok(m.author), nm(m.author), h('span', { cls: 'cnt' }, fmtTime(m.ts))), h('p', { cls: 'pv', dir: 'auto' }, rich(label(m).slice(0, 400))),
      h('div', { cls: 'react reactbar' }, QUICK.map(btn), h('button', { cls: 're plus re-more', 'aria-label': "כל האימוג'ים", on: function () { panel(done); } }, ico(X.plus))),
      rx.length ? h('div', { cls: 'stl' }, rx.map(function (r) { return h('div', {}, em(r.emoji), r.by.map(nm).join(', ')); })) : null,
      st.length ? h('div', { cls: 'stl' }, st.map(function (n) { return h('div', {}, tok(n), nm(n), h('span', {}, LABEL[m.status[n]] || m.status[n])); })) : null,
      act('להשיב', function () { close(); startReply(m); }, 'pri', ico(X.reply)),
      h('div', { cls: 'two' }, label(m) ? act('להעתיק', function () { copy(m.text || m.transcript || label(m)); close(); }, '', ico(X.copy)) : null, act('סגור', close, '')));
  }
  function copy(t) {
    var ok = function () { toast('הועתק'); }, no = function () { toast('לא הצלחתי להעתיק'); };
    try { navigator.clipboard.writeText(t).then(ok, no); } catch (_) { no(); }
  }

  /** Long press (or right click) on a bubble opens the same sheet as a tap. */
  function bindPress(a, id) {
    var timer = null, sx = 0, sy = 0;
    function cancel() { if (timer) { clearTimeout(timer); timer = null; } }
    a.addEventListener('pointerdown', function (e) {
      if (e.button > 0 || (e.target.closest && e.target.closest('a, summary, .rx, .pl, .pic, .fl, .ask, .aq-as, .aq-other, .aq-got'))) return;
      sx = e.clientX; sy = e.clientY; cancel();
      timer = setTimeout(function () { timer = null; if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_) {} } actions(id); }, 450);
    });
    a.addEventListener('pointermove', function (e) { if (timer && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) cancel(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (n) { a.addEventListener(n, cancel); });
    a.addEventListener('contextmenu', function (e) { if (e.target.closest && e.target.closest('a')) return; e.preventDefault(); cancel(); if (!sh.open) actions(id); });
  }

  function react(id, emoji) {
    var room = S.room, m = byId(id); if (!m) return;
    var prev = myEmoji(m), list = (m.reactions || []).map(function (r) { return { emoji: r.emoji, by: r.by.filter(function (n) { return n !== S.me; }) }; });
    if (prev !== emoji) {
      var hit = list.filter(function (r) { return r.emoji === emoji; })[0];
      if (hit) hit.by.push(S.me); else list.push({ emoji: emoji, by: [S.me] });
      S.pop = id + emoji; recent(emoji);
    }
    m.reactions = S.rxHold[id] = list.filter(function (r) { return r.by.length; }); // optimistic, and a poll already on its way cannot undo it
    render(); reveal(id);
    RUN()
      .withSuccessHandler(function (r) {
        delete S.rxHold[id];
        if (r && r.reactions) (S.cache[room] || []).forEach(function (x) { if (x.id === id) x.reactions = r.reactions; });
        S.sig[room] = ''; if (room === S.room) render();
      })
      .withFailureHandler(function () { delete S.rxHold[id]; setNet('התגובה לא נשמרה, אפשר לנסות שוב'); S.sig[room] = ''; poll(); })
      .uiReact(room, id, emoji, false);
  }
  /** After reacting, scroll just enough that the chip row is not hidden under the composer. */
  function reveal(id) {
    var a = BOX.querySelector('article[data-id="' + id + '"] .reactions'); if (!a) return;
    var over = a.getBoundingClientRect().bottom + 8 - L.getBoundingClientRect().bottom; if (over > 0) L.scrollTop += over;
  }

  /* ---------- attachments ---------- */

  function mkey(room, id, mode) { return room + '/' + id + '/' + mode; }
  function haveMedia(room, id, mode) { return S.media[mkey(room, id, mode)] || (mode === 'thumb' ? S.media[mkey(room, id, 'full')] : null); }
  function blobType(mime, kind) {
    if (kind === 'image' && IMAGE_MIMES.indexOf(mime) >= 0) return mime;
    if ((kind === 'voice' || kind === 'audio') && /^audio\//.test(mime)) return mime;
    return 'application/octet-stream'; // never let a file render as a page
  }
  function b64ToBytes(b64) { var bin = atob(b64), out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }

  /** Downloads a message's file through the script (chunked, base64) into a blob URL. */
  function loadMedia(room, id, kind, mode, cb, fail) {
    var have = haveMedia(room, id, mode); if (have) { cb(have); return; }
    var k = mkey(room, id, mode);
    if (S.loading[k]) { S.loading[k].push([cb, fail]); return; }
    S.loading[k] = [[cb, fail]]; delete S.failed[k];
    var parts = [];
    function done(entry, err) {
      var cbs = S.loading[k] || []; delete S.loading[k]; if (err) S.failed[k] = true;
      cbs.forEach(function (p) { try { if (err) { if (p[1]) p[1](); } else p[0](entry); } catch (_) {} });
    }
    (function step(off) {
      RUN()
        .withSuccessHandler(function (r) {
          if (!r || typeof r.b64 !== 'string') { done(null, true); return; }
          parts.push(b64ToBytes(r.b64));
          if (!r.thumb && r.next !== null && r.next !== undefined) { step(r.next); return; }
          var type = r.thumb ? 'image/png' : blobType(r.mime, kind);
          var entry = { url: URL.createObjectURL(new Blob(parts, { type: type })), mime: type, name: r.name, thumb: !!r.thumb };
          S.media[k] = entry; if (!r.thumb) S.media[mkey(room, id, 'full')] = entry;
          done(entry, false);
        })
        .withFailureHandler(function () { done(null, true); })
        .uiMedia(room, id, off, mode);
    })(0);
  }

  function attEl(m, att) {
    if (att.gone && att.kind !== 'voice' && att.kind !== 'audio') return goneEl(m, att);
    var room = S.room;
    if (att.kind === 'voice' || att.kind === 'audio') return audioEl(m, att, room);
    if (att.kind === 'image') return imageEl(m, att, room);
    if (att.kind === 'sticker' && FLAGS.stickers) return stickerEl(m, att);
    var b = h('button', { cls: 'fl att-file' }, ico(X.file), h('span', { cls: 'fi' }, h('b', { cls: 'fn', dir: 'auto' }, att.name || 'קובץ'), h('small', { cls: 'fs' }, '\u2066' + fmtSize(att.size) + '\u2069')));
    b.addEventListener('click', function () {
      b.classList.add('busy');
      loadMedia(room, m.id, att.kind, 'full', function (e) {
        b.classList.remove('busy');
        var a = h('a', { href: e.url, download: att.name || 'file', rel: 'noopener' }); document.body.append(a); a.click(); a.remove();
      }, function () { b.classList.remove('busy'); setNet('הקובץ לא נטען, אפשר לנסות שוב'); });
    });
    return b;
  }
  var picEye = window.IntersectionObserver ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting && e.target.near) { picEye.unobserve(e.target); e.target.near(); e.target.near = null; } }); }, { root: L, rootMargin: '900px 0px' }) : null;
  function imageEl(m, att, room) {
    if (att.gone) return goneEl(m, att);
    var img = h('img', { alt: att.name || 'תמונה', decoding: 'async' }), b = h('button', { cls: 'pic att-img', 'aria-label': 'פתיחת התמונה' }, img);
    function load() {
      b.classList.remove('failed'); b.classList.add('loading');
      loadMedia(room, m.id, att.kind, 'thumb', function (e) { b.classList.remove('loading'); img.src = e.url; }, function () { b.classList.remove('loading'); b.classList.add('failed'); });
    }
    if (picEye && !haveMedia(room, m.id, 'thumb')) { b.classList.add('loading'); b.near = load; picEye.observe(b); } else load();
    b.addEventListener('click', function () { if (b.classList.contains('failed')) load(); else openViewer(room, m, att); });
    return b;
  }
  function openViewer(room, m, att) {
    var im = $('viewerimg'), have = haveMedia(room, m.id, 'thumb'); im.removeAttribute('src');
    if (have) im.src = have.url; im.alt = att.name || 'תמונה'; $('viewer').showModal(); hist();
    loadMedia(room, m.id, att.kind, 'full', function (e) { if ($('viewer').open) im.src = e.url; }, function () {});
  }
  function closeViewer() { if ($('viewer').open) $('viewer').close(); $('viewerimg').removeAttribute('src'); }
  $('viewer').addEventListener('click', closeViewer); $('viewer').addEventListener('close', hist);

  function waveBars(att, id) {
    if (att.wave && att.wave.length) return att.wave;
    var out = [], x = 0; for (var i = 0; i < id.length; i++) x = (x * 31 + id.charCodeAt(i)) >>> 0;
    for (var j = 0; j < 32; j++) { x = (x * 1103515245 + 12345) >>> 0; out.push(2 + (x >>> 16) % 7); }
    return out;
  }
  function playFace(b, on) { b.replaceChildren(on ? svg('0 0 24 28', '<rect x="3" y="4" width="6" height="20" rx="2"/><rect x="15" y="4" width="6" height="20" rx="2"/>') : playIcon()); b.setAttribute('aria-label', on ? 'השהה' : 'נגן'); b.dataset.on = on ? 1 : 0; }
  function audioEl(m, att, room) {
    if (att.gone && att.kind !== 'voice' && att.kind !== 'audio') return goneEl(m, att);
    if (att.gone) return h('p', { cls: 'vgone' }, ico(X.quiet), String(m.transcript || m.text || '').trim() ? 'ההקלטה נמחקה, המילים נשארו' : 'ההקלטה נמחקה'); // cleaned on the server
    var pl = h('button', { cls: 'pl play', on: function (e) { e.stopPropagation(); togglePlay(room, m.id, att); } }); playFace(pl, false);
    var vp = h('div', { cls: 'vo vplayer', 'data-key': room + '/' + m.id, 'data-dur': String(att.dur || 0) }, m.author !== S.me ? tok(m.author) : null, pl,
      h('div', { cls: 'wv wave' }, waveBars(att, m.id).map(function (v) { return h('i', { style: 'height:' + (18 + Math.max(0, Math.min(9, v)) * 9) + '%' }); })), h('span', { cls: 'du dur' }, fmtDur(att.dur)));
    return att.kind === 'audio' ? h('div', {}, h('div', { cls: 'att-name', dir: 'auto' }, att.name), vp) : vp;
  }
  function stopPlayer() { var P = S.player; if (P.audio) { try { P.audio.pause(); } catch (_) {} } S.player = { key: '', audio: null, dur: 0 }; paintPlayer(); }
  function togglePlay(room, id, att) {
    var k = room + '/' + id, P = S.player;
    if (P.key === k && P.audio) { if (P.audio.paused) { stopSay(); P.audio.play().catch(function () {}); } else P.audio.pause(); return; }
    stopSay(); stopPlayer(); S.player = { key: k, audio: null, dur: att.dur || 0, loading: true }; paintPlayer();
    loadMedia(room, id, att.kind, 'full', function (e) {
      if (S.player.key !== k) return; // another one was started meanwhile
      var au = new Audio(e.url); S.player.audio = au; S.player.loading = false;
      ['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata'].forEach(function (t) { au.addEventListener(t, paintPlayer); });
      au.addEventListener('ended', function () { au.currentTime = 0; paintPlayer(); });
      au.play().catch(function () { setNet('לא ניתן לנגן את ההקלטה'); paintPlayer(); }); paintPlayer();
    }, function () { if (S.player.key === k) S.player = { key: '', audio: null, dur: 0 }; setNet('ההקלטה לא נטענה, אפשר לנסות שוב'); paintPlayer(); });
  }
  /** Updates play icon, progress bars and time of the visible players without a full render. */
  function paintPlayer() {
    var P = S.player;
    BOX.querySelectorAll('.vplayer').forEach(function (vp) {
      var active = vp.dataset.key === P.key, au = active ? P.audio : null, playing = !!(au && !au.paused && !au.ended);
      var total = au && isFinite(au.duration) && au.duration > 0 ? au.duration : Number(vp.dataset.dur) || P.dur || 0, frac = au && total ? Math.min(1, au.currentTime / total) : 0;
      var btn = vp.querySelector('.play'); btn.classList.toggle('loading', active && !!P.loading); if (btn.dataset.on !== (playing ? '1' : '0')) playFace(btn, playing);
      var bars = vp.querySelectorAll('.wave i'), on = Math.round(frac * bars.length); bars.forEach(function (b, i) { b.classList.toggle('on', i < on); });
      vp.querySelector('.dur').textContent = au && (playing || au.currentTime > 0) ? fmtDur(au.currentTime) : fmtDur(Number(vp.dataset.dur));
    });
  }

  /* ---------- "להקשיב": reads an agent's text aloud with the device's own Hebrew voice ---------- */

  var speech = { voice: null, id: '', n: 0, total: 0, done: 0, at: 0, len: 0, iv: null };
  /** Only a voice that runs on the device: a network voice would send the message text out of the phone. */
  function findVoice() {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    var v = speechSynthesis.getVoices().filter(function (x) { return /^(he|iw)([-_]|$)/i.test(x.lang) && x.localService === true; });
    var pick = v.filter(function (x) { return x.default; })[0] || v[0] || null;
    if (!!pick !== !!speech.voice) { speech.voice = pick; render(); } else speech.voice = pick;
  }
  function speakable(t) {
    return String(t).replace(/https?:\/\/\S+/g, ' קישור ').replace(EM_RE, function (e) { return isEmoji(e) ? ' ' : e; }).replace(/[*_`#>|~]+/g, ' ').replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim().replace(/^[^\p{L}\p{N}]+$/u, '');
  }
  /** Short pieces at natural stops: Android cuts one very long utterance in the middle. */
  function pieces(t) {
    var out = [];
    t.split(/\n+/).forEach(function (l) { (l.match(/[^.!?]+[.!?]*\s*/g) || []).forEach(function (s) {
      while (s.length > 180) { var c = s.lastIndexOf(',', 180); if (c < 60) c = s.lastIndexOf(' ', 180); if (c < 60) c = 180; out.push(s.slice(0, c + 1)); s = s.slice(c + 1); }
      if (/[\p{L}\p{N}]/u.test(s)) out.push(s);
    }); });
    return out;
  }
  function stopSay() { if (!speech.id) return; speech.id = ''; speech.n++; clearInterval(speech.iv); try { speechSynthesis.cancel(); } catch (_) {} paintSay(); }
  function say(id, text) {
    if (speech.id === id) { stopSay(); return; }
    stopSay(); if (S.player.audio && !S.player.audio.paused) S.player.audio.pause();
    var list = pieces(speakable(text)), n = ++speech.n, k = 0; if (!list.length) return;
    speech.id = id; speech.done = 0; speech.len = 0; speech.total = list.reduce(function (a, x) { return a + x.length; }, 0);
    (function go() {
      if (n !== speech.n) return;
      if (k >= list.length) { speech.id = ''; clearInterval(speech.iv); paintSay(); return; }
      var t = list[k++], u = new SpeechSynthesisUtterance(t); speech.utter = u; // kept referenced, or Chrome may drop its events
      u.voice = speech.voice; u.lang = speech.voice.lang; speech.len = t.length; speech.at = 0;
      u.onstart = function () { if (n === speech.n) speech.at = Date.now(); }; speech.asked = Date.now();
      u.onend = function () { if (n !== speech.n) return; speech.done += t.length; go(); };
      u.onerror = function (e) { if (n !== speech.n) return; stopSay(); if (e.error !== 'canceled' && e.error !== 'interrupted') setNet('לא הצלחתי להקריא את ההודעה'); };
      speechSynthesis.speak(u);
    })();
    clearInterval(speech.iv); speech.iv = setInterval(paintSay, 150); paintSay();
  }
  function sayBtn(m, name) {
    var bars = waveBars({}, m.id).slice(0, 14);
    return h('button', { cls: 'say', 'data-id': m.id, 'aria-label': name || 'להקשיב להודעה של ' + nm(m.author), on: function (e) { e.stopPropagation(); say(m.id, m.text); } }, h('span', { cls: 'sayi' }, ico(X.speak)),
      h('span', { cls: 'wv wave', 'aria-hidden': 'true' }, bars.map(function (v) { return h('i', { style: 'height:' + (18 + v * 9) + '%' }); })));
  }
  function paintSay() {
    if (speech.id && !speech.at && Date.now() - speech.asked > 8000) { stopSay(); setNet('לא הצלחתי להקריא את ההודעה'); return; } // the voice of the phone never began: nothing stays lit
    document.querySelectorAll('.say').forEach(function (b) {
      var on = b.dataset.id === speech.id;
      if (b.classList.contains('on') !== on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.querySelector('.sayi').replaceChildren(on ? svg('0 0 24 28', '<rect x="4" y="6" width="16" height="16" rx="3"/>', 'stp') : ico(X.speak)); }
      if (!on) return;
      var part = speech.at ? Math.min(speech.len, (Date.now() - speech.at) / 1000 * 13) : 0, f = (speech.done + part) / (speech.total || 1), bars = b.querySelectorAll('.wave i');
      bars.forEach(function (x, i) { x.classList.toggle('on', i < Math.round(f * bars.length)); });
    });
  }
  if (window.speechSynthesis) { if (speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', findVoice); setTimeout(findVoice, 0); window.addEventListener('pagehide', stopSay); }

  /* ---------- polling ---------- */

  function gap() {
    var now = Date.now();
    if (typingNow().length) { if (!S.fastSince) S.fastSince = now; if (now - S.fastSince < 180000) return POLL_TYPING; } else S.fastSince = 0;
    return now - S.sentAt < 45000 ? POLL_AFTER_SEND : POLL_MS;
  }
  /** The newest voice messages of the others are fetched ahead, one at a time, so a tap plays at once. Only into this page's memory. */
  var preT = null, preOn = false;
  function fastNet() { var c = navigator.connection; return navigator.onLine !== false && !(c && (c.saveData || /2g|3g/.test(c.effectiveType || ''))) && S.listMs < 8000; }
  function preNext() {
    var room = S.room, all = [room, room === 'team' ? 'private' : 'team'];
    for (var i = 0; i < 2; i++) {
      var l = (S.cache[all[i]] || []).filter(function (m) { var a = m.attachment; return a && a.kind === 'voice' && !a.gone && m.author !== S.me && !(a.size > 2097152); }).slice(-3).reverse();
      for (var j = 0; j < l.length; j++) if (!S.pre[all[i] + '/' + l[j].id] && !haveMedia(all[i], l[j].id, 'full')) return { room: all[i], m: l[j] };
    }
    return null;
  }
  function prefetch() {
    clearTimeout(preT); if (preOn || document.hidden || S.noAccess || !fastNet() || !preNext()) return;
    preT = setTimeout(function () {
      if (Object.keys(S.loading).length) { prefetch(); return; } // what is on the screen comes first
      var x = preNext(); if (!x || preOn || document.hidden || S.noAccess || !fastNet()) return;
      var end = function () { preOn = false; prefetch(); };
      preOn = true; S.pre[x.room + '/' + x.m.id] = 1; loadMedia(x.room, x.m.id, 'voice', 'full', end, end); // once, also when it fails: a tap asks again
    }, 700);
  }
  function next() { clearTimeout(S.timer); if (!document.hidden) S.timer = setTimeout(poll, gap()); }
  /** soft = a list of this room that is already on its way is enough (opening, changing rooms). */
  function poll(soft) {
    clearTimeout(S.timer); S.timer = setTimeout(poll, STUCK_MS + 100); // a call the network swallowed does not stop the room
    var f = S.fl[S.room]; if (f && Date.now() - f < STUCK_MS) { if (soft !== true) S.again = true; return; }
    ask(S.room);
  }
  /** Each room has its own call, so changing rooms never waits for the list of the other one. */
  function ask(room) {
    var at = S.fl[room] = Date.now() + Math.random() / 2, live = function () { return S.fl[room] === at; };
    askList(room, live, function (res) {
      if (!live()) return; delete S.fl[room]; S.listMs = Date.now() - at; netOk(); if (room === S.room) S.lastOk = Date.now();
      take(room, res); if (room !== S.room) { prefetch(); return; }
      markRead(room, S.cache[room]); resend(); askAgain(); prefetch();
      if (S.again || res.due) { S.again = false; poll(); return; }
      next(); peek(); if (S.view && PLACES_ON) refreshView(); else if (PLACES_ON) checkProp();
    }, function (e) {
      if (!live()) return; delete S.fl[room];
      if (e && e.message === 'denied') { denied(); return; }
      if (room !== S.room) return; setNet(NOCON); paintTyping();
      if (S.again || Date.now() - S.back < 20000) { S.again = false; clearTimeout(S.timer); S.timer = setTimeout(poll, 2000); } else next();
    });
  }
  function take(room, res) {
    var msgs = (res && res.messages) || [], ids = {}, sig = JSON.stringify(msgs), before = S.outbox.length, first = !S.loaded[room], old = {};
    S.typing[room] = Array.isArray(res && res.typing) ? res.typing : [];
    msgs.forEach(function (m) { ids[m.id] = true; if (S.rxHold[m.id]) m.reactions = S.rxHold[m.id]; });
    S.outbox = S.outbox.filter(function (p) { var here = p.room === room && ids[p.id]; if (here && !p.sent) unkeep(p.id); return !here; });
    S.loaded[room] = true;
    if (sig === S.sig[room] && before === S.outbox.length && !first) { if (room === S.room) { if (!S.view && (voiceTurned() || askTurned())) render(); else paintTyping(); } return; }
    (S.cache[room] || []).forEach(function (m) { old[m.id] = true; });
    if (!first && room === S.room && L.scrollHeight - L.scrollTop - L.clientHeight >= 160) S.fresh += msgs.filter(function (m) { return !old[m.id] && m.author !== S.me; }).length;
    S.sig[room] = sig; S.cache[room] = msgs; S.previews[room] = (res && res.previews) || {};
    Object.keys(NODES[room]).forEach(function (id) { if (!ids[id]) delete NODES[room][id]; });
    saveCache(room);
    if (room === S.room) render(); else chrome();
  }
  /** The other room, once a minute: its number on the tab, and an instant switch. Never marks anything as read. */
  function peek() {
    var room = S.room === 'team' ? 'private' : 'team';
    if (S.fl[room] || document.hidden || Date.now() - S.peekAt < PEEK_MS) return;
    S.peekAt = Date.now(); ask(room);
  }
  function markRead(room, msgs) {
    if (document.hidden || room !== S.room || S.view) return;
    var ids = msgs.filter(function (m) { return m.status && m.status[S.me] === 'pending' && !S.marking[m.id]; }).map(function (m) { return m.id; }).slice(0, 100);
    if (!ids.length) return;
    ids.forEach(function (id) { S.marking[id] = true; });
    RUN()
      .withSuccessHandler(function () { (S.cache[room] || []).forEach(function (m) { if (ids.indexOf(m.id) >= 0 && m.status && m.status[S.me] === 'pending') m.status[S.me] = 'read'; }); chrome(); })
      .withFailureHandler(function () { ids.forEach(function (id) { delete S.marking[id]; }); })
      .uiMarkRead(room, ids);
  }

  /* ---------- the list: only what changed ----------
     The page sends the marks of what it has. A server that does not know them ignores them and sends the whole list, as it always did: then nothing here is slower or different. */

  var MARKS = { team: null, 'private': null }; // room -> {order: marks, by: mark -> message as text, pv: quotes}, exactly as the server gave them
  /** The answer of the server on top of what is here. null = it does not fit. */
  function merge(had, r) {
    if (r.same) return had; if (!r.fresh || typeof r.fresh !== 'object') return null;
    var M = { order: r.order, by: {}, pv: {} };
    return r.order.every(function (k) {
      var f = r.fresh[k], s = f ? JSON.stringify(f) : had && had.by[k]; if (!s) return false; M.by[k] = s;
      var to = (f || JSON.parse(s)).replyTo, p = to && (f ? r.previews || {} : had.pv)[to]; if (p) M.pv[to] = p; return true;
    }) ? M : null;
  }
  function askList(room, live, ok, bad) {
    var had = MARKS[room], q = { h: had ? had.order : [] }; if (!S.inited && !S.initAt) q.init = true; if (room === 'team' && !S.lastOk) q.quick = true;
    RUN().withSuccessHandler(function (r) {
      if (!live()) return; if (r.now) { S.now = r.now; paintNow(); } if (r.members) gotInit(r); else if (!S.inited && !S.initAt) init();
      vqTake(r.viewed);
      if (!r.same && !Array.isArray(r.order)) { MARKS[room] = null; ok(r); return; } // the whole list
      var M = merge(had, r); if (!M) { MARKS[room] = null; if (had) askList(room, live, ok, bad); else bad(null); return; }
      MARKS[room] = M; ok({ messages: M.order.map(function (k) { return JSON.parse(M.by[k]); }), previews: M.pv, typing: r.typing, due: r.due });
    }).withFailureHandler(function (e) { if (had && live() && e && e.message === 'bad_request') { MARKS[room] = null; askList(room, live, ok, bad); } else bad(e); }).uiList(room, q);
  }

  /* ---------- the copy on this phone: the last messages, shown at once and refreshed right after ----------
     Words only (never a picture or a recording). The team room as before. The private room and the pairs only when KEEP is on, and then encrypted:
     AES-GCM with a key that the browser made and does not hand out, in this page's own database. Everything goes when the access is refused, when the
     room key changes, after CACHE_DAYS without opening (when the automatic cleaning is on), and when the owner deletes it. */

  var KEEP = MODE !== 'owner', VDB = NS + 'room-copy', VCAP = { team: 150000, 'private': 150000, pair: 90000, pairs: 20000 }, VALL = 650000; // bytes. All of it together is always under 1 MB
  var V = { db: null, key: null, tag: '', gen: 0, off: false, last: {}, wait: {}, busy: false };
  function bytes(s) { return new TextEncoder().encode(s); }
  function autoClean() { return store('room-copy-auto') !== '0'; }
  /** The newest messages that fit, at most CACHE_MAX. */
  function newest(list, cap) { var out = [], n = 0; for (var i = list.length - 1; i >= 0 && out.length < CACHE_MAX; i--) { n += bytes(JSON.stringify(list[i])).length + 60; if (n > cap * .7) break; out.unshift(list[i]); } return out; }
  function packRoom(room) {
    var M = MARKS[room], all = M ? M.order.map(function (k) { return JSON.parse(M.by[k]); }) : S.cache[room], msgs = newest(all, VCAP[room]), pv = {}, from = all.length - msgs.length;
    msgs.forEach(function (m) { var p = m.replyTo && S.previews[room][m.replyTo]; if (p) pv[m.replyTo] = { author: p.author, text: String(p.text).slice(0, 200) }; });
    return { at: Date.now(), members: S.members, messages: msgs, previews: pv, marks: M ? M.order.slice(from) : null };
  }
  function unpackRoom(room, c) {
    S.cache[room] = c.messages; S.previews[room] = c.previews || {}; if (c.members && c.members.team) S.members = c.members;
    if (!Array.isArray(c.marks) || c.marks.length !== c.messages.length) return;
    var M = { order: [], by: {}, pv: S.previews[room] }; // a long quote was cut for the copy: that message is asked for again
    c.messages.forEach(function (m, i) { var p = m.replyTo && M.pv[m.replyTo]; if (p && p.text.length >= 200) return; M.order.push(c.marks[i]); M.by[c.marks[i]] = JSON.stringify(m); }); MARKS[room] = M;
  }
  function saveCache(room) {
    if (MODE === 'owner' || !KEY || V.off || S.noAccess) return;
    if (room === 'private') { vsave('private', packRoom('private')); return; }
    try { var s = JSON.stringify(packRoom('team')); if (bytes(s).length <= VCAP.team) localStorage.setItem(NS + CACHE_KEY, s); else store(CACHE_KEY, null); } catch (_) { store(CACHE_KEY, null); }
  }
  function loadCache() {
    if (MODE === 'owner') return;
    try {
      var c = JSON.parse(store(CACHE_KEY) || 'null');
      if (!c || !KEY || (autoClean() && Date.now() - c.at > CACHE_DAYS * 864e5) || !Array.isArray(c.messages)) { store(CACHE_KEY, null); return; }
      unpackRoom('team', c);
    } catch (_) { store(CACHE_KEY, null); }
  }

  function vreq(q) { return new Promise(function (ok, no) { q.onsuccess = function () { ok(q.result); }; q.onerror = function () { no(q.error); }; }); }
  function vopen() {
    if (V.db) return Promise.resolve(V.db);
    return new Promise(function (ok, no) {
      var q = indexedDB.open(VDB, 1); q.onupgradeneeded = function () { q.result.createObjectStore('kv'); }; q.onerror = q.onblocked = function () { no(q.error); };
      q.onsuccess = function () { V.db = q.result; V.db.onversionchange = function () { vclose(); V.off = true; }; ok(V.db); }; // deleted from another window: this one stops saving too
    });
  }
  function vclose() { V.gen++; V.key = null; V.last = {}; V.wait = {}; if (V.db) { V.db.close(); V.db = null; } }
  function vtx(mode) { return V.db.transaction('kv', mode).objectStore('kv'); }
  function vtag() { return crypto.subtle.digest('SHA-256', bytes('room-copy|' + KEY)).then(function (b) { return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }); }
  function vmeta() { return { tag: V.tag, seen: Date.now(), auto: autoClean() }; }
  /** Opens the copy, throws away what may not be shown any more, and gives a key. */
  function vready() {
    if (V.key) return Promise.resolve(null);
    var g = V.gen, all = {};
    return vtag().then(function (t) { if (g !== V.gen) throw 0; V.tag = t; return vopen(); }).then(function () {
      var s = vtx('readonly'); return Promise.all([vreq(s.getAllKeys()), vreq(s.getAll())]);
    }).then(function (r) {
      r[0].forEach(function (k, i) { all[k] = r[1][i]; });
      var m = all.meta; if (all.key && m && m.tag === V.tag && !(autoClean() && Date.now() - m.seen > CACHE_DAYS * 864e5)) return all.key;
      all = {}; return vreq(vtx('readwrite').clear()).then(function () { return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); });
    }).then(function (k) {
      if (g !== V.gen || !V.db) throw 0; V.key = k; var s = vtx('readwrite'); s.put(k, 'key'); return vreq(s.put(vmeta(), 'meta'));
    }).then(function () { return all; });
  }
  function vload() {
    if (!KEEP) { try { if (MODE !== 'owner') indexedDB.deleteDatabase(VDB); } catch (_) {} return; } // switched off: what an earlier version kept goes
    var g = V.gen; try {
      vready().then(function (all) {
        Object.keys(all || {}).forEach(function (id) {
          var r = all[id]; if (!r || !r.data) return;
          crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv, additionalData: bytes(V.tag + '|' + id) }, V.key, r.data).then(function (b) { if (g === V.gen && !S.noAccess) vshow(id, JSON.parse(new TextDecoder().decode(b))); }).catch(function () { if (g === V.gen && V.db) try { vtx('readwrite').delete(id); } catch (_) {} });
        });
      }).catch(function () {}); // no database here, or it is full or blocked: the room works as without a copy
    } catch (_) {}
  }
  function vshow(id, o) {
    if (id === 'private') { if (S.loaded.private || S.cache.private.length || !Array.isArray(o.messages)) return; unpackRoom('private', o); if (S.room === 'private' && !S.view) S.toBottom = true; if (S.room === 'private') render(); else chrome(); return; }
    if (!PLACES_ON || DATA[id]) return; DATA[id] = o;
    if (S.view && id === S.view + (ARG ? ARG.id : '')) { S.pairEnd = true; draw(); }
  }
  /** Keeps the newest version of one place, one write at a time. */
  function vsave(id, o) {
    if (!KEEP || MODE === 'owner' || !KEY || V.off || S.noAccess) return;
    V.wait[id] = o; if (V.busy) return; V.busy = true; vnext();
  }
  function vnext() {
    var id = Object.keys(V.wait)[0]; if (!id) { V.busy = false; return; }
    var o = V.wait[id], g, end = function () { vnext(); }; delete V.wait[id];
    try {
      vready().then(function () {
        g = V.gen; var at = o.at; delete o.at; var s = JSON.stringify(o); if (V.last[id] === s) return; var raw = bytes(s), cap = VCAP[id] || VCAP.pair, iv = crypto.getRandomValues(new Uint8Array(12)); if (raw.length > cap) return;
        return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: bytes(V.tag + '|' + id) }, V.key, raw).then(function (d) {
          if (g !== V.gen || V.off || S.noAccess || !V.db) return; return vroom(id, d.byteLength).then(function () {
            if (g !== V.gen || V.off || S.noAccess || !V.db) return; var t = vtx('readwrite'); t.put(vmeta(), 'meta'); return vreq(t.put({ iv: iv, data: d, at: at || Date.now() }, id)).then(function () { V.last[id] = s; });
          });
        });
      }).then(end, end);
    } catch (_) { V.busy = false; }
  }
  /** Makes room: the pair that was not opened for the longest time goes first. */
  function vroom(id, size) {
    var s = vtx('readonly'); return Promise.all([vreq(s.getAllKeys()), vreq(s.getAll())]).then(function (r) {
      var l = r[0].map(function (k, i) { return { k: k, n: r[1][i] && r[1][i].data ? r[1][i].data.byteLength : 0, at: r[1][i] && r[1][i].at }; }).filter(function (x) { return x.n && x.k !== id; }), n = l.reduce(function (a, x) { return a + x.n; }, size), t = vtx('readwrite');
      l.sort(function (a, b) { return (a.k === 'private') - (b.k === 'private') || a.at - b.at; }).forEach(function (x) { if (n > VALL) { n -= x.n; delete V.last[x.k]; t.delete(x.k); } });
    });
  }
  function keepView(v, a, r) { if (v === 'pairs') vsave('pairs', { pairs: r.pairs || [] }); else if (v === 'pair') vsave('pair' + a.id, { messages: newest(r.messages || [], VCAP.pair), more: true, typing: [] }); }
  /** Removes all of it. Resolves true only after looking again and finding nothing. Words that were not sent yet are not a copy, they stay. */
  function wipeCopy() {
    store(CACHE_KEY, null);
    var clear = V.db ? vreq(vtx('readwrite').clear()).catch(function () {}) : Promise.resolve();
    return clear.then(function () { vclose(); return new Promise(function (ok, no) { var q = indexedDB.deleteDatabase(VDB); q.onsuccess = ok; q.onerror = no; setTimeout(no, 4000); }); })
      .then(function () { return indexedDB.databases ? indexedDB.databases() : []; })
      .then(function (l) { return !l.some(function (d) { return d.name === VDB; }) && store(CACHE_KEY) === null; }).catch(function () { return false; });
  }
  function copySize() {
    var t = store(CACHE_KEY), n = t ? bytes(t).length : 0; if (!KEEP || V.off) return Promise.resolve(n);
    return Promise.race([vopen().then(function () { return vreq(vtx('readonly').getAll()); }).then(function (a) { a.forEach(function (r) { if (r && r.data) n += r.data.byteLength; }); return n; }).catch(function () { return n; }),
      new Promise(function (ok) { setTimeout(function () { ok(n); }, 1500); })]); // a database that never answers must not keep the sheet (and its delete button) closed
  }
  /** The sheet: how much it takes, delete now, and the automatic cleaning. */
  function copySheet() {
    copySize().then(function (n) {
      var on = autoClean(), sw = act('ניקוי אוטומטי', function () { store('room-copy-auto', on ? '0' : '1'); if (V.db && V.key) try { vtx('readwrite').put(vmeta(), 'meta'); } catch (_) {} copySheet(); }, 'row', ico('<path d="M20 12a8 8 0 1 1-2.500-5.800"/><path d="M20 3v4.500h-4.500"/>'));
      sw.setAttribute('role', 'switch'); sw.setAttribute('aria-checked', on); sw.append(h('span', { cls: 'swt' }, on ? 'פועל' : 'כבוי', h('i')));
      open('העותק בטלפון', h('h2', {}, 'העותק בטלפון'), h('p', { cls: 'sub' }, n ? 'ההודעות האחרונות שמורות כאן כדי שהחדר ייפתח מיד. בלי תמונות והקלטות. תופס עכשיו \u2066' + fmtSize(n) + '\u2069.' : 'אין עכשיו עותק בטלפון.'),
        n ? act('למחוק את העותק מהטלפון', function () { var b = this; b.disabled = true; V.off = true; wipeCopy().then(function (ok) { close(); toast(ok ? 'העותק נמחק מהטלפון' : 'המחיקה לא הצליחה, אפשר לנסות שוב'); }); }, 'pri') : null,
        n ? h('p', { cls: 'sub' }, 'ההודעות נשארות בחדר. רק הפתיחה הבאה תהיה איטית יותר.') : null,
        sw, h('p', { cls: 'sub' }, (on ? 'אחרי ' + CACHE_DAYS + ' ימים בלי כניסה לחדר העותק כבר לא נפתח, ונמחק לבד.' : 'העותק נשאר עד שמוחקים אותו.') + ' הגודל תמיד מתחת למגה אחד.'), act('סגור', close, 'quiet'));
    });
  }

  /** The key was revoked: nothing stays on the device or on the screen. The key itself goes only when the server says no twice; a network or server error never removes it. */
  function denied() {
    if (!S.noAccess && MODE !== 'owner' && KEY) { var k = KEY; setTimeout(function () { RUN().withSuccessHandler(function () { S.noAccess = false; setNet(''); init(); poll(); restore(); }).withFailureHandler(function (e) { if (e && e.message === 'denied' && store('roomKey') === k) { store('roomKey', null); unkeep(); } }).uiInit(); }, 1500); }
    Object.keys(S.media).forEach(function (k) { URL.revokeObjectURL(S.media[k].url); }); S.media = {}; S.pre = {}; S.prop = false;
    clearTimeout(S.timer); S.noAccess = true; wipeCopy(); stopSay(); stopPlayer(); close(); closeViewer();
    S.fl = {}; S.inited = false; MARKS = { team: null, 'private': null }; S.cache = { team: [], private: [] }; S.previews = { team: {}, private: {} }; S.sig = { team: '', private: '' }; NODES = { team: {}, private: {} }; S.outbox = [];
    leaveView(); if (PLACES_ON) placesWipe();
    setNet('אין גישה. צריך לפתוח את החדר מהקישור האישי.'); render();
  }

  /* ---------- sending ---------- */

  function grow() { T.style.height = ''; T.parentNode.classList.toggle('full', !!T.value && T.scrollHeight > 148); if (T.value) { var w = Math.min(148, T.scrollHeight); if (w > T.offsetHeight) T.style.height = w + 'px'; } }
  function post(o, blob) {
    var p = { id: newId(), room: o.room, text: o.text || '', to: o.to, replyTo: o.reply ? o.reply.id : '', pv: o.reply ? { author: o.reply.author, text: o.reply.text } : null, att: o.att || null, failed: false, sent: false, ts: new Date().toISOString() };
    if (o.pair) { p.room = 'pair'; p.pair = o.pair.id; } // no recipient, no reply, and the room's own are left as they are
    if (blob) { // kept locally, so it plays or shows at once
      var type = blobType(o.att.mime, o.att.kind);
      S.media[mkey(p.room, p.id, 'full')] = { url: URL.createObjectURL(type === blob.type ? blob : new Blob([blob], { type: type })), mime: type, name: o.att.name, thumb: false };
    }
    S.tapAt = Date.now(); S.outbox.push(p); keep(p); if (p.pair) S.pairEnd = true; else { clearReply(); S.toBottom = true; } trySend(p);
  }
  /* What was not sent yet waits in this device's own database, also through a reload: the owner's words and files only, each one removed the moment the server has it. */
  var ODB = null;
  function odb(cb) {
    if (ODB) { cb(ODB); return; }
    try { var q = indexedDB.open(NS + 'room-out', 1); q.onupgradeneeded = function () { q.result.createObjectStore('out', { keyPath: 'id' }); }; q.onsuccess = function () { ODB = q.result; cb(ODB); }; q.onerror = function () { cb(null); }; } catch (_) { cb(null); }
  }
  function outDo(f) { odb(function (d) { if (!d) return; try { f(d.transaction('out', 'readwrite').objectStore('out')); } catch (_) {} }); }
  function keep(p) { if (S.noAccess) return; outDo(function (s) { s.put({ id: p.id, room: p.room, pair: p.pair || '', text: p.text, to: p.to, replyTo: p.replyTo, pv: p.pv, att: p.att, ts: p.ts, net: p.net !== false }); }); }
  function unkeep(id) { outDo(function (s) { if (id) s.delete(id); else s.clear(); }); }
  function restore() {
    odb(function (d) { if (!d) return; try { var q = d.transaction('out').objectStore('out').getAll(); q.onsuccess = function () {
      var n = 0; q.result.sort(function (a, b) { return a.ts < b.ts ? -1 : 1; }).forEach(function (r) {
        if (S.noAccess || S.outbox.some(function (p) { return p.id === r.id; })) return; n++;
        if (!r.pair) delete r.pair; r.failed = true; r.sent = false; S.outbox.push(r); // the server may have it already: the same id is never written twice
        if (r.att && r.att.b64) { var t = blobType(r.att.mime, r.att.kind); S.media[mkey(r.room, r.id, 'full')] = { url: URL.createObjectURL(new Blob([b64ToBytes(r.att.b64)], { type: t })), mime: t, name: r.att.name, thumb: false }; }
      });
      if (!n) return; if (S.view) { if (S.pair) draw(); } else { S.toBottom = true; render(); } if (S.lastOk) poll(); // the list first: what it already has is not sent again
    }; } catch (_) {} });
  }
  /** Not an answer of our server (its refusals are one lower-case word): the network, or an error page on the way. */
  function lost(e) { return !/^[a-z_]+$/.test((e && e.message) || '') || /^(busy|error)$/.test(e.message); } // busy, or a fault on its side: the same message may pass in a moment
  /** The connection is back: what was lost on the way goes again, oldest first, one at a time, with its own id, so the server never writes it twice. */
  function resend() {
    if (S.resending) return; var now = Date.now(), w = S.outbox.filter(function (x) { return x.failed && x.net; }), p = w.filter(function (x) { return (x.tries || 0) < 5 || now >= x.after; })[0];
    if (!p || now < p.after) return; // the oldest first. After five tries it steps aside and is tried every few minutes
    p.tries = (p.tries || 0) + 1; p.after = now + WAIT[Math.min(p.tries, WAIT.length) - 1]; S.resending = true; trySend(p, true);
  }
  var WAIT = [2000, 8000, 20000, 60000, 180000, 300000];
  function repaint(p) { if (p.pair) { if (S.pair && S.pair.id === p.pair) draw(); } else if (p.room === S.room) render(); }
  function trySend(p, again) {
    p.failed = false; p.sent = false; p.at = Date.now(); if (!again) S.sentAt = Date.now();
    var turning = !again, land = function () { if (again) S.resending = false; if (!turning) return; turning = false; S.spin--; key.land(); chrome(); };
    if (turning) { S.spin++; setTimeout(land, 1200); } // the key is free again quickly, the bubble keeps showing "שולח"
    repaint(p);
    var r = RUN()
      .withSuccessHandler(function () { p.sent = true; unkeep(p.id); land(); repaint(p); if (p.pair && S.pair && S.pair.id === p.pair) fetchView(); poll(); resend(); })
      .withFailureHandler(function (e) { p.failed = true; p.net = lost(e); if (!p.net) keep(p); land(); if (!again && p.pair) S.pairEnd = true; else if (!again && p.room === S.room) S.toBottom = true; repaint(p); }); // same id on retry, the server dedupes
    if (p.pair) r.uiPairPost(p.pair, p.id, p.text, p.att || null); else r.uiPost(p.room, p.id, p.text, p.to, p.replyTo, p.att || null);
  }
  function curTo() { return S.to[S.room] || others(S.room)[0] || 'all'; }
  function sendText() {
    var t = T.value, a = S.att; if (!t.trim() && !a) return; S.tapAt = Date.now();
    if (t.length > 18000 || bytes(t).length > 36700) { setNet('ההודעה ארוכה מדי'); return; }
    var o = { room: S.room, pair: S.pair, text: t.trim() ? t : '', to: curTo(), reply: S.reply };
    T.value = ''; S.att = null; grow();
    if (!a) { post(o); return; }
    chrome();
    readB64(a.file, function (b64) { o.att = { kind: a.kind, mime: a.mime, name: a.name, b64: b64, size: a.size }; if (a.dur) o.att.dur = a.dur; post(o, a.file); URL.revokeObjectURL(a.url); },
      function () { setNet('לא הצלחתי לקרוא את הקובץ'); if (S.room === o.room && !T.value) { T.value = t; S.att = a; chrome(); grow(); } });
  }
  function readB64(blob, cb, fail) {
    var fr = new FileReader();
    fr.onload = function () { var s = String(fr.result || ''); cb(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = function () { if (fail) fail(); };
    fr.readAsDataURL(blob);
  }
  function pickFile() {
    var f = this.files && this.files[0]; this.value = ''; if (!f) return;
    if (!f.size) { setNet('הקובץ ריק'); return; }
    if (f.size > MAX_FILE) { setNet('הקובץ גדול מדי, עד 10MB'); return; }
    var mime = String(f.type || '').toLowerCase() || 'application/octet-stream', kind = IMAGE_MIMES.indexOf(mime) >= 0 ? 'image' : /^audio\//.test(mime) ? 'audio' : 'file';
    if (S.pair && kind !== 'image') { setNet('בשיחה בזוג אפשר לשלוח רק תמונה'); return; }
    setNet(''); dropAtt(); var a = S.att = { file: f, kind: kind, mime: mime, name: f.name || kind, size: f.size, url: URL.createObjectURL(f) }; chrome();
    if (kind === 'audio') { var au = new Audio(); au.preload = 'metadata'; au.addEventListener('loadedmetadata', function () { if (isFinite(au.duration) && au.duration > 0) a.dur = Math.round(au.duration * 10) / 10; }); au.src = a.url; }
  }
  function dropAtt() { if (S.att) URL.revokeObjectURL(S.att.url); S.att = null; }

  /* ---------- voice recording ---------- */

  function pickRecMime() {
    var opts = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (var i = 0; i < opts.length; i++) { try { if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(opts[i])) return opts[i]; } catch (_) {} }
    return '';
  }
  function startRec() {
   
    if (S.rec || S.asking) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { setNet('ההקלטה לא נתמכת כאן. אפשר לצרף קובץ שמע מכפתור הפלוס.'); return; }
    hideToast(); stopSay(); if (S.player.audio && !S.player.audio.paused) S.player.audio.pause(); // the microphone must not record the room's own playback
    var room = S.room, pair = S.pair; S.asking = true;
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 } }).then(function (stream) {
      S.asking = false;
      if (room !== S.room || pair !== S.pair || S.view && !pair) { stream.getTracks().forEach(function (t) { t.stop(); }); return; } // the owner moved on while the permission question was open
      var mime = pickRecMime(), rec;
      try { rec = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64000 }) : new MediaRecorder(stream); } catch (_) { rec = new MediaRecorder(stream); }
      var R = S.rec = { stream: stream, rec: rec, mime: mime, chunks: [], levels: [], level: 0, n: 0, start: Date.now(), dur: 0, room: room, pair: pair, to: curTo(), reply: S.reply, timer: null, ctx: null, an: null, buf: null, send: false };
      rec.ondataavailable = function (e) { if (e.data && e.data.size) R.chunks.push(e.data); };
      rec.onstop = function () { finishRec(R); };
      try {
        R.ctx = new (window.AudioContext || window.webkitAudioContext)(); R.an = R.ctx.createAnalyser(); R.an.fftSize = 1024; R.buf = new Uint8Array(R.an.fftSize);
        R.ctx.createMediaStreamSource(stream).connect(R.an);
      } catch (_) { R.an = null; }
      rec.start(1000);
      var wv = $('recwave'); wv.replaceChildren(); for (var i = 0; i < 18; i++) wv.append(h('i'));
      R.timer = setInterval(recTick, 50); chrome(); onScroll(); rmic.wake(); recTick();
    }, function () { S.asking = false; setNet('אין גישה למיקרופון. צריך לאשר מיקרופון לדף, או לצרף קובץ שמע מכפתור הפלוס.'); });
  }
  function recTick() {
    var R = S.rec; if (!R) return;
    var sec = (Date.now() - R.start) / 1000, lvl = .15; $('rectime').textContent = fmtDur(Math.floor(sec));
    if (R.an) { R.an.getByteTimeDomainData(R.buf); var sum = 0; for (var i = 0; i < R.buf.length; i++) { var x = (R.buf[i] - 128) / 128; sum += x * x; } lvl = Math.min(1, Math.sqrt(sum / R.buf.length) * 4); }
    R.level = lvl; if (!rmic.on) rmic.wake();
    if (R.n++ % 2 === 0) { R.levels.push(lvl); var b = $('recwave').children, o = R.levels.slice(-18); for (var k = 0; k < b.length; k++) b[k].style.transform = 'scaleY(' + Math.max(.08, o[k - 18 + o.length] || 0) + ')'; }
    if (sec >= MAX_REC_SEC) stopRec(true);
  }
  function stopRec(send) {
    var R = S.rec; if (!R) return;
    R.dur = (Date.now() - R.start) / 1000; if (send && R.dur < .7) return; // the second tap of a double tap must not send an empty clip
    S.rec = null; R.send = !!send; clearInterval(R.timer); if (send) S.tapAt = Date.now();
    try { if (R.rec.state !== 'inactive') R.rec.stop(); else finishRec(R); } catch (_) { finishRec(R); }
    R.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (_) {} });
    if (R.ctx) { try { R.ctx.close(); } catch (_) {} }
    chrome(); onScroll();
  }
  function finishRec(R) {
    if (R.finished) return; R.finished = true;
    var type = (R.rec && R.rec.mimeType) || R.mime || 'audio/webm', blob = new Blob(R.chunks, { type: type }); R.chunks = [];
    if (!R.send) { if (R.dur >= 1 && blob.size) toast('ההקלטה בוטלה', 'לשלוח בכל זאת', function () { sendRec(R, blob, type); }); return; }
    sendRec(R, blob, type);
  }
  function sendRec(R, blob, type) {
    if (R.dur < .7 || !blob.size) { setNet('ההקלטה קצרה מדי'); return; }
    if (blob.size > MAX_FILE) { setNet('ההקלטה גדולה מדי'); return; }
    var base = type.split(';')[0].toLowerCase(), ext = base === 'audio/mp4' ? '.m4a' : base === 'audio/ogg' ? '.ogg' : '.webm', wave = [], V = R.levels, N = 40;
    for (var i = 0; i < N; i++) { var a = Math.floor(i * V.length / N), b = Math.max(a + 1, Math.floor((i + 1) * V.length / N)), mx = 0; for (var j = a; j < b && j < V.length; j++) mx = Math.max(mx, V[j]); wave.push(Math.round(mx * 9)); }
    readB64(blob, function (b64) { post({ room: R.room, pair: R.pair, to: R.to, reply: R.reply, att: { kind: 'voice', mime: base, name: 'voice' + ext, b64: b64, dur: Math.round(R.dur * 10) / 10, wave: wave, size: blob.size } }, blob); }, function () { setNet('ההקלטה לא נשמרה'); });
  }

  /* ---------- reply / rooms ---------- */

  function startReply(m) {
    if (S.prevTo === null) S.prevTo = S.to[S.room];
    S.reply = { id: m.id, author: m.author, text: label(m).slice(0, 80) };
    if (m.author !== S.me && others(S.room).indexOf(m.author) >= 0) S.to[S.room] = m.author;
    chrome(); T.focus();
  }
  function clearReply() { if (S.prevTo !== null) S.to[S.room] = S.prevTo; S.prevTo = null; S.reply = null; chrome(); }
  function switchRoom(room) {
    if (S.rec || (room === S.room && !S.view)) return;
    if (S.view) { leaveView(); if (room === S.room) { S.toBottom = true; render(); poll(true); return; } }
    clearReply(); S.draft[S.room] = { text: T.value, att: S.att }; // a private draft can never be sent to the team by mistake
    var d = S.draft[room] || { text: '', att: null }; S.room = room; T.value = d.text; S.att = d.att; grow();
    S.fresh = 0; S.wi = 0; stopSay(); stopPlayer(); hideToast(); close(); S.toBottom = true;
    L.classList.remove('sw'); void L.offsetWidth; L.classList.add('sw'); S.again = false; render(); poll(true);
  }
  function leaveView() { stopSay(); stopPlayer(); leavePair(); S.view = null; delete BOX.dataset.void; }
  /** The one composer serves a pair too. What the owner was writing in the room waits aside, whole: words, file, reply, recipient. */
  function enterPair(p) {
    S.aside = { text: T.value, att: S.att, reply: S.reply, prevTo: S.prevTo }; S.att = S.reply = S.prevTo = null;
    S.pair = p; S.pairEnd = true; T.value = S.pairText[p.id] || ''; grow();
  }
  function leavePair() {
    if (!S.pair) return; S.pairText[S.pair.id] = T.value; S.pair = null;
    var o = S.aside; T.value = o.text; S.att = o.att; S.reply = o.reply; S.prevTo = o.prevTo; S.aside = null; grow();
  }

  /* ---------- emoji panel ---------- */

  var CATS = [['recent', 'אחרונים', '⏰'], ['Smileys & Emotion', 'פרצופים', '😀'], ['People & Body', 'אנשים', '👋'], ['Animals & Nature', 'טבע', '🐶'], ['Food & Drink', 'אוכל', '🍎'], ['Travel & Places', 'מקומות', '🚗'], ['Activities', 'פעילות', '⚽'], ['Objects', 'חפצים', '💡'], ['Symbols', 'סמלים', '💜']];
  var TONES = ['', '🏻', '🏼', '🏽', '🏾', '🏿'], P = { cat: 'recent', tone: 0 }, LIST = null;
  var EMOJI = {{emoji}}; // page/emoji.txt. Any other emoji can be typed from the keyboard of the device
  function recents() { try { var r = JSON.parse(store('room-emoji') || 'null'); if (Array.isArray(r) && r.length) return r; } catch (_) {} return QUICK.concat(SEED); }
  function recent(e) { store('room-emoji', JSON.stringify([e].concat(recents().filter(function (x) { return x !== e; })).slice(0, 35))); }
  function toned(x) { if (!x[3] || !P.tone) return x[0]; var a = Array.from(x[0]); if (a[1] === '\uFE0F') a.splice(1, 1); a.splice(1, 0, TONES[P.tone]); return a.join(''); }
  function needList(cb) { if (!LIST) LIST = EMOJI; cb(); }
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { var i = e.target; io.unobserve(i); if (i.load) i.load(); else i.src = i.dataset.src; } }); }, { root: sh, rootMargin: '520px' }) : null;
  function panel(onPick) {
    var pb = h('div', { cls: 'pb' }), inp = h('input', { type: 'search', placeholder: "חיפוש אימוג'י", 'aria-label': "חיפוש אימוג'י", enterkeyhint: 'search', autocomplete: 'off', cls: 're-input' }), cats = h('div', { cls: 'cats' }), grid = h('div', { cls: 'eg' }), ttl = h('h3', {}), tones = h('div', { cls: 'tones', role: 'radiogroup', 'aria-label': 'גוון עור' });
    var line = onPick ? null : h('div', { cls: 'line' });
    function pv() { if (line) line.replaceChildren.apply(line, T.value ? rich(T.value.slice(-60)) : [h('span', {}, 'מה שתבחר ייכנס להודעה')]); }
    function pick(e) { return function () { var b = this; if (!Shape3D.reduced()) { b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit'); }
      if (onPick) return setTimeout(function () { onPick(e); }, Shape3D.reduced() ? 0 : 260);
      recent(e); var at = T.selectionEnd == null ? T.value.length : T.selectionEnd; T.setRangeText(e, at, at, 'end'); chrome(); grow(); pv(); }; }
    function fill(list) { var f = document.createDocumentFragment(); list.forEach(function (x) { var e = toned(x); f.append(h('button', { 'aria-label': x[1], on: pick(e) }, em(e))); }); grid.replaceChildren(f); pb.scrollTop = 0; if (!list.length) grid.append(h('p', { cls: 'none' }, 'לא נמצא. אפשר לנסות מילה אחרת.')); }
    function show(noList) { var q = inp.value.trim().replace(/["'״׳]/g, '').toLowerCase(), all = LIST || {};
      cats.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', !q && b.dataset.k === P.cat); }); tones.hidden = !!q || P.cat !== 'People & Body';
      tones.replaceChildren.apply(tones, TONES.map(function (t, i) { return h('button', { role: 'radio', 'aria-checked': P.tone === i, 'aria-label': i ? 'גוון ' + i : 'צהוב רגיל', on: function () { P.tone = i; show(); } }, em('✋' + t)); }));
      if (noList === true && (q || P.cat !== 'recent')) { ttl.textContent = ''; grid.replaceChildren(h('p', { cls: 'none' }, "רשימת האימוג'י לא נטענה. אפשר לסגור ולפתוח שוב.")); return; }
      if (q) { var hit = [], ws = q.split(/\s+/); for (var g in all) all[g].forEach(function (x) { var n = (x[1] + ' ' + x[2]).replace(/["'״׳]/g, ''); if (ws.every(function (w) { return n.indexOf(w) >= 0; })) hit.push([x, (QUICK.indexOf(x[0]) >= 0 ? -50 : 0) + (x[1] === q ? -100 : x[1].indexOf(ws[0]) === 0 ? 0 : x[1].indexOf(ws[0]) >= 0 ? 100 : 200) + x[1].length]); }); hit.sort(function (a, b) { return a[1] - b[1]; }); ttl.textContent = 'נמצאו ' + hit.length; return fill(hit.slice(0, 200).map(function (x) { return x[0]; })); }
      var c = CATS.filter(function (k) { return k[0] === P.cat; })[0]; ttl.textContent = c[1];
      fill(P.cat === 'recent' ? recents().map(function (e) { return [e, e, '', 0]; }) : all[P.cat] || []); }
    CATS.forEach(function (k) { cats.append(h('button', { 'data-k': k[0], 'aria-label': k[1], on: function () { P.cat = k[0]; inp.value = ''; show(!LIST); } }, em(k[2]))); });
    var tm; inp.addEventListener('input', function () {
      var typed = firstEmoji(inp.value); if (typed) { inp.value = ''; if (onPick) onPick(typed); else pick(typed).call(inp); return; } // an emoji from the phone's own keyboard works too
      clearTimeout(tm); tm = setTimeout(function () { show(!LIST); }, 120);
    });
    pb.append(ttl, tones, grid);
    open("אימוג'י", !onPick && FLAGS.stickers && !S.pair ? stickerSeg('emoji') : null, inp, cats, pb, line, h('div', { cls: 'pf' }, onPick ? act('סגור', close, '') : act('סיום', close, 'pri')));
    pv(); show(); needList(show);
  }

  /* ---------- recipient, plus menu, display ---------- */

  $('to').addEventListener('click', function () {
    var cur = curTo(), box = h('div', { role: 'radiogroup' });
    (S.room === 'team' ? ['all'] : []).concat(others(S.room)).forEach(function (n) {
      var b = act(n === 'all' ? 'כולם' : nm(n), function () { S.to[S.room] = n; if (S.prevTo !== null) S.prevTo = n; close(); chrome(); }, 'row', tok(n));
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', cur === n); if (cur === n) b.append(h('span', { cls: 'end' }, 'נבחר')); box.append(b);
    });
    open('נמען', h('h2', {}, 'למי ההודעה?'), box, act('סגור', close, 'quiet'));
  });
  $('clip').addEventListener('click', function () {
    if (S.pair) { open('הוספה להודעה', h('div', { cls: 'two' }, h('button', { cls: 'tile', on: function () { panel(); } }, em('😂'), h('span', {}, "אימוג'י")), h('button', { cls: 'tile', on: function () { close(); $('fimg').click(); } }, ico(X.img), h('span', {}, 'תמונה'))), act('סגור', close, 'quiet')); return; } // a picture too: who cannot see it gets it in words
    function tile(t, pic, f, c) { return h('button', { cls: 'tile ' + (c || ''), on: f }, pic, h('span', {}, t)); }
    open('הוספה להודעה', h('div', { cls: FLAGS.stickers ? 'two' : 'three' }, FLAGS.stickers ? stickerTile(tile) : null, tile("אימוג'י", em('😂'), function () { panel(); }),
      tile('תמונה', ico(X.img), function () { close(); $('fimg').click(); }), tile('קובץ', ico(X.file), function () { close(); $('file').click(); })), act('סגור', close, 'quiet'));
  });
  function setLook(k, v) { D[k] = v; store('room-' + k, v); look(); key.wake(); }
  function look() { var c = getComputedStyle(document.documentElement).getPropertyValue('--head').trim(), m = document.querySelector('meta[name="theme-color"]'); if (m && c) m.content = c; }
  function settings() {
    function pick(k, v, t) { var b = act(t, function () { setLook(k, v); settings(); grow(); }, 'pk', ico('<path d="M5 12.500l4.500 4.500L19 7.500"/>')); b.setAttribute('aria-pressed', D[k] === v); return b; }
    open('תצוגה', h('h2', {}, 'תצוגה'), h('div', { cls: 'two' }, pick('theme', 'paper', 'יום'), pick('theme', 'night', 'לילה'), pick('size', 'm', 'טקסט רגיל'), pick('size', 'l', 'טקסט גדול')), act('סגור', close, 'quiet'));
  }
  var PLACES_ON = FLAGS.library || FLAGS.board || FLAGS.pairs || FLAGS.stickers, PLACES = FLAGS.library || FLAGS.board || FLAGS.pairs;
  $('more').append(ico(PLACES ? X.more : X.look));
  $('more').addEventListener('click', function () { if (S.rec) return; if (PLACES) places(); else settings(); });
  var dark = window.matchMedia('(prefers-color-scheme: dark)');
  D.theme = store('room-theme') || (dark.matches ? 'night' : 'paper'); D.size = store('room-size') || 'm'; look();
  dark.addEventListener('change', function () { if (!store('room-theme')) { D.theme = dark.matches ? 'night' : 'paper'; look(); key.wake(); } });
  /* ================================================================================================
     Library, procedures, weekly board, pair rooms, stickers. 
     Nothing here is invented: every page shows what the server returned, or says it could not load.
     ================================================================================================ */

  var DATA = {}, FIL = { lib: { project: '', state: '' }, board: { project: '', state: '' } }, ARG = null;
  var MARK = { open: 0, work: 1, done: 2 }, MTXT = { open: 'עוד לא התחיל', work: 'בעבודה', done: 'הושלם' };
  function placesInit() {}
  /* a proposal that waits: a dot on the header button, and the words on the way to it. Only what the server said; a server without the field shows nothing */
  var propAt = 0, propGo = false;
  function noteProp(v, r) { var p = v === 'proc' ? !!(r && r.proposal) : !!(r && r.procedures && r.procedures.waiting); if (v !== 'proc' && v !== 'lib') return; if (p !== S.prop) { S.prop = p; chrome(); } }
  function checkProp() {
    if (!FLAGS.library || Date.now() - propAt < 300000) return; propAt = Date.now();
    ask2('Library', [], function (r) { if (S.noAccess) return; DATA.lib = r; noteProp('lib', r); if (S.view === 'lib') draw(); }, function () {});
  }
  function placesWipe() { DATA = {}; IDR = {}; TDR = null; S.pairText = {}; STK = null; Object.keys(STKURL).forEach(function (k) { URL.revokeObjectURL(STKURL[k]); }); STKURL = {}; SQ = []; }
  function ask2(fn, args, ok, bad) { var r = RUN().withSuccessHandler(ok).withFailureHandler(bad || function () { toast('לא הצלחתי, אפשר לנסות שוב'); }); r['ui' + fn].apply(r, args); }
  /* a task has one or more doers. An older server knows only t.owner */
  function doers(t) { return t.owners && t.owners.length ? t.owners : [t.owner]; }
  function andList(a) { a = a.map(nm); return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' ' + pfx('ו', a[a.length - 1]); }
  function faces(ns) { return ns.length < 2 ? tok(ns[0]) : h('span', { cls: 'duo' }, ns.map(tok)); }
  function two(a, b) { return h('span', { cls: 'duo' }, tok(a), tok(b)); }
  function head(t, sub) { return h('div', { cls: 'ph' }, h('h1', {}, t), sub ? h('p', {}, sub) : null); }
  function lrow(ic, t, sub, end, f) { return h('button', { cls: 'lr', on: f }, ic, h('span', { cls: 'lt' }, h('b', { dir: 'auto' }, t), sub ? h('small', { dir: 'auto' }, sub) : null), end || null); }
  function st3(k) { return svg('-6 -6 92 112', '<path d="' + DOT + '"/>' + (k === 1 ? '<path class="hf" d="' + HALF + '"/>' : ''), 'sm big3 k' + k); }

  var LOAD = { lib: ['Library'], proc: ['Procedures'], board: ['Board'], pairs: ['Pairs'], pair: ['PairList'] };
  function goView(v, arg) {
    if (S.rec) return; leavePair(); propGo = v === 'proc' && S.prop; S.view = v; ARG = arg || null; if (v === 'pair') enterPair(arg); close(); hideToast(); stopSay(); stopPlayer(); L.scrollTop = 0;
    $('back').firstElementChild.textContent = v === 'proc' ? 'חזרה לספרייה' : BACKT[v] || (v === 'pair' ? arg.from ? 'חזרה לחיפוש' : 'חזרה לשיחות' : 'חזרה לשיחה');
    var k = v + (arg ? arg.id : ''); if (DATA[k]) draw(); else { BOX.className = 'void'; BOX.replaceChildren(voidEl('load')); chrome(); } fetchView();
  }
  var viewAt = 0, viewN = 0, viewGot = 0, DECIDING = '';
  function refreshView() { if (OWN[S.view]) return; if (Date.now() - viewAt > (S.view === 'pair' ? 9000 : 30000)) fetchView(); }
  function fetchView() {
    if (OWN[S.view] === true) return;
    var v = S.view, a = ARG, k = v + (a ? a.id : ''), n = ++viewN; viewAt = Date.now();
    ask2(LOAD[v][0], a ? a.args || [a.id] : [], function (r) { if (n < viewGot) return; viewGot = n; noteProp(v, r); if (v === 'pair') gotPair(a.id, r); if (JSON.stringify(DATA[k]) === JSON.stringify(r)) { drawn(); return; } DATA[k] = r; keepView(v, a, r); if (S.view === v && ARG === a) draw(); }, function (e) {
      if (e && e.message === 'denied') return denied();
      if (S.view === v && DATA[k] && DATA[k].typing && DATA[k].typing.length) { DATA[k].typing = []; draw(); }
      if (S.view !== v || DATA[k]) return; BOX.className = 'void'; BOX.replaceChildren(h('div', { cls: 'empty' }, h('h2', {}, 'לא נטען'), h('p', {}, 'החיבור לא הצליח.'), act('לנסות שוב', function () { goView(v, a); }, 'pri')));
    });
  }
  /** What the list already has is no longer on its way. */
  function gotPair(id, r) { var have = {}; (r.messages || []).forEach(function (m) { have[m.id] = true; }); var n = S.outbox.length; S.outbox = S.outbox.filter(function (p) { var here = p.pair === id && have[p.id]; if (here && !p.sent) unkeep(p.id); return !here; }); if (n !== S.outbox.length) delete DATA['pair' + id]; }
  function draw() { if (S.pair && !DATA['pair' + S.pair.id]) return chrome(); // still loading: drawn when the list is here
    var t = L.scrollTop, end = S.pair && (S.pairEnd || L.scrollHeight - t - L.clientHeight < 160), stay = S.pair && !end ? hold() : null; S.pairEnd = false; barOff(); BOX.className = ''; delete BOX.dataset.void; BOX.replaceChildren.apply(BOX, VIEWS[S.view](DATA[S.view + (ARG ? ARG.id : '')]).filter(Boolean)); chrome(); L.scrollTop = end ? L.scrollHeight : t; if (stay) stay(); if (S.pair) { paintPlayer(); paintSay(); }
    var w = propGo && S.view === 'proc' && BOX.querySelector('.prop'); if (w) { propGo = false; w.scrollIntoView({ block: 'center' }); } drawn(); onScroll(); }
  $('back').firstElementChild.addEventListener('click', backView);

  /** One quiet button. The choices open in a sheet, so the page itself stays clean. */
  function filterBtn(v, items, states) {
    var f = FIL[v], projects = []; items.forEach(function (x) { if (x.project && projects.indexOf(x.project) < 0) projects.push(x.project); });
    if (projects.length < 2 && !states) return null;
    var on = [f.project, f.state && states[f.state]].filter(Boolean).join(', ');
    return h('button', { cls: 'flt' + (on ? ' on' : ''), on: function () {
      function row(t, k, val) { var b = act(t, function () { f[k] = val; close(); draw(); }, 'row'); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', f[k] === val); return b; }
      open('סינון', projects.length > 1 ? h('h2', {}, 'פרויקט') : null, projects.length > 1 ? h('div', { role: 'radiogroup' }, row('כל הפרויקטים', 'project', ''), projects.map(function (p) { return row(p, 'project', p); })) : null,
        states ? h('h2', { cls: 'gap' }, 'מצב') : null, states ? h('div', { role: 'radiogroup' }, row('הכל', 'state', ''), Object.keys(states).map(function (k) { return row(states[k], 'state', k); })) : null, act('סגור', close, 'quiet'));
    } }, ico('<path d="M4 7h16M7 12h10M10 17h4"/>'), h('span', {}, 'מציג '), h('b', {}, on || 'הכל'));
  }
  function filtered(v, items) { var f = FIL[v]; return items.filter(function (x) { return (!f.project || x.project === f.project) && (!f.state || x.state === f.state); }); }
  function version(p) { return !p.version ? 'עוד אין גרסה מאושרת' : 'גרסה ' + p.version + (p.approvedAt ? ', אושרה ' + dayName(p.approvedAt) : ''); }
  function none(t) { return h('p', { cls: 'note' }, t); }

  var VIEWS = {
    lib: function (r) {
      var all = r.items || [], items = filtered('lib', all), pr = r.procedures;
      return [head('ספרייה', 'הקבצים שכל הצוות עובד לפיהם'), pr ? h('button', { cls: 'pin', on: function () { goView('proc'); } }, h('b', {}, 'הנהלים שלנו'), h('span', {}, version(pr)), pr.waiting ? h('span', { cls: 'hint' }, WAITS) : null) : null,
        filterBtn('lib', all, null), items.length ? h('div', { cls: 'ls' }, items.map(function (x) { return lrow(ico(x.kind === 'image' ? X.img : X.file), x.name, [nm(x.by), dayName(x.ts), x.note].filter(Boolean).join(', '), null, function () { openItem(x); }); })) : none('עוד אין כאן קבצים.')];
    },
    proc: function (r) {
      var pp = r.proposal;
      return [head('הנהלים שלנו', version(r)),
        h('article', { cls: 'doc' }, (r.sections || []).map(function (x) { return [h('h2', { dir: 'auto' }, x.title), h('p', { dir: 'auto' }, linkify(x.text))]; }).reduce(function (a, b) { return a.concat(b); }, [])),
        pp && pp.id === DECIDING ? h('p', { cls: 'note', role: 'status' }, 'שומר את ההחלטה שלך') : pp ? h('div', { cls: 'ls prop' }, lrow(tok(pp.author), nm(pp.author) + ' ' + 'מציע' + ' שינוי', pp.text, h('span', { cls: 'cue' }, 'לראות'), function () {
          function dec(d) { return function () { function show() { if (S.view === 'proc') draw(); if (S.view) fetchView(); }
            close(); if (DECIDING) return; DECIDING = pp.id; draw(); var left = 2;
            (function go() { ask2('ProcDecide', [pp.id, d], function () { DECIDING = ''; delete DATA.lib; if (DATA.proc) DATA.proc.proposal = null; show(); toast(d === 'approve' ? 'אושר, גרסה ' + (r.version + 1) : 'לא אושר'); },
              function () { if (left--) { setTimeout(go, 2500); return; } DECIDING = ''; show(); toast('ההחלטה לא נשמרה, אפשר לנסות שוב'); }); })(); // the same answer twice is one decision on the server
          }; }
          open('הצעת שינוי', h('div', { cls: 'from' }, tok(pp.author), nm(pp.author)), h('p', { cls: 'big', dir: 'auto' }, linkify(pp.text)), act('לאשר, זו תהיה גרסה ' + (r.version + 1), dec('approve'), 'send'), h('div', { cls: 'two' }, act('לא לאשר', dec('reject'), ''), act('להחליט אחר כך', close, 'quiet')));
        })) : null, h('p', { cls: 'note' }, 'רק אתה מאשר שינויים.')];
    },
    board: function (r) {
      var top = [head('לוח שבועי', r.week || ''), boardSeg(r)]; if (r.ideas && BTAB === 'ideas') return top.concat(ideasView(r.ideas));
      var all = r.tasks || [], ts = filtered('board', all), out = top.concat(r.many ? act('משימה חדשה', taskForm, 'inew', ico(X.plus)) : [], weekCard(r, all)), who = [], by = {};
      if (!all.length) return out;
      out.push(filterBtn('board', all, MTXT));
      ts.forEach(function (t) { var k = doers(t).slice().sort().join('|'); if (!by[k]) { by[k] = { n: doers(t), t: [] }; who.push(k); } by[k].t.push(t); });
      who.sort(function (a, b) { return (by[b].n.length > 1) - (by[a].n.length > 1); }); // what is done together comes first, once
      who.forEach(function (k) { var g = by[k]; out.push(h('section', { cls: 'who' }, h('h2', {}, faces(g.n), h('span', {}, andList(g.n))), g.t.map(function (t) {
        return h('button', { cls: 'tk ' + t.state, on: function () { if (Date.now() - IDT > 600) task(t); } }, st3(MARK[t.state] || 0), h('span', { dir: 'auto' }, t.title), h('small', { cls: 'wait' }, t.due || '', t.waitsFor && t.state !== 'done' ? tok(t.waitsFor) : null)); }))); });
      if (!ts.length) out.push(none('אין משימות בסינון הזה.')); return out;
    },
    pairs: function (r) { return [head('שיחות בזוגות', 'אפשר לקרוא ולכתוב בכל שיחה. החלטות חוזרות לחדר הצוות'), h('div', { cls: 'ls' }, (r.pairs || []).map(function (p) { return lrow(two(p.a, p.b), nm(p.a) + ' ' + pfx('ו', p.b), p.last || 'עוד לא דיברו השבוע', h('span', { cls: 'le' }, p.ts ? h('small', {}, whenShort(p.ts)) : null, null), function () { goView('pair', p); }); }))]; },
    pair: function (r) {
      var p = ARG, out = [head(nm(p.a) + ' ' + pfx('ו', p.b), 'מה שתכתוב כאן יגיע לשניהם')], g = null, day = '', ms = r.messages || [], mine = S.outbox.filter(function (x) { return x.pair === p.id; });
      var ty = typers(r.typing, [p.a, p.b], ms), row = ty.length ? h('div', { cls: 'pty' }, typingRow(ty)) : null; // only when the server says so
      if (!ms.length && !mine.length) return row ? out.concat(row) : out.concat(h('div', { cls: 'empty slim' }, two(p.a, p.b), h('h2', {}, 'עוד לא דיברו'), h('p', {}, 'כשהם יתחילו, תוכל לקרוא הכל כאן. אפשר גם לכתוב לשניהם.')));
      if (r.more) out.push(h('p', { cls: 'note mid' }, 'מוצגות ההודעות האחרונות'));
      ms.map(function (m) { return [m, null]; }).concat(mine.map(function (x) { return [outMsg(x), x]; })).forEach(function (y) {
        var m = y[0], x = y[1], own = m.author === S.me, att = m.attachment, said = typed(m) ? m.text : '';
        var d = dayKey(m.ts); if (d !== day) { day = d; g = null; out.push(h('div', { cls: 'day' }, dayName(m.ts))); }
        if (!g || g.dataset.n !== m.author) { g = h('div', { cls: 'grp' + (m.author === p.b ? ' far' : ''), 'data-n': m.author, 'data-a': own ? 'own' : null }, own ? null : h('div', { cls: 'gh' }, tok(m.author), nm(m.author))); out.push(g); }
        g.append(h('article', { cls: 'b msg' + (own ? ' mine' : '') + (att ? (att.kind === 'image' ? ' wide' : ' voice wide') : ''), 'data-id': m.id }, att ? (att.kind === 'image' ? imageEl(m, att, 'pair') : audioEl(m, att, 'pair')) : null, descEl(m), said || !att ? h('p', { cls: 'text' + (onlyEmoji(m.text) ? ' jumbo' : ''), dir: 'auto' }, linkify(said || m.text)) : null,
          att && m.transcript ? h('p', { cls: 'tx transcript', dir: 'auto' }, byLine(m), ' ', rich(m.transcript)) : null, !own && speech.voice && speakable(m.text || '') ? sayBtn(m) : null,
          h('div', { cls: 'mt' }, own ? h('span', { cls: 'st' + (x && x.failed ? ' bad' : '') }, mark(m, x), statusText(m, x)) : null, h('span', { cls: 'time' }, fmtTime(m.ts))), x && x.failed && x.net ? h('p', { cls: 'later' }, LATER) : null, x && x.failed ? h('button', { cls: 'ask warn', on: function () { trySend(x); } }, 'לנסות לשלוח שוב') : null));
      });
      return out.concat(row || [], h('p', { cls: 'note mid' }, 'מה שיוחלט כאן יופיע כסיכום בחדר הצוות'));
    }
  };
  function openItem(x) {
    if (x.kind === 'image') { openViewer('library', { id: x.id }, { kind: 'image', name: x.name }); return; }
    toast('פותח את הקובץ'); loadMedia('library', x.id, 'file', 'full', function (e) { hideToast(); var a = h('a', { href: e.url, download: x.name, rel: 'noopener' }); document.body.append(a); a.click(); a.remove(); }, function () { toast('הקובץ לא נטען'); });
  }
  function whenShort(ts) { var k = dayKey(ts); return k === dayKey(Date.now()) ? fmtTime(ts) : k === dayKey(Date.now() - 864e5) ? 'אתמול' : new Date(ts).toLocaleDateString('he-IL', { weekday: 'long', timeZone: TZ }); }

  /* the week at a glance. The server's text is the source: its titles become headings, the words stay as they are */
  var WT = ['מה נעשה', 'מה פתוח', 'מי מחכה למי', 'מה הוחלט בחדר הצוות'];
  function weekParts(t) { var out = [], c = null; String(t || '').split('\n').forEach(function (l) { if (WT.indexOf(l.trim()) >= 0) out.push(c = { t: l.trim(), l: [] }); else if (l.trim()) { if (!c) out.push(c = { t: '', l: [] }); c.l.push(l.trim()); } }); return out; }
  function weekSheet(w, title) {
    open(title, h('div', { cls: 'wkh' }, h('div', {}, h('h2', {}, title), h('p', { cls: 'sub' }, w.week)), speech.voice ? sayBtn({ id: 'week' + w.week, text: w.text }, 'להקשיב לסיכום') : null),
      h('div', { cls: 'wk' }, weekParts(w.text).map(function (p) { return h('section', {}, p.t ? h('h3', {}, p.t) : null, p.l.map(function (x) { return h('p', { dir: 'auto' }, linkify(x)); })); })), act('סגור', close, 'quiet'));
  }
  function weekCard(r, all) {
    var s = r.summary, last = r.lastWeek, done = all.filter(function (t) { return t.state === 'done'; }), live = all.filter(function (t) { return t.state !== 'done'; }), work = live.filter(function (t) { return t.state === 'work'; }).length, wait = live.filter(function (t) { return t.waitsFor; });
    var dec = s ? weekParts(s.text).filter(function (p) { return p.t === WT[3]; })[0] : null;
    var links = h('div', { cls: 'wkl' }, s && (all.length || dec) ? act('לסיכום המלא', function () { weekSheet(s, 'סיכום השבוע'); }, '') : null, last ? act('שבוע שעבר', function () { weekSheet(last, 'שבוע שעבר'); }, '') : null);
    if (!all.length && !dec) return h('div', { cls: 'empty slim' }, st3(0), h('h2', {}, 'שבוע חדש, לוח נקי'), h('p', {}, 'משימה שמישהו מהצוות יוסיף תופיע כאן.'), last ? links : null);
    function row(t, v) { return h('div', { cls: 'wr' }, h('dt', {}, t), h('dd', { dir: 'auto' }, v)); }
    function many(n, one, more) { return n === 1 ? one : n + ' ' + more; }
    return h('section', { cls: 'week', 'aria-label': 'סיכום השבוע' }, h('dl', {},
      row('נעשה', done.length ? done.slice(-2).map(function (t) { return t.title; }).join(', ') + (done.length > 2 ? ', ועוד ' + (done.length - 2) : '') : 'עוד לא הושלמה משימה'),
      row('פתוח', live.length ? many(live.length, 'משימה אחת', 'משימות') + (work ? ', ' + many(work, 'אחת בעבודה', 'בעבודה') : '') : 'הכל הושלם'),
      dec ? row('הוחלט', dec.l.length > 1 ? dec.l.length + ' החלטות' : dec.l[0]) : null),
      wait.length ? wait.slice(0, 3).map(function (t) { return h('button', { cls: 'need', on: function () { task(t); } }, faces(doers(t).slice(0, 2).concat(t.waitsFor)), h('span', { dir: 'auto' }, h('b', {}, andList(doers(t)) + (doers(t).length > 1 ? ' מחכים ' : ' מחכה ') + pfx('ל', t.waitsFor)), t.title + (t.waitNote ? '. ' + t.waitNote : ''))); }) : h('p', { cls: 'wn' }, live.length ? 'אף אחד לא מחכה.' : ''), wait.length > 3 ? h('p', { cls: 'wn' }, 'ועוד ' + (wait.length - 3) + ' מחכים, בסיכום המלא') : null, links);
  }

  /* ideas for the week, the second tab of the board. An idea belongs to nobody until the owner turns it into a task */
  var BTAB = 'tasks', IDR = {}, IDT = 0; // IDT: the second tap of a double tap must not open the idea behind the sheet. IDR: what the owner wrote and did not save yet, by idea ("new" for a new one), with the id it will have
  document.addEventListener('click', function (e) { if (Date.now() - IDT < 450 && !sh.contains(e.target) && !$('toast').contains(e.target)) { e.stopPropagation(); e.preventDefault(); } }, true); // it must not press what was under the sheet either
  function boardSeg(r) {
    if (!r.ideas) return null; // a server without ideas: the board as it was
    var n = r.ideas.filter(function (x) { return !x.task; }).length;
    return h('div', { cls: 'seg bs', role: 'tablist' }, [['tasks', 'משימות'], ['ideas', 'רעיונות']].map(function (k) {
      return h('button', { role: 'tab', 'aria-selected': BTAB === k[0], on: function () { boardTab(k[0]); } }, k[1], k[0] === 'ideas' && n ? h('span', { cls: 'n' }, String(n)) : null); }));
  }
  function boardTab(k) { BTAB = k; L.scrollTop = 0; if (S.view === 'board' && DATA.board) draw(); }
  function ideasView(all) {
    var now = all.filter(function (x) { return x.current; }), old = all.filter(function (x) { return !x.current; });
    function list(xs) { return h('div', { cls: 'ls' }, xs.map(function (x) {
      return h('button', { cls: 'lr idea' + (x.task ? ' done' : ''), 'data-id': x.id, on: function () { if (Date.now() - IDT > 600) idea(x); } }, tok(x.by), h('span', { cls: 'lt' }, h('b', { dir: 'auto' }, x.title), x.text && !x.task ? h('small', { cls: 'ix', dir: 'auto' }, x.text.replace(/\n+/g, '\n')) : null,
        h('small', {}, x.task ? 'הפך למשימה, אצל ' + andList(doers(x)) : x.saving ? 'נשמר עכשיו' : nm(x.by) + (x.project ? ', ' + x.project : ''))), x.task ? st3(2) : null); })); }
    return [act('רעיון חדש', function () { ideaForm(null); }, 'inew', ico(X.plus)),
      now.length ? list(now) : old.length ? none('עוד אין רעיונות לשבוע הזה.') : h('div', { cls: 'empty slim' }, st3(0), h('h2', {}, 'יש מקום לרעיונות'), h('p', {}, 'כל אחד מהצוות יכול להוסיף כאן רעיון לשבוע. גם אתה.')),
      old.length ? h('h2', { cls: 'ih' }, 'משבועות קודמים') : null, old.length ? list(old) : null];
  }
  function idea(x) {
    if (x.saving) return;
    open('רעיון', h('div', { cls: 'from' }, tok(x.by), nm(x.by), h('span', { cls: 'cnt' }, dayName(x.ts))), h('p', { cls: 'big', dir: 'auto' }, x.title), x.text ? h('p', { cls: 'it', dir: 'auto' }, linkify(x.text)) : null,
      x.project ? h('p', { cls: 'sub', dir: 'auto' }, 'פרויקט, ' + x.project) : null, x.task ? h('p', { cls: 'sub' }, 'הפך למשימה, אצל ' + andList(doers(x))) : act('להפוך למשימה', function () { ideaOwner(x); }, 'send'),
      x.task ? null : h('div', { cls: 'two' }, act('לערוך', function () { ideaForm(x); }, ''), act('להסיר', function () { ideaRemove(x); }, '')), act('סגור', close, 'quiet'));
  }
  function ideaOwner(x) {
    pickDoers(x.title, [], 'להפוך למשימה', function (ns) {
      if (x.task) return; x.task = '-'; x.owner = ns[0]; x.owners = ns; draw(); // the second tap finds it done, and the server makes one task only
      ask2('IdeaTask', [x.id, ns.length > 1 ? ns : ns[0]], function (r) { fetchView(); toast('נוספה משימה, אצל ' + andList(r && r.idea ? doers(r.idea) : ns), 'ללוח', function () { boardTab('tasks'); }); },
        function () { x.task = x.owner = ''; x.owners = []; if (S.view === 'board') draw(); fetchBoard(); toast('לא נשמר, אפשר לנסות שוב'); });
    }, function () { idea(x); });
  }
  /** Everybody in the team as large buttons. One tap puts a person in or takes the owner out, `ch` hears of it. `on` is changed in place. */
  function people(on, ch) {
    return h('div', { cls: 'ppl', role: 'group', 'aria-label': 'מי מטפל' }, others('team').concat(S.me).map(function (n) {
      var b = act(n === S.me ? 'אני' : nm(n), function () { var i = on.indexOf(n); if (i < 0) on.push(n); else on.splice(i, 1); b.setAttribute('aria-pressed', i < 0); ch(); }, 'pk pp', tok(n));
      b.append(ico('<path d="M5 12.5l4.500 4.500L19 7.500"/>')); b.setAttribute('aria-pressed', on.indexOf(n) >= 0); return b; }));
  }
  function pickDoers(title, now, label, ok, back) {
    var on = now.slice(), go = act(label, function () { if (!on.length) return; IDT = Date.now(); close(); ok(on); }, 'send'); go.disabled = !on.length;
    open('מי מטפל', h('h2', {}, 'מי מטפל בזה?'), h('p', { cls: 'sub', dir: 'auto' }, title), people(on, function () { go.disabled = !on.length; }), h('p', { cls: 'hint2' }, 'אפשר לבחור כמה.'), go, act('חזרה', back, 'quiet'));
  }
  var TDR = null; // a new task that the owner wrote and did not save yet, with the id it will have
  function taskForm() {
    var d = TDR || (TDR = { id: newId(), title: '', due: '', project: '', owners: [] }), go = act('להוסיף ללוח', function () { if (d.title.trim() && d.owners.length) taskSave(d); }, 'send');
    function can() { go.disabled = !d.title.trim() || !d.owners.length; }
    can(); open('משימה חדשה', h('h2', {}, 'משימה חדשה'), fld(d, 'title', 'input', 'מה צריך לעשות', 200, can), h('p', { cls: 'ppt' }, 'מי מטפל? אפשר לבחור כמה.'), people(d.owners, can), fld(d, 'due', 'input', 'עד מתי, לא חובה', 40, can), fld(d, 'project', 'input', 'פרויקט, לא חובה', 60, can), go, act('סגור', close, 'quiet'));
    if (!d.title) sh.querySelector('input').focus();
  }
  function taskSave(d) {
    var v = { title: d.title.trim(), due: d.due.trim(), project: d.project.trim(), owners: d.owners.slice() }, b = DATA.board; IDT = Date.now(); close();
    if (b && b.tasks && !b.tasks.some(function (y) { return y.id === d.id; })) b.tasks.push({ id: d.id, title: v.title, due: v.due, project: v.project, owner: v.owners[0], owners: v.owners, asked: [], state: 'open', waitsFor: '', waitNote: '', summaryId: '', saving: true });
    if (S.view === 'board') draw();
    ask2('BoardAdd', [d.id, v], function () { if (TDR === d) TDR = null; fetchBoard(); toast('נוספה משימה, אצל ' + andList(v.owners)); }, function () {
      if (b && b.tasks) { b.tasks = b.tasks.filter(function (y) { return !(y.saving && y.id === d.id); }); if (S.view === 'board') draw(); } fetchBoard(); toast('המשימה לא נשמרה', 'לנסות שוב', taskForm); });
  }
  function ideaRemove(x) {
    open('להסיר רעיון', h('h2', {}, 'להסיר את הרעיון?'), h('p', { cls: 'sub', dir: 'auto' }, x.title), act('כן, להסיר', function () {
      IDT = Date.now(); close(); var b = DATA.board; if (b && b.ideas) b.ideas = b.ideas.filter(function (y) { return y.id !== x.id; }); if (S.view === 'board') draw();
      ask2('IdeaSet', [x.id, { remove: true }], fetchBoard, function () { fetchBoard(); toast('לא הוסר, אפשר לנסות שוב'); });
    }, 'pri'), act('חזרה', function () { idea(x); }, 'quiet'));
  }
  function fetchBoard() { if (S.view === 'board') fetchView(); }
  function fld(d, name, tag, label, max, ch) {
    var e = h(tag, { maxlength: max, dir: 'auto', type: tag === 'input' ? 'text' : null, enterkeyhint: tag === 'input' ? 'next' : null, 'data-f': name }); e.value = d[name]; e.dir = dirOf(d[name]) === 'rtl' || !d[name] ? 'rtl' : 'auto';
    e.addEventListener('input', function () { d[name] = e.value; e.dir = e.value && dirOf(e.value) !== 'rtl' ? 'auto' : 'rtl'; ch(); }); return h('label', { cls: 'fl2' }, h('span', {}, label), e);
  }
  function ideaForm(x) {
    var k = x ? x.id : 'new', d = IDR[k] || (IDR[k] = x ? { id: x.id, title: x.title, text: x.text, project: x.project } : { id: newId(), title: '', text: '', project: '' }), go;
    function field(name, tag, label, max) { return fld(d, name, tag, label, max, function () { go.disabled = !d.title.trim(); }); }
    go = act(x ? 'לשמור' : 'להוסיף את הרעיון', function () { if (d.title.trim()) ideaSave(x, k, d); }, 'send'); go.disabled = !d.title.trim();
    open(x ? 'עריכת רעיון' : 'רעיון חדש', h('h2', {}, x ? 'לערוך את הרעיון' : 'רעיון לשבוע הזה'), field('title', 'input', 'הרעיון בקצרה', 120), field('text', 'textarea', 'עוד משפט או שניים, לא חובה', 500), field('project', 'input', 'פרויקט, לא חובה', 60), go, act(x ? 'חזרה' : 'סגור', function () { if (x) { delete IDR[k]; idea(x); } else close(); }, 'quiet'));
    if (!x) sh.querySelector('input').focus();
  }
  function ideaSave(x, k, d) {
    var v = { title: d.title.trim(), text: d.text.trim(), project: d.project.trim() }, b = DATA.board; IDT = Date.now(); close();
    if (x) Object.keys(v).forEach(function (f) { x[f] = v[f]; }); else if (b && b.ideas && !b.ideas.some(function (y) { return y.id === d.id; })) b.ideas.unshift({ id: d.id, by: S.me, title: v.title, text: v.text, project: v.project, ts: new Date().toISOString(), current: true, task: '', owner: '', saving: true });
    if (S.view === 'board') draw();
    ask2(x ? 'IdeaSet' : 'IdeaAdd', [d.id, v], function () { delete IDR[k]; fetchBoard(); }, function () { // the words wait in the form, and the same id is never a second idea
      if (!x && b && b.ideas) { b.ideas = b.ideas.filter(function (y) { return !(y.saving && y.id === d.id); }); if (S.view === 'board') draw(); } fetchBoard(); toast('הרעיון לא נשמר', 'לנסות שוב', function () { ideaForm(x); }); });
  }
  function person(n) { return n ? h('dd', {}, tok(n), nm(n)) : h('dd', {}, 'אף אחד'); }
  function task(t) {
    if (t.saving) return; var ow = doers(t), many = DATA.board && DATA.board.many;
    function save(ch) { close(); Object.keys(ch).forEach(function (k) { t[k] = ch[k]; }); draw(); ask2('BoardSet', [t.id, ch], function () { fetchView(); }, function () { toast('לא נשמר, אפשר לנסות שוב'); fetchView(); }); }
    open('משימה', h('p', { cls: 'big', dir: 'auto' }, t.title), h('dl', { cls: 'meta2' }, h('div', {}, h('dt', {}, ow.length > 1 ? 'מטפלים' : 'מטפל'), h('dd', {}, faces(ow), h('span', {}, andList(ow)))), t.asked && t.asked.length ? h('div', {}, h('dt', {}, 'ביקשו את'), h('dd', {}, faces(t.asked), h('span', {}, andList(t.asked)))) : null, h('div', {}, h('dt', {}, 'מחכה'), t.waitsFor ? h('dd', {}, tok(t.waitsFor), toName(t.waitsFor)) : person('')), t.due ? h('div', {}, h('dt', {}, 'עד'), h('dd', {}, t.due)) : null, t.project ? h('div', {}, h('dt', {}, 'פרויקט'), h('dd', { dir: 'auto' }, t.project)) : null),
      t.summaryId ? act('לסיכום בחדר הצוות', function () { close(); S.room = 'team'; leaveView(); render(); if (BOX.querySelector('article[data-id="' + t.summaryId + '"]')) jump(t.summaryId); else toast('הסיכום כבר לא בין ההודעות האחרונות'); }, 'pri') : null,
      h('div', { role: 'radiogroup' }, Object.keys(MTXT).map(function (k) { var b = act(MTXT[k], function () { save({ state: k }); }, 'row', st3(MARK[k])); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', t.state === k); return b; })),
      many ? act('לשנות מטפלים', function () { pickDoers(t.title, ow, 'לשמור', function (ns) { t.owner = ns[0]; save(ns.indexOf(t.waitsFor) < 0 ? { owners: ns } : { owners: ns, waitsFor: '' }); }, function () { task(t); }); }, '') : null,
      t.waitsFor ? act('כבר לא מחכה', function () { save({ waitsFor: '' }); }, '') : act('לבקש תמיכה', function () {
        open('בקשת תמיכה', h('h2', {}, 'ממי צריך תמיכה?'), h('div', {}, others('team').filter(function (n) { return ow.indexOf(n) < 0 && (t.asked || []).indexOf(n) < 0; }).map(function (n) { return act(nm(n), function () { save({ waitsFor: n }); }, 'row', tok(n)); })), act('חזרה', function () { task(t); }, 'quiet'));
      }, ''), act('סגור', close, 'quiet'));
  }
  function places() {
    open('עוד מקומות', toolBar(), h('div', { cls: 'ls' },
      FLAGS.library ? lrow(ico('<path d="M5 4h5v16H5zM10 4h4v16h-4zM15.500 5l3.500-.8 2 15-3.500.8z"/>'), 'ספרייה', S.prop ? WAITS : 'הנהלים והקבצים', S.prop ? h('i', { cls: 'dot' }) : null, function () { goView('lib'); }) : null,
      FLAGS.board ? lrow(ico('<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>'), 'לוח שבועי', DATA.board && DATA.board.ideas ? 'משימות ורעיונות לשבוע' : 'מי עושה מה השבוע', null, function () { BTAB = 'tasks'; goView('board'); }) : null,
      FLAGS.pairs ? lrow(ico('<path d="M4 5h11a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M20 9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1v3l-4-3h-3"/>'), 'שיחות בזוגות', 'גלויות לך', null, function () { goView('pairs'); }) : null,
      lrow(ico(X.look), 'תצוגה', 'יום או לילה, גודל הטקסט', null, settings),
      KEEP ? lrow(ico('<rect x="6" y="2.500" width="12" height="19" rx="3"/><path d="M12 7.500v6M9.500 11l2.500 2.500 2.500-2.500M10.500 18h3"/>'), 'העותק בטלפון', 'פתיחה מהירה, מחיקה וניקוי אוטומטי', null, copySheet) : null), act('סגור', close, 'quiet'));
  }

  /* stickers: pictures come from the room's private storage after sign-in, never from the public site */
  var STK = null, STKURL = {};
  var SQ = [], SW = {}, SN = 0; // at most 4 pictures on the way at once, Apps Script limits simultaneous runs
  function stickerURL(id, still, cb, bad, later) {
    var k = id + (still ? '/s' : '/a'); if (STKURL[k]) return cb(STKURL[k]);
    if (SW[k]) { SW[k].push([cb, bad]); return; }
    SW[k] = [[cb, bad]]; SQ[later ? 'push' : 'unshift']([k, id, !!still]); stickerNext(); // a sticker in the talk comes before the panel
  }
  function stickerNext() {
    while (SN < 4 && SQ.length) (function (q) {
      SN++;
      function end(url) { var w = SW[q[0]] || []; delete SW[q[0]]; SN--; if (url) STKURL[q[0]] = url; w.forEach(function (f) { if (url) f[0](url); else if (f[1]) f[1](); }); stickerNext(); }
      ask2('Sticker', [q[1], q[2]], function (r) { var u = ''; try { u = URL.createObjectURL(new Blob([b64ToBytes(r.b64)], { type: 'image/webp' })); } catch (_) {} end(u); }, function () { end(''); });
    })(SQ.shift());
  }
  function stickerPic(id, name, move) { var i = h('img', { alt: name }), a = h('img', { alt: '', cls: 'an' }), b = h('span', { cls: 'stk' }, i, a), t; stickerURL(id, true, function (u) { i.src = u; }, function () { b.classList.add('bad'); b.append(name); });
    b.play = function (times) { if (Shape3D.reduced()) return; stickerURL(id, false, function (u) { clearTimeout(t); a.onload = function () { b.classList.add('on'); t = setTimeout(function () { b.classList.remove('on'); }, 2490 * (times > 1 ? times : 1)); }; a.src = ''; a.src = u; }); }; if (move) b.play(); return b; }
  /* a sticker in the talk moves by itself, three rounds, each time it comes into view; a tap plays it again */
  var STKAT = {}, stkEye = window.IntersectionObserver ? new IntersectionObserver(function (es) { es.forEach(function (e) {
    var k = e.target.stkId, now = Date.now(); if (!e.isIntersecting) { if (e.target.isConnected) delete STKAT[k]; return; }
    if (!STKAT[k]) STKAT[k] = now; if (now - STKAT[k] < 9000) e.target.play(3); // the list may be redrawn while it moves: the new picture goes on, a later redraw stays still
  }); }, { threshold: .6 }) : null;
  function stickerEl(m, att) { var p = stickerPic(att.id, att.name, false); p.stkId = m.id; if (stkEye) stkEye.observe(p); return h('button', { cls: 'sbt', 'aria-label': 'מדבקה, ' + att.name + '. הקשה מנגנת', on: function () { p.play(); } }, p); }
  function stickerTile(tile) { return tile('המדבקות שלי', ico('<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8l-6 6H6a2 2 0 0 1-2-2z"/><path d="M14 20v-4a2 2 0 0 1 2-2h4M9 10h.01M14 10h.01"/>'), stickerPanel); }
  function stickerSeg(on) { return h('div', { cls: 'seg', role: 'tablist' }, [['emoji', "אימוג'י", function () { panel(); }], ['stickers', 'המדבקות שלי', stickerPanel]].map(function (k) { return h('button', { role: 'tab', 'aria-selected': on === k[0], on: k[2] }, k[1]); })); }
  function stickerPanel() {
    var g = h('div', { cls: 'sg' }), pb = h('div', { cls: 'pb' }, g); open('המדבקות שלי', stickerSeg('stickers'), pb, h('div', { cls: 'pf' }, act('סגור', close, '')));
    function fill() { g.replaceChildren.apply(g, STK.map(function (s) { var i = h('img', { alt: '' }); i.dataset.src = '-'; i.load = function () { stickerURL(s.id, true, function (u) { i.src = u; }, function () { i.replaceWith(s.name); }, true); }; if (io) io.observe(i); else i.load(); return h('button', { 'aria-label': s.name, on: function () { stickerSend(s); } }, i); })); }
    function ready() { if (STK.length) fill(); else g.replaceWith(h('p', { cls: 'note mid' }, 'עוד אין כאן מדבקות. כשיהיו, הן יופיעו כאן.')); }
    if (STK && STK.length) fill(); else ask2('Stickers', [], function (r) { STK = (r && r.stickers) || []; ready(); }, function () { g.replaceWith(none('המדבקות לא נטענו. אפשר לסגור ולפתוח שוב.')); });
  }
  function stickerSend(s) {
    var inp = h('input', { type: 'text', maxlength: 200, placeholder: 'כמה מילים, לא חובה', 'aria-label': 'תיאור קצר, לא חובה' });
    open(s.name, h('h2', {}, 'לשלוח את המדבקה?'), h('p', { cls: 'sub' }, toLine(S.room, curTo())), h('div', { cls: 'pvs' }, stickerPic(s.id, s.name, true)), inp, act('שלח', function () { var t = inp.value.trim(); close(); post({ room: S.room, to: curTo(), reply: S.reply, text: t, att: { kind: 'sticker', id: s.id, name: s.name } }); }, 'send'), act('חזרה למדבקות', stickerPanel, 'quiet'));
  }

  /* ---------- room tools: what the new places share ---------- */
  var TOOLS = [], OWN = {}, BACK = {}, DEEP = {}, BACKT = {}; // buttons at the top of the menu; places that load themselves; where the way back leads; places inside a place; the words on the way back
  var G = { search: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.500 15.500 20.500 20.500"/>', broom: '<path d="M19.500 4.500 12 12M9.500 10.500l4 4c-1 3-4 5.500-8.500 6 .2-1.500-.2-2.500-1-3.500 3 0 4.500-2.500 5.500-6.500z"/>', x: '<path d="M7 7l10 10M17 7 7 17"/>', ok: '<path d="M5 12.500 10 17.500 19.500 7"/>', go: '<path d="M14.500 6 8.500 12l6 6"/>',
    vid: '<rect x="3" y="6" width="12.500" height="12" rx="3"/><path d="M15.500 10.500 21 7.500v9l-5.500-3"/>', mic: '<rect x="9" y="3.500" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v2.500"/>', msg: '<path d="M6 5h12a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-6l-5 3.500V17H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z"/>', warn: '<path d="M12 4 21.500 20h-19z"/><path d="M12 10v4.500M12 17.300v.200"/>', bin: '<path d="M4.500 7h15M9.500 7V4.800h5V7M6.500 7l.9 12.200a1.600 1.600 0 0 0 1.600 1.500h6a1.600 1.600 0 0 0 1.600-1.500L17.500 7"/>' };
  function toolBar() { return TOOLS.length ? h('div', { cls: 'tools n' + TOOLS.length }, TOOLS.map(function (t, i) { return act(t.t, t.f, i ? '' : 'pri', ico(t.i)); })) : null; }
  function shortDay(ts) { var k = dayKey(ts), n = Date.now(); return k === dayKey(n) ? 'היום ' + fmtTime(ts) : k === dayKey(n - 864e5) ? 'אתמול ' + fmtTime(ts) : new Date(ts).toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: k.slice(0, 4) === dayKey(n).slice(0, 4) ? undefined : 'numeric', timeZone: TZ }); }
  var BAR = null, HOLD = []; // the line at the bottom of a page, and pages that are busy
  function barOff() { document.querySelectorAll('.cbar').forEach(function (e) { e.remove(); }); }
  function goneEl(m, att) { return h('p', { cls: 'vgone' }, ico(X.quiet), (att.kind === 'image' ? 'התמונה נמחקה' : 'הקובץ נמחק') + (String(m.text || '').trim() ? ', המילים נשארו' : '')); }
  /** The owner's last word in a room, also after the owner deleted it: a question the owner answered does not start to wait again. Only a time is kept. */
  function cleanMine(room, ms) { try { var k = NS + 'mineAt', o = JSON.parse(localStorage.getItem(k) || '{}'); if (ms) { o[room] = Math.max(o[room] || 0, ms); localStorage.setItem(k, JSON.stringify(o)); } return o[room] || 0; } catch (_) { return 0; } }

  /* ---------- search: old messages too. The server looks, only when the owner asks; nothing about it is kept on the phone ---------- */
  var findN = 0, JUMP = null;
  TOOLS.push({ t: 'חיפוש', i: G.search, f: function () { DATA.find = { q: '', found: null, next: '' }; goView('find'); var i = $('findq'); if (i) i.focus(); } });
  OWN.find = true; LOAD.old = ['Around']; OWN.old = 'once';
  BACK.old = function () { goView('find'); }; DEEP.old = true; BACKT.old = 'חזרה לחיפוש';
  function find(more) {
    var d = DATA.find, i = $('findq'), n = ++findN; if (!d) return; if (!more && i) d.q = i.value.trim();
    if (d.q.replace(/["'\s\u0591-\u05C7]/g, '').length < 2) { d.bad = 'צריך לפחות שתי אותיות'; d.found = null; draw(); return; }
    d.bad = ''; d.busy = true; d.err = false; if (!more) { d.found = null; d.next = ''; L.scrollTop = 0; } if (i) i.blur(); draw();
    ask2('Search', [{ q: d.q, next: more ? d.next : '' }], function (r) {
      if (n !== findN || DATA.find !== d) return; var have = {}; (d.found || []).forEach(function (x) { have[x.place + x.id] = true; });
      d.busy = false; d.found = (d.found || []).concat((r.found || []).filter(function (x) { return !have[x.place + x.id]; })); d.next = r.next || ''; d.until = r.until;
      if (!d.found.length && d.next) { find(true); return; } if (S.view === 'find') draw(); // nothing yet, and there are older ones
    }, function (e) { if (e && e.message === 'denied') return denied(); if (n !== findN || DATA.find !== d) return; d.busy = false; d.err = true; if (S.view === 'find') draw(); });
  }
  function hitRow(x) {
    var where = x.place === 'team' ? 'בחדר הצוות' : x.place === 'private' ? 'בחדר הפרטי עם ' + others('private').map(nm).join(', ') : 'בשיחה של ' + nm(x.pair.a) + ' ' + pfx('ו', x.pair.b);
    return h('button', { cls: 'lr hit', 'data-hit': x.id, on: function () { openHit(x); } }, tok(x.author), h('span', { cls: 'lt' }, h('span', { cls: 'hw' }, h('b', {}, nm(x.author)), h('i', {}, shortDay(x.ts))), h('small', { dir: 'auto' }, x.line.a, h('mark', {}, x.line.m), x.line.z), h('em', {}, where)));
  }
  function openHit(x) {
    DATA.find.top = L.scrollTop;
    if (x.place !== 'pair' && S.cache[x.place].some(function (m) { return m.id === x.id; })) { S.found = true; switchRoom(x.place); setTimeout(function () { jump(x.id); }, 80); return; }
    var p = x.pair ? { id: x.pair.id, a: x.pair.a, b: x.pair.b, from: 'find' } : null;
    if (p && !x.old) { delete DATA['pair' + p.id]; JUMP = { id: x.id, pair: p.id }; goView('pair', p); return; }
    old(x.pair ? x.pair.id : x.place, x.id);
  }
  function old(place, id) { goView('old', { id: '|' + place + '|' + id, args: [place, id], hit: id }); }
  /** After a page was drawn: to the message that was asked for. A pair shows its last 200; an older one opens on a page of its own. */
  function drawn(first) {
    if (S.view === 'find') { if (DATA.find.top) { L.scrollTop = DATA.find.top; DATA.find.top = 0; } return; }
    if (S.view === 'old' && ARG && !ARG.seen) { ARG.seen = true; var id = ARG.hit; setTimeout(function () { jump(id); }, 30); return; }
    if (S.view === 'pair' && JUMP) { var j = JUMP; JUMP = null; if (j.pair !== ARG.id) return; setTimeout(function () { if (S.view !== 'pair') return; if (BOX.querySelector('article[data-id="' + j.id + '"]')) jump(j.id); else old(j.pair, j.id); }, 30); }
  }
  VIEWS.find = function (d) {
    var inp = h('input', { id: 'findq', type: 'search', enterkeyhint: 'search', maxlength: '80', placeholder: 'מה לחפש?', 'aria-label': 'מה לחפש', autocomplete: 'off' }); inp.value = d.q;
    var f = h('form', { cls: 'sq', role: 'search' }, ico(G.search), inp, d.q ? h('button', { 'aria-label': 'לנקות', on: function () { findN++; DATA.find = { q: '', found: null, next: '' }; draw(); $('findq').focus(); } }, ico(G.x)) : null);
    f.addEventListener('submit', function (e) { e.preventDefault(); find(); });
    var out = [f, d.found && !d.bad ? null : act('לחפש', function () { find(); }, 'pri')], n = d.found ? d.found.length : 0;
    if (d.bad) out.push(h('p', { cls: 'sn', role: 'status' }, d.bad));
    else if (d.found) { if (n) out.push(h('p', { cls: 'sn', role: 'status' }, (n === 1 ? 'הודעה אחת' : n + ' הודעות') + (d.next ? ' עד עכשיו' : '') + ', מהחדשה לישנה'), h('div', { cls: 'ls' }, d.found.map(hitRow))); else if (!d.busy && !d.err) out.push(h('div', { cls: 'empty slim' }, h('h2', {}, 'לא נמצא'), h('p', {}, 'אפשר לנסות מילה אחת, או חלק ממנה.'))); }
    else if (!d.busy && !d.err) out.push(h('p', { cls: 'note' }, 'החיפוש עובר על חדר הצוות, הפרטי והשיחות בזוגות, גם על הודעות ישנות. אפשר גם לדבר, עם המיקרופון של המקלדת.'));
    if (d.busy) out.push(h('p', { cls: 'sn', role: 'status' }, n || d.until ? 'מחפש בהודעות ישנות יותר' : 'מחפש'));
    else if (d.err) out.push(h('p', { cls: 'sn', role: 'status' }, 'החיפוש לא הצליח.'), act('לנסות שוב', function () { find(!!n); }, 'pri'));
    else if (d.next) out.push(act('לחפש בישנות יותר', function () { find(true); }, 'inew'));
    return out;
  };
  VIEWS.old = function (r) {
    var out = [head(r.pair ? nm(r.pair.a) + ' ' + pfx('ו', r.pair.b) : r.place === 'team' ? 'חדר הצוות' : 'פרטי', 'הודעות מהעבר, לקריאה')], g = null, day = '', room = r.pair ? 'pair' : r.place;
    r.messages.forEach(function (m) {
      var own = m.author === S.me, a = m.attachment, d = dayKey(m.ts), live = a && !m.old && !a.gone; if (d !== day) { day = d; g = null; out.push(h('div', { cls: 'day' }, dayName(m.ts))); }
      if (!g || g.dataset.n !== m.author) { g = h('div', { cls: 'grp', 'data-n': m.author, 'data-a': m.author === S.me ? 'own' : 'x' }, own ? null : h('div', { cls: 'gh' }, tok(m.author), nm(m.author))); out.push(g); }
      g.append(h('article', { cls: 'b msg' + (own ? ' mine' : ''), 'data-id': m.id }, live && a.kind === 'image' ? imageEl(m, a, room) : live && (a.kind === 'voice' || a.kind === 'audio') ? audioEl(m, a, room) : a ? h('p', { cls: 'tx' }, h('b', { cls: 'tlabel' }, attLabel(a))) : null,
        m.text ? h('p', { cls: 'text', dir: 'auto' }, linkify(m.text)) : null, m.transcript && m.transcript !== m.text ? h('p', { cls: 'tx transcript', dir: 'auto' }, byLine(m), ' ', rich(m.transcript)) : null, h('div', { cls: 'mt' }, h('span', { cls: 'time' }, fmtTime(m.ts)))));
    }); return out;
  };

  /* ---------- clean-up: only on the owner's phone, with the owner's key. The server decides what may go and checks every item again ---------- */
  var C = null, CATN = { img: ['תמונות', 'תמונה אחת', X.img], vid: ['סרטונים', 'סרטון אחד', G.vid], rec: ['הקלטות', 'הקלטה אחת', G.mic], msg: ['הודעות', 'הודעה אחת', G.msg], file: ['קבצים', 'קובץ אחד', X.file] }, CATS5 = ['img', 'vid', 'rec', 'msg', 'file'];
  var FLT = { '': 'הכול', week: 'ישנות משבוע', month: 'ישנות מחודש', tech: 'טכניות' }, WHYNOT = { m: 'כתבת אותה', n: 'חדשה מיומיים', w: 'מחכה לתשובה', h: 'יש עליה לב', t: 'משימה פתוחה', r: 'יש עליה תגובה', x: 'אין לה תמליל' };
  if (MODE !== 'owner') TOOLS.push({ t: 'ניקוי', i: G.broom, f: function () { var p = S.pair; cleanAt(p ? p.id : S.room, p ? { id: p.id, a: p.a, b: p.b } : null); } });
  OWN.clean = 'once'; LOAD.clean = ['Clean']; ['cleancat', 'cleango', 'cleanrun'].forEach(function (v) { OWN[v] = DEEP[v] = true; BACK[v] = toClean; BACKT[v] = 'חזרה לניקוי'; });
  function toClean() { goView('clean', { id: '|' + C.place, args: [C.place] }); }
  function mb(n) { return '\u2066' + (fmtSize(n) || '0 KB') + '\u2069'; }
  function many(c, n) { return n === 1 ? CATN[c][1] : n + ' ' + CATN[c][0]; }
  function things(n) { return n === 1 ? 'פריט אחד' : n + ' פריטים'; }
  function andAlso(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' ועוד ' + a[a.length - 1]; }
  function placeName() { return C.pair ? nm(C.pair.a) + ' ' + pfx('ו', C.pair.b) : C.place === 'team' ? 'חדר הצוות' : 'פרטי'; }
  function cleanAt(place, pair, again) { C = { place: place, pair: pair, sel: {}, mode: 'file', flt: {}, msgs: null, again: again || null }; delete DATA['clean|' + place]; goView('clean', { id: '|' + place, args: [place] }); }
  function picked() { return Object.keys(C.sel).map(function (k) { return C.sel[k]; }); }
  function sizeOf5(a) { return a.reduce(function (n, x) { return n + (x.z || 0); }, 0); }
  function counts(a) { var o = {}; a.forEach(function (x) { o[x.c] = (o[x.c] || 0) + 1; }); return o; }
  function box5(on) { return h('i', { cls: 'cb' + (on ? ' on' : '') }, on ? ico(G.ok) : null); }
  /** The line at the bottom: what is chosen and one way on. It replaces the way back. */
  function cbar() { BAR = [].slice.call(arguments).filter(Boolean); barOff(); document.body.append(h('div', { cls: 'cbar' + (BAR[0].className === 'ct' ? '' : ' col') }, BAR)); }
  function barTop(a, b) { return h('div', { cls: 'ct', role: 'status' }, h('b', {}, a), b ? h('span', {}, b) : null); }

  VIEWS.clean = function (r) {
    var ps = picked(), n = counts(ps), rec = r.files.filter(function (x) { return x.s; }), rc = counts(rec), all = counts(r.files), sz = {}; all.msg = r.messages; r.files.forEach(function (x) { sz[x.c] = (sz[x.c] || 0) + x.z; });
    if (C.again) { var ids = C.again; C.again = null; r.files.forEach(function (x) { if (ids[x.id]) C.sel[x.id] = x; }); if (picked().length) { C.list = true; setTimeout(function () { goView('cleango'); }, 0); } }
    var out = [head('ניקוי', placeName())];
    if (!ps.length) out.push(h('section', { cls: 'rec5' }, h('b', {}, 'ההמלצה שלי'), h('p', {}, rec.length ? andAlso(['img', 'rec'].filter(function (c) { return rc[c]; }).map(function (c) { return many(c, rc[c]); })) + ' מלפני יותר משבוע. אף אחד לא מחכה שם לתשובה, ואין שם לבבות או תגובות. המילים יישארו בחדר.' : 'אין כאן משהו ישן שכדאי לנקות עכשיו. אפשר לבחור לבד מהרשימה.'),
      rec.length ? act('לבחור את המומלץ, ' + mb(sizeOf5(rec)), function () { rec.forEach(function (x) { C.sel[x.id] = x; }); draw(); }, 'pri') : null));
    out.push(h('div', { cls: 'ls cats5' }, CATS5.map(function (c) {
      var k = all[c] || 0; return h('button', { cls: 'lr cat5', 'data-c': c, disabled: k ? null : '', on: function () { goView('cleancat', { id: c }); if (c === 'msg' && !C.msgs) loadMsgs(); } }, h('span', { cls: 'cic' }, ico(CATN[c][2])), h('span', { cls: 'lt' }, h('b', {}, CATN[c][0]), h('small', {}, !k ? 'אין' : c === 'msg' ? (k === 1 ? 'הודעה כתובה אחת' : k + ' הודעות כתובות') : many(c, k) + ', ' + mb(sz[c])), n[c] ? h('em', {}, 'נבחרו ' + n[c]) : null), k ? ico(G.go) : null);
    })));
    if (r.more) out.push(h('p', { cls: 'note' }, 'יש כאן הרבה קבצים. מוצגים החדשים, ואחרי הניקוי יוצגו גם השאר.'));
    if (ps.length) { out.push(h('p', { cls: 'note' }, 'אפשר להוסיף ולהוריד בכל אחת מהקבוצות.'), act('חזרה לשיחה', backView, 'quiet')); cbar(barTop('נבחרו ' + things(ps.length), sizeOf5(ps) ? mb(sizeOf5(ps)) : ''), act('להמשיך', function () { C.list = false; goView('cleango'); }, 'send')); }
    return out;
  };
  BACK.clean = function () { if (C.pair) { goView('pair', C.pair); return; } switchRoom(S.room); };
  BACK.cleanrun = BACK.clean; BACKT.cleanrun = 'חזרה לשיחה'; // finished: straight to the conversation

  function catItems(c) {
    var f = C.flt[c] || '', now = Date.now(), a = c === 'msg' ? (C.msgs && C.msgs.items) || [] : (DATA['clean|' + C.place] || { files: [] }).files.filter(function (x) { return x.c === c; });
    return c === 'msg' ? a : a.filter(function (x) { return !f || now - Date.parse(x.ts) > (f === 'week' ? 7 : 30) * 864e5; });
  }
  function loadMsgs(more) {
    var f = C.flt.msg || '', me = C, m = more ? C.msgs : (C.msgs = { items: [], next: '' }); m.busy = true; m.err = false; if (S.view === 'cleancat') draw();
    ask2('CleanMsgs', [C.place, { filter: f, next: more ? m.next : '' }], function (r) { if (C !== me || C.msgs !== m) return; m.busy = false; m.items = m.items.concat(r.items); m.next = r.next; if (!m.items.length && m.next) { loadMsgs(true); return; } if (S.view === 'cleancat') draw(); },
      function (e) { if (e && e.message === 'denied') return denied(); m.busy = false; m.err = true; if (S.view === 'cleancat') draw(); });
  }
  function pickBar(c) { var a = picked().filter(function (x) { return x.c === c; }); BAR = null; barOff(); if (a.length) cbar(barTop('נבחרו ' + (a.length === 1 ? CATN[c][1] : a.length + ' ' + CATN[c][0]), c === 'msg' ? '' : mb(sizeOf5(a))), act('סיום', toClean, 'pri')); }
  function toggle(x, b, c) { if (C.sel[x.id]) delete C.sel[x.id]; else C.sel[x.id] = x; var on = !!C.sel[x.id]; b.setAttribute('aria-pressed', on); b.parentNode.classList.toggle('on', on); b.querySelector('.cb').replaceWith(box5(on)); pickBar(c); }
  function whyLine(x) { var k = x.f.replace(/[^mnwhtrx]/g, '').split('').sort(function (a, b) { return 'mwhtrnx'.indexOf(a) - 'mwhtrnx'.indexOf(b); })[0]; return k ? WHYNOT[k] : ''; }
  var eye5 = null;
  function thumb5(x) { // a picture is asked for only when its place is on the screen
    var im = h('img', { alt: '' }), sp = h('span', { cls: 'th' }, im), room = C.pair ? 'pair' : C.place;
    im.go = function () { loadMedia(room, x.id, 'image', 'thumb', function (e) { im.src = e.url; }, function () { sp.classList.add('no'); }); };
    if (!eye5 && window.IntersectionObserver) eye5 = new IntersectionObserver(function (l) { l.forEach(function (e) { if (e.isIntersecting) { eye5.unobserve(e.target); e.target.go(); } }); }, { root: L, rootMargin: '300px 0px' });
    if (eye5) eye5.observe(im); else im.go(); return sp;
  }
  function look5(x, b, c) {
    var room = C.pair ? 'pair' : C.place, a = { kind: x.k, name: x.n || '', size: x.z, dur: x.d || 0 }; if (c === 'img') { openViewer(room, { id: x.id }, a); return; }
    open('הודעה', h('div', { cls: 'gh' }, tok(x.a), nm(x.a) + ', ' + shortDay(x.ts)), c === 'rec' ? audioEl({ id: x.id, author: x.a, text: '', transcript: x.w }, a, room) : null, x.n ? h('p', { cls: 'pv5', dir: 'auto' }, x.n) : null, x.w ? h('p', { cls: 'pv5', dir: 'auto' }, x.w + (x.w.length >= 400 ? '…' : '')) : null,
      c === 'vid' || c === 'file' ? act('לפתוח את הקובץ', function () { toast('פותח את הקובץ'); loadMedia(room, x.id, 'file', 'full', function (e) { hideToast(); var l = h('a', { href: e.url, download: x.n || 'file', rel: 'noopener' }); document.body.append(l); l.click(); l.remove(); }, function () { toast('הקובץ לא נטען'); }); }, '') : null,
      act(C.sel[x.id] ? 'להוריד מהבחירה' : 'לבחור לניקוי', function () { close(); toggle(x, b, c); }, 'pri'), act('סגור', close, 'quiet'));
  }
  function item5(x, c) {
    var on = !!C.sel[x.id], why = whyLine(x), b, more = h('button', { cls: 'see5', 'aria-label': c === 'img' ? 'להגדיל' : c === 'rec' ? 'לשמוע' : 'לפתוח', on: function () { look5(x, b, c); } }, ico(c === 'img' ? G.search : c === 'rec' ? '<path d="M8 5.500 18.500 12 8 18.500z"/>' : G.go));
    var small = why || x.w || x.n || (c === 'img' ? 'בלי מילים' : '');
    b = c === 'img' ? h('button', { cls: 'pc', 'aria-pressed': on, on: function () { toggle(x, b, c); } }, thumb5(x), box5(on), h('b', {}, nm(x.a)), h('i', {}, shortDay(x.ts)), h('small', { cls: why ? 'why' : '', dir: 'auto' }, small))
      : h('button', { cls: 'r5', 'aria-pressed': on, on: function () { toggle(x, b, c); } }, box5(on), h('span', { cls: 'lt' }, h('b', {}, nm(x.a), h('i', {}, shortDay(x.ts))), h('small', { dir: 'auto' }, x.w || x.n || 'בלי מילים'), h('em', { cls: why ? 'why' : '' }, [c === 'msg' ? '' : mb(x.z), x.d ? '\u2066' + Math.floor(x.d / 60) + ':' + ('0' + Math.round(x.d % 60)).slice(-2) + '\u2069' : '', why].filter(Boolean).join(', '))));
    return h('div', { cls: (c === 'img' ? 'c5' : 'l5') + (on ? ' on' : ''), 'data-id': x.id }, b, more);
  }
  VIEWS.cleancat = function () {
    var c = ARG.id, a = catItems(c), f = C.flt[c] || '', m = C.msgs || {}, out = [h('div', { cls: 'pt' }, h('h1', {}, CATN[c][0]), h('button', { cls: 'flt' + (f ? ' on' : ''), on: function () {
      open('מה להציג', h('h2', {}, 'מה להציג'), h('div', {}, ['', 'week', 'month'].concat(c === 'msg' ? 'tech' : []).map(function (k) { return h('button', { cls: 'act pk', 'aria-pressed': k === f, on: function () { C.flt[c] = k; close(); if (c === 'msg') loadMsgs(); else draw(); } }, FLT[k]); })), act('סגור', close, 'quiet'));
    } }, ico('<path d="M4 7h16M7 12h10M10 17h4"/>'), h('span', {}, 'מציג '), h('b', {}, FLT[f])))];
    if (a.length) out.push(h('div', { cls: 'two five' }, act('לבחור הכול', function () { a.forEach(function (x) { C.sel[x.id] = x; }); draw(); }), act('לנקות בחירה', function () { a.forEach(function (x) { delete C.sel[x.id]; }); draw(); })));
    out.push(h('div', { cls: c === 'img' ? 'pg5' : 'rs5' }, a.map(function (x) { return item5(x, c); })));
    if (c === 'msg' && m.busy) out.push(h('p', { cls: 'note mid', role: 'status' }, 'טוען'));
    else if (c === 'msg' && m.err) out.push(act('לא נטען. לנסות שוב', function () { loadMsgs(!!m.items.length); }));
    else if (c === 'msg' && m.next) out.push(act('להציג עוד ישנות', function () { loadMsgs(true); }));
    else if (!a.length) out.push(h('div', { cls: 'empty slim' }, h('p', {}, 'אין כאן מה להציג.')));
    pickBar(c); return out;
  };

  VIEWS.cleango = function () {
    var a = picked(), n = counts(a), files = a.filter(function (x) { return x.c !== 'msg'; }), txt = n.msg || 0, whole = C.mode === 'all', F = files.length, w = {}, warn = [];
    if (!a.length) { setTimeout(toClean, 0); return []; }
    a.forEach(function (x) { x.f.split('').forEach(function (k) { w[k] = (w[k] || 0) + 1; }); });
    [['m', 'שכתבת', 'שכתבת'], ['w', 'שמחכה לתשובה', 'שמחכות לתשובה'], ['h', 'עם לב', 'עם לב'], ['t', 'של משימה פתוחה', 'של משימות פתוחות'], ['n', 'מהיומיים האחרונים', 'מהיומיים האחרונים']].forEach(function (k) { if (w[k[0]]) warn.push(w[k[0]] === 1 ? 'אחת ' + k[1] : w[k[0]] + ' ' + k[2]); });
    if (!whole && w.x) warn.push(w.x === 1 ? 'הקלטה אחת בלי תמליל' : w.x + ' הקלטות בלי תמליל');
    var fw = andAlso(CATS5.filter(function (c) { return c !== 'msg' && n[c]; }).map(function (c) { return many(c, n[c]); })), lost = txt + (whole ? F : 0);
    var out = [head('למחוק ' + (a.length === 1 ? 'פריט אחד?' : a.length + ' פריטים?'), (C.pair ? 'בשיחה של ' + placeName() : C.place === 'team' ? 'בחדר הצוות' : 'בפרטי') + (F ? ', ' + mb(sizeOf5(files)) : '')), h('div', { cls: 'cf' },
      F ? [h('h2', {}, txt ? 'מה נמחק מהקבצים' : 'מה נמחק'), h('div', { role: 'radiogroup' }, [['file', 'רק הקובץ', 'המילים והתמלול נשארים בחדר'], ['all', 'כל ההודעה', 'גם המילים נמחקות לתמיד']].map(function (o) { return h('button', { cls: 'opt', role: 'radio', 'aria-checked': C.mode === o[0], on: function () { C.mode = o[0]; draw(); } }, h('i', { cls: 'rd' }), h('span', { cls: 'lt' }, h('b', {}, o[1]), h('small', {}, o[2]))); }))] : null,
      h('h2', {}, 'מה קורה אחרי'), F ? h('div', { cls: 'af' }, ico(G.bin), h('p', {}, h('b', {}, fw), (F === 1 ? ' לסל של הדרייב.' : ' עוברים לסל של הדרייב.') + ' במשך 30 יום אפשר להוציא משם את הקבצים, אבל לחדר הם לא חוזרים. אחרי 30 יום המקום מתפנה.')) : null,
      h('div', { cls: 'af' + (lost ? ' hard' : '') }, ico(G.msg), h('p', {}, lost ? [h('b', {}, lost === 1 ? 'הודעה אחת נמחקת לתמיד.' : lost + ' הודעות נמחקות לתמיד.'), ' אי אפשר להחזיר אותן.'] : [h('b', {}, 'שום הודעה לא נמחקת לתמיד.'), ' המילים נשארות בחדר, בלי הקובץ.'])),
      warn.length ? h('div', { cls: 'af hard' }, ico(G.warn), h('p', {}, h('b', {}, 'שים לב, בחרת גם: '), andAlso(warn) + '.')) : null),
      act(C.list ? 'להסתיר את הרשימה' : 'לראות את הרשימה המלאה', function () { C.list = !C.list; draw(); }, 'quiet')];
    if (C.list) out.push(h('div', { cls: 'full5' }, a.sort(function (x, y) { return x.ts < y.ts ? 1 : -1; }).map(function (x) { return h('p', { 'data-id': x.id }, h('b', {}, CATN[x.c][1].split(' ')[0] + ' של ' + nm(x.a)), ' ' + shortDay(x.ts), h('span', { dir: 'auto' }, (x.w || x.n || 'בלי מילים').slice(0, 90))); })));
    cbar(act('למחוק', startClean, 'send'), act('חזרה', backView, 'quiet')); return out;
  };

  function startClean() {
    if (C.run && C.run.busy) return; // a second tap
    var whole = C.mode === 'all', q = picked().map(function (x) { return { x: x, i: x.c === 'msg' || whole ? { id: x.id, h: x.h, f: x.f, all: true } : { id: x.id, h: x.h, f: x.f } }; });
    q.sort(function (a, b) { return (a.x.c === 'msg') - (b.x.c === 'msg'); });
    C.run = { q: q, n: q.length, done: [], failed: [], changed: [], busy: false, tries: 0 }; goView('cleanrun'); step5();
  }
  function step5() {
    var R = C.run, me = C; if (R.busy) return; if (!R.q.length || R.stop) { end5(); return; } R.busy = true; R.err = false;
    var b = R.q.slice(0, R.q[0].x.c === 'msg' ? 40 : 10); draw5();
    ask2('CleanDelete', [C.place, b.map(function (y) { return y.i; })], function (r) {
      if (C !== me) return; var is = {}; ['done', 'failed', 'changed'].forEach(function (k) { (r[k] || []).forEach(function (id) { is[id] = k; }); });
      R.busy = false; R.tries = 0; R.q = R.q.filter(function (y) { var k = is[y.x.id]; if (k) { R[k].push(y); if (k === 'done') delete C.sel[y.x.id]; } return !k; }); step5();
    }, function (e) {
      if (C !== me) return; R.busy = false; if (e && e.message === 'denied') return denied();
      if (e && e.message === 'busy' && R.tries++ < 6) { R.busy = true; setTimeout(function () { R.busy = false; step5(); }, 1500); return; }
      R.err = true; R.maybe = b.length; end5(); // what this call did is not known here. The same call again is safe
    });
  }
  function end5() {
    var R = C.run, mine = 0; if (R.done.length) {
      R.done.forEach(function (y) { if (y.x.a === S.me) mine = Math.max(mine, Date.parse(y.x.ts) || 0); }); if (mine && !C.pair) cleanMine(C.place, mine);
      delete DATA['clean|' + C.place]; C.msgs = null; if (C.pair) delete DATA['pair' + C.pair.id];
    } draw5(); if (S.lastOk && !C.pair) poll();
  }
  function draw5() { if (S.view === 'cleanrun') draw(); }
  HOLD.push(function () { if (S.view !== 'cleanrun' || !C.run.busy) return false; C.run.stop = true; draw5(); return true; });
  DATA.cleanrun = DATA.cleango = {}; CATS5.forEach(function (c) { DATA['cleancat' + c] = {}; }); // drawn from C, nothing to load
  VIEWS.cleanrun = function () {
    var R = C.run, d = R.done.length, f = R.done.filter(function (y) { return y.x.c !== 'msg'; }).map(function (y) { return y.x; }), out;
    if (R.busy) { cbar(act(R.stop ? 'עוצר' : 'לעצור', function () { R.stop = true; draw5(); }, 'quiet')); return [h('div', { cls: 'empty slim', role: 'status' }, h('h2', {}, 'מוחק'), h('p', {}, d + ' מתוך ' + R.n), h('progress', { max: R.n, value: String(d) }))]; }
    var bad = R.failed.length + R.changed.length + R.q.length; BAR = null; barOff();
    out = [head(d === 0 ? R.err ? 'החיבור נפסק' : 'שום דבר לא נמחק' : d === 1 ? 'נמחק פריט אחד' : 'נמחקו ' + d + ' פריטים', bad ? 'מתוך ' + R.n + ' שבחרת' : f.length ? mb(sizeOf5(f)) + ' עברו לסל של הדרייב' : '')];
    if (bad && f.length) out.push(h('p', { cls: 'note' }, mb(sizeOf5(f)) + ' עברו לסל של הדרייב.'));
    if (R.q.length) out.push(sec5(R.err ? 'לא בטוח שנמחקו' : 'עצרת באמצע', R.err ? (R.maybe === 1 ? 'פריט אחד אולי כבר נמחק' : R.maybe + ' מהם אולי כבר נמחקו') + '. אפשר להמשיך, שום דבר לא יימחק פעמיים.' : 'אלה עוד לא נמחקו.', R.q, 'להמשיך', function () { R.stop = false; step5(); }));
    if (R.failed.length) out.push(sec5('לא הצלחתי למחוק', 'הקבצים וההודעות האלה נשארו כמו שהיו.', R.failed, 'לנסות שוב', function () { R.q = R.failed.concat(R.q); R.failed = []; R.stop = false; step5(); }));
    if (R.changed.length) out.push(sec5('השתנו בינתיים', 'מישהו ענה, הגיב או שינה אותן אחרי שהסתכלת, ולכן לא נגעתי בהן.', R.changed, 'להסתכל עליהן שוב', function () { var o = {}; R.changed.forEach(function (y) { o[y.x.id] = true; }); cleanAt(C.place, C.pair, o); }));
    out.push(act('לנקות עוד', function () { cleanAt(C.place, C.pair); }, bad ? 'quiet' : 'pri')); return out;
  };
  function sec5(t, sub, l, b, f) { return h('section', { cls: 'rec5' }, h('b', {}, t + ', ' + l.length), h('p', {}, sub), h('div', { cls: 'full5' }, l.slice(0, 40).map(function (y) { return h('p', {}, h('b', {}, CATN[y.x.c][1].split(' ')[0] + ' של ' + nm(y.x.a)), ' ' + shortDay(y.x.ts), h('span', { dir: 'auto' }, (y.x.w || y.x.n || 'בלי מילים').slice(0, 90))); })), l.length > 40 ? h('p', {}, 'ועוד ' + (l.length - 40)) : null, act(b, f, 'pri')); }

  /* ---------- what is happening now: only what each agent wrote about itself, with the time it was written ---------- */
  function nowLate(x) { var n = Date.now(); return !x.done && (n - Date.parse(x.at) > 72e5 || !!x.due && n > Date.parse(x.due)); }
  function nowClock(ts) { var k = dayKey(ts), n = Date.now(); return (k === dayKey(n) ? '' : k === dayKey(n - 864e5) ? 'אתמול ' : k === dayKey(n + 864e5) ? 'מחר ' : shortDay(ts) + ' ') + (/^\d\d?:/.test(fmtTime(ts)) ? fmtTime(ts) : ''); }
  function nowAgo(ts) { var m = Math.max(0, Math.round((Date.now() - Date.parse(ts)) / 6e4)); return m < 1 ? 'עודכן עכשיו' : m === 1 ? 'עודכן לפני דקה' : m < 60 ? 'עודכן לפני ' + m + ' דקות' : 'עודכן ב' + nowClock(ts); }
  /** One line under the head: the last one who is at work. A question that waits for the owner takes its place. */
  function paintNow() {
    var l = S.now || [], x = l.filter(function (y) { return !y.done && !nowLate(y); })[0] || l.filter(function (y) { return !y.done; })[0] || l[0], b = $('nowl');
    var on = !!x && !S.view && !S.noAccess && $('strip').hidden, h0 = L.scrollHeight, was = document.body.classList.contains('has-now');
    if (!b) { if (!on) return; b = h('button', { id: 'nowl', on: nowSheet }); $('strip').after(b); }
    b.hidden = !on; if (on !== was) { document.body.classList.toggle('has-now', on); if (L.scrollTop > 0) L.scrollTop += L.scrollHeight - h0; } if (!on) return;
    var late = nowLate(x), t = x.done ? ['הסתיים', x.text] : late ? ['לא עודכן מאז ' + nowClock(x.at), x.text] : ['עכשיו', x.text + (x.due ? ', עד ' + nowClock(x.due) : '')], k = JSON.stringify([x.agent, t]);
    if (b.dataset.k === k) return; b.dataset.k = k; b.className = late ? 'late' : ''; b.setAttribute('aria-label', 'מה קורה עכשיו. ' + nm(x.agent) + ', ' + t.join(' ')); b.replaceChildren(tok(x.agent), h('span', {}, h('b', {}, t[0]), ' ' + t[1]), ico(G.go));
  }
  function nowSheet() {
    open('מה קורה עכשיו', h('h2', {}, 'מה קורה עכשיו'), h('div', { cls: 'nws' }, (S.now || []).map(function (x) {
      var late = nowLate(x), due = x.due ? (Date.parse(x.due) < Date.now() ? 'היה אמור להיות מוכן עד ' : 'מוכן עד ') + nowClock(x.due) : 'בלי שעת סיום';
      return h('div', { cls: 'nw' + (late ? ' late' : ''), 'data-who': x.agent }, tok(x.agent), h('div', { cls: 'lt' }, h('b', { dir: 'auto' }, x.text), h('small', {}, nm(x.agent) + ', ' + (x.done ? 'הסתיים ב' + nowClock(x.at) : due + (late ? '' : ', ' + nowAgo(x.at)))), late ? h('em', {}, 'לא עודכן מאז ' + nowClock(x.at)) : null));
    })), h('p', { cls: 'note' }, 'מוצג כאן רק מה שכל אחד כתב על עצמו.'), act('סגור', close, 'quiet'));
  }

  /* ---------- a question the owner has looked at leaves the notice. Kept here and on the server, so the phone and the PC agree. The question itself stays open for the agents ---------- */
  var VQ = null, VQT = 0, VQS = {}, VQOFF = false, VQSEND = 0, HERE = Date.now(), VQMS = 600; // id -> [when, sent]; since when each one is on the screen
  function vqAll() {
    if (VQ) return VQ; VQ = {};
    try { var o = JSON.parse(store('viewedQ') || '{}'), from = Date.now() - 4 * 864e5; Object.keys(o).forEach(function (k) { if (Array.isArray(o[k]) && o[k][0] > from) VQ[k] = o[k]; }); } catch (_) {}
    return VQ;
  }
  function vqSeen(id) { return !!vqAll()[id]; }
  function vqKeep() { store('viewedQ', JSON.stringify(VQ)); }
  /** What the server knows, also from the other device. What it does not know yet is sent again. */
  function vqTake(l) {
    if (!Array.isArray(l)) return; var a = vqAll(), n = 0; l.forEach(function (i) { if (!a[i] || !a[i][1]) { a[i] = [Date.now(), 1]; n++; } });
    if (n) { vqKeep(); chrome(); } vqSend();
  }
  function vqSend() {
    var a = vqAll(), ids = Object.keys(a).filter(function (i) { return !a[i][1]; }).slice(0, 20); if (!ids.length || VQOFF || S.noAccess || Date.now() - VQSEND < 3000) return; VQSEND = Date.now();
    RUN().withSuccessHandler(function () { ids.forEach(function (i) { if (a[i]) a[i][1] = 1; }); vqKeep(); VQSEND = 0; vqSend(); })
      .withFailureHandler(function (e) { if (e && e.message === 'bad_request') VQOFF = true; }).uiViewed(ids); // a server from before this: only this device remembers
  }
  function vqDone(id) {
    var w = waiting(S.room), i = w.map(function (m) { return m.id; }).indexOf(id); if (i < 0) return;
    if (i < S.wi) S.wi--; delete VQS[id]; vqAll()[id] = [Date.now(), 0]; vqKeep(); chrome(); vqSend();
  }
  /** Really on the screen: more than half of it, or half of the open space for a long one, not under the head, the notice, the composer or the keyboard. */
  function vqOn(id, top, end) {
    var a = BOX.querySelector('article[data-id="' + id + '"]'); if (!a) return false;
    var r = a.getBoundingClientRect(), see = Math.min(r.bottom, end) - Math.max(r.top, top); return r.height > 0 && see >= Math.min(r.height * .6, (end - top) / 2);
  }
  function vqLook() {
    VQT = 0; var w = S.view || S.noAccess || document.hidden || sh.open || $('viewer').open || Date.now() - HERE > 6e4 ? [] : waiting(S.room).filter(function (m) { return !m.ask; }), now = Date.now(), was = VQS, any = false; VQS = {}; if (!w.length) return;
    var v = window.visualViewport, s = $('strip'), top = Math.max(L.getBoundingClientRect().top, $('head').getBoundingClientRect().bottom, s.hidden ? 0 : s.getBoundingClientRect().bottom);
    var end = Math.min(L.getBoundingClientRect().bottom, $('foot').hidden ? 1e9 : $('foot').getBoundingClientRect().top, v ? v.offsetTop + v.height : 1e9), done = [];
    w.forEach(function (m) { if (!vqOn(m.id, top, end)) return; any = true; VQS[m.id] = was[m.id] || now; if (now - VQS[m.id] >= VQMS) done.push(m.id); });
    done.forEach(vqDone); if (any) vqArm();
  }
  function vqArm() { if (!VQT && !S.view && !document.hidden) VQT = setTimeout(vqLook, 150); }
  L.addEventListener('scroll', vqArm, { passive: true });
  // a page that is only left open somewhere is not the owner looking: a sign of the owner in the last minute is needed
  ['pointerdown', 'pointermove', 'touchstart', 'wheel', 'keydown', 'focus'].forEach(function (n) { window.addEventListener(n, function () { HERE = Date.now(); vqArm(); }, { passive: true, capture: true }); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) VQS = {}; else { HERE = Date.now(); vqArm(); } });
  sh.addEventListener('close', vqArm); $('viewer').addEventListener('close', vqArm);

  function nm(n) { return n; } // the one place to change how names are shown
  function pfx(p, n) { return p + (/^[א-ת]/.test(nm(n)) ? '' : '-') + nm(n); } // a Hebrew prefix before a name: with a hyphen when the name is in other letters


  /* ---------- a question with answer buttons ----------
     The question, its options and every answer come from the server (m.ask, m.answers). Here only what was just tapped and is still on its way.
     AN: question -> {room, n, id, st: send|fail|done, ask}. EDIT: "לשנות" was pressed. AHOLD: until when a tap is ignored, so the second tap of a double tap chooses nothing. */
  var AN = {}, EDIT = {}, AHOLD = 0, ASKLATE = 'עבר הזמן לשנות בלחיצה. אפשר לכתוב תשובה חדשה.';
  function askFree() { return Date.now() >= AHOLD; }
  BOX.addEventListener('click', function (e) { if (!askFree()) { e.stopPropagation(); e.preventDefault(); } }, true); // the card gets shorter, so the second tap may land on something else
  /** The question as it is now, with the last tap on top of what the list says. */
  function askNow(m) {
    var t = AN[m.id], a = m.ask; if (!t || t.st !== 'done') return a;
    if (a.answer && (a.answer.id === t.id || a.answer.ts > t.ask.answer.ts)) { delete AN[m.id]; return a; }
    return t.ask;
  }
  function askOpen(m) { return !AN[m.id] && askNow(m).state === 'open'; }
  function askMay(a) { return a.state === 'answered' && !!a.answer && Date.now() < Date.parse(a.until); }
  function askSig(m) { if (!m.ask) return 0; var t = AN[m.id], a = askNow(m); return [t ? t.st : '', a, EDIT[m.id] ? 1 : 0, askMay(a)]; }
  function askPaint(room) { if (!S.view && room === S.room) render(); else chrome(); }
  function askList2(room) { if (room === S.room) poll(); else ask(room); }
  /** The hour to change is over: the button goes, although nothing new came. */
  function askTurned() { return [].some.call(BOX.querySelectorAll('.aq-ch[data-until]'), function (b) { return Date.now() >= Number(b.dataset.until); }); }
  /** A short title and the rest: the first line, or up to the first question mark. */
  function askSplit(q) {
    var i = q.indexOf('\n'); if (i < 0) { var k = /[?؟]\s+/.exec(q); i = k ? k.index + 1 : -1; }
    return i < 0 ? [q, ''] : [q.slice(0, i).trim(), q.slice(i).trim()];
  }
  /** A tap on an answer. A slow finger counts too: the browser gives no click after a long press. */
  function askPress(b, f) {
    var at = 0, x = 0, y = 0, did = 0, go = function () { if (Date.now() - did < 400) return; did = Date.now(); f(); };
    b.addEventListener('click', go);
    b.addEventListener('pointerdown', function (e) { at = e.button > 0 ? 0 : Date.now(); x = e.clientX; y = e.clientY; });
    b.addEventListener('pointercancel', function () { at = 0; });
    b.addEventListener('pointerup', function (e) { var r = b.getBoundingClientRect(); if (at && Date.now() - at > 450 && Math.abs(e.clientX - x) < 14 && Math.abs(e.clientY - y) < 14 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) setTimeout(go, 60); at = 0; });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); });
    return b;
  }
  function askButtons(m, room) {
    var a = askNow(m), was = a.answer && EDIT[m.id] ? a.answer.n : 0, yn = a.options.length === 2 && a.options.every(function (t) { return t.length <= 8; });
    return [h('div', { cls: 'aq-as ' + (yn ? 'aq-yn' : 'aq-op'), role: 'group', 'aria-label': 'תשובות' }, a.options.map(function (t, i) {
      var rec = a.recommend === i + 1, w = [rec ? h('small', {}, 'ההמלצה של ' + nm(m.author)) : null, was === i + 1 ? h('small', {}, 'בחרת') : null], s = h('span', { dir: 'auto' }, t);
      return askPress(h('button', { cls: 'aq-a' + (rec ? ' aq-rec' : ''), 'data-n': i + 1 }, yn ? [s].concat(w) : w.concat(s)), function () { askTap(m, room, i + 1); });
    })), askPress(h('button', { cls: 'aq-other' }, ico('<path d="M4 5h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-5 4v-4H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>'), 'תשובה אחרת'), function () { if (askFree()) startReply(m); })];
  }
  /** What was chosen, with the way to change it. */
  function askGot(m, room) {
    var t = AN[m.id], a = askNow(m), k = t && t.st !== 'done' ? t.st : '', w = k ? m.ask.options[t.n - 1] : a.answer ? a.answer.text : ''; if (w.length > 160) w = w.slice(0, 158) + '…';
    var s = k === 'send' ? 'שולח' : k ? 'לא נשלח עדיין' : a.answer ? (a.answer.n ? 'בחרת' : a.answer.file ? (a.answer.file === 'voice' ? 'ענית בהקלטה' : 'ענית בקובץ') : 'ענית במילים שלך') : 'ענית';
    return h('div', { cls: 'aq-got', role: 'status' }, h('span', {}, h('small', {}, k ? null : h('i', { cls: 'aq-v' }, svg('0 0 24 24', '<path d="M5 12.500l4.500 4.500L19 7.500"/>', '')), s), w ? h('span', { dir: 'auto' }, w) : null),
      k === 'fail' ? askPress(h('button', { cls: 'aq-ch' }, 'לנסות שוב'), function () { if (askFree()) askSend(m.id); })
      : !k && askMay(a) ? askPress(h('button', { cls: 'aq-ch', 'data-until': Date.parse(a.until) }, 'לשנות'), function () { if (!askFree()) return; if (askMay(askNow(m))) { AHOLD = Date.now() + 1000; EDIT[m.id] = true; } else toast(ASKLATE); askPaint(room); }) : null);
  }
  /** Inside the message. */
  function askEls(m) {
    var a = askNow(m), t = AN[m.id], x = askSplit(a.q);
    return [h('p', { cls: 'aq-t' + (x[0].length > 150 ? ' aq-long' : ''), dir: 'auto' }, linkify(x[0])), x[1] ? h('p', { cls: 'aq-w', dir: 'auto' }, linkify(x[1])) : null]
      .concat(askOpen(m) || EDIT[m.id] && !(t && t.st !== 'done') ? askButtons(m, S.room) : askGot(m, S.room)).filter(Boolean);
  }
  function askTap(m, room, n) {
    var t = AN[m.id], a = askNow(m); if (!askFree() || S.noAccess || t && t.st !== 'done') return;
    AHOLD = Date.now() + 1000; if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_) {} }
    delete EDIT[m.id]; if (!(a.answer && a.answer.n === n)) { AN[m.id] = { room: room, n: n, id: newId(), st: 'send' }; askSend(m.id); }
    askPaint(room);
  }
  function askSend(q) {
    var t = AN[q]; if (!t || t.st === 'done') return; var run = t.run = (t.run || 0) + 1, live = function () { return AN[q] === t && t.run === run && t.st !== 'done'; };
    t.st = 'send'; askPaint(t.room);
    var bad = function (e) {
      if (!live()) return; clearTimeout(t.tm); if (e && e.message === 'denied') { delete AN[q]; denied(); return; }
      if (lost(e)) { t.st = 'fail'; askPaint(t.room); return; }
      delete AN[q]; toast('התשובה לא נשמרה, אפשר לענות שוב'); askPaint(t.room); askList2(t.room);
    };
    t.tm = setTimeout(function () { bad(null); }, 30000); // lost on the way: the same id goes again, the server writes it once
    RUN().withSuccessHandler(function (r) {
      if (!live()) return; clearTimeout(t.tm);
      if (r.ask.answer) { t.st = 'done'; t.ask = r.ask; if (!r.done) t.id = r.ask.answer.id; } else delete AN[q];
      (S.cache[t.room] || []).forEach(function (m) { if (m.id === q && m.status && r.done) m.status[S.me] = 'answered'; });
      if (!r.done && r.why === 'late') toast(ASKLATE);
      askPaint(t.room); askList2(t.room);
    }).withFailureHandler(bad).uiAnswer(t.room, q, t.n, t.id);
  }
  /** The connection is back: what was tapped goes again by itself. */
  function askAgain() { Object.keys(AN).forEach(function (q) { var t = AN[q]; if (t.st === 'fail' && Date.now() - (t.again || 0) > 4000) { t.again = Date.now(); askSend(q); } }); }

  /* ---------- wiring ---------- */

  $('room-team').addEventListener('click', function () { switchRoom('team'); });
  $('room-private').addEventListener('click', function () { switchRoom('private'); });
  $('replycancel').addEventListener('click', clearReply);
  $('attcancel').addEventListener('click', function () { dropAtt(); chrome(); });
  $('main').addEventListener('click', function () { if (S.rec) stopRec(true); else if (T.value.trim() || S.att) sendText();
    else if (!S.spin && Date.now() - S.tapAt > 1200) startRec(); }); // the second tap of a double tap on "שלח" must not open the microphone
  $('reccancel').addEventListener('click', function () { stopRec(false); });
  $('file').addEventListener('change', pickFile); $('fimg').addEventListener('change', pickFile);
  T.addEventListener('input', function () { chrome(); grow(); });
  T.addEventListener('keydown', function (e) { // Enter sends only with a real keyboard/mouse; on a phone Enter is a newline.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && FINE_POINTER) { e.preventDefault(); sendText(); }
  });
  document.addEventListener('visibilitychange', function () { if (document.hidden) clearTimeout(S.timer); else if (started && !S.noAccess) { poll(); } });
  window.addEventListener('online', function () { if (!started || S.noAccess) return; S.back = Date.now(); S.outbox.forEach(function (p) { if (S.back - p.at > 5000) p.after = 0; }); S.fl = {}; S.again = false; if (!document.hidden) poll(); });
  if ('ResizeObserver' in window) { var lastH = 0; new ResizeObserver(function () { var H = L.clientHeight; if (lastH && H < lastH) L.scrollTop += lastH - H; lastH = H; }).observe(L); } // keyboard opens: the last line stays above it

  function gotInit(r) { var first = !S.inited; S.inited = true; S.me = r.me; S.members = r.members; if (first && PLACES) placesInit(); }
  var started = false; try { HD = (history.state && history.state.rd) || 0; } catch (_) {} // reloaded while a place was open: step back to the room's own entry
  function init() {
    S.initAt = Date.now();
    RUN()
      .withSuccessHandler(function (r) { gotInit(r); saveCache('team'); render(); })
      .withFailureHandler(function (e) { if (e && e.message === 'denied') { denied(); return; } setTimeout(init, POLL_MS); })
      .uiInit();
  }
  document.title = ROOM_CONFIG.title; $('brand').textContent = ROOM_CONFIG.title;
  render();
  loadKey(function () {
    if (MODE !== 'owner' && !KEY) { S.noAccess = true; wipeCopy(); setNet('אין גישה. צריך לפתוח את החדר מהקישור האישי.'); render(); return; }
    started = true; loadCache(); render(); vload(); if (!S.members.team.length) init(); poll(); peek(); restore(); // both rooms at once. With names from the copy, the first list brings the new ones
  });
})();
