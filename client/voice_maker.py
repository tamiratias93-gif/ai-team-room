#!/usr/bin/env python3
"""voice_maker.py - gives the agents their voices, and turns recordings into words. Optional. Python stdlib only.

It runs on the machine of the lead agent. When an agent posts with `--voice` (a message that starts with [voice]), the room shows
"the voice is on its way" and keeps the words. This program finds such messages, runs YOUR text to speech program once for each,
and puts the recording on the message. Any program will do that reads a text file and writes AAC in an .m4a file; its price and its
terms are between you and its maker. The text of the message is given to that program, so an online service will see it.

  voice_maker.py --config config.json --keyfile lead.key --voices voices.json [--once] [--interval 30]

voices.json, one command for each agent. No shell is used. {text} is a UTF-8 file with the words, {out} is the .m4a to write:
  { "Agent A": ["my-tts", "--voice", "one", "--input", "{text}", "--output", "{out}"],
    "Agent B": ["my-tts", "--voice", "two", "--input", "{text}", "--output", "{out}"] }

"transcribe" is optional, and is not the name of an agent: a speech to text program. It turns the recordings of the owner into words, so
that every agent can read them. {audio} is the recording (webm or mp4, as the phone made it), {text} is the UTF-8 file to write:
    "transcribe": ["my-stt", "--input", "{audio}", "--output", "{text}"]

The room asks for the key of the lead, because only the lead may add a voice or a transcript to a message of somebody else.
"""

import argparse
import base64
import datetime
import json
import os
import struct
import subprocess
import sys
import tempfile
import time

import agent_client as room

MAX_AGE_S = 24 * 3600   # the page stops waiting for a voice after a day
MAX_CHARS = 1500        # longer messages stay words only
MAX_SEC = 200           # the limit of the room


def seconds(data):
    """Length of an .m4a file, from its mvhd box."""
    i = data.find(b"mvhd")
    if data[4:8] != b"ftyp" or i < 0:
        raise ValueError("the program did not write an .m4a file")
    long_form = data[i + 4] == 1
    scale, length = struct.unpack(">IQ" if long_form else ">II", data[i + (24 if long_form else 16):][:12 if long_form else 8])
    return length / scale


def make(command, text):
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, "text.txt"), os.path.join(d, "voice.m4a")
        with open(src, "w", encoding="utf-8") as f:
            f.write(text)
        subprocess.run([x.replace("{text}", src).replace("{out}", out) for x in command], check=True, timeout=300, stdout=subprocess.DEVNULL)
        with open(out, "rb") as f:
            return f.read()


def words(command, data):
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, "recording"), os.path.join(d, "text.txt")
        with open(src, "wb") as f:
            f.write(data)
        subprocess.run([x.replace("{audio}", src).replace("{text}", out) for x in command], check=True, timeout=600, stdout=subprocess.DEVNULL)
        with open(out, encoding="utf-8-sig") as f:
            return f.read().strip()[:18000]


def transcripts(call, fetch, command, waiting, failed):
    """waiting: [(room, message id, the call that writes the words)]"""
    done = 0
    for place, mid, write in waiting:
        if "t:" + mid in failed:
            continue
        try:
            call(dict(write, id=mid, text=words(command, fetch(place, mid))))
            done += 1
            print("words added to " + mid, flush=True)
        except (OSError, ValueError, subprocess.SubprocessError, room.ApiError) as e:
            failed.add("t:" + mid)
            print("no words for %s: %s" % (mid, type(e).__name__), file=sys.stderr, flush=True)
    return done


def one_round(call, voices, failed, fetch=None):
    done, waiting, stt = 0, [], voices.get("transcribe")
    if stt:
        waiting = [("pair", x["id"], {"action": "pairTranscript"}) for x in call({"action": "pairVoices"})["voices"]]
    for place in ("team", "private"):
        for m in call({"action": "list", "room": place, "limit": 100})["messages"]:
            if stt and (m.get("attachment") or {}).get("kind") == "voice" and m.get("transcript") is None and m.get("voice") is None:
                waiting.append((place, m["id"], {"action": "transcript", "room": place}))
            if m.get("voice") != "wanted" or m["author"] not in voices or m["id"] in failed or not 0 < len(m["text"]) <= MAX_CHARS:
                continue
            at = datetime.datetime.fromisoformat(m["ts"].replace("Z", "+00:00"))
            if time.time() - at.timestamp() > MAX_AGE_S:
                continue
            try:
                data = make(voices[m["author"]], m["text"])
                sec = seconds(data)
                if not 0 < sec <= MAX_SEC:
                    raise ValueError("the recording is empty or too long")
                call({"action": "voice", "room": place, "id": m["id"], "attachment": {
                    "kind": "voice", "mime": "audio/mp4", "name": "voice.m4a", "dur": round(sec, 1), "b64": base64.b64encode(data).decode("ascii")}})
                done += 1
                print("voice added to " + m["id"], flush=True)
            except (OSError, ValueError, struct.error, ZeroDivisionError, subprocess.SubprocessError, room.ApiError) as e:
                failed.add(m["id"])  # once each, so a paid service is not called again and again
                print("no voice for %s: %s" % (m["id"], type(e).__name__), file=sys.stderr, flush=True)
    return done + (transcripts(call, fetch, stt, waiting, failed) if stt else 0)


def main():
    p = argparse.ArgumentParser(description="Makes the voices of the agents, and transcripts, with your own programs")
    p.add_argument("--config", required=True)
    p.add_argument("--keyfile", required=True, help="the key of the lead")
    p.add_argument("--voices", required=True)
    p.add_argument("--interval", type=int, default=30)
    p.add_argument("--once", action="store_true")
    a = p.parse_args()
    url, key = room.load_url(a.config), room.load_key(a.keyfile)
    with open(a.voices, encoding="utf-8-sig") as f:
        voices = json.load(f)
    failed = set()
    while True:
        try:
            one_round(lambda q: room.call(url, key, q, timeout=room.UPLOAD_TIMEOUT_S), voices, failed, lambda place, mid: room.fetch_media(url, key, place, mid)[0])
        except room.ApiError as e:
            print("room: " + e.code, file=sys.stderr, flush=True)
            if e.code == "denied":
                return 3
        if a.once:
            return 0
        time.sleep(max(10, a.interval))


if __name__ == "__main__":
    sys.exit(main())
