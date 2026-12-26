/** Self tests on the real sheets, run from the Apps Script editor, owner only. They use throwaway keys, call the same code as the API, and remove their own rows and files. */

function testMembers_() {
  var agents = ROOM.AGENTS.filter(function (a) { return a.lead !== true; }), K = {};
  if (!agents.length) throw new Error('The test needs one agent besides the lead');
  var members = readMembers_().map(function (m) {
    if (m.name === ROOM.OWNER) return m;
    K[m.name] = newKey_();
    return { name: m.name, role: 'test', keyHash: sha256Hex_(K[m.name]), rooms: m.rooms }; // no real key works here
  });
  return { members: members, lead: LEAD_.name, other: agents[0].name, third: agents[1] ? agents[1].name : '', keys: K };
}

/** Rooms, pairs, signatures and encryption. Throws on the first failure. */
function testRoomIsolation() {
  requireOwner_();
  var x = testMembers_(), tag = Utilities.getUuid().replace(/-/g, '').slice(0, 12), ok = [];
  var id = {}; ['team', 'priv', 'xref', 'forge', 'jp', 'f1', 'f2'].forEach(function (k) { id[k] = 'test-' + k + '-' + tag; });
  var teamText = 'TEST-TEAM-' + tag, privText = 'TEST-PRIV-' + tag, badText = 'TEST-FORGED-' + tag, store = prop_(PROP.PRIVATE_SHEET_ID);
  function assert(c, label) { if (!c) throw new Error('ISOLATION TEST FAILED: ' + label); ok.push('ok: ' + label); }
  function call(name, req) { return apiDispatch_(x.keys[name] || name, req, x.members); }
  function has(o, s) { return JSON.stringify(o).indexOf(s) >= 0; }
  function find(l, i) { return (l.messages || []).filter(function (m) { return m.id === i; })[0]; }
  function inject(room, i) { withLock_(function () { msgSheet_(room).appendRow([i, new Date().toISOString(), room, x.lead, 'all', '', badText, '', ''].map(cellText_)); }); }
  try {
    assert(call(x.lead, { action: 'post', room: 'team', id: id.team, text: teamText, to: x.other }).ok, 'the lead posts to the team');
    assert(call(x.lead, { action: 'post', room: 'private', id: id.priv, text: privText }).ok, 'the lead posts to private');
    assert(call(x.lead, { action: 'post', room: 'private', id: id.priv, text: privText }).duplicate === true, 'the same id is one message');
    assert(!call(x.lead, { action: 'post', room: 'team', id: id.xref, text: 'x', to: x.other, replyTo: id.priv }).ok, 'a team message cannot answer a private id');
    var l = call(x.other, { action: 'list', room: 'team', limit: 500 });
    assert(l.ok && has(l, teamText), 'another agent reads the team room');
    assert(!has(l, privText) && !has(l, id.priv) && !has(l, store), 'and finds nothing private in it');
    [{ action: 'list' }, { action: 'post', id: id.jp, text: 'x' }, { action: 'mark', ids: [id.priv] }, { action: 'react', id: id.priv, emoji: '👍' }, { action: 'media', id: id.priv }].forEach(function (q) {
      q.room = 'private';
      assert(call(x.other, q).error === 'denied', q.action + ' in private is denied to other agents');
    });
    assert(call(new Array(41).join('x'), { action: 'list', room: 'team' }).error === 'denied', 'an unknown key is denied');
    var f = call(x.other, { action: 'post', room: 'team', id: id.forge, text: 'x', author: x.lead, to: x.lead });
    assert(f.ok && f.message.author === x.other, 'the author comes from the key, not from the request');
    assert(!has(msgSheet_('private').getDataRange().getValues(), privText), 'private text is encrypted in the sheet');
    assert(find(call(x.lead, { action: 'list', room: 'private', limit: 500 }), id.priv).text === privText, 'the lead reads it');
    inject('team', id.f1); inject('private', id.f2);
    assert(!has(call(x.other, { action: 'list', room: 'team', limit: 500 }), badText), 'a row typed into the team sheet is ignored');
    assert(!has(call(x.lead, { action: 'list', room: 'private', limit: 500 }), badText), 'a row typed into the private sheet is ignored');
    assert(!has(teamBook_().getSheets().map(function (s) { return s.getDataRange().getValues(); }), id.priv), 'the team spreadsheet has no private id');
    if (x.third) assert(call(x.third, { action: 'pairList', pair: [agentCode_(x.lead), agentCode_(x.other)].sort().join('-') }).error === 'denied', 'a third agent cannot read a pair');
  } finally {
    wakeQueue_ = {}; // nobody is called because of a test
    deleteTestRows_('team', [id.team, id.xref, id.forge, id.f1]);
    deleteTestRows_('private', [id.priv, id.jp, id.f2]);
  }
  console.log('testRoomIsolation PASSED\n' + ok.join('\n'));
  return ok;
}

/** Files: kept unshared, never named by their Drive id, private details encrypted. */
function testMedia() {
  requireOwner_();
  var x = testMembers_(), tag = Utilities.getUuid().replace(/-/g, '').slice(0, 12), ok = [], files = [];
  var tv = 'test-mv-' + tag, pv = 'test-mpv-' + tag, words = 'TEST-WORDS-' + tag, bytes = [];
  for (var i = 0; i < 3000; i++) bytes.push((i * 7) % 256 - 128);
  var b64 = Utilities.base64Encode(bytes);
  function assert(c, label) { if (!c) throw new Error('MEDIA TEST FAILED: ' + label); ok.push('ok: ' + label); }
  function call(name, req) { return apiDispatch_(x.keys[name], req, x.members); }
  function voice(name) { return { kind: 'voice', mime: 'audio/webm', name: name, b64: b64, dur: 3 }; }
  try {
    assert(call(x.lead, { action: 'post', room: 'team', id: tv, text: '', to: x.other, attachment: voice('v.webm') }).ok, 'a team recording');
    assert(call(x.lead, { action: 'post', room: 'private', id: pv, text: '', attachment: voice('secret-name.webm') }).ok, 'a private recording');
    [['team', tv], ['private', pv]].forEach(function (q) { files.push(indexById_(readRoom_(q[0]))[q[1]].att.f); });
    var l = JSON.stringify(call(x.other, { action: 'list', room: 'team', limit: 500 }));
    assert(files.every(function (f) { return l.indexOf(f) < 0; }) && l.indexOf('secret-name') < 0, 'a list never shows a Drive id or a private file');
    assert(call(x.other, { action: 'media', room: 'team', id: tv }).media.b64 === b64, 'the file comes back whole');
    assert(!call(x.other, { action: 'media', room: 'team', id: pv }).ok, 'a private file cannot be asked for through the team room');
    assert(call(x.other, { action: 'transcript', room: 'team', id: tv, text: 'x' }).error === 'denied', 'only the lead writes transcripts');
    assert(call(x.lead, { action: 'transcript', room: 'private', id: pv, text: words }).ok, 'the lead writes a private transcript');
    var dump = JSON.stringify(msgSheet_('private').getDataRange().getValues());
    assert(dump.indexOf(words) < 0 && dump.indexOf('secret-name') < 0, 'transcript and file name are encrypted in the sheet');
    files.forEach(function (f) { assert(folderSharing_(DriveApp.getFileById(f)) === 'not shared', 'the file is not shared'); });
  } finally {
    wakeQueue_ = {};
    deleteTestRows_('team', [tv]);
    deleteTestRows_('private', [pv]);
    files.forEach(function (f) { try { DriveApp.getFileById(f).setTrashed(true); } catch (_) {} });
  }
  console.log('testMedia PASSED\n' + ok.join('\n'));
  return ok;
}
