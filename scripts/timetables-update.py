#!/usr/bin/env python3
"""Weekly check of the bus and ferry timetables published on amalfi.day.

Buses (SITA Sud) are updated automatically; ferries are only checked, see
check_ferries() and docs/timetables-auto-update.md.

For every line in LINES the script reads the official SITA catalogue, compares
the listed PDF and its dates with what the site publishes, and when something
changed:

  1. replaces the PDF on the server (old copy is backed up first),
  2. updates that line's dates in src/pages/timetables.astro,
  3. writes docs/releases/sita-bus-<date>.json,
  4. commits and pushes to main (the push deploys the site),
  5. writes a short summary in Russian.

Nothing is changed without --apply. Dates are only ever copied from the SITA
catalogue or from the PDF itself; a line that cannot be read with certainty is
skipped and named in the summary.

Run from launchd (see docs/timetables-auto-update.md). Logs, downloads and
settings live in the git-ignored folder .timetables/ inside the repository.
The script reads the site source from origin/main and commits straight on top
of it, so it never touches the files or the branch checked out in the clone.
"""

from __future__ import annotations

import argparse
import datetime as dt
import difflib
import fcntl
import hashlib
import html
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

CATALOGUE_URL = "https://sitasudtrasporti.it/campania/orari/"
NOTICES_URL = "https://sitasudtrasporti.it/campania/avvisi/"
SITE_URL = "https://amalfi.day"
SSH_HOST = "germany"          # serves amalfi.day since 2026-12-28; login user + sudo
RUNBOOK_HOST = "sweden"       # the runbook repository stays there
REMOTE_FILES_DIR = "/srv/amalfiday/files"
REMOTE_BACKUP_ROOT = "/srv/_backup"
REMOTE_RUNBOOK = "/home/greg/runbook"
ASTRO_PAGE = "src/pages/timetables.astro"
STATE_DIR_NAME = ".timetables"
SCRIPT_REL = "scripts/timetables-update.py"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Safari/605.1.15"
)
MIN_PDF_BYTES = 50_000
MAX_CATALOGUE_PAGES = 15

# Published filename per line. `aliases` are extra copies kept for old links.
LINES = [
    {"line": "5120", "route": "Amalfi–Maiori–Salerno",
     "file": "BUS-5120-AMALFI-MAIORI-SALERNO.pdf", "aliases": ["BUS-timetables.pdf"]},
    {"line": "5110", "route": "Scala–Ravello–Amalfi",
     "file": "BUS-5110-SCALA-RAVELLO-AMALFI.pdf", "aliases": []},
    {"line": "5080", "route": "Amalfi–Agerola–Gragnano–Castellammare–Napoli",
     "file": "BUS-5080-AMALFI-AGEROLA-GRAGNANO-CASTELLAMMARE-NAPOLI.pdf", "aliases": []},
    {"line": "5020", "route": "Amalfi–Napoli",
     "file": "BUS-5020-AMALFI-NAPOLI.pdf", "aliases": []},
    {"line": "5010", "route": "Maiori–Tramonti–Nocera–Cava–Salerno",
     "file": "BUS-5010-MAIORI-TRAMONTI-NOCERA-INFERIORE-CAVA-SALERNO.pdf", "aliases": []},
    {"line": "5070", "route": "Amalfi–Positano–Sorrento",
     "file": "BUS-5070-AMALFI-POSITANO-SORRENTO.pdf", "aliases": []},
]

NOTICE_KEYWORDS = (
    "amalfi", "costiera", "ss163", "ss-163", "ravello", "scala", "positano",
    "praiano", "maiori", "minori", "atrani", "agerola", "sorrento", "tramonti",
    "cetara", "vietri", "5120", "5110", "5080", "5020", "5010", "5070",
)

EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July",
             "August", "September", "October", "November", "December"]

GIT = "/usr/bin/git"
SSH = "/usr/bin/ssh"
SCP = "/usr/bin/scp"
SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20"]


class Abort(Exception):
    """The whole run cannot continue (message is shown to Greg, in Russian)."""


class SkipLine(Exception):
    """One line cannot be processed (message is shown to Greg, in Russian)."""


# ---------------------------------------------------------------- utilities

LOG_FILE = None


def log(msg: str) -> None:
    line = f"{dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    if LOG_FILE:
        with open(LOG_FILE, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")


def run(cmd, *, check=True, cwd=None, input_text=None, timeout=300):
    proc = subprocess.run(
        cmd, cwd=cwd, input=input_text, capture_output=True, text=True, timeout=timeout,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(
            f"command failed ({proc.returncode}): {' '.join(map(str, cmd))}\n"
            f"{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}"
        )
    return proc


def fetch(url: str, *, retries: int = 3, timeout: int = 60):
    """Return (status, bytes). 404 is returned, other failures retried then raised."""
    parts = urllib.parse.urlsplit(url)
    safe_url = urllib.parse.urlunsplit(
        (parts.scheme, parts.netloc, urllib.parse.quote(parts.path, safe="/%"),
         parts.query, "")
    )
    last = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(safe_url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return 404, b""
            last = exc
        except Exception as exc:  # network errors, timeouts
            last = exc
        time.sleep(5 * attempt)
    raise RuntimeError(f"cannot fetch {url}: {last}")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def en_date(d: dt.date) -> str:
    return f"{EN_MONTHS[d.month - 1]} {d.day}, {d.year}"


def ru_date(iso: str | None) -> str:
    if not iso:
        return "не указано"
    d = dt.date.fromisoformat(iso)
    return d.strftime("%d.%m.%Y")


def full_year(text: str) -> int:
    year = int(text)
    return year + 2000 if year < 100 else year


# ------------------------------------------------------------ SITA catalogue

ARTICLE_RE = re.compile(r"<article\b[^>]*class=\"[^\"]*\bitem\b.*?</article>", re.S | re.I)
LINE_RE = re.compile(r"<small>\s*Linea:\s*([^<]+?)\s*</small>", re.I)
PDF_LINK_RE = re.compile(r"<a\b[^>]*href=\"([^\"]+\.pdf)\"[^>]*>(.*?)</a>(.{0,200})", re.S | re.I)
VALID_RE = re.compile(r"Valido\s+fino\s+al\s+(\d{1,2})/(\d{1,2})/(\d{4})", re.I)


def read_catalogue(fixture_dir: Path | None):
    """Return ({line: [candidate, ...]}, pages_read)."""
    found: dict[str, list[dict]] = {}
    pages = 0
    articles_total = 0
    for n in range(1, MAX_CATALOGUE_PAGES + 1):
        url = CATALOGUE_URL if n == 1 else f"{CATALOGUE_URL}page/{n}/"
        if fixture_dir:
            path = fixture_dir / f"cat{n}.html"
            if not path.exists():
                break
            body = path.read_bytes()
        else:
            status, body = fetch(url)
            if status == 404:
                break
        pages += 1
        text = body.decode("utf-8", errors="replace")
        for article in ARTICLE_RE.findall(text):
            line_match = LINE_RE.search(article)
            if not line_match:
                continue
            articles_total += 1
            line = html.unescape(line_match.group(1)).strip()
            for href, _label, tail in PDF_LINK_RE.findall(article):
                valid = VALID_RE.search(html.unescape(tail))
                valid_until = None
                if valid:
                    try:
                        valid_until = dt.date(
                            int(valid.group(3)), int(valid.group(2)), int(valid.group(1))
                        ).isoformat()
                    except ValueError:
                        valid_until = None
                entry = {
                    "sourceUrl": html.unescape(href).strip(),
                    "catalogueUrl": url,
                    "catalogueValidUntil": valid_until,
                }
                bucket = found.setdefault(line, [])
                if all(e["sourceUrl"] != entry["sourceUrl"] for e in bucket):
                    bucket.append(entry)
    if pages == 0 or articles_total < 10:
        raise Abort(
            "каталог SITA не читается (страниц: %d, записей: %d). Возможно, сайт SITA "
            "недоступен или изменил вёрстку. Ничего не менял." % (pages, articles_total)
        )
    return found, pages


# ------------------------------------------------------------------- PDFs

HEADER_RE = re.compile(
    r"(?:ORARIO|IN\s+VIGORE)\s+DAL\s+(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?"
    r"(?:\s+AL\s+(\d{1,2})/(\d{1,2})/(\d{2,4}))?",
    re.I,
)
MODDATE_RE = re.compile(r"D:(\d{4})(\d{2})(\d{2})")


def inspect_pdf(data: bytes) -> dict:
    """Read validity header and modification date from a PDF. Never guesses."""
    import io

    import pypdf  # from the state-dir venv, see use_state_venv()

    if not data.startswith(b"%PDF"):
        raise SkipLine("скачанный файл не является PDF")
    if len(data) < MIN_PDF_BYTES:
        raise SkipLine(f"скачанный PDF подозрительно мал ({len(data)} байт)")
    try:
        reader = pypdf.PdfReader(io.BytesIO(data))
        pages = len(reader.pages)
        first = reader.pages[0].extract_text() or ""
        meta = reader.metadata or {}
        mod_raw = meta.get("/ModDate") or meta.get("/CreationDate")
    except Exception as exc:
        raise SkipLine(f"PDF не открывается ({exc.__class__.__name__})")
    if pages < 1 or len(first.strip()) < 100:
        raise SkipLine("в PDF нет читаемого текста расписания")

    info = {"pdfHeader": None, "pdfValidFrom": None, "pdfValidUntil": None,
            "pdfUpdatedOn": None, "pdfModificationDate": None}

    if mod_raw:
        mod = MODDATE_RE.search(str(mod_raw))
        if mod:
            try:
                info["pdfUpdatedOn"] = dt.date(
                    int(mod.group(1)), int(mod.group(2)), int(mod.group(3))
                ).isoformat()
                info["pdfModificationDate"] = str(mod_raw)
            except ValueError:
                pass

    head = HEADER_RE.search(first[:1500])
    if head:
        info["pdfHeader"] = re.sub(r"\s+", " ", head.group(0)).strip()
        d1, m1, y1, d2, m2, y2 = head.groups()
        try:
            end = dt.date(full_year(y2), int(m2), int(d2)) if y2 else None
            start = None
            if y1:
                start = dt.date(full_year(y1), int(m1), int(d1))
            elif end:
                # "DAL 14/09 AL 01/11/2026": the start year follows from the end date.
                start = dt.date(end.year, int(m1), int(d1))
                if start > end:
                    start = dt.date(end.year - 1, int(m1), int(d1))
            info["pdfValidFrom"] = start.isoformat() if start else None
            info["pdfValidUntil"] = end.isoformat() if end else None
        except ValueError:
            info["pdfValidFrom"] = info["pdfValidUntil"] = None
    return info


def resolve_line(cfg: dict, candidates: list[dict], today: dt.date, downloads: Path) -> dict:
    """Download the catalogue PDF for one line and return its facts."""
    if not candidates:
        raise SkipLine("не найдена в каталоге SITA")
    live = [c for c in candidates
            if not c["catalogueValidUntil"]
            or dt.date.fromisoformat(c["catalogueValidUntil"]) >= today]
    if not live:
        raise SkipLine(
            "в каталоге SITA только файлы с истёкшим сроком (до %s); новый PDF ещё не выложен"
            % ru_date(max(c["catalogueValidUntil"] for c in candidates))
        )
    resolved = []
    for cand in live:
        status, data = fetch(cand["sourceUrl"])
        if status != 200:
            raise SkipLine(f"PDF не скачивается (HTTP {status})")
        facts = dict(cand)
        facts.update(inspect_pdf(data))
        facts["bytes"] = len(data)
        facts["sha256"] = sha256(data)
        facts["_data"] = data
        resolved.append(facts)

    chosen = resolved[0]
    if len({r["sha256"] for r in resolved}) > 1:
        started = [r for r in resolved
                   if r["pdfValidFrom"] and dt.date.fromisoformat(r["pdfValidFrom"]) <= today]
        if len(started) != len(resolved) and len(started) != 1:
            raise SkipLine(
                "в каталоге SITA несколько разных PDF, и по датам нельзя уверенно выбрать "
                "действующий. Нужно посмотреть вручную"
            )
        chosen = max(started, key=lambda r: r["pdfValidFrom"])
        if sum(1 for r in started if r["pdfValidFrom"] == chosen["pdfValidFrom"]) > 1:
            raise SkipLine(
                "в каталоге SITA несколько разных PDF с одной датой начала. "
                "Нужно посмотреть вручную"
            )

    if not chosen["catalogueValidUntil"]:
        raise SkipLine("в каталоге SITA не указан срок действия («Valido fino al»)")
    if not chosen["pdfUpdatedOn"]:
        raise SkipLine("в PDF нет даты изменения файла")

    path = downloads / cfg["file"]
    path.write_bytes(chosen.pop("_data"))
    for r in resolved:
        r.pop("_data", None)
    chosen["_path"] = path
    return chosen


# ------------------------------------------------------- site (astro) state

def block_span(text: str, line: str) -> tuple[int, int]:
    start = text.find(f"number: '{line}'")
    if start < 0:
        raise SkipLine("не найдена на странице timetables.astro")
    end = text.find("link:", start)
    nxt = text.find("number: '", start + 10)
    if end < 0 or (nxt >= 0 and nxt < end):
        raise SkipLine("блок линии в timetables.astro имеет неожиданный вид")
    return start, end


FIELD_RES = {
    "pdfUpdated": re.compile(r"(pdfUpdated:\s*)('(\d{4}-\d{2}-\d{2})'|null)"),
    "timetableFrom": re.compile(r"(timetableFrom:\s*)('(\d{4}-\d{2}-\d{2})'|null)"),
    "timetableUntil": re.compile(r"(timetableUntil:\s*)('(\d{4}-\d{2}-\d{2})'|null)"),
    "validity": re.compile(r"(validity:\s*)'([^']*)'"),
}


# Fields an older copy of the page may not have yet; they are maintained when present.
OPTIONAL_FIELDS = {"timetableUntil"}


def read_site_line(text: str, line: str) -> dict:
    start, end = block_span(text, line)
    block = text[start:end]
    out = {}
    for key, rx in FIELD_RES.items():
        m = rx.search(block)
        if not m:
            if key in OPTIONAL_FIELDS:
                continue
            raise SkipLine(f"в timetables.astro не найдено поле {key}")
        out[key] = m.group(3) if key != "validity" else m.group(2)
    return out


def write_site_line(text: str, line: str, values: dict) -> str:
    start, end = block_span(text, line)
    block = text[start:end]
    for key, rx in FIELD_RES.items():
        if key not in values:
            continue
        value = values[key]
        if key == "validity":
            if "'" in value or "\\" in value:
                raise SkipLine("недопустимые символы в тексте срока действия")
            literal = f"'{value}'"
        elif value is None:
            literal = "null"
        else:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise SkipLine(f"дата {key} имеет неожиданный формат")
            literal = f"'{value}'"
        block, count = rx.subn(lambda m, lit=literal: m.group(1) + lit, block, count=1)
        if count != 1:
            raise SkipLine(f"в timetables.astro не найдено поле {key}")
    return text[:start] + block + text[end:]


CHECKED_RE = re.compile(r"(const checkedDate = ')([^']*)(')")
PAGE_UPDATED_RE = re.compile(r"(const pageUpdatedISO = ')(\d{4}-\d{2}-\d{2})(')")
REFRESHED_RE = re.compile(r"(PDF copies were refreshed on )([A-Z][a-z]+ \d{1,2}, \d{4})")


def write_refresh_date(text: str, today: dt.date) -> str:
    label = en_date(today)
    text, n = CHECKED_RE.subn(lambda m: m.group(1) + label + m.group(3), text, count=1)
    if n != 1:
        raise Abort("в timetables.astro не найдена строка checkedDate. Ничего не менял.")
    text = REFRESHED_RE.sub(lambda m: m.group(1) + label, text, count=1)
    text = PAGE_UPDATED_RE.sub(lambda m: m.group(1) + today.isoformat() + m.group(3), text, count=1)
    return text


def site_values(facts: dict) -> dict:
    until = dt.date.fromisoformat(facts["catalogueValidUntil"])
    return {
        "pdfUpdated": facts["pdfUpdatedOn"],
        "timetableFrom": facts["pdfValidFrom"],
        "timetableUntil": facts["pdfValidUntil"],
        "validity": f"SITA listing: until {en_date(until)}",
    }


# ------------------------------------------------------------------ server

def remote_hashes(files: list[str]) -> dict:
    script = "cd %s && for f in %s; do if [ -f \"$f\" ]; then sha256sum \"$f\"; else echo \"MISSING  $f\"; fi; done" % (
        shlex.quote(REMOTE_FILES_DIR), " ".join(shlex.quote(f) for f in files))
    proc = run([SSH, *SSH_OPTS, SSH_HOST, script], check=False, timeout=90)
    if proc.returncode != 0:
        raise Abort("нет связи с сервером (ssh %s): %s. Ничего не менял."
                    % (SSH_HOST, proc.stderr.strip()[-200:] or "ошибка"))
    out = {}
    for row in proc.stdout.splitlines():
        digest, _, name = row.partition("  ")
        out[name.strip()] = None if digest == "MISSING" else digest.strip()
    return out


def upload_pdfs(uploads: list[tuple[Path, str, str]], today: dt.date, run_id: str) -> str:
    """uploads: (local path, published filename, sha256). Returns backup dir."""
    backup_dir = f"{REMOTE_BACKUP_ROOT}/{today.isoformat()}-amalfiday-sita-bus/{run_id}"
    incoming = f".sita-incoming-{run_id}"  # in the login user's home; root copies from there
    run([SSH, *SSH_OPTS, SSH_HOST, f"mkdir -p {shlex.quote(incoming)}"], timeout=60)
    try:
        for local, name, _digest in uploads:
            run([SCP, *SSH_OPTS, "-q", str(local), f"{SSH_HOST}:{incoming}/{name}"], timeout=300)
        lines = ["set -euo pipefail",
                 f"cd \"$(getent passwd \"$SUDO_USER\" | cut -d: -f6)\"/{shlex.quote(incoming)}",
                 f"mkdir -p {shlex.quote(backup_dir)}"]
        for _local, name, digest in uploads:
            q = shlex.quote(name)
            lines.append(f"echo {shlex.quote(digest + '  ' + name)} | sha256sum -c --quiet -")
        for _local, name, _digest in uploads:
            q = shlex.quote(name)
            dest = shlex.quote(f"{REMOTE_FILES_DIR}/{name}")
            bak = shlex.quote(f"{backup_dir}/{name}")
            lines.append(f"if [ -f {dest} ]; then cp -f {dest} {bak} && cmp -s {dest} {bak}; fi")
        for _local, name, _digest in uploads:
            q = shlex.quote(name)
            dest = shlex.quote(f"{REMOTE_FILES_DIR}/{name}")
            new = shlex.quote(f"{REMOTE_FILES_DIR}/.{name}.new-{run_id}")
            lines.append(f"install -m 644 -o root -g root {q} {new} && mv -f {new} {dest}")
        for _local, name, digest in uploads:
            lines.append(
                f"echo {shlex.quote(digest + '  ' + REMOTE_FILES_DIR + '/' + name)} | sha256sum -c --quiet -")
        run([SSH, *SSH_OPTS, SSH_HOST, "sudo -n bash -s"], input_text="\n".join(lines) + "\n", timeout=300)
    finally:
        run([SSH, *SSH_OPTS, SSH_HOST, f"rm -rf {shlex.quote(incoming)}"], check=False, timeout=60)
    return backup_dir


def runbook_note(text: str) -> str:
    """Append a line to the server runbook CHANGELOG. Returns a status word."""
    script = "\n".join([
        "set -euo pipefail",
        f"cd {shlex.quote(REMOTE_RUNBOOK)}",
        "dirty=$(git status --porcelain -- CHANGELOG.md)",
        "if [ -z \"$dirty\" ]; then git pull -q --ff-only || true; fi",
        f"printf '\\n- %s\\n' {shlex.quote(text)} >> CHANGELOG.md",
        "if [ -n \"$dirty\" ]; then echo appended-uncommitted; exit 0; fi",
        "git add CHANGELOG.md",
        "git commit -q -m 'changelog: SITA bus timetables auto-update on amalfi.day'",
        "if git push -q; then echo pushed; else echo committed-not-pushed; fi",
    ])
    proc = run([SSH, *SSH_OPTS, RUNBOOK_HOST, "bash -s"], input_text=script + "\n",
               check=False, timeout=120)
    return proc.stdout.strip().splitlines()[-1] if proc.returncode == 0 and proc.stdout.strip() else "failed"


# --------------------------------------------------------------------- git

def fetch_main(repo: Path) -> str:
    run([GIT, "-C", str(repo), "fetch", "-q", "origin", "main"], timeout=300)
    return run([GIT, "-C", str(repo), "rev-parse", "--short", "origin/main"]).stdout.strip()


def git_show(repo: Path, rel: str) -> str:
    """Text of a file as it is on origin/main."""
    return run([GIT, "-C", str(repo), "show", f"origin/main:{rel}"]).stdout


def build_commit(repo: Path, state: Path, files: dict, message: str) -> str:
    """Create a commit on top of origin/main without a checkout. Returns its id."""
    author = run([GIT, "-C", str(repo), "log", "-1", "--format=%an%n%ae", "origin/main"]).stdout.split("\n")
    env = dict(os.environ, GIT_INDEX_FILE=str(state / "tmp" / "commit-index"),
               GIT_AUTHOR_NAME=author[0], GIT_AUTHOR_EMAIL=author[1],
               GIT_COMMITTER_NAME=author[0], GIT_COMMITTER_EMAIL=author[1])

    def git(*args, input_text=None):
        proc = subprocess.run([GIT, "-C", str(repo), *args], input=input_text, env=env,
                              capture_output=True, text=True, timeout=300)
        if proc.returncode != 0:
            raise RuntimeError(f"git {args[0]} failed: {proc.stderr.strip()[-300:]}")
        return proc.stdout.strip()

    try:
        git("read-tree", "origin/main")
        for rel, content in files.items():
            blob = git("hash-object", "-w", "--stdin", input_text=content)
            git("update-index", "--add", "--cacheinfo", f"100644,{blob},{rel}")
        tree = git("write-tree")
        return git("commit-tree", tree, "-p", "origin/main", "-m", message)
    finally:
        Path(env["GIT_INDEX_FILE"]).unlink(missing_ok=True)


def commit_and_push(repo: Path, state: Path, files: dict, message: str,
                    page_before: str) -> str:
    for attempt in (1, 2, 3):
        commit = build_commit(repo, state, files, message)
        proc = run([GIT, "-C", str(repo), "push", "-q", "origin", f"{commit}:refs/heads/main"],
                   check=False, timeout=300)
        if proc.returncode == 0:
            run([GIT, "-C", str(repo), "fetch", "-q", "origin", "main"], check=False, timeout=300)
            return commit[:7]
        log(f"push attempt {attempt} failed: {proc.stderr.strip()[-300:]}")
        time.sleep(10 * attempt)
        fetch_main(repo)
        if git_show(repo, ASTRO_PAGE) != page_before:
            break  # the page changed on main meanwhile; the next run starts afresh
    raise RuntimeError("git push to main failed")


def self_update(repo: Path) -> None:
    """Keep the copy that launchd runs in step with the one on main."""
    me = Path(__file__).resolve()
    if me.parent.name != STATE_DIR_NAME:
        return
    try:
        latest = git_show(repo, SCRIPT_REL)
        if latest.strip() and latest != me.read_text(encoding="utf-8"):
            compile(latest, SCRIPT_REL, "exec")
            tmp = me.with_suffix(".new")
            tmp.write_text(latest, encoding="utf-8")
            os.replace(tmp, me)
            log("script copy updated from origin/main (used from the next run)")
    except Exception as exc:
        log(f"script copy not updated: {exc}")


# ------------------------------------------------------------------ notices

def read_notices(state_dir: Path, fixture_dir: Path | None, remember: bool) -> list[dict]:
    """Return notices not seen on earlier runs that mention the Amalfi Coast."""
    try:
        if fixture_dir and (fixture_dir / "avvisi.html").exists():
            body = (fixture_dir / "avvisi.html").read_bytes()
        else:
            status, body = fetch(NOTICES_URL)
            if status != 200:
                return []
    except Exception as exc:
        log(f"notices not read: {exc}")
        return []
    text = body.decode("utf-8", errors="replace")
    items = []
    rx = re.compile(
        r"<a class=\"leggiTutto\" href=\"(https://sitasudtrasporti\.it/campania/avvisi/[^\"]+)\">"
        r"\s*Leggi avviso del ([^<]+?)\s*<", re.I)
    for url, date_text in rx.findall(text):
        slug = url.rstrip("/").rsplit("/", 1)[-1]
        if all(i["url"] != url for i in items):
            items.append({"url": url, "date": html.unescape(date_text).strip(), "slug": slug})
    seen_path = state_dir / "seen-notices.json"
    first_run = not seen_path.exists()
    seen = set(json.loads(seen_path.read_text())) if not first_run else set()
    fresh = [i for i in items if i["url"] not in seen
             and any(k in i["slug"].lower() for k in NOTICE_KEYWORDS)]
    if remember and items:
        seen_path.write_text(json.dumps(sorted(seen | {i["url"] for i in items}), indent=1))
    return [] if first_run and remember else fresh


# ------------------------------------------------------------------ ferries
#
# The ferry page is written by hand from five operators' sites (posters, web
# timetables, a booking form). None of that can be republished automatically
# without guessing, so this part never edits the site: it compares the
# operators' sources with what they were when the page was last brought up to
# date (the baseline in .timetables/ferry-baseline.json) and tells Greg what moved.

FERRY_PAGE = "src/pages/ferry-timetables.astro"
GRASSI_URL = "https://www.grassiboatpositano.com/en/ferry-tickets"
TRAVELMAR_PDF_URL = "https://www.travelmar.it/en/download-pdf"
ALICOST_URL = "https://www.alicost.it/"
EXPIRY_WARNING_DAYS = 21
MONTH_NUM = {m: i + 1 for i, m in enumerate(EN_MONTHS)}
DATE_TEXT_RE = re.compile(r"\b(\d{1,2}) (%s)(?: (\d{4}))?\b" % "|".join(EN_MONTHS))


def page_text(body: bytes) -> str:
    text = body.decode("utf-8", errors="replace")
    text = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?</\1>", " ", text)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", text))).strip()


def ferry_data_file(repo: Path, ferry_page: str) -> tuple[str, str]:
    m = re.search(r"from '\.\./data/(ferry-[\w-]+)'", ferry_page)
    if not m:
        raise RuntimeError("ferry page no longer imports ../data/ferry-*")
    rel = f"src/data/{m.group(1)}.ts"
    return rel, git_show(repo, rel)


def ferry_sources(ferry_page: str, data: str) -> dict:
    """Fingerprint every operator source. Value None = could not be read."""
    snap: dict[str, str | None] = {}
    problems: list[str] = []

    def guarded(label, fn):
        try:
            fn()
        except Exception as exc:
            problems.append(f"{label}: источник не прочитан ({str(exc).splitlines()[0][:100]})")

    def grassi():
        status, body = fetch(GRASSI_URL)
        if status != 200:
            raise RuntimeError(f"HTTP {status}")
        names = sorted(set(re.findall(r"/images/ferry/(ferry-schedule-[\w-]+\.jpe?g)",
                                      body.decode("utf-8", "replace"))))
        if not names:
            raise RuntimeError("на странице Grassi Junior не найдено ни одного постера")
        snap["grassi:posters"] = " ".join(names)
        for published in sorted(set(re.findall(r"/files/grassi-([\w-]+\.jpe?g)", ferry_page))):
            source = f"ferry-schedule-{published}"
            if source not in names:
                snap[f"grassi:poster:{published}"] = "removed"
                continue
            st, img = fetch(f"https://www.grassiboatpositano.com/images/ferry/{source}")
            snap[f"grassi:poster:{published}"] = sha256(img) if st == 200 else f"HTTP {st}"

    def travelmar():
        status, body = fetch(TRAVELMAR_PDF_URL)
        if status != 200:
            raise RuntimeError(f"HTTP {status}")
        names = sorted(n for n in set(re.findall(r"/_download/([\w.-]+\.pdf)",
                                                 body.decode("utf-8", "replace")))
                       if re.search(r"orari|tariff|timetable|fares", n, re.I))
        if not names:
            raise RuntimeError("на странице Travelmar не найдено PDF с расписанием")
        snap["travelmar:pdf-list"] = " ".join(names)
        for name in names:
            st, pdf = fetch(f"https://www.travelmar.it/_download/{name}")
            snap[f"travelmar:pdf:{name}"] = sha256(pdf) if st == 200 else f"HTTP {st}"

    def nlg():
        urls = set(re.findall(r"https://www\.nlg\.it/en/routes/[\w-]+/", ferry_page + data))
        base = re.search(r"const nlg = '([^']+)'", data)
        if base:
            urls |= {base.group(1) + tail for tail in re.findall(r"\bnlg \+ '([\w-]+/)'", data)}
        for url in sorted(urls):
            slug = url.rstrip("/").rsplit("/", 1)[-1]
            try:
                st, body = fetch(url)
                text = page_text(body) if st == 200 else ""
                m = re.search(r"Hours .*?(?=Ticket offices|$)", text)
                if st != 200 or not m:
                    raise RuntimeError(f"HTTP {st}" if st != 200 else "нет блока Hours")
                snap[f"nlg:{slug}"] = sha256(m.group(0).encode())
            except Exception as exc:
                problems.append(f"NLG {slug}: страница не прочитана ({str(exc)[:80]})")

    def alicost():
        status, body = fetch(ALICOST_URL)
        m = re.search(r"/assets/route-schedules-[\w-]+\.js", body.decode("utf-8", "replace"))
        if status != 200 or not m:
            raise RuntimeError("не найден файл расписаний на сайте Alicost")
        st, js = fetch("https://www.alicost.it" + m.group(0))
        if st != 200:
            raise RuntimeError(f"HTTP {st}")
        tokens = re.findall(r"\b\d{2}:\d{2}\b|\b20\d{2}-\d{2}-\d{2}\b", js.decode("utf-8", "replace"))
        if len(tokens) < 50:
            raise RuntimeError("в файле расписаний Alicost не найдено времён")
        snap["alicost:schedules"] = sha256(" ".join(tokens).encode())

    guarded("Grassi Junior", grassi)
    guarded("Travelmar", travelmar)
    guarded("NLG", nlg)
    guarded("Alicost", alicost)
    return {"snap": snap, "problems": problems}


FERRY_LABELS = [
    ("grassi:posters", "Grassi Junior: изменился набор постеров на сайте оператора"),
    ("grassi:poster:", "Grassi Junior: оператор заменил или убрал постер"),
    ("travelmar:pdf-list", "Travelmar: изменился список PDF (новое расписание или тарифы)"),
    ("travelmar:pdf:", "Travelmar: изменился PDF"),
    ("nlg:", "NLG: изменилось расписание или тарифы на странице маршрута"),
    ("alicost:", "Alicost: изменились расписания на сайте оператора"),
]


def ferry_label(key: str) -> str:
    for prefix, label in FERRY_LABELS:
        if key.startswith(prefix):
            tail = key[len(prefix):]
            return f"{label}{' ' + tail if tail else ''}"
    return key


def ferry_page_dates(ferry_page: str, data: str, today: dt.date) -> list[str]:
    """Dates the ferry page itself states that have passed or are about to."""
    checked = re.search(r"const pageUpdatedISO = '(\d{4}-\d{2}-\d{2})'", ferry_page)
    anchor = dt.date.fromisoformat(checked.group(1)) if checked else today

    def to_date(day, month, year):
        if year:
            return dt.date(int(year), MONTH_NUM[month], int(day))
        options = [dt.date(anchor.year + k, MONTH_NUM[month], int(day)) for k in (-1, 0, 1)]
        return min(options, key=lambda d: abs((d - anchor).days))

    notes = []
    for name, body in re.findall(r"name: '([^']+)',\s*summary: '((?:[^'\\]|\\.)*)'", data):
        for phrase, day, month, year in re.findall(
                r"((?:through|until) (\d{1,2}) (%s)(?: (\d{4}))?)" % "|".join(EN_MONTHS), body):
            try:
                end = to_date(day, month, year)
            except ValueError:
                continue
            left = (end - today).days
            if left < 0:
                notes.append(f"{name}: на странице написано «{phrase}», этот срок прошёл")
            elif left <= EXPIRY_WARNING_DAYS:
                notes.append(f"{name}: на странице написано «{phrase}», осталось {left} дн.")
    for title in re.findall(r"title: '([^']+)'", data):
        found = DATE_TEXT_RE.search(title)
        if not found:
            continue
        try:
            when = to_date(*found.groups())
        except ValueError:
            continue
        if when < today:
            notes.append(f"таблица «{title}» относится к дате, которая уже прошла")
    return notes


def check_ferries(state: Path, repo: Path, ferry_page: str, today: dt.date,
                  write_baseline: bool, accept: bool) -> list[str]:
    rel, data = ferry_data_file(repo, ferry_page)
    result = ferry_sources(ferry_page, data)
    snap, problems = result["snap"], result["problems"]
    log("ferries: %d source fingerprints, %d unreadable" % (len(snap), len(problems)))
    out = ["Паромы (страница ведётся вручную, скрипт только следит за источниками):"]

    # Copies of operator files that the site serves under /files.
    names = sorted(set(re.findall(r"/files/(grassi-[\w-]+\.jpe?g|travelmar-fares-\d{4}\.pdf)", ferry_page)))
    published = remote_hashes(names) if names else {}
    for name in names:
        if name.startswith("grassi-"):
            source = snap.get("grassi:poster:" + name[len("grassi-"):])
        else:
            source = snap.get("travelmar:pdf:tariffe-%s.pdf" % re.search(r"\d{4}", name).group(0))
        if source and re.fullmatch(r"[0-9a-f]{64}", source) and published.get(name) != source:
            out.append(f"• {name} на сайте отличается от файла оператора: расписание или тарифы "
                       "изменились, страницу паромов нужно обновить")
        elif source == "removed":
            out.append(f"• оператор убрал со своего сайта файл, копия которого у нас {name}")

    base_path = state / "ferry-baseline.json"
    baseline = json.loads(base_path.read_text()) if base_path.exists() else None
    moved = []
    if baseline and not accept:
        old = baseline["sources"]
        moved = [k for k in sorted(set(old) | set(snap)) if k in snap and old.get(k) != snap[k]]
        out.extend(f"• {ferry_label(k)}" for k in moved)
        if moved:
            out.append(f"  (сравнение с состоянием источников на {ru_date(baseline['recordedOn'])}; "
                       "после правки страницы запусти скрипт с --accept-ferries)")
    if baseline is None or accept:
        if write_baseline:
            kept = dict(baseline["sources"]) if baseline else {}
            kept.update(snap)
            base_path.write_text(json.dumps(
                {"recordedOn": today.isoformat(), "page": rel, "sources": kept},
                ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            out.append(f"• состояние источников на {ru_date(today.isoformat())} записано как точка "
                       "отсчёта; изменения будут видны со следующей проверки")
        else:
            out.append("• точка отсчёта для сайтов операторов ещё не записана (запишется при первом "
                       "настоящем запуске); сегодня сверены только копии файлов")
    out.extend(f"• {p}" for p in problems)
    out.extend(f"• {n}" for n in ferry_page_dates(ferry_page, data, today))
    if len(out) == 1:
        out.append("• изменений у операторов нет, сроки на странице не истекают")
    out.append("• Positano Jet не проверяется: расписание есть только в форме бронирования по датам")
    return out


# ------------------------------------------------------------------ summary

def notify(state_dir: Path, text: str) -> str:
    """Send the summary. Returns a short status for the log."""
    cfg_path = state_dir / "notify.json"
    if not cfg_path.exists():
        return "not configured (summary saved to file only)"
    try:
        cfg = json.loads(cfg_path.read_text())
        if cfg.get("type") == "telegram":
            data = urllib.parse.urlencode({
                "chat_id": cfg["chat_id"], "text": text[:4000],
                "disable_web_page_preview": "true",
            }).encode()
            req = urllib.request.Request(
                f"https://api.telegram.org/bot{cfg['bot_token']}/sendMessage", data=data)
            with urllib.request.urlopen(req, timeout=30) as resp:
                return "telegram sent" if resp.status == 200 else f"telegram HTTP {resp.status}"
        if cfg.get("type") == "server-telegram":
            # The contact-form bot's token stays in /srv/amalfiday/.env on the server;
            # the text travels on stdin and nothing from .env is printed.
            remote = ("set -a; . /srv/amalfiday/.env; set +a; "
                      "curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "
                      "--data-urlencode text@- -d disable_web_page_preview=true "
                      "-d chat_id=\"$TELEGRAM_CHAT_ID\" "
                      "\"https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/sendMessage\" 2>/dev/null")
            proc = subprocess.run([SSH, *SSH_OPTS, SSH_HOST, "sudo -n bash -c " + shlex.quote(remote)], input=text[:4000],
                                  text=True, capture_output=True, timeout=90)
            code = proc.stdout.strip()[-3:]
            return "telegram sent via server" if code == "200" else f"server telegram HTTP {code or '?'}"
        if cfg.get("type") == "command":
            proc = subprocess.run(cfg["argv"], input=text, text=True, capture_output=True, timeout=120)
            return "command ok" if proc.returncode == 0 else f"command exit {proc.returncode}"
        return "unknown notify type"
    except Exception as exc:
        return f"failed: {exc.__class__.__name__}"


def describe(cfg: dict, facts: dict, pdf_changed: bool) -> str:
    what = "новый PDF" if pdf_changed else "PDF прежний, изменились даты"
    header = (f"расписание с {ru_date(facts['pdfValidFrom'])}" if facts["pdfValidFrom"]
              else "дата начала в PDF не указана")
    if facts.get("pdfValidUntil"):
        header += f" по {ru_date(facts['pdfValidUntil'])}"
    return (f"• {cfg['line']} {cfg['route']}: {what}; {header}; "
            f"файл изменён {ru_date(facts['pdfUpdatedOn'])}; "
            f"в каталоге SITA до {ru_date(facts['catalogueValidUntil'])}")


def use_state_venv(state: Path) -> None:
    """Make packages from .timetables/venv importable when started by the system Python.

    launchd starts /opt/homebrew/bin/python3 directly: macOS privacy rules stop
    launchd from running a shell or an interpreter that lives on the external disk.
    """
    for site in sorted((state / "venv" / "lib").glob("python*/site-packages")):
        if str(site) not in sys.path:
            sys.path.append(str(site))


# --------------------------------------------------------------------- main

def main() -> int:
    global LOG_FILE
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--apply", action="store_true",
                        help="really upload, commit and push (default: dry run)")
    parser.add_argument("--state-dir", default=os.environ.get("TIMETABLES_STATE_DIR"),
                        help="default: .timetables/ in the repository")
    parser.add_argument("--fixture-dir", default=None,
                        help="dry run only: read cat<N>.html / avvisi.html from this folder "
                             "instead of the SITA site (for testing)")
    parser.add_argument("--no-notify", action="store_true", help="do not send the summary")
    parser.add_argument("--accept-ferries", action="store_true",
                        help="record today's ferry sources as the new baseline "
                             "(after the ferry page was brought up to date by hand)")
    parser.add_argument("--launchd", action="store_true",
                        help="send all output to .timetables/logs/launchd.log (used by the launchd job)")
    args = parser.parse_args()
    if args.apply and args.fixture_dir:
        parser.error("--fixture-dir works only without --apply")

    here = Path(__file__).resolve().parent
    default_state = here if here.name == STATE_DIR_NAME else here.parent / STATE_DIR_NAME
    state = Path(args.state_dir) if args.state_dir else default_state
    if not state.is_dir():
        print(f"state dir {state} is missing (is the disk mounted?)", file=sys.stderr)
        return 2
    for sub in ("logs", "runs", "tmp"):
        (state / sub).mkdir(exist_ok=True)
    if args.launchd:
        fd = os.open(state / "logs" / "launchd.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
        os.dup2(fd, 1)
        os.dup2(fd, 2)
        os.chdir(state)
    os.environ["TMPDIR"] = str(state / "tmp")
    use_state_venv(state)
    now = dt.datetime.now()
    today = now.date()
    run_id = now.strftime("%Y%m%dT%H%M%S")
    LOG_FILE = state / "logs" / f"{now.strftime('%Y-%m')}.log"
    downloads = state / "tmp" / run_id
    fixture = Path(args.fixture_dir) if args.fixture_dir else None
    mode = "apply" if args.apply else "dry-run"

    lock = open(state / "run.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("another run is in progress; exiting")
        return 0

    log(f"=== SITA check started ({mode}) run {run_id}")
    title = f"Расписания amalfi.day, проверка {today.strftime('%d.%m.%Y')}"
    if not args.apply:
        title += " (пробный прогон: ничего не менялось)"
    out = [title]
    exit_code = 0
    updated, unchanged, skipped, warnings = [], [], [], []
    try:
        downloads.mkdir(parents=True)
        common = run([GIT, "-C", str(Path(__file__).resolve().parent), "rev-parse",
                      "--path-format=absolute", "--git-common-dir"]).stdout.strip()
        repo = Path(common).parent
        base = fetch_main(repo)
        log(f"site source: origin/main {base}")
        self_update(repo)
        page_before = git_show(repo, ASTRO_PAGE)

        catalogue, pages = read_catalogue(fixture)
        log(f"catalogue: {pages} pages, {len(catalogue)} lines")
        published = remote_hashes([f for c in LINES for f in [c["file"], *c["aliases"]]])

        page_after = page_before
        uploads: list[tuple[Path, str, str]] = []
        routes = []
        for cfg in LINES:
            line = cfg["line"]
            try:
                site = read_site_line(page_before, line)
                facts = resolve_line(cfg, catalogue.get(line, []), today, downloads)
                wanted = {k: v for k, v in site_values(facts).items() if k in site}
                pdf_changed = published.get(cfg["file"]) != facts["sha256"]
                alias_stale = [a for a in cfg["aliases"] if published.get(a) != facts["sha256"]]
                dates_changed = wanted != site
                if dates_changed:
                    page_after = write_site_line(page_after, line, wanted)
                local = facts.pop("_path")
                if pdf_changed:
                    uploads.append((local, cfg["file"], facts["sha256"]))
                for alias in alias_stale:
                    alias_path = downloads / alias
                    shutil.copyfile(local, alias_path)
                    uploads.append((alias_path, alias, facts["sha256"]))
                changed = pdf_changed or dates_changed
                routes.append({
                    "line": line, "route": cfg["route"], **facts,
                    "publishedPath": f"/files/{cfg['file']}",
                    "previousSha256": published.get(cfg["file"]),
                    "unchanged": not changed,
                })
                if changed:
                    updated.append(describe(cfg, facts, pdf_changed))
                    log(f"line {line}: CHANGED pdf={pdf_changed} dates={dates_changed} "
                        f"site={site} wanted={wanted} src={facts['sourceUrl']}")
                else:
                    unchanged.append(line)
                    if alias_stale:
                        log(f"line {line}: alias copies refreshed: {alias_stale}")
                    log(f"line {line}: unchanged ({facts['sourceUrl']})")
            except SkipLine as skip:
                skipped.append(f"• {line} {cfg['route']}: {skip}")
                log(f"line {line}: SKIPPED: {skip}")

        notices = read_notices(state, fixture, remember=args.apply)

        if updated:
            page_after = write_refresh_date(page_after, today)

        release_rel = f"docs/releases/sita-bus-{today.isoformat()}.json"
        manifest = {
            "checkedOn": today.isoformat(),
            "catalogue": CATALOGUE_URL,
            "generatedBy": "scripts/timetables-update.py",
            "note": "Automatic weekly check. Dates are copied from the SITA catalogue "
                    "listing and from each PDF (header and modification date).",
            "routes": routes,
            "skipped": [s.lstrip("• ") for s in skipped],
        }

        commit = None
        if updated or uploads:
            diff_text = ""
            if updated:
                diff_text = "".join(difflib.unified_diff(
                    page_before.splitlines(keepends=True), page_after.splitlines(keepends=True),
                    "a/" + ASTRO_PAGE, "b/" + ASTRO_PAGE))
                changed_lines = sum(1 for l in diff_text.splitlines()
                                    if l.startswith("+") and not l.startswith("+++"))
                if changed_lines > 4 * len(LINES) + 3:
                    raise Abort("правка timetables.astro вышла неожиданно большой "
                                f"({changed_lines} строк). Ничего не публиковал.")
            if not args.apply:
                (state / "runs" / f"{run_id}-dry-run.diff").write_text(diff_text)
                (state / "runs" / f"{run_id}-dry-run-release.json").write_text(
                    json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
                log("dry run: would upload %s" % [u[1] for u in uploads])
                print("\n--- dry-run diff of timetables.astro ---\n" + (diff_text or "(no page changes)\n"))
                if uploads:
                    out.append("Файлы, которые были бы заменены на сервере: "
                               + ", ".join(u[1] for u in uploads))
            else:
                backup = None
                if uploads:
                    backup = upload_pdfs(uploads, today, run_id)
                    log(f"uploaded {[u[1] for u in uploads]}; old copies in {backup}")
                if updated:
                    lines_txt = ", ".join(r["line"] for r in routes if not r["unchanged"])
                    try:
                        commit = commit_and_push(
                            repo, state,
                            {ASTRO_PAGE: page_after,
                             release_rel: json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"},
                            f"fix(timetables): SITA bus update {today.isoformat()} (lines {lines_txt})\n\n"
                            "Automatic weekly check by scripts/timetables-update.py. PDFs are "
                            "replaced on the server in /srv/amalfiday/files.",
                            page_before)
                        log(f"pushed {commit} to main")
                    except Exception as exc:
                        exit_code = 1
                        warnings.append(
                            "PDF на сервере заменены, но git push не прошёл: страница пока "
                            "показывает старые даты. Следующий запуск попробует снова")
                        log(f"push failed: {exc}")
                note = (f"{today.isoformat()}: amalfi.day SITA bus timetables auto-update "
                        f"(Mac mini launchd, scripts/timetables-update.py): replaced "
                        f"{', '.join(u[1] for u in uploads) or 'no PDFs'} in {SSH_HOST}:{REMOTE_FILES_DIR}"
                        f"{'; previous copies in ' + backup if backup else ''}"
                        f"{'; source commit ' + commit if commit else ''}. "
                        "No Caddy, HAProxy, DNS or VPN changes.")
                status = runbook_note(note)
                log(f"runbook changelog: {status}")
                if status != "pushed":
                    warnings.append(f"запись в runbook CHANGELOG: {status}")
                if commit:
                    marker = f"Downloads refreshed: {en_date(today)}"
                    live = False
                    for _ in range(40):
                        time.sleep(30)
                        try:
                            st, body = fetch(f"{SITE_URL}/timetables/?v={run_id}", retries=1)
                            if st == 200 and marker in re.sub(r"<!--.*?-->", "", body.decode("utf-8", "replace")):
                                live = True
                                break
                        except Exception:
                            pass
                    log(f"site shows new date: {live}")
                    if not live:
                        exit_code = 1
                        warnings.append("за 20 минут страница amalfi.day/timetables не показала "
                                        "новую дату: проверь деплой")
                    else:
                        out.append(f"Сайт обновился (коммит {commit}).")

        if updated:
            out.append(("Обновлено:" if args.apply else "Было бы обновлено:"))
            out.extend(updated)
        else:
            out.append("Изменений нет: PDF и даты на сайте совпадают с каталогом SITA.")
        if unchanged:
            out.append("Без изменений: " + ", ".join(unchanged))
        if skipped:
            out.append("Пропущено:")
            out.extend(skipped)
        if notices:
            out.append("Новые объявления SITA по побережью (страницу они не меняют):")
            out.extend(f"• {n['date']}: {n['url']}" for n in notices)
        for w in warnings:
            out.append("Внимание: " + w)
        try:
            ferry_page = git_show(repo, FERRY_PAGE)
            out.extend(check_ferries(state, repo, ferry_page, today,
                                     write_baseline=args.apply or args.accept_ferries,
                                     accept=args.accept_ferries))
        except Exception as exc:
            out.append("Паромы: проверка не выполнена (%s). Автобусная часть от этого не зависит."
                       % str(exc).splitlines()[0][:160])
            log("FERRY ERROR: " + traceback.format_exc())
    except Abort as stop:
        exit_code = 1
        out.append(f"Проверка не выполнена: {stop}")
        log(f"ABORT: {stop}")
    except Exception as exc:
        exit_code = 1
        out.append("Проверка прервана ошибкой: %s. Подробности в логе %s"
                   % (str(exc).splitlines()[0][:200], LOG_FILE))
        log("ERROR: " + traceback.format_exc())
    finally:
        shutil.rmtree(downloads, ignore_errors=True)

    summary = "\n".join(out)
    (state / "runs" / f"{run_id}-summary.txt").write_text(summary + "\n", encoding="utf-8")
    (state / "last-summary.txt").write_text(summary + "\n", encoding="utf-8")
    if args.no_notify:
        log("notify: skipped (--no-notify)")
    else:
        log("notify: " + notify(state, summary))
    print("\n--- summary ---\n" + summary)
    log(f"=== finished ({mode}) exit {exit_code}")
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
