# dsh-loopguard

[中文](README.zh.md) · Reference (Chinese): [docs/REFERENCE.md](docs/REFERENCE.md) · Benchmark study: [bench/STUDY.en.md](bench/STUDY.en.md)

A guard for the agent loop of DeepSeek Harness (DSH), built for local models. On long tasks a local model can get stuck in a few typical ways: it repeats itself inside one response, its output is cut off, it goes round the same tool calls, or one block of thinking runs to the limit and will not stop. dsh-loopguard catches each of these and gets the turn moving again, without taking decisions away from the model.

Version 0.6.4. Package name `dsh-loopguard`. MIT license.

## What it does

| | Problem | What the guard does |
|---|---|---|
| **1. Stream watchdog** | A response repeats one line or a few sentences, keeps starting over without acting ("let me… let me…"), or goes silent (35 s inside a tool call, 60 s otherwise) | Stops the response while it is still streaming, discards it, and lets the model think the step again. At most 2 retries per step. A discarded response never enters the conversation. |
| **2. Turn recovery** | A response hits the output limit and is cut off, or a tool call comes out as plain text | Adds a step so the model carries on from where it stopped, instead of the turn ending half done. |
| **3. Loop reminders** | The same tool fails again and again, two calls alternate, a group of calls repeats in a cycle, or every step only repeats calls already made in this turn | Tells the model once what it is doing. Reminders never block a call. |
| **4. Escalation** | The reminders are ignored: every step still only repeats calls and the results do not change | A last warning, then the turn is ended with a clear reason. Waiting is not looping: polling a background job or a slow call does not count. A turn is also ended past 400 steps. |
| **5. Over-long thinking** | One block of thinking is longer than 40,000 characters | Removes that block from the context before the next step and tells the model to decide briefly and act. All other thinking stays. |
| **6. Trace** | You want to know afterwards what happened | Writes one line per turn, step, tool call and guard action to a trace file. No prompt text or argument values unless you opt in. |

How it behaves in general:

- **The model stays in charge.** The guard discards, reminds and, as a last resort, ends a turn with a stated reason. It never rewrites a tool call or answers for the model.
- **A retry is the same request again.** After a discarded response the request is re-sent unchanged, so the model simply samples again. Only when the same step is caught twice for hesitating does the retry carry a short notice.
- **Nothing is lost.** Tool outputs are never changed. The session log and the UI keep everything; removing the plugin restores the full history.
- **Everything is a setting.** Each rule has thresholds and an off switch in [cordis.patch.yml](cordis.patch.yml).

Trigger conditions, settings and known limits are in the [reference](docs/REFERENCE.md) (Chinese).

## Over-long thinking: why it is designed this way

A model's earlier thinking is useful: it holds intermediate results that appear nowhere else. But one runaway block (tens of thousands of characters going back and forth over one decision) fills the context and is of no use afterwards. So the guard keeps all thinking **except** blocks over 40,000 characters. We arrived at this by measuring the alternatives (see the benchmark below). What this design gives:

- **The model keeps its working state.** Earlier versions dropped all earlier thinking at every step. On tasks that carry a value from step to step that took 3.0 to 6.1 times as long, because the model lost what it had worked out and wandered off its trail. Keeping ordinary thinking avoids this: with the current design the time on those tasks was 0.9 to 1.0 times that of keeping everything.
- **It acts only when thinking has run away.** In 120 runs of ordinary tasks it removed nothing. On the task family built to provoke runaway thinking it removed 38 blocks, in 21 of 30 runs.
- **It frees context exactly where context is under pressure.** On that family the peak context was about 96,700 tokens (median) against about 134,300 with everything kept: a ratio of 0.72 (95% interval 0.59 to 0.97).
- **The prompt cache survives.** The removal lands right after the server's newest checkpoint, so earlier parts of the prompt are not recomputed. In the benchmark the cache hit rate was the same as with everything kept (ratio 0.99 to 1.00 on every task family).
- **The model is told.** It gets one short notice: the thinking is gone, do not start it over, decide briefly and act; if a requirement cannot be met as written, take the closest workable approach and say so.
- **It is cheap to reason about.** One threshold, no summarising, no second model call.

What we can and cannot claim about the result: on the runaway-thinking family the numbers were better with this design than with everything kept (27 of 30 right against 19 of 30; 1 timeout against 9; 0.80 steps at the thinking limit per run against 1.87). That difference did **not** meet the standard we set before the run (adjusted p = 0.061), so we report it as an indication, not as proof. We also found that once a step has run to the limit, removing it does not make the next step less likely to do the same; the design helps mainly by making the first such step rarer and by clearing the context afterwards.

## The benchmark behind it

The question: should the model's earlier thinking stay in the context?

- 750 runs through the real DSH agent loop. Model: a local Qwen4-35B-A3B (a community "Uncensored" build, NVFP4 quantization) on one RTX 5090.
- 5 families of synthetic tasks, 10 instances each, 3 runs per instance and approach, 30 runs per cell. Every task has one correct answer; a run counts only if the final answer is exactly right (the `missing` family is graded a little more leniently; see section 7 of the study).
- 5 approaches: keep all, drop all every step, keep newest + note, drop over-long only (the current design), and plugin off. "Plugin off" was not run on `noindex`; another 30 runs belong to a control arm on `ledger40` only.
- The standard for calling a difference real was set before any result of the main run was seen: a per-run test and a per-instance test must both pass, with a correction for multiple comparisons.

Four families are ordinary tasks: follow a trail of files and carry values along (`ledger`, `ledger40`, `lookup`), or notice a missing file and say so (`missing`). The fifth, `noindex`, has a rule that cannot be followed to the letter, so the model has to decide for itself; this is where thinking runs away.

![Right answers per task family and approach](docs/img/exact.en.svg)

![Wall time relative to keep all](docs/img/time.en.svg)

**Established (met the pre-set standard):**

1. On `noindex`, dropping all thinking every step got more right answers than keeping all: 28/30 against 19/30, +30 points (95% interval +9 to +48). With everything kept, 9 of 30 runs timed out and 20 had a step whose thinking ran to the limit.

**Measured costs (descriptive, with 95% intervals; not part of the pre-set test):**

2. On the three value-carrying families, dropping all thinking every step took 3.0 to 6.1 times the wall time of keeping all, and 5 to 9 times the output tokens, with no more right answers (78/90 against 85/90; no difference detected in any family). Seven to eight in ten steps became steps with no thinking at all, and the model read many files that were not on its trail.
3. Keeping only the newest thinking, with a note to the model, was also expensive there: 1.9 to 3.2 times the wall time of keeping all, and cache hits fell to about half on two families.
4. Dropping over-long thinking only showed no cost on ordinary tasks: the intervals of its time ratios all include 1.
5. Plugin on against plugin off: no difference detected on the four ordinary families, in right answers or in time. The guard's measures hardly fired there, so this shows the guard does not get in the way, not that it helps.

**Indications (did not meet the standard; not proven):**

- Dropping over-long thinking only had better numbers on `noindex` (27/30 against 19/30, adjusted p = 0.061).
- On `noindex`, dropping everything every step was faster than dropping over-long only (median 170 s against 341 s; not tested against each other).

**Not measured:**

- Ending a turn after ignored reminders, and the notice on a second retry, never fired in the 750 runs. They are covered by mechanism checks only.
- One model, one machine, five synthetic task families. Other models and tasks may behave differently.

**What this cost us.** Dropping all thinking every step is the only approach the study showed to help, on tasks like `noindex`. We removed it in 0.6.2 anyway, because most tasks are ordinary and there it costs several times the time. If your tasks are mostly of the `noindex` kind, the 0.6.0 copy in [bench/plugin-0.6.0-study/](bench/plugin-0.6.0-study/) still drops everything by default.

Full plan, decision rules, every table and all limitations: [bench/STUDY.en.md](bench/STUDY.en.md) ([中文](bench/STUDY.md)).

## How the guard itself is checked

- 187 unit checks: `npm test`
- 11 scenarios in the real DSH loop against a scripted mock model, no GPU, about three minutes: `node test/live/guard-cases.mjs`
- The rules replayed over 293 of the author's own real sessions (12,210 tool calls): only two reminders ever fired, "repeated error" (18 times) and "consecutive errors" (12 times); no last warning and no ended turn.

## Install

Needs DeepSeek Harness 0.3.0-rc.2 or newer (tested on 0.3.0-rc.4).

1. Clone this repository.
2. In your DSH profile folder, link the repository to `node_modules/dsh-loopguard` and register the package in that profile's `package.json`.
3. Restart DSH and check the guard's log for a `loaded` line with version 0.6.4.

### Settings page

In the DSH app, open **Plugins → Loop Guard**. The page has the settings most people need, in English or Chinese following the app language:

| Setting | Default | |
|---|---|---|
| Loop guard | on | The whole guard on or off |
| Hesitation limit ("let me" count) | 14 | A response is stopped when "let me" comes up this many times within 100 words of thinking |
| Retries per step | 2 | How often a stopped response is tried again before the turn ends with an error |
| Carry on a cut-off turn | on | Add a step when a response hits the output limit |
| End a turn that ignores reminders | 3 | Ignored reminders before the last warning; 0 = remind only |
| Step limit per turn | 400 | 0 = no limit |
| Drop thinking longer than (characters) | 40,000 | 0 = keep all thinking |

Save writes the change to your profile's `cordis.patch.yml` (or to the shared `~/.dsh/cordis.patch.yml`, if that file already overrides this plugin) and takes effect from the next step, also for a turn that is running (its retry and reminder counts are kept); only values that differ from the defaults are stored, and "Restore defaults" followed by Save removes them again. All other settings are in the [reference](docs/REFERENCE.md) (Chinese); their defaults are in [cordis.patch.yml](cordis.patch.yml) and can be overridden in the profile.

### Upgrading from 0.6.3 or earlier

The package was called `@local/dsh-agent-loop-guard` up to 0.6.3. In your profile, rename the link to `node_modules/dsh-loopguard`, and replace the old name with `dsh-loopguard` in the profile's `package.json` (the dependency and the bundle list). Then search the profile's `cordis.patch.yml` and `~/.dsh/cordis.patch.yml` for the old name and change it there too: a save on the 0.6.3 settings page wrote a row `id: agent-loop-guard` with `name: '@local/dsh-agent-loop-guard'`, and the host skips a row whose name no longer matches, so your saved values would silently fall back to the defaults. The row id `agent-loop-guard`, the setting names and the log files are unchanged, so with the name fixed, existing overrides and sessions keep working.

## Reproduce the benchmark

[bench/](bench/) holds everything: the task set with answers, the runner, the grader, the analysis script, the raw records of all 750 runs, and the copy of the plugin the study ran.

- To check the numbers: no GPU needed. Two commands recompute the reports from the raw records; the result equals the stored one (byte for byte on Windows).
- To run it again: DSH, a local model server and about 6 hours.

Steps: [bench/README.md](bench/README.md).

## License

[MIT](LICENSE)
