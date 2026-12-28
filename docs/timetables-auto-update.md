# Bus and ferry timetables: automatic weekly check

`scripts/timetables-update.py` keeps the six SITA Sud PDFs and their dates on
`/timetables` in step with the official catalogue
(<https://sitasudtrasporti.it/campania/orari/>). It runs on the owner's Mac mini
from launchd every Sunday at 19:30 and does not need an open terminal.

## What one run does

1. Reads every catalogue page and finds lines 5120, 5110, 5080, 5020, 5010, 5070.
2. Downloads each listed PDF and reads its printed header (`ORARIO DAL …` /
   `IN VIGORE DAL …`) and its modification date.
3. Compares with the site: the SHA-256 of the copy in `/srv/amalfiday/files`
   on the server (ssh host `germany`), and the three date fields of that line in
   `src/pages/timetables.astro`.
4. If something changed: backs up the old PDF to
   `/srv/_backup/<date>-amalfiday-sita-bus/`, replaces it under the same
   published filename, edits the line's dates and the "refreshed" date on the
   page, writes `docs/releases/sita-bus-<date>.json`, commits and pushes to
   `main` (which deploys), adds a line to the runbook changelog (on `sweden`) and waits
   until the live page shows the new date.
5. Writes a short summary in Russian.

With no changes nothing is uploaded or committed.

## Ferries: checked, never published automatically

`/ferry-timetables` is transcribed by hand from five operators (posters, web
timetables, a booking form), so the script does not edit it. Each run it:

- compares the copies served from `/files` (Grassi Junior posters, Travelmar
  fares PDF) with the operators' current files;
- fingerprints the operators' sources (Grassi poster list, Travelmar PDF list
  and files, the NLG route pages linked from the page, Alicost's schedule data)
  and reports what differs from `.timetables/ferry-baseline.json`;
- reports dates on our own page that have passed or end within 21 days
  ("through 31 December 2026", tables titled with a past date).

Positano Jet publishes sailings only through its booking form and is not checked.
After the ferry page has been brought up to date by hand, run the script with
`--accept-ferries` to make the current sources the new baseline.

## Rules it follows

- Dates are copied only from the catalogue ("Valido fino al") or the PDF. A
  timetable start date that is not printed in the PDF is published as "not
  stated", never guessed.
- A line is skipped and named in the summary when it is missing from the
  catalogue, its PDF does not download or open, the catalogue gives no validity
  date, or several different PDFs are listed and the current one is not certain.
- `BUS-timetables.pdf` (old links) is kept identical to the 5120 file.
- Each card shows the period from the PDF header (`timetableFrom`, and
  `timetableUntil` when SITA prints an end date) and the catalogue listing date.
  The intro text carries no line-specific dates, so it never goes stale; the
  road-closure notice is written by hand and is not touched.
- New SITA notices that mention the coast are listed in the summary only.

## Where things live on the Mac mini

Everything except the launchd plist is inside the repository clone, in the
git-ignored folder `.timetables/`:

| Path | Purpose |
| --- | --- |
| `/Volumes/TimeMachine/code/amalfiday` | repository clone |
| `.timetables/timetables-update.py` | the copy launchd runs; it refreshes itself from `origin/main` after each fetch |
| `.timetables/venv` | Python packages (`pypdf`) |
| `.timetables/logs` | `launchd.log` and monthly logs |
| `.timetables/runs`, `last-summary.txt` | summaries, dry-run diffs |
| `.timetables/notify.json` | how to send the summary (not in git) |
| `.timetables/ferry-baseline.json`, `seen-notices.json` | what the ferry sources and SITA notices looked like last time |
| `~/Library/LaunchAgents/day.amalfi.timetables-update.plist` | the schedule |

The script reads the site source with `git show origin/main:…` and builds its
commit directly on top of `origin/main` (no checkout), then pushes it. The
branch and files checked out in the clone are never read or changed, so other
work in the clone does not interfere with the weekly run.

launchd starts `/opt/homebrew/bin/python3` directly. macOS privacy rules stop a
launchd job from starting a shell on the external disk or writing its own log
there, so the plist has no `StandardOutPath`; the script opens the log itself.

After Homebrew upgrades Python, macOS treats it as a new program and asks again
whether `python3` may access files on a removable volume. Until someone answers
on the Mac mini's screen the job waits without writing a single log line
(27 December 2026: started 19:30, continued at 01:27 after the click). So after a
Python upgrade, run `launchctl kickstart` once (below) and press Allow.

## Commands

```bash
cd /Volumes/TimeMachine/code/amalfiday
# dry run: changes nothing, prints the would-be diff and summary
/opt/homebrew/bin/python3 -B .timetables/timetables-update.py --no-notify
# real run by hand
/opt/homebrew/bin/python3 -B .timetables/timetables-update.py --apply
# run the scheduled job now / switch the schedule off
launchctl kickstart gui/$(id -u)/day.amalfi.timetables-update
launchctl bootout gui/$(id -u)/day.amalfi.timetables-update
```

`notify.json` is `{"type": "server-telegram"}` (the site's contact-form bot sends
it from the server; the token stays in `/srv/amalfiday/.env`),
`{"type": "telegram", "bot_token": "…", "chat_id": "…"}` or `{"type": "command", "argv": ["…"]}` (the summary is passed on stdin).

To restore a replaced PDF, copy it back from the backup folder named in the
runbook changelog entry and revert the commit.
