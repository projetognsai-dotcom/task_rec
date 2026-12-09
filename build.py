#!/usr/bin/env python3
"""Build dist/task-rec.html from src/ (see docs/CONTRACTS.md §2).
Usage: python3 build.py [--out PATH]

SheetJS (SEC-5): when src/vendor/xlsx.full.min.js exists it is embedded before the app scripts as window.XLSX, so
spreadsheets never load a library from a CDN. It must be SheetJS 0.20.3 or later, taken from the official
https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js (cdnjs stops at 0.18.5: CVE-2023-30533,
CVE-2024-22363); an older file is refused. Without it the app loads the SRI-pinned cdnjs 0.18.5 on demand and reads
outside spreadsheets inside TR.run.safeParse (prototype guard)."""
import glob, json, os, re, sys, datetime
HERE = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(HERE, "dist", "task-rec.html")
if "--out" in sys.argv:
    out = sys.argv[sys.argv.index("--out") + 1]
def rd(p):
    with open(p, encoding="utf-8") as f:
        return f.read()
head = rd(os.path.join(HERE, "src", "00-head.html"))
css = "\n".join("/* %s */\n%s" % (os.path.basename(p), rd(p)) for p in sorted(glob.glob(os.path.join(HERE, "src", "css", "*.css"))))
sprite = rd(os.path.join(HERE, "src", "assets", "sprite.svg.html"))
eng = {}
edir = os.path.join(HERE, "engine")
for root, dirs, files in os.walk(edir):
    dirs[:] = [d for d in dirs if d not in ("node_modules", "test", "tests", ".cache")]
    for fn in files:
        if fn.endswith((".mjs", ".js", ".json", ".cjs")):
            p = os.path.join(root, fn)
            eng[os.path.relpath(p, edir).replace(os.sep, "/")] = rd(p)
engjson = json.dumps(eng, ensure_ascii=False).replace("<", "\\u003c")
scripts = []
XLSX_MIN = (0, 20, 3)
xlsx_path = os.path.join(HERE, "src", "vendor", "xlsx.full.min.js")
xlsx_version = None
if os.path.exists(xlsx_path):
    lib = rd(xlsx_path)
    m = re.search(r'make_xlsx_lib\(\w+\)\{\w+\.version="(\d+)\.(\d+)\.(\d+)"', lib) or re.search(r'XLSX\.version\s*=\s*"(\d+)\.(\d+)\.(\d+)"', lib)
    if not m:
        sys.exit("build.py: src/vendor/xlsx.full.min.js does not look like a SheetJS build (no version found)")
    ver = tuple(int(x) for x in m.groups())
    if ver < XLSX_MIN:
        sys.exit("build.py: src/vendor/xlsx.full.min.js is SheetJS %s; use %s or later from cdn.sheetjs.com" % (".".join(map(str, ver)), ".".join(map(str, XLSX_MIN))))
    xlsx_version = ".".join(map(str, ver))
    # inside an inline <script>, "<!--" and "</script" would confuse the HTML parser: \x3C is the same "<" in JS
    # strings, template literals and regular expressions (also with the u flag)
    lib = re.sub(r"<(?=!--|/script)", r"\\x3C", lib, flags=re.I)
    scripts.append('<script id="tr-xlsx">/* SheetJS %s (vendor/xlsx.full.min.js, Apache-2.0) */\n%s\n</script>' % (xlsx_version, lib))
for p in sorted(glob.glob(os.path.join(HERE, "src", "js", "*.js"))):
    src = re.sub(r"</(script)", r"<\\/\1", rd(p), flags=re.I)
    scripts.append("<script>/* %s */\n%s\n</script>" % (os.path.basename(p), src))
build = {"built": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
if xlsx_version:
    build["xlsx"] = xlsx_version
html = (head + "\n<style>\n" + css + "\n</style>\n</head>\n<body>\n" + sprite +
        '<div id="app"></div>\n<script type="application/json" id="tr-engine-files">' + engjson + "</script>\n" +
        '<script type="application/json" id="tr-build">' + json.dumps(build) + "</script>\n" +
        "\n".join(scripts) + "\n</body>\n</html>\n")
# self-check of the single-file contract (CONTRACTS §2; the packaging skill relies on the tags below)
def fail(msg):
    sys.exit("build.py: " + msg)
markup = re.sub(r"(<script\b[^>]*>).*?</script>", r"\1</script>", html, flags=re.S | re.I)  # the page without script bodies
if markup.count("<title>") != 1 or "<title>Task REC</title>" not in markup or html.find("<title>") != html.find("<title>Task REC</title>"):
    fail("expected exactly one <title>Task REC</title>, in <head>")
for tag in ("claude-artifacts-manifest", "taskrec-preset", "tr-engine-files", "tr-build"):
    if len(re.findall(r'<script[^>]*\bid="%s"' % tag, markup)) != 1 or html.count('id="%s"' % tag) != 1:
        fail('expected exactly one <script id="%s">' % tag)
def tag_json(tag):
    m = re.search(r'<script type="application/json" id="%s">(.*?)</script>' % tag, html, re.S)
    if not m:
        fail('cannot read <script id="%s">' % tag)
    try:
        return json.loads(m.group(1))
    except ValueError as e:
        fail('<script id="%s"> is not valid JSON: %s' % (tag, e))
man = tag_json("claude-artifacts-manifest")
if not isinstance(man.get("permissions"), list):
    fail("manifest has no permissions list")
tag_json("taskrec-preset")
if tag_json("tr-engine-files") != eng:
    fail("embedded engine files do not round-trip")
if "</script" in engjson.lower() or "<!--" in engjson:
    fail("embedded engine JSON contains </script or <!--")
if len(re.findall(r"<script\b", markup, re.I)) != len(re.findall(r"</script", html, re.I)):
    fail("a </script inside an inline script would end it early")
for p in sorted(glob.glob(os.path.join(HERE, "src", "js", "*.js"))):
    if "<!--" in rd(p):
        fail("%s contains <!-- (breaks the inline <script>)" % os.path.basename(p))
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
# write to a temp file, then rename: suites running in parallel never read a half-written build
tmp = "%s.%d.tmp" % (out, os.getpid())
with open(tmp, "w", encoding="utf-8") as f:
    f.write(html)
os.replace(tmp, out)
size = os.path.getsize(out)
print("built %s: %d bytes (%.2f MB), %d scripts, %d engine files, SheetJS %s" % (out, size, size / 1048576.0, len(scripts), len(eng),
      xlsx_version + " embedded" if xlsx_version else "not embedded (src/vendor/xlsx.full.min.js missing: cdnjs 0.18.5 + SRI + guard)"))
