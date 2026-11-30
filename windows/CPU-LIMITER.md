# CPU limit of the local AI engines (Windows)

**The 70 % limit is an AVERAGE cap, not a strict maximum.**

## How it works
`li-runner.exe` starts an engine (llama-server, OCR) inside a Windows Job Object with `CPU_RATE_CONTROL_HARD_CAP`.
Windows divides time into short scheduling periods and stops the job's threads once they have used their share of the period.
The share is a percentage of ALL logical cores (on 4 cores, 70 % = 2.8 cores). The limit is therefore on the average
over several periods, and a single short moment can be higher.

## What was measured (GitHub Windows runner, AMD EPYC 7763, 4 logical cores; NOT an i5-2400)
An outside sampler read the process CPU time every 100 ms while a busy loop ran under `li-runner.exe 70 node burn.js`.
Whole-run mean: cap 100 = 94.1 %, cap 70 = 69.6 %, cap 50 = 50.0 %.
Highest value seen in a window of the given length, at cap 70:

| window | 0.1 s | 0.25 s | 0.5 s | 1 s | 2 s | 5 s | 10 s |
|---|---|---|---|---|---|---|---|
| highest | 108 % | 101 % | 85 % | 79.5 % | 74.2 % | 72.2 % | 70.5 % |

`li-runner` prints its own reading about once per second (CPU time of the job over the last second, as a percentage of all cores).
The app shows "average" (mean of those readings) and "highest" (the largest single reading). At cap 70 the largest one-second
reading was about 81-82 %, which is the "82 %" seen earlier. It is a one-second peak inside a 70 % average, not a breach of the cap.

## What to say
- Correct: "the engines average about 70 % of the processor over a few seconds".
- Not correct: "the engines never exceed 70 %". Short peaks (sub-second up to the full processor, one-second readings around 80 %) happen.
- If a strict ceiling is ever needed, a lower cap value gives lower peaks, at the cost of speed.
- The numbers come from a newer cloud machine. No figure here is a measurement of an i5-2400; its absolute speed and its peaks were not measured.

Reproduce: `.github/workflows/validate-real.yml` (job `limiter`, script `scripts/limiter-window.mjs`).
