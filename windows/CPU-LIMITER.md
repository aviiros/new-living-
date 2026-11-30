# CPU limit of the local AI engines (Windows)

**The limit is a rolling-average limit. Over windows of one second or longer it holds (within about 1 point at 70 %). It is NOT an instantaneous ceiling:
over 100 ms a limited program can still reach about 80-90 % of the machine.**

## How it works (two layers, both in `windows/native/li-runner.c`)
1. **Windows Job Object hard cap.** Windows applies it per scheduling period, so short bursts get through. Alone it gave: 70 % average but 79-80 % over 1 s and 107-110 % over 100 ms.
2. **Rolling governor (new).** Every 10 ms `li-runner` reads the real CPU time of the whole job and keeps a budget bucket that refills at `cap %` of all cores and holds at most
   `LI_BURST_MS` (default 20) milliseconds of whole-machine time. When the bucket is empty the program is suspended for a few milliseconds until it refills.
   A program that uses less than the cap never empties the bucket, so it is never suspended (an idle or light program is not slowed: measured 5.5 % vs 5.4 %).
   The existing 3-second "give way to the person" logic still lowers the cap when other programs are busy; the governor follows the new cap at once.
   `pause`/`resume` from the app and the governor share one suspend counter (a pause by the person is never undone by the governor).
   `LI_GOV=0` = old behaviour (hard cap only), `LI_GOV=2` = governor only (tests).
   `li-runner` also prints rolling readings once per second: `w1`, `w5`, `w10` (use over the last 1/5/10 s) and `p100`, `p250`, `p1`, `p5`, `p10` (highest seen over windows of 0.1/0.25/1/5/10 s).

## What was measured (GitHub Windows runner, AMD EPYC, 4 logical cores; NOT an i5-2400)
An outside sampler (PowerShell, 50-100 ms) read the process CPU time while a busy loop ran on all cores. Highest value seen over a window of the given length:

| cap | method | whole run | 0.1 s | 0.25 s | 0.5 s | 1 s | 2 s | 5 s | 10 s |
|---|---|---|---|---|---|---|---|---|---|
| 70 | hard cap only (old) | 70.5 | 110.3 | 102.4 | 85.4 | 80.0 | 73.7 | 71.4 | 70.7 |
| 70 | **governor + hard cap** | 68.5 | 87.8 | 75.3 | 73.1 | 71.1 | 70.6 | 70.0 | 70.0 |
| 50 | hard cap only (old) | 49.9 | 111.2 | 97.3 | 61.7 | 59.5 | 55.0 | 51.6 | 49.8 |
| 50 | **governor + hard cap** | 50.0 | 74.7 | 57.3 | 55.7 | 51.2 | 50.5 | 50.3 | 50.2 |
| 100 | either (no limit) | 95.3 | 111.6 | 103.5 | 99.2 | 98.0 | 96.7 | 96.1 | 95.6 |

(100 % means no limit; the numbers above 100 at short windows are sampler noise of the outside measurement.)
A larger or smaller burst allowance (5 / 10 / 20 ms) changed the 100 ms peak very little (82-88 % at cap 70); 5 ms made the average fall short (66.6 %). 20 ms is used.

## Which programs are limited
| Work | Process | Limited? |
|---|---|---|
| Hy-MT3 (High Quality translation) | `llama-server.exe` started through `li-runner` | yes |
| PaddleOCR | helper Node process (`pp-ocr-server.mjs`) started through `li-runner` | yes |
| Marian and Bergamot (Fast translation) | helper process `translator-proc.mjs` started through `li-runner` (before this change they ran INSIDE the app process and were NOT limited) | yes |
| Tesseract OCR (only when the person chooses it) | WebAssembly inside the page (Chromium renderer process) | **no** (it is the person's explicit choice; it uses the page's own threads) |
| PDF page rendering and conversion in the page | Chromium renderer | **no** (interface work) |
| Electron main process and window | the app itself | **no** (by design: the screen must stay responsive) |
The governor suspends only the process it starts (the engine); child processes of an engine are covered by the hard cap but not suspended. The current engines start no child processes.

## What to say
- Correct: "the engines average the chosen percentage over a second or longer; over very short moments they can go higher (about 80-90 % of the machine over 100 ms at 70 %)".
- Not correct: "the engines never exceed 70 %".
- All numbers come from a newer cloud machine. Nothing here is a measurement of an i5-2400.

## Reproduce on the target PC (i5-2400, 8 GB, AVX without AVX2)
1. Build: `gcc -O2 -Wall -municode -o windows\native\li-runner.exe windows\native\li-runner.c -lpsapi -lwinmm` (MinGW gcc) or use the one in the installed app (`resources\li-runner.exe`).
2. `node scripts\limiter-window.mjs` (needs Node 20; takes about 8 minutes; writes `limiter-window.json` with every window length for caps 100/70/50 and for the old and new method).
3. `set MODE=host && node scripts\memory-real.mjs` and `node scripts\fast-host-real.mjs` need the Marian/Bergamot models installed by `node scripts\engines-real.mjs` (about 2 GB download).
Reports from the CI machine: `.github/workflows/validate-real.yml` (manual).
