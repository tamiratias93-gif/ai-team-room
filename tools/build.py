#!/usr/bin/env python3
"""Builds the two pages from page/ (Python stdlib only). Run it after a change in page/:   python tools/build.py

  web/index.html           the phone page. Everything is inside it, with a strict Content-Security-Policy.
  apps-script/Index.html   the PC page, a template that doGet() fills.

python tools/build.py --site DIR   also copies the phone page with your web/config.js to DIR, ready to be put on a static host.
"""
import base64
import hashlib
import json
import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = ROOT / "page"


def read(name):
    return (PAGE / name).read_text(encoding="utf-8").strip("\n")


def b64(name):
    return base64.b64encode((PAGE / name).read_bytes()).decode("ascii")


def images(text):
    return re.sub(r"\{\{img:([a-z]+\.webp)\}\}", lambda m: "data:image/webp;base64," + b64("img/" + m.group(1)), text)


def emoji():
    out, cat = {}, None
    for line in read("emoji.txt").splitlines():
        if "|" not in line:
            cat = out.setdefault(line.strip(), [])
            continue
        for item in line.strip().strip(";").split(";"):
            sign, _, rest = item.partition(" ")
            name, words, he_name, he_words = rest.split("|")
            cat.append([sign, name, name + " " + words, 0, he_name, he_name + " " + he_words])
    return json.dumps(out, ensure_ascii=False, separators=(",", ":"))


def csp_hash(text):
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii") + "'"


def main():
    fonts = "".join('@font-face { font-family: "%s"; font-weight: %s; src: url("data:font/woff2;base64,%s") format("woff2"); font-display: swap; }\n'
                    % (n, w, b64("fonts/%s.woff2" % n)) for n, w in (("Fredoka", "500 600"), ("Assistant", "400 700")))
    css, body = fonts + read("style.css"), images(read("body.html"))
    lang = read("lang.js")
    engine, app = read("engine3d.js"), images(read("app.js")).replace("{{emoji}}", emoji())
    fonts_note = "<!-- Fonts inside this page: Fredoka and Assistant, SIL Open Font License 1.1, see OFL.txt -->\n"
    html = '<!DOCTYPE html>\n<html lang="en" dir="ltr" data-set="mix" data-mic="a" data-room="team" data-theme="paper" data-size="m">\n<head>\n'

    # the phone page
    mode = ("if (!window.ROOM_CONFIG || !ROOM_CONFIG.api || /YOUR_DEPLOYMENT_ID/.test(ROOM_CONFIG.api)) {"
            " document.body.textContent = 'config.js is missing or not filled in. Copy config.example.js to config.js, beside index.html.'; throw new Error('config.js'); }"
            " ROOM_CONFIG.mode = 'key';")
    scripts = ["\n" + lang + "\n", mode, "\n" + read("shim.js") + "\n", "\n" + engine + "\n", "\n" + app + "\n"]
    csp = ("default-src 'none'; script-src 'self' " + " ".join(csp_hash(s) for s in scripts) + "; style-src " + csp_hash(css)
           + "; font-src data:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src https://script.google.com https://script.googleusercontent.com"
           + "; base-uri 'none'; form-action 'none'")
    phone = (html + fonts_note + '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + csp + '">\n'
             '<meta name="robots" content="noindex,nofollow">\n<meta name="referrer" content="no-referrer">\n'
             '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">\n'
             '<meta name="theme-color" content="#E6DFD2">\n<link rel="icon" href="icon.svg">\n<title>Team Room</title>\n<style>' + css + '</style>\n<script src="config.js"></script>\n<script>' + scripts[0] + '</script>\n</head>\n<body>\n'
             + body + '\n' + "\n".join("<script>" + s + "</script>" for s in scripts[1:]) + "\n</body>\n</html>\n")
    (ROOT / "web" / "index.html").write_text(phone, encoding="utf-8", newline="\n")

    shutil.copyfile(PAGE / "fonts" / "OFL.txt", ROOT / "web" / "OFL.txt")

    # the PC page
    if "<?" in css + body + lang + engine + app:
        raise SystemExit("'<?' in page/ would be read as an Apps Script template tag")
    pc = (html + fonts_note.replace("OFL.txt", "page/fonts/OFL.txt of the project") + '<base target="_top">\n<meta charset="utf-8">\n<meta name="theme-color" content="#E6DFD2">\n<style>' + css + '</style>\n'
          + "<script>var ROOM_CONFIG = <?!= config ?>; ROOM_CONFIG.mode = '<?= mode ?>';</script>\n<script>\n" + lang + "\n</script>\n</head>\n<body>\n" + body
          + "\n<script>\n" + engine + "\n</script>\n<script>\n" + app + "\n</script>\n</body>\n</html>\n")
    (ROOT / "apps-script" / "Index.html").write_text(pc, encoding="utf-8", newline="\n")
    print("web/index.html %d KB, apps-script/Index.html %d KB" % (len(phone.encode()) // 1024, len(pc.encode()) // 1024))


def site(target):
    """The files a static host needs, with the settings. Nothing else of this project, and no key: the phone gets its own."""
    config = ROOT / "web" / "config.js"
    if not config.is_file():
        raise SystemExit("web/config.js is missing. Copy web/config.example.js and put your own values in it")
    target = pathlib.Path(target)
    target.mkdir(parents=True, exist_ok=True)
    for name in ("index.html", "icon.svg", "OFL.txt", "config.js"):
        shutil.copyfile(ROOT / "web" / name, target / name)
    if (ROOT / "web" / "avatars").is_dir():
        shutil.copytree(ROOT / "web" / "avatars", target / "avatars", dirs_exist_ok=True)
    print("ready to host: " + str(target))


if __name__ == "__main__":
    if sys.argv[1:] and (sys.argv[1] != "--site" or len(sys.argv) != 3):
        raise SystemExit(__doc__)
    main()
    if sys.argv[1:]:
        site(sys.argv[2])
