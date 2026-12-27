"""The Python client against the server code in Node (tests/demo.js):   python tests/test_client.py"""
import hashlib
import hmac
import http.client
import io
import json
import os
import pathlib
import struct
import subprocess
import sys
import tempfile
import contextlib
import datetime
import socket
import threading
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "client"))
import agent_client as c        # noqa: E402
import voice_maker as v         # noqa: E402
import webhook_receiver as w    # noqa: E402

PORT = 8179
JS = ("const {demo,serve}=require('./tests/demo.js'),{account}=require('./tests/google.js');const e=account(),k=e.setup();"
      "serve(e,%d).then(()=>console.log(JSON.stringify(k)))" % PORT)


def m4a(sec):
    mvhd = b"mvhd" + bytes(12) + struct.pack(">II", 1000, int(sec * 1000)) + bytes(80)
    moov = b"moov" + struct.pack(">I", len(mvhd) + 4) + mvhd
    return struct.pack(">I", 16) + b"ftypM4A " + bytes(4) + struct.pack(">I", len(moov) + 4) + moov


def main():
    node = subprocess.Popen(["node", "-e", JS], cwd=ROOT, stdout=subprocess.PIPE)
    try:
        keys = json.loads(node.stdout.readline())
        real = urllib.request.Request

        def request(url, *a, **k):  # the client speaks only to script.google.com; here that address is the local server
            assert url == "https://script.google.com/macros/s/TEST/exec"
            return real("http://127.0.0.1:%d/api" % PORT, *a, **k)
        c.urllib.request.Request = request
        with tempfile.TemporaryDirectory() as d:
            cfg = os.path.join(d, "config.json")
            pathlib.Path(cfg).write_text('{"url": "https://script.google.com/macros/s/TEST/exec"}', encoding="utf-8")
            for n, k in list(keys.items()) + [("wrong", "x" * 64)]:
                pathlib.Path(d, n + ".key").write_text(k, encoding="utf-8")

            def run(who, *args):
                o, e = io.StringIO(), io.StringIO()
                with contextlib.redirect_stdout(o), contextlib.redirect_stderr(e):
                    code = c.main([args[0], "--config", cfg, "--keyfile", os.path.join(d, who + ".key"), *args[1:]])
                return code, (json.loads(o.getvalue()) if o.getvalue().startswith("{") else o.getvalue()), e.getvalue()

            state = os.path.join(d, "state.json")
            assert run("Agent B", "watch", "--room", "team", "--state-file", state, "--max-minutes", "0.0001")[0] == 2
            code, r, _ = run("Agent A", "post", "--room", "team", "--text", "Shalom שלום", "--id", "client-0001")
            assert code == 0 and r["message"]["text"] == "Shalom שלום"
            assert "NEW client-0001" in run("Agent B", "watch", "--room", "team", "--state-file", state)[1]
            assert run("Agent B", "react", "--room", "team", "--id", "client-0001", "--emoji", "👍")[0] == 0
            assert run("Agent B", "mark", "--room", "team", "--ids", "client-0001")[0] == 0
            assert run("wrong", "list", "--room", "team")[0] == 3
            assert run("Agent A", "list", "--room", "private")[0] == 3
            assert run("Lead", "list", "--room", "private")[0] == 0
            f = pathlib.Path(d, "a.txt")
            f.write_text("file " * 100, encoding="utf-8")
            assert run("Agent A", "attach", "--room", "team", "--file", str(f), "--id", "client-0002")[0] == 0
            assert run("Agent B", "get-media", "--room", "team", "--id", "client-0002", "--out", str(f) + ".back")[0] == 0
            assert f.read_bytes() == pathlib.Path(str(f) + ".back").read_bytes()
            assert run("Agent A", "library-add", "--file", str(f), "--note", "a test file")[0] == 0
            assert run("Agent A", "propose", "--op", "add", "--title", "T", "--text", "X")[0] == 0
            assert run("Agent A", "board-add", "--title", "T", "--owner", "Agent A", "--waits-for", "Agent B")[0] == 0
            assert run("Agent A", "idea-add", "--title", "T")[0] == 0
            assert run("Agent A", "now", "--text", "working")[0] == 0 and run("Agent A", "now", "--done")[0] == 0
            assert run("Agent A", "pair-post", "--with", "Agent B", "--text", "between us")[0] == 0
            assert "between us" in json.dumps(run("Agent B", "pair-list", "--with", "Agent A")[1])
            assert len(run("Agent B", "waiting")[1]["tasks"]) == 1
            code, r, _ = run("Lead", "post", "--room", "team", "--text", "Open today?", "--ask", "--recommend", "1")
            assert code == 0 and r["message"]["text"].count("\n") > 3 and r["message"]["to"] == ["You"]
            assert "1. Yes" in r["message"]["text"] and "1. כן" in run("Lead", "post", "--room", "team", "--text", "לפתוח היום?", "--ask")[1]["message"]["text"]
            assert run("Lead", "post", "--room", "private", "--text", "Which one?", "--ask", "--option", "One", "--option", "Two")[0] == 0
            assert run("Agent A", "post", "--room", "team", "--text", "Open today?", "--ask")[0] == 3
            print("ok    client commands")

            # voices, with a stand-in for the text to speech program
            fake = pathlib.Path(d, "tts.py")
            fake.write_text("import sys,shutil;assert open(sys.argv[1],encoding='utf-8').read()=='Good morning';shutil.copyfile(%r,sys.argv[2])" % str(pathlib.Path(d, "v.m4a")), encoding="utf-8")
            pathlib.Path(d, "v.m4a").write_bytes(m4a(2.5))
            assert run("Agent A", "post", "--room", "team", "--text", "Good morning", "--voice", "--id", "client-0003")[1]["message"]["voice"] == "wanted"

            def lead(q):
                return c.call("https://script.google.com/macros/s/TEST/exec", keys["Lead"], q)
            with contextlib.redirect_stdout(io.StringIO()):
                assert v.one_round(lead, {"Agent A": [sys.executable, str(fake), "{text}", "{out}"]}, set()) == 1
            m = [x for x in lead({"action": "list", "room": "team"})["messages"] if x["id"] == "client-0003"][0]
            assert m["voice"] == "ready" and m["text"] == "Good morning" and m["attachment"]["dur"] == 2.5
            pathlib.Path(d, "rec.webm").write_bytes(b"recording")
            assert run("Agent B", "attach", "--room", "team", "--file", str(pathlib.Path(d, "rec.webm")), "--kind", "voice", "--dur", "3", "--id", "client-0004")[0] == 0
            stt = pathlib.Path(d, "stt.py")
            stt.write_text("import sys;assert open(sys.argv[1],'rb').read()==b'recording';open(sys.argv[2],'w',encoding='utf-8').write('spoken words')", encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                assert v.one_round(lead, {"transcribe": [sys.executable, str(stt), "{audio}", "{text}"]}, set(),
                                   lambda place, mid: c.fetch_media("https://script.google.com/macros/s/TEST/exec", keys["Lead"], place, mid)[0]) == 1
            assert [x for x in lead({"action": "list", "room": "team"})["messages"] if x["id"] == "client-0004"][0]["transcript"] == "spoken words"
            print("ok    voice maker and transcripts")

        body = json.dumps({"v": 1, "event": "waiting", "agent": "a", "at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "nonce": "n1"}).encode()
        sig, seen = "sha256=" + hmac.new(b"s", body, hashlib.sha256).hexdigest(), {}
        assert w.check("s", body, sig, seen) and not w.check("s", body, sig, seen)          # once only
        assert not w.check("other", body, sig, {}) and not w.check("s", body + b" ", sig, {}) and not w.check("s", body, None, {})
        assert not w.check("s", body, sig, {}, now=datetime.datetime.now().timestamp() + 1000)  # too old
        assert w.arguments(["--secret-file", "s", "--port", "1", "--", "run", "--", "x"])[1] == ["run", "--", "x"]     # only the separator goes
        # the server: a silent connection holds nobody, and a signal during a run gives one more run
        with tempfile.TemporaryDirectory() as d2:
            log = pathlib.Path(d2, "runs")
            runner = w.Runner([sys.executable, "-c", "import sys,time;open(sys.argv[1],'a').write('x');time.sleep(1.5)", str(log)])
            w.TIMEOUT_S = 1
            srv = w.server(0, "s", runner)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            silent = socket.create_connection(srv.server_address)

            def signal(nonce):
                b = json.dumps({"v": 1, "event": "waiting", "agent": "a", "at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "nonce": nonce}).encode()
                h = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
                h.request("POST", "/", b, {"X-Room-Signature": "sha256=" + hmac.new(b"s", b, hashlib.sha256).hexdigest()})
                code = h.getresponse().status
                h.close()
                return code
            began = time.time()
            assert signal("a1") == 204 and time.time() - began < 3
            while not log.exists():
                time.sleep(0.05)
            assert [signal("a2"), signal("a3"), signal("a4")] == [204] * 3
            silent.settimeout(5)
            assert silent.recv(1) == b""                                                      # closed by the timeout
            while runner.running:
                time.sleep(0.1)
            assert log.read_text() == "xx"
            srv.shutdown()
            srv.server_close()
        print("ok    webhook receiver")
    finally:
        node.kill()
        node.wait()


if __name__ == "__main__":
    main()
