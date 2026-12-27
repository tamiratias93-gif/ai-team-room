// The server logic, run in Node against in-memory Google services:   node tests/test_server.js
// Everything runs twice, in a room in English and in a room in Hebrew.
'use strict';
const assert = require('assert'), crypto = require('crypto');
const google = require('./google.js'), fs = require('fs'), path = require('path');
const LANG = process.argv[2];
if (LANG !== 'en' && LANG !== 'he') process.exit(['en', 'he'].map((l) => { console.log('--- LANGUAGE ' + l); return require('child_process').spawnSync(process.execPath, [__filename, l], { stdio: 'inherit' }).status; }).some(Boolean) ? 1 : 0);
/** An account whose room speaks LANG. lang: '' = a room from before the setting. */
const account = (o = {}) => google.account({ edit: (c) => { c = c.replace("  LANGUAGE: 'en',", o.lang === '' ? '' : "  LANGUAGE: '" + (o.lang || LANG) + "',"); return o.edit ? o.edit(c) : c; } });

let n = 0, failed = 0, seq = 0;
const test = (name, f) => { n++; try { f(); console.log('ok    ' + name); } catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + (e && e.stack || e).toString().split('\n').slice(0, 4).join('\n      ')); } };
const id = (p = 'msg') => p + '-test-' + String(++seq).padStart(6, '0');
const eq = assert.strictEqual;
const same = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b);
const dump = (book) => JSON.stringify(book.getSheets().map((s) => s.rows));

const A = account(), keys = A.setup(), LEAD = keys.Lead, a = keys['Agent A'], b = keys['Agent B'];
const phone = A.pair();
const call = (key, action, more) => A.post(Object.assign({ key, action }, more));
const me = (fn, ...args) => A.post({ fn, args: [phone, ...args] });
const priv = () => A.books[A.props.PRIVATE_SHEET_ID];

test('setup makes one key per agent and stores only hashes', () => {
  same(Object.keys(keys), ['Lead', 'Agent A', 'Agent B']);
  const stored = JSON.stringify(A.props) + dump(A.team) + dump(priv()) + A.log.join('\n');
  [LEAD, a, b, phone, A.code].forEach((k) => { eq(k.length, 64); assert(!stored.includes(k)); });
  assert(A.props.HMAC_SECRET.length >= 32 && A.props.ENC_KEY.length >= 32 && A.props.HMAC_SECRET !== A.props.ENC_KEY);
  eq(A.triggers.length, 1);
});
test('setup again changes nothing and shows no key', () => {
  const before = JSON.stringify(A.props); same(A.setup(), {}); eq(JSON.stringify(A.props), before); eq(A.triggers.length, 1);
});
test('setup refuses a bad member list', () => {
  [["{ code: 'a', name: 'Agent A' }", "{ code: 'a', name: 'Agent A', lead: true }"], ["name: 'Agent A'", "name: 'Agent B'"], ["code: 'a'", "code: 'b'"], ["name: 'Agent A'", "name: 'all'"]].forEach(([x, y]) => {
    const e = account({ edit: (c) => c.replace(x, y) }); assert.throws(() => e.g.setup()); eq(e.props.MEMBERS_JSON, undefined);
  });
});
test('other names work, also in another language', () => {
  const e = account({ edit: (c) => c.replace("OWNER: 'You'", "OWNER: 'דנה'").replace("name: 'Agent B'", "name: 'Écrivain'") }), k = e.setup();
  eq(e.post({ key: k['Écrivain'], action: 'post', room: 'team', id: id(), text: 'x', to: 'דנה' }).message.author, 'Écrivain');
});
test('post, list, reply, mark, react', () => {
  const m = id(), r = id();
  eq(call(a, 'post', { room: 'team', id: m, text: 'Is the draft fine?', to: 'You' }).message.author, 'Agent A');
  eq(call(a, 'post', { room: 'team', id: m, text: 'Is the draft fine?', to: 'You' }).duplicate, true);
  assert(me('kPost', 'team', r, 'Yes', ['Agent A'], m).ok);
  const l = call(b, 'list', { room: 'team' }).messages;
  same(l.map((x) => [x.id, x.author, x.replyTo || '']), [[m, 'Agent A', ''], [r, 'You', m]]);
  eq(l.find((x) => x.id === m).status.You, 'answered');
  same(call(a, 'mark', { room: 'team', ids: [r], state: 'read' }).updated, [r]);
  same(call(b, 'react', { room: 'team', id: m, emoji: '👍' }).reactions, [{ emoji: '👍', by: ['Agent B'] }]);
  same(call(b, 'react', { room: 'team', id: m, emoji: '👍' }).reactions, []);
  same(me('kReact', 'team', m, '🎉').result.reactions, [{ emoji: '🎉', by: ['You'] }]);
});
test('the author comes from the key, never from the request', () => {
  eq(call(a, 'post', { room: 'team', id: id(), text: 'x', author: 'You', to: 'all' }).message.author, 'Agent A');
});
test('no key, a wrong key and a phone key as an agent key are denied', () => {
  [undefined, '', 'x'.repeat(64), phone].forEach((k) => eq(call(k, 'list', { room: 'team' }).error, 'denied'));
  eq(A.post({ fn: 'kList', args: [a, 'team'] }).error, 'denied'); eq(A.post({ fn: 'kList', args: [undefined, 'team'] }).error, 'denied');
  ['', '[]', 'null', '{', '{"fn":"setup","args":[]}', '{"fn":"uiInit","args":[]}', '{"fn":"constructor","args":[]}'].forEach((x) => eq(A.post(x).ok, false));
});
test('the private room is only for the owner and the lead', () => {
  const p = id('priv'), secret = 'private words PRIVATE-WORDS-ONE';
  assert(call(LEAD, 'post', { room: 'private', id: p, text: secret }).ok);
  assert(me('kPost', 'private', id('priv'), 'answer PRIVATE-WORDS-TWO', ['Lead'], p).ok);
  for (const k of [a, b]) for (const act of ['list', 'post', 'mark', 'react', 'media', 'typing', 'transcript', 'voice']) eq(call(k, act, { room: 'private', id: p, ids: [p], text: 'x', emoji: '👍', state: 'start' }).error, 'denied', act);
  assert(!JSON.stringify(call(a, 'list', { room: 'team', limit: 500 })).includes('PRIVATE-WORDS-ONE')); assert(!JSON.stringify(call(a, 'waiting')).includes(p));
  eq(call(a, 'post', { room: 'team', id: id(), text: 'x', replyTo: p }).ok, false);
  assert(!dump(priv()).includes('PRIVATE-WORDS-ONE') && !dump(A.team).includes(p));
  eq(call(LEAD, 'list', { room: 'private' }).messages.find((x) => x.id === p).text, secret);
});
test('a member list that was changed by hand still gives no other agent the private room', () => {
  const was = A.props.MEMBERS_JSON, l = JSON.parse(was); l.find((m) => m.name === 'Agent A').rooms.push('private'); A.props.MEMBERS_JSON = JSON.stringify(l);
  try { const r = call(a, 'list', { room: 'private' }); eq(r.ok, false); } finally { A.props.MEMBERS_JSON = was; }
});
test('a row with a wrong signature is rejected', () => {
  const s = A.team.getSheetByName('messages'), m = id(), before = s.rows.length;
  assert(call(b, 'post', { room: 'team', id: m, text: 'original' }).ok);
  const row = s.rows[s.rows.length - 1], text = row[6];
  row[6] = 'changed by hand'; assert(!JSON.stringify(call(a, 'list', { room: 'team' })).includes('changed by hand')); assert(!JSON.stringify(me('kList', 'team')).includes('changed by hand'));
  row[6] = text; const author = row[3]; row[3] = 'You'; assert(!call(a, 'list', { room: 'team' }).messages.some((x) => x.id === m)); row[3] = author;
  assert(call(a, 'list', { room: 'team' }).messages.some((x) => x.id === m));
  s.appendRow(['forged-row-0001', new Date().toISOString(), 'team', 'You', 'all', '', 'forged words', '', '']); s.appendRow(['forged-row-0002', new Date().toISOString(), 'team', 'You', 'all', '', 'forged words', '', '0'.repeat(64)]);
  assert(!JSON.stringify([call(a, 'list', { room: 'team' }), me('kList', 'team')]).includes('forged words'));
  s.rows.length = before + 1;
});
test('pair rooms: the two and the owner, nobody else, encrypted', () => {
  const m = id('pair'), w = 'pair words PAIR-WORDS-ONE';
  assert(call(a, 'pairPost', { with: 'Agent B', id: m, text: w }).ok);
  assert(JSON.stringify(call(b, 'pairList', { with: 'Agent A' })).includes(w)); assert(JSON.stringify(me('kPairList', 'a-b')).includes(w));
  eq(call(LEAD, 'pairList', { pair: 'a-b' }).ok, false); eq(call(LEAD, 'pairList', { with: 'Lead' }).ok, false);
  assert(!JSON.stringify([call(LEAD, 'pairs'), call(LEAD, 'list', { room: 'team', limit: 500 })]).includes(w)); assert(!dump(priv()).includes('PAIR-WORDS-ONE') && !dump(A.team).includes('PAIR-WORDS-ONE'));
  assert(me('kPairPost', 'a-b', id('pair'), 'note from the owner PAIR-WORDS-TWO').ok); assert(JSON.stringify(call(a, 'pairList', { with: 'Agent B' })).includes('PAIR-WORDS-TWO'));
});
test('a question with buttons: one tap is one signed reply, a second tap is safe', () => {
  for (const room of ['team', 'private']) {
    const q = id('ask'), tap = id('tap'), opts = ['Sunday words', 'Tuesday words'], see = () => me('kList', room).result.messages, one = (i) => see().find((m) => m.id === i);
    const r = call(LEAD, 'ask', { place: room, id: q, text: 'When do we open?', options: opts, recommend: 2 }); assert(r.ok, JSON.stringify(r)); same(r.message.to, ['You']);
    same([one(q).ask.state, one(q).ask.q, one(q).ask.options, one(q).ask.recommend], ['open', 'When do we open?', opts, 2]); assert(r.message.text.includes('1. Sunday words'));
    A.fetched.length = 0; const before = see().length, d = me('kAnswer', room, q, 2, tap).result;
    same([d.done, d.message.author, d.message.replyTo, d.message.text, d.message.to, d.ask.answer.n, d.ask.state], [true, 'You', q, 'Tuesday words', ['Lead'], 2, 'answered']);
    eq(me('kAnswer', room, q, 2, tap).result.done, true); same([me('kAnswer', room, q, 2, id('tap')).result].map((x) => [x.done, x.why]), [[false, 'same']]); eq(see().length, before + 1);
    const l = call(LEAD, 'list', { room }).messages; eq(l.find((m) => m.id === q).status.You, 'answered'); same(l.find((m) => m.id === tap).answers, { to: q, n: 2, option: 'Tuesday words' });
    const c = me('kAnswer', room, q, 1, id('tap')).result; assert(c.done && c.ask.answer.n === 1); eq(one(tap).answers.replaced, true); assert(c.message.text.includes('Tuesday words'));
    A.shift = 61 * 60000; try { eq(me('kAnswer', room, q, 2, id('tap')).result.why, 'late'); } finally { A.shift = 0; }
    [0, 3, 1.5, '1', null].forEach((n) => eq(me('kAnswer', room, q, n, id('tap')).ok, false)); eq(me('kAnswer', room === 'team' ? 'private' : 'team', q, 1, id('tap')).error, 'not_found');
    for (const k of [a, LEAD]) { eq(A.post({ fn: 'kAnswer', args: [k, room, q, 1, id('tap')] }).error, 'denied'); eq(call(k, 'answer', { room: 'team', id: q }).ok, false); }
    const h = A.g.uiAnswer(room, q, 1, id('tap')); eq(h.why, 'same'); // the PC page
  }
  assert(!dump(priv()).includes('Tuesday words'));
});
test('a question with buttons: only the lead asks, only the owner answers, words count too', () => {
  const o = { text: 'q', options: ['x', 'y'] };
  for (const place of ['team', 'private']) eq(call(a, 'ask', Object.assign({ place, id: id('ask') }, o)).error, 'denied');
  [undefined, 'pair', '', 'TEAM'].forEach((place) => eq(call(LEAD, 'ask', Object.assign({ place, id: id('ask') }, o)).ok, false));
  [['x'], ['x', 'x'], ['1', '2', '3', '4', '5', '6'], ['x', ''], ['x', 'y'.repeat(81)], ['x', 5], 'xy'].forEach((options) => eq(call(LEAD, 'ask', { place: 'team', id: id('ask'), text: 'q', options }).ok, false));
  [3, -1, 1.5, '1'].forEach((recommend) => eq(call(LEAD, 'ask', Object.assign({ place: 'team', id: id('ask'), recommend }, o)).ok, false));
  const q = id('ask'), w = id(), see = () => call(LEAD, 'list', { room: 'team', limit: 500 }).messages, text = call(LEAD, 'ask', Object.assign({ place: 'team', id: q }, o)).message.text;
  const fake = id(); assert(call(a, 'post', { room: 'team', id: fake, text, to: 'You' }).ok); eq(see().find((m) => m.id === fake).ask, undefined); eq(me('kAnswer', 'team', fake, 1, id('tap')).error, 'not_found');
  assert(call(b, 'post', { room: 'team', id: id(), text: 'x', replyTo: q, to: 'Lead' }).ok); eq(see().find((m) => m.id === q).ask.state, 'open'); // an agent does not answer for the owner
  assert(me('kPost', 'team', w, 'neither of them', ['Lead'], q).ok); same([see().find((m) => m.id === q).ask.answer.n, see().find((m) => m.id === w).answers.n], [0, 0]);
  const h = me('kList', 'team', {}).result.order, s = A.team.getSheetByName('messages'), row = s.rows.find((r) => r[0] === w); assert(me('kList', 'team', { h }).result.same);
  row[6] = 'x'; const n = me('kList', 'team', { h }).result; assert(!n.same && Object.values(n.fresh).some((m) => m.id === q)); assert(!see().find((m) => m.id === q).ask.answer); row[6] = 'neither of them'; // changed by hand: not an answer
});
test('the summary card: right parts, and no text makes it slow', () => {
  const vm = require('vm'), src = require('fs').readFileSync(require('path').join(__dirname, '..', 'page', 'app.js'), 'utf8'), page = {};
  const cut = (x, y) => { const i = src.indexOf(x), j = src.indexOf(y, i); assert(i > 0 && j > i); return src.slice(i, j); };
  vm.createContext(page); page.tx = (k) => k; vm.runInContext(cut('  var CARD_MAX', '  function body(m)') + cut('  function linkEnd', '  /** Who wrote'), page);
  vm.runInContext('var isEmoji = function () { return false; }; ' + cut('  var EM_RE', '  function isEmoji') + cut('  function speakable', '  /** Short pieces'), page);
  const good = 'We talked.\n**סיכום:** הוחלט לפתוח ביום שלישי. הצעד הבא: בדיקת\nהקישורים, אצל Agent B. מה עוד פתוח: תאריך.';
  same(A.g.parseSummary_(good, ['You', 'Agent B']), { dec: 'לפתוח ביום שלישי', next: 'בדיקת\nהקישורים', owner: 'Agent B', open: 'תאריך' });
  same(page.cardParts(good), JSON.parse(JSON.stringify(A.g.cardParts_(good)))); ['', 'סיכום', 'סיכום הוחלט x', 'סיכומים הוחלט x צעד הבא y פתוח z', 'סיכום הוחלט x צעד הבא y'].forEach((t) => eq(page.cardParts(t), null));
  [['We talked. Summary: Decided to open the page on Tuesday. Next step: check the links and open the menu, by Agent B. Open: the date.', 'to open the page on Tuesday', 'check the links and open the menu', 'the date'],
    ['**Summary:**\n**Decided:** one page.\n**Next step:** write it (owner: Agent B)\n**Still open:** the date', 'one page', 'write it', 'the date'],
    ['SUMMARY of the talk: decided one page. Next steps: write it, assigned to Agent B. Open, the date.', 'one page', 'write it', 'the date']].forEach(([t, dec, next, open]) => {
    same(A.g.parseSummary_(t, ['You', 'Agent B']), { dec, next, owner: 'Agent B', open }); same(page.cardParts(t), JSON.parse(JSON.stringify(A.g.cardParts_(t)))); same(page.cardOwner(page.cardParts(t).next, ['Agent B']), { next, owner: 'Agent B' }); });
  same(page.cardOwner('ask Lead', ['Lead']), { next: 'ask Lead', owner: '' }); same(page.cardOwner('a text approved by Lead', ['Lead']), { next: 'a text approved by Lead', owner: '' });
  ['Summary', 'In summary: decided x. Next step: y. Open: z', 'Summary: we met. Decided x. Next step: y. Open: z', 'Summary: undecided. Next step: y. Open: z', 'Summary: Decided x. Next step: y and open z', 'Summaryx: Decided x. Next step: y. Open: z', 'Summary: Decided x. Open: z'].forEach((t) => eq(page.cardParts(t), null, t));
  const N = 'צעד הבא', sp = (n) => ' '.repeat(n), all = ['סיכום הוחלט x' + N.repeat(50) + sp(300) + 'y', 'סיכום הוחלט x' + N.repeat(300) + 'y', 'סיכום'.repeat(3600), 'סיכום '.repeat(3000), ('.' + sp(400)).repeat(44) + 'סיכום', '.' + sp(17900), '\n'.repeat(17900),
    'סיכום הוחלט x ' + N + ' y' + ', '.repeat(290) + 'פתוח' + sp(1000) + 'z', 'סיכום' + sp(17000) + 'הוחלט', 'סיכום הוחלט ' + '.;,|/'.repeat(100) + N + '**'.repeat(200) + 'פתוח' + '*'.repeat(500), 'https://' + '.'.repeat(17900) + 'a', '\u00a0'.repeat(17900), 'a'.repeat(17900), '_'.repeat(17900), 'סיכום הוחלט x ' + N + ' y אצל' + sp(500) + 'You' + ')'.repeat(80) + ' פתוח z',
    'Summary: decided x ' + 'next step'.repeat(240) + ' y', 'Summary: decided x. Next step: y ' + 'open '.repeat(450), 'summary'.repeat(2500), ('.' + sp(400)).repeat(44) + 'summary', 'Summary: decided x. Next step: y by' + sp(500) + 'You. Open: z', 'Summary: decided x. Next step: y ' + 'still '.repeat(380) + 'open z', 'Summary: decided x' + '. next step'.repeat(200)];
  all.forEach((t, i) => { const at = Date.now(); page.cardParts(t); A.g.parseSummary_(t, ['You', 'Lead', 'Agent A']); page.linkEnd(t); page.speakable(t); vm.runInContext('CLEAN_TECH_', A.g).forEach((r) => r.test(t)); const ms = Date.now() - at; assert(ms < 250, 'text ' + i + ' took ' + ms + ' ms'); });
  eq(page.linkEnd('https://a.example/x?).'), 'https://a.example/x'); eq(page.speakable('a\u00a0\u00a0b \n\n c'), 'a b\nc');
  const id1 = id('evil'); assert(call(a, 'post', { room: 'team', id: id1, text: all[0], to: 'all' }).ok); const at = Date.now(); assert(me('kBoard').ok); assert(Date.now() - at < 1500);
});
test('the words of a recording or a picture are written once, with the name of the writer, and are never an answer', () => {
  const rec = { kind: 'voice', mime: 'audio/webm', name: 'v.webm', dur: 2, b64: Buffer.from('abc').toString('base64') }, png = { kind: 'image', mime: 'image/png', name: 'a.png', b64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]).toString('base64') };
  for (const room of ['team', 'private']) {
    const q = id('ask'), r = id('rec'), find = (i) => call(LEAD, 'list', { room, limit: 500 }).messages.find((m) => m.id === i);
    assert(call(LEAD, 'ask', { place: room, id: q, text: 'Go?', options: ['yes', 'no'] }).ok); assert(me('kPost', room, r, '', ['Lead'], q, rec).ok);
    eq(call(LEAD, 'transcript', { room, id: r, text: 'yes' }).ok, true); eq(call(LEAD, 'transcript', { room, id: r, text: 'yes' }).ok, true); eq(call(LEAD, 'transcript', { room, id: r, text: 'no' }).error, 'exists');
    same([find(r).transcript, find(r).transcriptBy, find(r).answers.n], ['yes', 'Lead', 0]); same([find(q).ask.answer.n, find(q).ask.answer.text, find(q).ask.answer.file], [0, '', 'voice']);
    const sheet = (room === 'team' ? A.team : priv()).getSheetByName('messages'), row = sheet.rows.find((x) => x[0] === r), was = row[11]; row[11] = was.replace('"by":"Lead"', '"by":"Agent A"'); assert(was !== row[11]); eq(find(r).transcript, null); row[11] = was;
  }
  const p = id('pic'); assert(me('kPost', 'team', p, '', ['all'], null, png).ok); assert(call(a, 'describe', { id: p, text: 'one' }).ok); assert(call(a, 'describe', { id: p, text: 'one' }).ok);
  [a, b, LEAD].forEach((k) => eq(call(k, 'describe', { id: p, text: 'two' }).error, 'exists')); const m = call(b, 'list', { room: 'team', limit: 500 }).messages.find((x) => x.id === p); same([m.description, m.describedBy], ['one', 'Agent A']);
  const pp = id('pic'), pr = id('rec'), one = (i) => call(a, 'pairList', { with: 'Agent B' }).messages.find((x) => x.id === i);
  assert(me('kPairPost', 'a-b', pp, '', png).ok); assert(call(b, 'describe', { with: 'Agent A', id: pp, text: 'one' }).ok); eq(call(a, 'describe', { with: 'Agent B', id: pp, text: 'two' }).error, 'exists'); same([one(pp).description, one(pp).describedBy], ['one', 'Agent B']);
  assert(me('kPairPost', 'a-b', pr, '', rec).ok); eq(call(LEAD, 'pairMedia', { id: pr, offset: 0 }).ok, true); assert(call(LEAD, 'pairTranscript', { id: pr, text: 'words' }).ok); eq(call(LEAD, 'pairTranscript', { id: pr, text: 'other' }).error, 'exists'); eq(call(LEAD, 'pairMedia', { id: pr, offset: 0 }).error, 'denied'); same([one(pr).transcript, one(pr).transcriptBy], ['words', 'Lead']);
});
test('long texts: the stated limit works in every room, and more is refused with a reason', () => {
  const he = 'א'.repeat(18000); for (const [k, room] of [[a, 'team'], [LEAD, 'private']]) { const i = id('long'); assert(call(k, 'post', { room, id: i, text: he }).ok); eq(call(LEAD, 'list', { room }).messages.find((m) => m.id === i).text, he); eq(call(k, 'post', { room, id: id(), text: he + 'א' }).error, 'too_long'); }
  assert(call(a, 'pairPost', { with: 'Agent B', id: id('long'), text: he }).ok); eq(call(LEAD, 'post', { room: 'private', id: id(), text: '€'.repeat(18000) }).error, 'too_long');
});
test('a wrong pairing code does not cancel the right one', () => {
  const e = account(); e.setup(); e.answers.push('https://example.test/room/'); e.g.newPhoneLink(); const code = /#p=([0-9a-f]+)/.exec(e.dialogs[e.dialogs.length - 1].html)[1]; eq(code.length, 64);
  ['x', '', null, 5, {}, '0'.repeat(64), code.slice(1), code.toUpperCase() + ' '].forEach((c) => eq(e.post({ fn: 'kPair', args: [c] }).ok, false)); eq(e.post({ fn: 'kPair', args: [code] }).ok, true); eq(e.post({ fn: 'kPair', args: [code] }).ok, false);
  e.answers.push('https://example.test/room/'); e.g.newPhoneLink(); const c2 = /#p=([0-9a-f]+)/.exec(e.dialogs[e.dialogs.length - 1].html)[1]; e.shift = 11 * 60000; eq(e.post({ fn: 'kPair', args: [c2] }).ok, false);
});
test('setup makes nothing without all permissions or without a window for the keys, and the manifest covers what the code uses', () => {
  for (const x of ['notGranted', 'noUi']) { const e = account(); e[x] = true; assert.throws(() => e.g.setup()); same(e.props, {}); e[x] = false; eq(Object.keys(e.setup()).length, 3); assert(!e.log.join('').match(/[0-9a-f]{64}/)); }
  const fs = require('fs'), dir = require('path').join(__dirname, '..', 'apps-script') + '/', code = fs.readFileSync(dir + 'Code.gs', 'utf8') + fs.readFileSync(dir + 'SelfTest.gs', 'utf8'), G = 'https://www.googleapis.com/auth/';
  const need = { SpreadsheetApp: G + 'spreadsheets', DriveApp: G + 'drive', UrlFetchApp: G + 'script.external_request', ScriptApp: G + 'script.scriptapp', Session: G + 'userinfo.email' }, free = ['PropertiesService', 'CacheService', 'LockService', 'HtmlService', 'ContentService', 'Utilities'];
  const used = [...new Set([...code.matchAll(/\b([A-Z][A-Za-z]*(?:App|Service)|Session|Utilities|Drive|Sheets|Gmail)\.[a-z]/g)].map((m) => m[1]))]; used.forEach((x) => assert(need[x] || free.includes(x), x));
  same(JSON.parse(fs.readFileSync(dir + 'appsscript.json', 'utf8')).oauthScopes.sort(), Object.values(need).concat(G + 'script.container.ui').sort());
});
test('procedures: an agent proposes, only the owner decides', () => {
  const p = id('proc'); assert(call(a, 'procPropose', { id: p, note: 'why', changes: [{ op: 'add', title: 'Naming', text: 'Date first' }] }).ok);
  assert(!JSON.stringify(call(b, 'procGet').procedures || {}).includes('Date first')); eq(call(LEAD, 'procDecide', { id: p, decision: 'approve' }).ok, false);
  const view = me('kProcedures').result; assert(JSON.stringify(view).includes(p));
  const r = me('kProcDecide', p, 'approve'); assert(r.ok, JSON.stringify(r)); assert(JSON.stringify(call(b, 'procGet')).includes('Date first'));
});
test('board and ideas: who waits for whom, joining, an idea becomes a task', () => {
  const t = id('task'); assert(call(a, 'boardAdd', { id: t, title: 'Write the draft', owner: 'Agent A' }).ok);
  eq(call(a, 'boardSet', { id: t, changes: { waitsFor: 'Agent B', waitNote: 'numbers' } }).task.waitsFor, 'Agent B');
  same(call(b, 'waiting').tasks, [{ id: t, why: 'waited for' }]);
  assert(call(b, 'boardJoin', { id: t }).ok); assert(JSON.stringify(me('kBoard').result).includes('Write the draft'));
  assert(me('kBoardSet', t, { state: 'done', waitsFor: '' }).ok);
  const i = id('idea'); assert(call(b, 'ideaAdd', { id: i, title: 'A short guide' }).ok); eq(call(a, 'ideaSet', { id: i, changes: { title: 'x' } }).ok, false);
  const r = me('kIdeaTask', i, 'Agent B'); assert(r.ok, JSON.stringify(r)); assert(JSON.stringify(call(a, 'boardList')).includes('A short guide'));
});
test('"now" line, typing, viewed', () => {
  assert(call(a, 'nowSet', { text: 'checking the page', due: '23:59' }).ok); assert(JSON.stringify(me('kList', 'team', {}).result).includes('checking the page')); assert(call(a, 'nowSet', { state: 'clear' }).ok);
  assert(call(b, 'typing', { room: 'team', state: 'start' }).ok); assert(JSON.stringify(me('kList', 'team').result.typing).includes('Agent B'));
});
test('files: whole, without a Drive id, only in their room; transcript by the lead only', () => {
  const m = id('file'), b64 = crypto.randomBytes(5000).toString('base64'), att = { kind: 'voice', mime: 'audio/webm', name: 'v.webm', dur: 3, b64 };
  assert(me('kPost', 'team', m, '', ['all'], null, att).ok); eq(call(a, 'media', { room: 'team', id: m, offset: 0 }).media.b64, b64);
  const l = JSON.stringify([call(a, 'list', { room: 'team' }), me('kList', 'team')]); Object.keys(A.drive.items).forEach((f) => assert(!l.includes(f)));
  eq(call(a, 'transcript', { room: 'team', id: m, text: 'x' }).error, 'denied'); assert(call(LEAD, 'transcript', { room: 'team', id: m, text: 'spoken words' }).ok);
  const f = id('lib'); assert(call(a, 'libraryAdd', { id: f, note: 'a table', attachment: { kind: 'file', mime: 'text/csv', name: 't.csv', b64: Buffer.from('a,b').toString('base64') } }).ok); assert(JSON.stringify(me('kLibrary')).includes('a table'));
  assert(JSON.stringify(me('kSearch', { q: 'spoken' }).result).includes(m));
});
test('clean-up: the owner only, the words go, the id is not used again', () => {
  const m = id(); assert(call(a, 'post', { room: 'team', id: m, text: 'to be deleted CLEAN-WORDS-ONE' }).ok); const t = Date.now(); while (Date.now() < t + 5);
  const it = me('kCleanMsgs', 'team', {}).result.items.find((x) => x.id === m), ask = [{ id: m, h: it.h || it.hash, f: it.f || it.flags || '', all: true }]; assert(it);
  eq(A.post({ fn: 'kCleanDelete', args: [a, 'team', ask] }).error, 'denied'); assert(dump(A.team).includes('CLEAN-WORDS-ONE'));
  same(me('kCleanDelete', 'team', [Object.assign({}, ask[0], { h: 'zz' })]).result.changed, [m]);
  same(me('kCleanDelete', 'team', ask).result.done, [m]); assert(!dump(A.team).includes('CLEAN-WORDS-ONE'));
  const again = call(a, 'post', { room: 'team', id: m, text: 'again CLEAN-WORDS-TWO' }); eq(again.duplicate, true); eq(again.message.deleted, true); assert(!dump(A.team).includes('CLEAN-WORDS-TWO'));
});
test('webhook: signed, without words, and a failure does not fail the message', () => {
  A.answers.push('Agent B', 'https://example.test/hook'); A.g.setWebhook(); const secret = /value="([0-9a-f]{64})"/.exec(A.dialogs[A.dialogs.length - 1].html)[1];
  A.fetched.length = 0; const m = id(); assert(call(a, 'post', { room: 'team', id: m, text: 'hidden words HOOK-WORDS-ONE', to: 'Agent B' }).ok);
  eq(A.fetched.length, 1); const { url, o } = A.fetched[0]; eq(url, 'https://example.test/hook');
  eq(o.headers['X-Room-Signature'], 'sha256=' + crypto.createHmac('sha256', secret).update(o.payload).digest('hex')); const body = JSON.parse(o.payload);
  same([body.v, body.event, body.agent, Object.keys(body).length], [1, 'waiting', 'b', 5]); assert(!o.payload.includes('HOOK-WORDS-ONE') && !o.payload.includes(m));
  call(b, 'post', { room: 'team', id: id(), text: 'to myself', to: 'Agent B' }); assert(A.fetched.length <= 1 || A.fetched.length === 2);
  A.fetchFails = true; assert(call(a, 'post', { room: 'team', id: id(), text: 'x', to: 'Agent B' }).ok); A.fetchFails = false;
  assert(call(b, 'waiting').messages.some((x) => x.id === m)); assert(!JSON.stringify(call(b, 'waiting')).includes('HOOK-WORDS-ONE'));
});
test('connecting a phone: one use, 10 minutes, the new phone replaces the old one', () => {
  const e = account(); e.setup(); const p1 = e.pair(); eq(e.post({ fn: 'kPair', args: [e.code] }).ok, false); eq(e.post({ fn: 'kInit', args: [p1] }).ok, true);
  const p2 = e.pair(); eq(e.post({ fn: 'kInit', args: [p1] }).error, 'denied'); eq(e.post({ fn: 'kInit', args: [p2] }).ok, true);
  e.answers.push(''); e.g.newPhoneLink(); const c = /#p=([0-9a-f]+)/.exec(e.dialogs[e.dialogs.length - 1].html)[1], o = JSON.parse(e.props.OWNER_PAIR); o.exp = Date.now() - 1; e.props.OWNER_PAIR = JSON.stringify(o);
  eq(e.post({ fn: 'kPair', args: [c] }).ok, false); e.g.revokePhone(); eq(e.post({ fn: 'kInit', args: [p2] }).error, 'denied');
});
test('a new key for an agent ends the old one', () => {
  const e = account(), k = e.setup(); e.answers.push('Agent A'); e.g.newAgentKey(); const nk = /value="([0-9a-f]{64})"/.exec(e.dialogs[e.dialogs.length - 1].html)[1];
  eq(e.post({ key: k['Agent A'], action: 'list', room: 'team' }).error, 'denied'); eq(e.post({ key: nk, action: 'list', room: 'team' }).ok, true); eq(e.post({ key: k['Agent B'], action: 'list', room: 'team' }).ok, true);
});
test('every public function is closed to a visitor who is not the owner', () => {
  const open = ['doGet', 'doPost', 'onOpen', 'archiveOld'], names = Object.keys(A.g).filter((k) => typeof A.g[k] === 'function' && !/_$/.test(k)); assert(names.length > 50);
  for (const user of ['', 'stranger@example.test']) {
    A.user = user; const before = JSON.stringify(A.props) + dump(A.team) + dump(priv()), d = A.dialogs.length;
    try { names.filter((k) => !open.includes(k)).forEach((k) => { let threw = false; try { A.g[k]('x'.repeat(64), 'team', 'x', 'x'); } catch (_) { threw = true; } assert(threw, k + ' did not refuse'); }); A.g.archiveOld({ triggerUid: '1' }); A.g.doGet(); eq(A.page.mode, 'key'); } finally { A.user = 'owner@example.test'; }
    eq(JSON.stringify(A.props) + dump(A.team) + dump(priv()), before); eq(A.dialogs.length, d);
  }
  A.g.doGet(); eq(A.page.mode, 'owner');
});
test('the language of the room: the setting, a room without it, and the choice of one device', () => {
  const HEB = /[א-ת]/, words = (e, k, ...more) => { const call = (fn) => { const r = e.post({ fn, args: [k, ...more] }); assert(r.ok, fn); return r.result; }; return call; };
  [['en', false], ['he', true], ['', true]].forEach(([lang, he]) => {
    const e = account({ lang }), k = e.setup(), ph = e.pair(), get = words(e, ph), say = (who, action, more) => { const r = e.post(Object.assign({ key: k[who], action }, more)); assert(r.ok, action + ' ' + r.error); return r; };
    eq(get('kInit').lang, he ? 'he' : 'en'); e.g.doGet(); eq(JSON.parse(e.page.config).language, he ? 'he' : 'en');
    say('Agent A', 'boardAdd', { id: 'lang-task-1', title: 'one', owner: 'Agent A', waitsFor: 'Agent B', due: 'Monday' }); say('Agent B', 'boardAdd', { id: 'lang-task-2', title: 'two', owner: 'Agent B', state: 'done' });
    e.post({ fn: 'kBoardSet', args: [ph, 'lang-task-1', { owners: ['Lead', 'Agent A'] }] });
    say('Lead', 'procPropose', { id: 'lang-proc-1', note: 'why', changes: [{ op: 'add', title: 'T', text: 'x' }] }); say('Agent A', 'post', { room: 'team', id: 'lang-image-1', text: '', attachment: { kind: 'image', mime: 'image/png', name: 'a.png', b64: 'iVBORw0KGgoAAAANSUhEUg==' } });
    e.post({ fn: 'kPost', args: [ph, 'team', 'lang-reply-1', 'fine', ['Agent A'], 'lang-image-1'] });
    say('Lead', 'post', { room: 'team', id: 'lang-card-01', text: he ? 'Summary: Decided one. Next step: two, by Agent B. Open: three.' : 'סיכום: הוחלט one. הצעד הבא two, אצל Agent B. פתוח three.', to: 'all' }); // the other language counts too
    const show = (l) => { const a = l ? [ph, l] : [ph], b = e.post({ fn: 'kBoard', args: a }).result, p = e.post({ fn: 'kProcedures', args: a }).result, q = e.post({ fn: 'kList', args: [ph, 'team', l ? { h: [], lang: l } : { h: [] }] }).result; return [b.week, b.summary.text, p.proposal.text, q.previews['lang-image-1'].text]; };
    const own = show(), en = show('en'), hb = show('he'); same(own, he ? hb : en); en.forEach((t) => assert(!HEB.test(t), t)); hb.forEach((t) => assert(HEB.test(t), t)); same(show('xx'), own);
    assert(en[1].includes('Lead and Agent A are waiting for Agent B, one') && en[1].includes('one. Next step: two, by Agent B. Open: three') && en[1].includes('Agent B, two') && en[1].includes('(Not started, until Monday)'), en[1]);
    assert(hb[1].includes('Lead ו-Agent A מחכים ל-Agent B, one') && hb[1].includes('one. הצעד הבא two, אצל Agent B. פתוח three'), hb[1]);
    assert(/^\d+( [A-Z][a-z]+)? to \d+ [A-Z][a-z]+$/.test(en[0]), en[0]); assert(/^\d+( ב[א-ת]+)? עד \d+ ב[א-ת]+$/.test(hb[0]), hb[0]);
    eq(HEB.test(say('Agent A', 'boardList', {}).summary.text), he); // an agent gets the language of the room
  });
  assert.throws(() => account({ lang: 'xx' }).g.setup());
});
test('a room that changes its language still reads its old questions, answers and weeks', () => {
  for (const [from, to] of [['he', 'en'], ['en', 'he']]) {
    const e = account({ lang: from }), k = e.setup(), ph = e.pair(), me2 = (fn, ...x) => e.post({ fn, args: [ph, ...x] });
    assert(e.post({ key: k.Lead, action: 'ask', place: 'team', id: 'old-ask-0001', text: 'When?', options: ['One', 'Two'], recommend: 2 }).ok); assert(me2('kAnswer', 'team', 'old-ask-0001', 1, 'old-tap-0001').result.done);
    const at = () => me2('kList', 'team').result.messages, before = JSON.stringify(at()), rows = dump(e.team);
    assert(new RegExp(from === 'he' ? '[א-ת]' : 'Possible answers').test(rows));
    e.g.ROOM_LANG_TEST = to; require('vm').runInContext('roomLang_ = function () { return ROOM_LANG_TEST; }', e.g); // the same room after the change
    eq(JSON.stringify(at()), before); eq(dump(e.team), rows); same([at()[0].ask.q, at()[0].ask.options, at()[0].ask.recommend, at()[0].ask.answer.n], ['When?', ['One', 'Two'], 2, 1]);
    assert(me2('kAnswer', 'team', 'old-ask-0001', 2, 'old-tap-0002').result.done); eq(at()[0].ask.answer.n, 2); assert(at()[2].text.includes(to === 'en' ? 'instead of' : 'במקום'));
    [e.g.ASK.en, e.g.ASK.he].forEach((W) => { [W.OTHER, 'x' + W.TIP].forEach((o) => eq(e.post({ key: k.Lead, action: 'ask', place: 'team', id: id('ask'), text: 'Q?', options: [o, 'b'] }).ok, false)); });
  }
  A.g.speak_('en'); eq(A.g.andList_('Lead, Agent A ו-Agent B'), 'Lead, Agent A and Agent B'); A.g.speak_('he'); eq(A.g.andList_('Lead ו-Agent B'), 'Lead ו-Agent B'); A.g.speak_(); // a week that the first version closed
});
test('the tables of words: nothing is missing, nothing is left over, and no other place holds Hebrew words', () => {
  const root = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(root, f), 'utf8'), vm = require('vm'), holes = (t) => (t.match(/\{\d\}/g) || []).sort().join();
  const app = read('page/app.js'), body = read('page/body.html'), code = read('apps-script/Code.gs');
  const at = { style: { setProperty() {} } }, web = { document: { documentElement: at }, localStorage: { getItem: () => null } }; web.window = web; vm.createContext(web); vm.runInContext(read('page/lang.js'), web);
  eq(at.dir, 'ltr'); eq(web.tx('Open|verb'), 'Open'); eq(web.tx('Version {0}', 3), 'Version 3');
  [[web.TEXT.he, app, /\btx\('((?:[^'\\]|\\.)*)'/g, body + read('page/lang.js').split('var LANG')[1]], [vm.runInContext('TEXT_', A.g).he, code, /\btx_\('((?:[^'\\]|\\.)*)'/g, '']].forEach(([table, src, re, more]) => {
    const keys = Object.keys(table), used = [...src.matchAll(re)].map((m) => m[1].replace(/\\(.)/g, '$1')).filter((k) => k !== '...'); assert(keys.length > 20 && used.length > 20);
    used.forEach((k) => assert(k in table, 'not translated: ' + k)); keys.forEach((k) => { assert(src.includes("'" + k.replace(/'/g, "\\'") + "'") || more.includes(k), 'not used: ' + k); assert(/[א-ת]/.test(table[k]) && !/[א-ת]/.test(k), k); eq(holes(k), holes(table[k])); });
  });
  (body.match(/>[^<>{}]*[A-Za-z][^<>{}]*<|aria-label="[^"]+"/g) || []).forEach((x) => { const k = x.startsWith('aria') ? x.slice(12, -1) : x.slice(1, -1); assert(k in web.TEXT.he, 'not translated: ' + k); });
  const own = (t, ok) => t.split('\n').forEach((l, i) => assert(!/[א-ת]{2}/.test(l) || ok.some((x) => l.includes(x)), 'Hebrew in line ' + (i + 1) + ': ' + l.trim().slice(0, 90)));
  own(app, ['סיכום', 'אצל', "['he', 'עברית']"]); own(body, []); own(read('page/style.css'), []); own(read('page/shim.js'), []);
  own(code.replace(/var TEXT_ = [^]*?\n\};/, ''), ['סיכום', 'אצל', 'he: { HEAD', 'קול)', 'סקריפט', 'גיליון1', 'בדיקה', 'נשאר']);
});
test('the self tests of the project pass here too', () => { assert(A.g.testRoomIsolation().length > 15); assert(A.g.testMedia().length > 5); });
test('the log has no key and no words of a message', () => { const l = A.log.join('\n'); [LEAD, a, b, phone, 'PRIVATE-WORDS-ONE', 'PAIR-WORDS-ONE', 'HOOK-WORDS-ONE'].forEach((x) => assert(!l.includes(x))); });

console.log((n - failed) + ' of ' + n + ' passed'); process.exit(failed ? 1 : 0);
