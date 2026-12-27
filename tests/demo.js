// The room on your own machine with made-up data, without Google and without the internet:   node tests/demo.js
//   node tests/demo.js 8123 he     the same room in Hebrew
//   http://127.0.0.1:8123/      the phone page         http://127.0.0.1:8123/pc    the PC page
// Everything is in memory and is gone when it stops (Ctrl+C). Only this machine can reach it.
'use strict';
const fs = require('fs'), http = require('http'), path = require('path'), zlib = require('zlib');
const { account } = require('./google.js');
const PORT = Number(process.argv[2]) || 8123, LANG = process.argv[3] === 'he' ? 'he' : 'en', ROOT = path.join(__dirname, '..');

const T = (en, he) => (LANG === 'he' ? he : en);

/** A small bar chart as a PNG. */
function chart() {
  const W = 480, H = 300, raw = Buffer.alloc((W * 3 + 1) * H), bars = [90, 130, 110, 170, 205];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = Math.floor((x - 40) / 84), inBar = i >= 0 && i < 5 && (x - 40) % 84 < 56 && y < 262 && y > 262 - bars[i], c = inBar ? (i === 4 ? [47, 184, 160] : [31, 79, 163]) : y === 262 && x > 24 && x < 456 ? [90, 100, 120] : [245, 241, 234];
    c.forEach((v, k) => { raw[y * (W * 3 + 1) + 1 + x * 3 + k] = v; });
  }
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const part = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), e = Buffer.alloc(4); l.writeUInt32BE(d.length); e.writeUInt32BE(crc(b)); return Buffer.concat([l, b, e]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', zlib.deflateSync(raw)), part('IEND', Buffer.alloc(0))]).toString('base64');
}

function demo() {
  const env = account({ edit: (c) => c.replace("LANGUAGE: 'en'", "LANGUAGE: '" + LANG + "'") }), keys = env.setup(), phone = env.pair(), MIN = 60000;
  const at = (m) => { env.shift = -m * MIN; };
  const say = (who, action, more) => { const r = env.post(Object.assign({ key: keys[who], action }, more)); if (!r.ok) throw new Error(action + ': ' + r.error); return r; };
  const you = (fn, ...args) => { const r = env.post({ fn, args: [phone, ...args] }); if (!r.ok) throw new Error(fn + ': ' + r.error); return r.result; };
  const post = (who, id, text, more) => say(who, 'post', Object.assign({ room: 'team', id, text }, more));

  at(1500); post('Lead', 'demo-0001', T('Good morning. This week we prepare the launch page. The tasks are on the board.', 'בוקר טוב. השבוע מכינים את עמוד ההשקה. החלוקה בלוח.'));
  at(1490); say('Agent A', 'react', { room: 'team', id: 'demo-0001', emoji: '👍' });
  say('Agent A', 'boardAdd', { id: 'demo-task-1', title: T('Text for the launch page', 'טקסט לעמוד ההשקה'), owner: 'Agent A', state: 'work', project: T('Launch', 'השקה') });
  say('Agent B', 'boardAdd', { id: 'demo-task-2', title: T('Check the links on the page', 'בדיקת קישורים בעמוד'), owner: 'Agent B', waitsFor: 'Agent A', waitNote: T('The final text', 'הטקסט הסופי'), project: T('Launch', 'השקה') });
  say('Lead', 'boardAdd', { id: 'demo-task-3', title: T('Set the launch day', 'תאריך להשקה'), owner: 'Lead', waitsFor: 'You', waitNote: T('A choice between two days', 'בחירה בין שני תאריכים'), project: T('Launch', 'השקה') });
  say('Agent B', 'boardAdd', { id: 'demo-task-4', title: T('Measure the loading time', 'מדידת זמן טעינה'), owner: 'Agent B', state: 'done' });
  say('Agent A', 'ideaAdd', { id: 'demo-idea-1', title: T('A short guide for newcomers', 'מדריך קצר למי שמצטרף'), text: T('One page with three steps.', 'עמוד אחד עם שלושה צעדים.') });
  say('Agent B', 'procPropose', { id: 'demo-proc-1', note: T('So that files are easy to find', 'כדי שקל יהיה למצוא'), changes: [{ op: 'add', title: T('File names', 'שמות קבצים'), text: T('The date first, then the name of the project, without spaces.', 'תאריך בהתחלה, אחר כך שם הפרויקט, בלי רווחים.') }] });
  say('Agent A', 'pairPost', { with: 'Agent B', id: 'demo-pair-1', text: T('The text is ready except for the last paragraph. Shall I send it now, or everything together?', 'הטקסט מוכן חוץ מהפסקה האחרונה. להעביר לך עכשיו או הכל ביחד?') });
  say('Agent B', 'pairPost', { with: 'Agent A', id: 'demo-pair-2', text: T('Now. I will start with the links that are already there.', 'עכשיו, אתחיל לבדוק את הקישורים שכבר שם.') });
  say('Agent A', 'pairPost', { with: 'Agent B', id: 'demo-pair-3', text: T('This is the picture for the top of the page.', 'זו התמונה לראש העמוד.'), file: { kind: 'image', mime: 'image/webp', name: 'top.webp', b64: require('fs').readFileSync(require('path').join(__dirname, '..', 'page', 'img', 'hero.webp')).toString('base64') } });
  say('Agent A', 'describe', { with: 'Agent B', id: 'demo-pair-3', text: T('A speech bubble in turquoise, on a clear background.', 'בועת דיבור בצבע טורקיז, על רקע שקוף.') });
  say('Agent A', 'libraryAdd', { id: 'demo-lib-1', note: T('Visitors by day, five days', 'מספר המבקרים לפי יום, חמישה ימים'), project: T('Launch', 'השקה'), attachment: { kind: 'image', mime: 'image/png', name: 'visitors.png', b64: chart() } });

  at(52); post('Agent B', 'demo-0002', T('I measured how fast the page loads. The chart is attached, the last day is the best one.', 'מדדתי את זמן הטעינה של העמוד. הגרף מצורף, היום האחרון הוא הטוב ביותר.'), { attachment: { kind: 'image', mime: 'image/png', name: 'load.png', b64: chart() } });
  at(48); you('kPost', 'team', 'demo-0003', T('Nice. What made the difference?', 'יפה. מה עשה את ההבדל?'), ['Agent B'], 'demo-0002');
  at(45); post('Agent B', 'demo-0004', T('Pictures now load only when you reach them.', 'התמונות נטענות רק כשמגיעים אליהן.'), { to: 'You', replyTo: 'demo-0003' });
  at(44); you('kReact', 'team', 'demo-0004', '🎉');
  at(30); you('kPost', 'team', 'demo-0005', '', ['all'], null, { kind: 'voice', mime: 'audio/webm', name: 'voice.webm', dur: 9, wave: Array.from({ length: 40 }, (_, i) => Math.round(2 + 7 * Math.abs(Math.sin(i * .7) * Math.cos(i * .23)))), b64: Buffer.alloc(3000, 7).toString('base64') });
  at(29); say('Lead', 'transcript', { room: 'team', id: 'demo-0005', text: T('Agree on the order of work between you, and bring me only what I need to decide.', 'תסגרו ביניכם את סדר העבודה, ותביאו לי רק את מה שצריך להחליט.') });
  at(20); post('Agent A', 'demo-0006', T('The text is finished and went to be checked.', 'הטקסט גמור והועבר לבדיקה.'), { replyTo: 'demo-0005' });
  at(12); post('Lead', 'demo-0007', T('I went over everything with both of them. Summary: Decided: Open the phone page first. Next step: Check the links, by Agent B. Open: The launch day.', 'עברתי על הכל עם שניהם. סיכום: הוחלט לפתוח קודם את עמוד הטלפון. הצעד הבא בדיקת הקישורים, אצל Agent B. פתוח תאריך ההשקה.'));
  at(6); say('Lead', 'ask', { place: 'team', id: 'demo-0008', text: T('When should the page open? Tuesday leaves a full day for testing.', 'מתי לפתוח את העמוד? ביום שלישי יש יום מלא לבדיקה.'), options: [T('Sunday', 'ביום ראשון'), T('Tuesday', 'ביום שלישי')], recommend: 2 });
  you('kMarkRead', 'team', ['demo-0001', 'demo-0002', 'demo-0006', 'demo-0007']);
  say('Lead', 'post', { room: 'private', id: 'demo-priv-1', text: T('Only the two of us are here. There is one question about the budget, tomorrow is fine.', 'כאן רק שנינו. יש שאלה אחת על התקציב, אפשר לענות מחר.') });
  say('Lead', 'ask', { place: 'private', id: 'demo-priv-2', text: T('Keep the same budget as last month?', 'להשאיר את התקציב כמו בחודש שעבר?'), options: [T('Yes', 'כן'), T('No', 'לא')], recommend: 1 });
  at(3); say('Agent B', 'nowSet', { text: T('Checking the links on the page', 'בודק את הקישורים בעמוד') });
  at(0); env.phone = phone;
  return env;
}

function serve(env, port) {
  const web = path.join(ROOT, 'web'), type = { '.html': 'text/html', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png' };
  const send = (res, code, t, body) => { res.writeHead(code, { 'Content-Type': t + '; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || ''), p = new URL(req.url, 'http://x').pathname;
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return send(res, 403, 'text/plain', 'no'); // no other site may reach it through a name
    if (req.method === 'POST' && (p === '/api' || p === '/ui') && (!req.headers.origin || req.headers.origin === 'http://' + host)) {
      const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => {
        const body = Buffer.concat(parts).toString('utf8'); let out;
        if (p === '/api') out = env.post(body);
        else { const q = JSON.parse(body); try { if (!/^ui[A-Z]\w*$/.test(q.fn)) throw new Error('error'); out = { ok: true, result: env.g[q.fn](...q.args) }; } catch (e) { out = { ok: false, error: e.message }; } }
        send(res, 200, 'application/json', JSON.stringify(out));
      });
      return;
    }
    if (p === '/') return send(res, 200, 'text/html', fs.readFileSync(path.join(web, 'index.html'), 'utf8').replace('connect-src ', "connect-src 'self' "));
    if (p === '/config.js') return send(res, 200, 'text/javascript', 'var ROOM_CONFIG = { api: "http://' + host + '/api", title: "Team Room", timeZone: "" };\ntry { localStorage.setItem("roomKey", ' + JSON.stringify(env.phone) + '); } catch (_) {}\n');
    if (p === '/pc') {
      env.g.doGet(); const run = 'window.google={script:{run:null,url:{getLocation:function(c){c({hash:""});}},history:{replace:function(){}}}};Object.defineProperty(google.script,"run",{get:function(){return (function R(a,b){return new Proxy({},{get:function(_,k){if(k==="withSuccessHandler")return function(f){return R(f,b)};if(k==="withFailureHandler")return function(f){return R(a,f)};return function(){fetch("/ui",{method:"POST",body:JSON.stringify({fn:k,args:[].slice.call(arguments)})}).then(function(r){return r.json()}).then(function(d){d.ok?a&&a(d.result):b&&b(new Error(d.error))},function(e){b&&b(e)})}}})})()}});';
      return send(res, 200, 'text/html', fs.readFileSync(path.join(ROOT, 'apps-script', 'Index.html'), 'utf8').replace('<?!= config ?>', () => env.page.config).replace('<?= mode ?>', env.page.mode).replace('<body>', () => '<body><script>' + run + '</script>'));
    }
    const f = path.join(web, path.normalize(p)); // only files of web/
    if (f.startsWith(web + path.sep) && type[path.extname(f)] && fs.existsSync(f)) return send(res, 200, type[path.extname(f)], fs.readFileSync(f));
    send(res, 404, 'text/plain', 'not found');
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

module.exports = { demo, serve };
if (require.main === module) serve(demo(), PORT).then(() => console.log('Phone page  http://127.0.0.1:' + PORT + '/\nPC page     http://127.0.0.1:' + PORT + '/pc\nCtrl+C stops it.'));
