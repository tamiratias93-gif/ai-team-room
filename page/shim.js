// Shim: this page lives outside Google, so google.script.* is replaced by plain POSTs to
// the room's API (no cookies are sent, so the phone's Google accounts don't matter).
(function () {
  var API = ROOM_CONFIG.api;
  function runner(ok, fail) {
    var o = {
      withSuccessHandler: function (f) { return runner(f, fail); },
      withFailureHandler: function (f) { return runner(ok, f); }
    };
    ["kPair", "kInit", "kList", "kPost", "kMarkRead", "kReact", "kAnswer", "kMedia", "kLibrary", "kProcedures", "kProcDecide", "kBoard", "kBoardSet", "kBoardAdd", "kIdeaAdd", "kIdeaSet", "kIdeaTask", "kPairs", "kPairList", "kPairPost", "kSearch", "kAround", "kClean", "kCleanMsgs", "kCleanDelete", "kViewed", "kStickers", "kSticker"].forEach(function (fn) {
      o[fn] = function () {
        var args = Array.prototype.slice.call(arguments);
        var stop = window.AbortController ? new AbortController() : null, big = fn === 'kMedia' || JSON.stringify(args).length > 200000, tm = setTimeout(function () { if (stop) stop.abort(); }, big ? 180000 : 40000);
        fetch(API, { signal: stop ? stop.signal : undefined, method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn: fn, args: args }) })
          .then(function (r) { return r.json(); }).then(function (d) { clearTimeout(tm); return d; }, function (e) { clearTimeout(tm); throw e; })
          .then(function (d) {
            if (d && d.ok) { if (ok) setTimeout(function () { ok(d.result); }, 0); }
            else if (fail) fail(new Error((d && d.error) || 'error'));
          }, function (e) { if (fail) fail(e); });
      };
    });
    return o;
  }
  window.google = { script: {
    get run() { return runner(null, null); },
    url: { getLocation: function (cb) { cb({ hash: location.hash.replace(/^#/, '') }); } },
    history: { replace: function () { history.replaceState(null, '', location.pathname); } }
  } };
})();
