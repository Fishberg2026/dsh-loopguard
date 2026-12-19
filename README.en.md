# dsh-loopguard

[中文](README.md) · Reference (Chinese): [docs/REFERENCE.md](docs/REFERENCE.md) · Benchmark study: [bench/STUDY.en.md](bench/STUDY.en.md)

An agent loop guard plugin for DeepSeek Harness (DSH), aimed mainly at local models. It handles several common ways a model gets stuck in long tasks: it spins in place inside one response, its output gets cut off, it goes back and forth between a few tool calls, or one stretch of thinking runs to the limit and still does not stop.

Current version: 0.6.2. Package name: `@local/dsh-agent-loop-guard`.

## What it does

| Problem | What the guard does |
|---|---|
| One response repeats the same line or the same few sentences, or produces no output for a long time | Drops this response and has the model think through this step again (at most 2 times for the same step) |
| A response hits the output limit and is cut off | Adds a step so the model can continue |
| The same tool fails again and again; a few calls alternate back and forth or go in circles; the model keeps redoing calls it already made in this turn | Gives the model a reminder; does not block anything |
| The reminder is ignored, and every step still has only repeated calls | Sends a final warning; if that is also ignored, ends the turn and states the reason |
| The thinking in one step is longer than 40,000 characters | Before the next step starts, removes that thinking from the context and tells the model: do not rethink from the start; decide briefly, then act |
| One turn goes past 400 steps | Ends the turn and states the reason |

All other thinking is kept. Tool output is never changed. The session record and the display are not affected. A separate run trace is written for every turn and every step, so you can check things afterwards. For the trigger conditions, settings and known limits of each rule, see the [reference (in Chinese)](docs/REFERENCE.md).

## What we tested

One specific question: **should the model's thinking from earlier steps stay in the context?** Keeping it uses up context, and it may lead the model to carry on the hesitation of the previous step. Dropping it may lose intermediate results that were written only in the thinking.

Method:

- 750 runs, all through the real DSH agent loop. The model is a local Qwen4-35B-A3B (a community "Uncensored" build, NVFP4 quantization) on a single RTX 5090.
- 5 families of synthetic tasks, 10 instances per family, 3 runs per instance for each approach, 30 runs per cell. Each task has one correct answer. Scoring looks only at whether the final answer is exactly right (the `missing` family is graded more leniently; see section 7 of the study).
- 5 approaches compared: keep all, drop all every step, keep newest + note (keep only the most recent stretch and tell the model), drop over-long only (over 40,000 characters), and plugin off. "Plugin off" was not run on `noindex`; another 30 runs belong to a control arm that ran on `ledger40` only.
- The decision standard was set before any result of the main run was seen: a result must pass both a per-run test and a per-instance test, with a correction for multiple comparisons. Anything that did not pass is reported as numbers only, with no conclusion. The record of revisions is at the top of the study.

Of the 5 families, the first 4 are "ordinary tasks": read files one by one by following clues and carry values forward (`ledger`, `ledger40`, `lookup`), or notice that a file is missing and report it honestly (`missing`). Family 5, `noindex`, is designed on purpose: the task rules cannot be followed literally, so the model has to make its own decision. This is the most likely way to make thinking run out of control.

![Correct answers](docs/img/exact.en.svg)

![Time ratio](docs/img/time.en.svg)

## Findings

### Established findings

**Only one finding met the pre-set standard:**

1. **On `noindex`, drop all every step got many more right answers than keep all**: 28/30 against 19/30, a difference of 30 percentage points (95% interval +9 to +48). In the keep-all arm, 9 of 30 runs timed out, and 20 runs had a step whose thinking ran up to the limit.

**Costs measured directly (descriptive numbers with 95% intervals; not part of the pre-set test):**

2. **On the three value-carrying families, drop all every step is expensive**: 3.0 to 6.1 times the wall time of keep all, and 5 to 9 times the output tokens. It did not get more right answers (78/90 against 85/90 over the three families; no difference was detected in any of them). The records show what the extra steps are: seven to eight in ten steps become empty steps with no thinking, the model reads many files that are not on its trail (wrong branches), and on the longest family it also reads files again that it had already read.
3. **Keep newest + note is also expensive on the value-carrying families**: 1.9 to 3.2 times the wall time, and the cache hit rate fell to about half on two families.
4. **No cost was detected for drop over-long only on ordinary tasks**: in this arm's 120 ordinary-task runs, not one block of thinking was removed, and the intervals of the time ratios all include 1.
5. **Plugin on and plugin off: no difference was detected on the four ordinary families**, in right answers or in time. On these four families the guard's measures hardly fired, so this only shows that the guard does not get in the way, not that it helps.

### Indications (the numbers lean one way but did not meet the pre-set standard; not proven)

1. **Drop over-long only has better numbers on `noindex`**: 27/30 against 19/30, and 1 timeout against 9. The adjusted p is 0.061, which does not meet the standard.
2. **Keep newest + note also has slightly better numbers on `noindex`**: 23/30 against 19/30, in less time; it did not meet the standard either.
3. **Removing one over-long block of thinking does not make the next step less likely to run up to the limit again**: after two or more steps in a row at the limit, the share of next steps at the limit again was 10/19 with the thinking kept and 5/9 with it removed. The drop-over-long arm has fewer steps at the limit mainly because the first one happens less often.
4. **On `noindex`, drop all every step is faster than drop over-long only**: median time 170 seconds against 341 seconds. The two were not tested against each other.

### Not measured

- "End the turn after reminders are ignored" and "attach a notice on the second retry" did not fire once in the 750 runs. They have mechanism checks only, and no data on their effect.
- All numbers come from one model, one machine and five families of synthetic tasks. They may not hold for other models or other tasks.

### How these findings led to the current design

Up to 0.6.0 the default was drop all every step. After the benchmark, 0.6.1 changed the default to keep all and drop over-long only; 0.6.2 removed drop all every step and "keep newest" from the code.

This is a trade-off with a clear cost: drop all every step, which was removed, is the only approach the study showed to help (on tasks like `noindex`), and from 0.6.2 on it cannot be switched on. What it buys: most tasks are ordinary, and there drop all every step takes several times as long; drop over-long only showed no cost there, and on tasks where thinking runs away its numbers are better but not proven. If you often run tasks with unclear rules, you can use the 0.6.0 copy in [bench/plugin-0.6.0-study/](bench/plugin-0.6.0-study/), where drop all every step is the default.

The full plan, decision standard, every table and all limitations are in [bench/STUDY.en.md](bench/STUDY.en.md) ([中文](bench/STUDY.md)).

## Mechanism checks

Apart from effect, there are three more layers of checks on whether the guard "acts as designed and does not hit the wrong target":

- 166 unit checks: `npm test`
- 11 real scenarios: run in the real DSH loop against a scripted mock model. No GPU needed, about three minutes: `node test/live/guard-cases.mjs`
- Rules replayed over 293 of the author's own real sessions (12,210 tool calls): only two reminders ever fired: "repeated error" (18 times) and "consecutive errors" (12 times). There was not a single final warning and not a single ended turn.

## Install

Requires DeepSeek Harness 0.3.0-rc.2 or later (tested on 0.3.0-rc.4).

1. Clone this repository.
2. In the DSH profile directory, link the repository to `node_modules/@local/dsh-agent-loop-guard`, and register the package in that profile's `package.json`.
3. Restart DSH, and check that the guard log has a `loaded` entry with version 0.6.2.

For the detailed steps and all settings, see the [reference (in Chinese)](docs/REFERENCE.md). The defaults are in [cordis.patch.yml](cordis.patch.yml), and all of them can be overridden in the profile.

## Reproduce the benchmark

The [bench/](bench/) directory has all the materials: the task set and answers, the benchmark script, the scoring script, the analysis script, the raw records of the 750 runs, and a copy of the plugin as it was when the benchmark ran.

- If you only want to check the numbers: no GPU needed. Two commands recompute the report from the raw records, and the result equals the stored one (byte for byte on Windows).
- If you want to rerun it: you need DSH, a local model server and about 6 hours.

See [bench/README.md](bench/README.md) for the steps.

## License

[MIT](LICENSE)
