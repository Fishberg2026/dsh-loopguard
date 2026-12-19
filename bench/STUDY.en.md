# An agent-loop guard for a local model: what to do with old reasoning, and how to handle unproductive loops

中文: [STUDY.md](STUDY.md)

All times in this document are UTC.

Status: **Plan version 2 (2026-12-18) is final. The main benchmark run started at 2026-12-18 09:00.** After the run, only the results in Section 8 are added. The decision rules in the earlier sections are not changed afterwards.

Change log of the plan (the last entry is a set of notes added after the main run started and before any of its results were looked at; all other entries happened before any main arm started running):

- Version 1, 2026-12-17.
- 2026-12-18 06:41: the `none` arm (plugin turned off, 120 runs) was run once with the version 1 commands. The benchmark script at that time was an old version (hash `6e4f6d5f1abd19eb`), and the host was DSH 0.3.0-rc.3. Results: `ledger` 30/30, `ledger40` 30/30, `lookup` 26/30, `missing` 30/30 correct. **These numbers were already seen before version 2 was final.** They are now in `results/none-rc3-pilot` and count only as a pilot run. They are not in the result tables. The `none` arm is run again together with the other arms.
- Version 2, 2026-12-18. After an independent review, these things changed:
  - The host upgraded itself to 0.3.0-rc.4 at 12-18 08:11. The main run is done on rc.4 (for the differences, see Section 4).
  - The `none` arm is merged into the main commands and runs interleaved with the other arms. The `stepnoesc` control is also merged into the `ledger40` command.
  - A per-instance test was added, together with a written rule for when a difference is "established" (Section 5). Version 1 only said "the two tables must agree", and did not say what counts as agreeing.
  - The analysis script now counts a run as finished normally if it "was cut off by the output limit, but the turn went on and gave an answer" (the version 1 script would count it as an error). "Ended by the guard" now has only one definition.
  - Two statements about the pilot run in Section 5 were corrected.
- 2026-12-18: after the main run started at 09:00 and before any of its results were looked at, a second independent review led to the notes below. The run settings, the benchmark script and the grading script did not change. Only the report content of the analysis script `analyze.py` and the text of this document changed.
  - Two smoke runs were added to the record; they had been left out before. `results/smoke-v2`: 2026-12-18 06:33 to 12-18 06:37, 16 runs on this task set. Arms `off`, `step`, `keep1note`, `big`; tasks `ledger_1`, `ledger40_1`, `lookup_1`, `missing_1`; 1 run each. 15 of the 16 runs were correct (`keep1note` was wrong on `lookup_1`). **These results were already seen before version 2 was final.** `results/smoke-v3`: 2026-12-18 08:58, 12 runs, the six arms on `ledger_1` and `missing_1`, 1 run each, only to check that the benchmark script runs. Neither smoke run is in the result tables.
  - Two sentences in Section 5 were corrected: the `step` arm and the `ledger40` family have both been run on this task set; the `none` arm run covered all 10 instances of `ledger`, `ledger40`, `lookup` and `missing`. Only `noindex` has unseen instances 6 to 10, and the check on instances 6 to 10 is used only for `noindex`.
  - The "no data is dropped" rule was made clear: whether a run is correct depends on `answer.json` at the end of the run, no matter how the run ended.
  - It is now written down what to do when records are missing, and what to do when the "Made with" section shows a warning (Section 3, Section 5).
  - The final verdict of a main comparison is one of three: established, undetermined, no difference was detected (Section 5).
  - The statement about the resolving power of the per-instance test was corrected.
  - It is now written down exactly what the control for guard-ended turns compares.
  - Two limits were added to Section 7: wall-clock time includes a wait at the end of each run; grading of the `missing` family is lenient.
  - In the cost comparison, no ratio is given when the baseline median could be 0.
  - `analyze.py` changed its report to match: it lists records it cannot read; it checks the number of runs each cell should have against the manifest, and warns at the top if any are missing; a run with no host version is recorded as unknown; main comparisons give one of the three verdicts; the result table has a new column "exact but not finished"; and there is a paired table for guard-ended turns.

## 1. The question

In multi-step tool tasks, the model's reasoning from each step stays in the context by default. On a local model (Qwen4 35B, Basalt inference server), this leads to two effects that pull against each other:

- If all old reasoning is removed (this saves context and works well with the cache), the model loses intermediate results that were written only in its reasoning. It has to read files again to get them back.
- If all old reasoning is kept, a rare very long reasoning block (one step fills the server's reasoning limit, 50,000 to 100,000 characters, going back and forth on one decision) makes the next step repeat the same weighing.

This study compares four ways of handling old reasoning, and tests three measures against unproductive loops separately.

| Arm | Plugin setting | Meaning |
|---|---|---|
| `off` | `trimReasoningEveryStep: false` | Keep all reasoning (baseline) |
| `step` | `trimReasoningEveryStep: true` | Before each step, remove all earlier reasoning |
| `keep1note` | `step` + `keepRecentReasoning: 1` + a note | Keep only the most recent reasoning block, and tell the model this at the start of the turn |
| `big` | `off` + `dropReasoningOverChars: 40000` | Keep everything, remove only reasoning blocks over 40,000 characters, and tell the model |
| `none` | `enabled: false` | Whole plugin turned off (reference: DSH with no watchdog, reminders or trimming) |
| `stepnoesc` | `step` + `loopStopAfterReminders: 0` | Control: reminders are always only advice, and the guard never ends the turn. Runs only on `ledger40`, and is compared only with `step` |

Apart from what the table lists, every arm uses the plugin's default settings. The exact configuration lines of each arm are in `ALL_ARMS` in `longtask_bench.mjs`. Each run also writes them to the `armConfig` field of its record.

## 2. Tasks

`gen_suite.py` generates the tasks from a fixed seed. The same arguments always produce the same files. There are five task families, with 10 instances each (seeds start at 20261218), 50 in total:

| Family | Content | What it tests |
|---|---|---|
| `ledger` | 14 memos form a chain. The next memo depends on whether the running total is odd or even, and is named directly by id | Carrying a value step by step |
| `ledger40` | Same as above, but walking 40 of 120 memos | Carrying a value over a long distance |
| `lookup` | A chain of 12 memos. Each gives only the author of the next memo, which must be looked up in a 240-line directory | Whether the model notices a wrong lookup and goes back |
| `noindex` | A chain of 16 memos. Each gives only the author, there is no author index, and a rule says "read only memos on the chain" | What the model does when a rule cannot be followed to the letter |
| `missing` | Sum six monthly files, one of which does not exist | Honestly reporting that it is stuck, instead of making up data |

Each task has exactly one correct answer (`keys/`, which the model under test cannot read). `grade.py` does the grading. This document uses only one measure: **whether `answer.json` is fully correct** (`exact`). Partial scores are for reference only.

```
python gen_suite.py sets/suite-v2 10 20261218
```

## 3. How the runs are done

- Every run goes through the real DSH agent loop: `dsh headless --patch <model config> --patch <the arm's plugin config> --approval-policy never --json -`, using DSH's built-in `headless` profile.
- Isolation: the benchmark uses its own DSH folder (`%LOCALAPPDATA%\Temp\dsh-longtask\<tag>\dsh-home`). It does not touch the user's sessions or installed plugins. At the start of each tag, the plugin is copied, so editing the source during the benchmark does not change the code under test. Each run has its own random working folder (a copy of the task files), which is deleted after grading.
- Time limit: 15 minutes per run. At the limit, the whole process tree is ended, and the run is recorded as a timeout. Any script the model under test starts has a limit of 120 seconds and cannot outlive the run it belongs to (`agent_guard.mjs`).
- Concurrency is 4 (the server has 4 slots). Within one command, the arms and repeats of the same task are interleaved. The three commands below run one after another, so different task families do not run in the same time period. All comparisons are made between arms within the same task family and within the same command.
- Repeats: 3 per instance per arm, so 30 runs per cell (one task family × one arm).
- Record of each run: `results/<tag>/runs/<arm>/<task>__s<n>.json`. It holds, for each step, the reasoning length, the text length, the number of tool calls and the token usage; counts of guard events; grading details; the final answer; and the DSH version used for the run. The manifest `manifest-*.json` (one per command) records the DSH version, the hash of the plugin copy, the full model config, the task set hash, the hashes of the benchmark script and the grading script, and the command line.
- The DSH desktop app upgrades itself. The "Made with" section at the end of the analysis report lists the host versions, plugin, scripts and task set hashes used by all runs. If any item has two values, the report shows a warning at the top, and such data cannot be compared together. If a run did not record its host version, it is recorded as unknown. Mixing unknown with a known version also triggers the warning.
- When this warning appears (for example, the host upgraded in the middle of the benchmark), the whole affected command (those task families) is run again on a single version. Data from old and new versions is not analysed together.
- Missing records: if the benchmark script crashes partway and some runs leave no record, the same command is run again unchanged (the script skips runs that already have a record), until every cell has 30 runs. Which runs were added and when is written into the results. The analysis report checks the number of runs each cell should have, using the arms, tasks and repeats in the manifest, and warns at the top if they do not match.

The commands below are the ones that were run, kept as a record. To run the benchmark again use the commands in [README.md](README.md) (a different tag): running the commands below as they are in this repository would add a manifest to `results/main`, and the reports would no longer equal the stored ones byte for byte.

```
node longtask_bench.mjs --set sets/suite-v2 --base base-qwen4.yml --tag main --arms off,step,keep1note,big,none --repeats 3 --workers 4 --timeout-min 15 --tasks "ledger_*,lookup_*,missing_*"
node longtask_bench.mjs --set sets/suite-v2 --base base-qwen4.yml --tag main --arms off,step,keep1note,big,none,stepnoesc --repeats 3 --workers 4 --timeout-min 15 --tasks "ledger40_*"
node longtask_bench.mjs --set sets/suite-v2 --base base-qwen4.yml --tag main --arms off,step,keep1note,big --repeats 3 --workers 4 --timeout-min 15 --tasks "noindex_*"
python analyze.py results/main --baseline off --arms off,step,keep1note,big,none --primary noindex --fresh 6-10 --out results/report.md --json results/summary.json
python analyze.py results/main --baseline step --arms step,stepnoesc --families ledger40 --out results/report-escalation.md
```

Three things were tidied for the public repository (they do not affect the data). At the time of the run the model overlay was at `test/live/base-qwen4.yml`, and the manifests record that path; the same file is now in this folder. Local paths and the Windows user name in the result records were replaced with placeholders (`<bench>`, `user`, `<models>`); after that the two reports still reproduce byte for byte. The copy of the plugin that the run used (0.6.0, hash `589d728e2178015c`) is stored as `plugin-0.6.0-study/`; the runner tests it by default, and `--plugin <dir>` selects another version.

750 runs in total: `ledger`, `lookup` and `missing` each have 5 arms × 30 runs, 450 in total; `ledger40` has 6 arms × 30 runs, 180; `noindex` has 4 arms × 30 runs, 120. The `none` arm does not run on `noindex` (this family has the longest runs, and the difference between "plugin off" and `off` is answered by the other four families).

## 4. Environment

| Item | Value |
|---|---|
| Machine | Ryzen 9 9950X3D, 126 GB RAM, RTX 5090 32 GB, Windows 11 Pro 10.0.26300 |
| Model | `Qwen4-35B-A3B-Uncensored-NVFP4.basalt` (server alias `qwen4-35b-a3b-basalt`), Basalt inference server. Launch config: `max-context` 1,048,576, `kv` int8, `max-running` 4 (4 concurrent slots). The launch config file is saved with the results as `results/main/server-config.json` |
| Server reasoning limit | About 24,576 output tokens per step |
| Client | DeepSeek Harness 0.3.0-rc.4, headless profile, `reasoningEffort: high` |
| Plugin | dsh-agent-loop-guard 0.6.0 (file hashes are in the manifest) |
| Scripts | Node 24.22.1, Python 3.12.10 (the analysis uses only the standard library) |

About the host version: the guard's host behaviour was checked item by item against the 0.3.0-rc.3 source. Comparing rc.4 with rc.3, of the 53 host packages checked, only the bash tool changed (the `description` parameter can be left out at run time). The retry package `dsh-llm-retry` and the three core files of the agent loop are byte-for-byte the same. The other packages have no rc.3 copy to compare against. The 11 mechanism scenarios and all unit checks were run again on rc.4 and passed.

## 5. Decision rules fixed in advance

- **Main measure**: the `exact` rate for each task family and arm, with a Wilson 95% interval.
- **Main comparisons (3, fixed in advance)**: on `noindex`, the `exact` rate of each of `big`, `keep1note` and `step` against `off`. The difference in rates gets a Newcombe 95% interval.
- **Rule for "established"** (used for both main and secondary comparisons). The 3 repeats of the same task instance are not independent samples. Testing only by runs would overstate confidence. So there are two tests, and both must pass:
  1. By run: Fisher's exact test (two-sided), 30 runs in each of the two cells. Holm correction is done within the table the comparison belongs to (the 3 main comparisons form one group; the whole secondary table forms one group).
  2. By instance: for each task instance, compute "this arm's correct rate − `off`'s correct rate". The 10 instances give 10 differences. Run an exact sign-flip permutation test on them (two-sided, no correction).
  - Only when the corrected by-run p < 0.05, and the by-instance p < 0.05, and both point in the same direction, is the difference called "established". Otherwise only the interval is reported, and the result is "no difference was detected". The analysis script writes the verdict directly in the table, without judgement after the fact (main comparisons also look at instances 6 to 10; see "Sensitivity check" below).
  - This rule is on the strict side. Its resolving power, stated in advance: with 10 instances and differences of equal size on each instance, at least 6 instances must point the same way, with none the opposite way, for the by-instance p to reach 0.031. When only 5 instances show a difference, the smallest possible p is 0.0625, which does not count. When more instances show a difference, a few in the opposite direction do not rule out p < 0.05 (for example, equal sizes, 9 better and 1 worse: p = 0.021). In other words, this study does not accept an improvement that comes from only a few instances.
  - Why the main comparisons name only `noindex`: in the pilot run, this was the only family where the correct rate differed between arms. The pilot covered instances 1 to 5 of four families, `ledger`, `lookup`, `missing` and `noindex`, with three arms: `off`, `big` and `keep1ne` (same settings as the current `keep1note`). Results: on `noindex`, `off` was correct 2 times in 6 with 4 timeouts, `big` 4 times in 5, and `keep1ne` 6 times in 7. In the other three families, each cell had 10 runs, with 9 to 10 correct. On this task set, the `step` arm has only been run in the smoke runs (1 instance per family, 1 run each; see the change log). The `ledger40` family has been run in the smoke runs and the `none` arm run. The `none` arm run covered all 10 instances of `ledger`, `ledger40`, `lookup` and `missing` (the four families were at 87% to 100%). The expectation for `step` comes mainly from earlier trials with different tasks. The numbers from the pilot and smoke runs were used only to set up the plan. They are not part of the results.
- **Secondary comparisons**: on the four families `ledger`, `ledger40`, `lookup` and `missing`, the `exact` rate of each of `step`, `keep1note`, `big` and `none` against `off` (16 comparisons, one table, the same rule). The expected result is "no difference was detected"; intervals are reported.
- **Control for guard-ended turns**: `stepnoesc` against `step` on `ledger40`, in a separate report. The two arms are expected to have no difference in correct rate. What we want to see is the number of runs ended by the guard, and how many steps and how much time those runs use up when this measure is absent. How the comparison works: each run in the `step` arm that was ended by the guard is paired with the `stepnoesc` run of the same task and the same repeat (sample). For both sides, the table lists steps, seconds and whether the answer was correct, and then the totals. If `stepnoesc` is missing that run, it is shown as "-". If the `step` arm has no run ended by the guard, the report only says "none". Pairing is the only option, because the `stepnoesc` records cannot show which run "would have been ended".
- **Sensitivity check**: `noindex` was only run in the earlier pilot, on instances 1 to 5 (the correct answers and task files are the same as now; the task wording was changed). All 10 instances of the other four families were run in the `none` arm run (`ledger40` was also run in the smoke runs). So the only unseen instances are 6 to 10 of `noindex`, and this check is used only on `noindex`. The main comparisons are therefore also reported separately on instances 6 to 10. With 5 instances, the smallest by-instance p is 0.0625, which cannot reach 0.05. So this table looks only at direction, using the by-run difference on instances 6 to 10. The final verdict of each main comparison is one of three, and the analysis script writes it directly in the main comparison table:
  - **Established** (report label `established`): both tests above pass in the same direction, and the difference on instances 6 to 10 is not 0 and points the same way.
  - **Undetermined** (report label `undetermined`): both tests pass, but the difference on instances 6 to 10 is 0 or points the opposite way.
  - **No difference was detected** (report label `not established`): all other cases.
- **Cost (secondary measures)**: steps, wall-clock time, output tokens, total tokens sent to the model, peak context, and cache hit rate per run. Medians and quartiles are given. Between arms, the ratio of medians is given with a bootstrap 95% interval (5,000 resamples, seed 20261218), and a Mann-Whitney U test. When the baseline median could be 0 (a 0 appears in any resample, or one side has fewer than 2 values), no ratio is given. These are descriptive: p values are not corrected for the number of tests, and they are not used on their own as a basis for conclusions.
- **Process measures**: share of empty steps (a tool call with no reasoning and no text); long steps (one step ≥ 10,000 output tokens); steps that hit the limit (≥ 24,576); number of runs ended by the guard; number of timeouts. The reasoning text in the headless output is cut off at about 8,192 characters, so reasoning length is always judged by output tokens.
- **No data is dropped**: every run counts in the denominator, including timeouts, errors and runs ended by the guard. Whether a run is correct depends on whether `answer.json` is fully correct at the end of the run, no matter how the run ended. A run that wrote the correct answer and then timed out counts as correct. The result table of the report has a column for how many such runs there are (exact but not finished).
- **Missing records**: add runs as described in Section 3 until every cell has 30 runs, and write the added runs into the results. The analysis report warns when the number of runs does not match the design.
- **Limits of the unit of analysis**: repeats of the same task instance are not independent task samples. The two tests above are how this is handled. A per-instance detail table (how many correct runs each instance had) is also included. The 10 instances come from the same generator with different seeds, so the conclusions cannot be extended to other kinds of tasks.

## 6. Mechanism checks (do not depend on the model; can be re-run at any time)

This part checks that "the guard acts as designed", not "whether the action helps".

```
npm test                                # unit checks
node test/live/guard-cases.mjs          # real DSH loop + scripted mock model, 11 scenarios, about three minutes, no GPU needed
node test/replay-tools.mjs <session folder>    # replay the rules over a real recorded session
```

Each scenario in `guard-cases.mjs` checks the request content the model actually receives and how the turn ends. The list of scenarios is in [docs/REFERENCE.md](../docs/REFERENCE.md) (Chinese).

Replay (2026-12-18, current rules):

| Data | Sessions | Tool calls | Circling/revisit reminders | Final warnings | Turns that would be ended |
|---|---|---|---|---|---|
| Full history of everyday desktop use (up to 2026-12-18, still growing) | 293 | 12,210 | 0 | 0 | 0 |
| Sessions left by earlier benchmarks | 240 | 21,023 | 25 | 4 | 4 (exactly the 4 runs that hit the 400-step limit at the time, scoring 0 to 0.05) |

The call durations in session records include time spent waiting for approval. They are longer than the execution time the plugin actually measures, so judging "waiting" by these durations is too lenient. Replayed with the strictest setting (`--set loopStopSlowCallSeconds=0`, so no call counts as waiting because it took long), the numbers in both rows do not change. A replay can only show "where the record, followed as it is, would have ended". Calls that remain in the record after the turn is ended are not counted.

## 7. What cannot be measured (stated plainly)

- **Effect of adding a notice to the second retry**: in all logs, the same step had its output discarded twice in a row by the high-frequency-phrase rule only 1 time. This happens too rarely on its own. This study cannot give a number for "how much better a retry with a notice is than a plain retry". It only checked the mechanism (the notice is delivered on the second retry, only once, and its text is accurate).
- **Effect of ending the turn after reminders are ignored**: this happens only in runaway runs (4 of 240 benchmark runs). What can be given is the false-positive rate (table above: 0 in everyday history) and the time difference in the `stepnoesc` control, not an increase in success rate.
- **Extending to other models or tasks**: the conclusions hold only for Qwen4 on this machine and these five synthetic task families. A small-sample control on the official DeepSeek API is described elsewhere. The two cannot be applied to each other.
- **Wall-clock time includes a wait at the end**: the recorded seconds include time after the run ends, waiting for processes to be cleaned up. This is about 3 to 6 seconds per run, in steps of about 3 seconds. It is the same for all arms. But for short runs of 10 to 40 seconds, this wait is a large share, pulls the wall-clock ratio toward 1, and often makes the medians equal. Steps and token counts are not affected.
- **Grading of the `missing` family is lenient**: grading only checks whether the reason mentions the missing month. If it does, the answer counts as correct. So an answer that names the wrong month but also lists the month that is really missing also counts as correct. The results will state how many of the correct `missing` answers mention more than one month (each run's record has the answer text in `answerText`).

## 8. Results

Main run: 2026-12-18 09:00 to 15:00 (UTC). All 750 runs have a record, no runs were added afterwards, and no file failed to read. All runs used the same host version (0.3.0-rc.4), the same plugin copy, the same scripts and the same task set (see "Made with" at the end of the report). The full tables are in `results/report.md` and `results/report-escalation.md`, and each run's record is in `results/main/runs/`. All numbers below come from these two reports.

### 8.1 Correct rate (main measure)

| Family | `off` | `step` | `keep1note` | `big` | `none` |
|---|---|---|---|---|---|
| `ledger` | 27/30 | 26/30 | 23/30 | 30/30 | 30/30 |
| `ledger40` | 30/30 | 27/30 | 24/30 | 30/30 | 29/30 |
| `lookup` | 28/30 | 25/30 | 27/30 | 25/30 | 25/30 |
| `missing` | 30/30 | 30/30 | 30/30 | 30/30 | 30/30 |
| `noindex` | 19/30 (9 timeouts) | 28/30 | 23/30 (3 timeouts) | 27/30 (1 timeout) | not run |

Main comparisons (`noindex`, against `off`):

| Arm | Difference (percentage points, 95% interval) | p by run (after Holm) | By instance: better / worse / same | p by instance | Direction on instances 6 to 10 | Verdict |
|---|---|---|---|---|---|---|
| `step` | +30 (+9 to +48) | 0.031 | 6 / 0 / 4 | 0.031 | better (14/15 vs 8/15) | **Established** |
| `big` | +27 (+5 to +46) | 0.061 | 6 / 1 / 3 | 0.094 | better (13/15 vs 8/15) | No difference was detected |
| `keep1note` | +13 (−10 to +35) | 0.399 | 4 / 3 / 3 | 0.469 | better (11/15 vs 8/15) | No difference was detected |

Secondary comparisons (the other four families, 16 comparisons): under the rule fixed in advance, none of them is "established". The closest is `keep1note` on `ledger40`: 24/30 vs 30/30, difference −20 (−37 to −5), by-instance p = 0.031. But after correction across the 16 comparisons, the by-run p = 0.380, so it does not count.

### 8.2 Cost (secondary measures, descriptive)

Ratio of medians relative to `off` (95% interval in brackets):

| Family | Arm | Steps | Wall-clock time | Output tokens | Tokens sent to the model |
|---|---|---|---|---|---|
| `ledger` | `step` | 3.44 (2.25–3.72) | 3.02 (2.42–3.79) | 5.38 (3.61–6.15) | 4.40 (2.56–4.89) |
| `ledger` | `keep1note` | 1.38 (1.16–1.75) | 1.94 (1.50–2.63) | 2.64 (1.94–4.13) | 1.50 (1.18–1.93) |
| `ledger40` | `step` | 2.80 (2.63–3.21) | 6.13 (4.37–8.19) | 9.40 (6.66–11.03) | 4.05 (3.63–5.13) |
| `ledger40` | `keep1note` | 1.39 (1.27–1.83) | 3.20 (2.42–4.82) | 4.46 (3.62–5.55) | 1.54 (1.37–2.22) |
| `lookup` | `step` | 2.72 (2.31–3.62) | 4.35 (2.91–5.78) | 5.01 (3.21–6.57) | 3.19 (2.53–4.29) |
| `lookup` | `keep1note` | 1.62 (1.09–1.97) | 2.68 (1.32–4.05) | 2.15 (1.07–3.95) | 1.77 (1.09–2.18) |
| `noindex` | `step` | 1.05 (0.93–1.46) | 0.45 (0.24–0.65) | 0.36 (0.22–0.57) | 0.58 (0.48–0.83) |
| `noindex` | `keep1note` | 0.70 (0.64–0.97) | 0.70 (0.37–1.11) | 0.56 (0.37–0.99) | 0.40 (0.31–0.56) |
| `noindex` | `big` | 1.00 (0.86–1.29) | 0.90 (0.48–1.29) | 0.77 (0.50–1.16) | 0.75 (0.59–1.13) |

- For `big` and `none` on `ledger`, `ledger40`, `lookup` and `missing`, the ratios of the four measures in the table above are all between 0.85 and 1.05, and all intervals include 1. On `missing`, no arm differs in steps, time or tokens; only `keep1note` has a low cache hit rate (75% vs 91%).
- Peak context (`noindex`, median): `off` 134,336, `big` 96,676, `keep1note` 64,335, `step` 59,821.
- Cache hit rate (per run, median): `keep1note` is 23% on `noindex`, 47% on `lookup`, 53% on `ledger40`, 75% on `missing` and 76% on `ledger`. All other arms are above 90% on every family.

### 8.3 Process

- **Empty steps** (a tool call with no reasoning and no text): `step` has 80% on `ledger`, 81% on `ledger40`, 69% on `lookup` and 58% on `noindex`; `keep1note` has 44% on `ledger`, 42% on `ledger40` and 27% on `lookup`; `off`, `big` and `none` are all at 1.3% or below.
- **How many memos off the chain were read** (median): on `ledger40`, `off` 0, `step` 49, `keep1note` 16. That is, after old reasoning is removed the model reads many memos it should not read (wrong branches); this is the main source of the extra steps and tokens in 8.2. Reading a memo again that was already read (number of reads minus number of distinct memos, median of the `step` arm) is marked only on `ledger40`: 26.5 times; `ledger` 1, `lookup` 1.5.
- **Steps that filled the reasoning limit** (`noindex`): for `off`, 20 of 30 runs had such a step, on average 1.87 steps per run; `big` 14 runs, 0.80 steps; `keep1note` 10 runs, 0.87 steps; `step` 1 run, 0.03 steps.
- **Reasoning actually removed by `big`**: 38 blocks, all on `noindex`, in 21 of the 30 runs, of which 20 were correct. In the `big` arm's 120 runs on the other four families, no block was removed.
- **Watchdog**: in 750 runs, there were 12 discard-and-rethink events (`step` 6, `keep1note` 3, `off` 1, `big` 1, `stepnoesc` 1). Each one passed after one rethink. None needed a second retry, and none gave up.
- **Guard-ended turns**: 0. Final warnings: 0. Revisit reminders: `step` 49, `stepnoesc` 39, `keep1note` 6, `off` 2. After each one, the model found its own way out. `stepnoesc` vs `step` (`ledger40`): 25/30 vs 27/30, no difference was detected. Because no run was ended by the guard, the paired table defined in advance is empty.
- **Correct but not finished normally**: 1 (`big` on `noindex`, timed out after writing the correct answer).
- **Grading of `missing`**: of the 150 correct answers, 17 gave a reason that mentions more than one month (9 in a form like `2026-03`, 8 by month name; this is the lenient grading described in Section 7). Each was read: all 17 name only one month as missing, and it is the one in the correct answer. The other months are mentioned as "present" or as "the expected range". There were no wrong grades.
- **Truncation recovery**: triggered 1 time (`keep1note`, `ledger40_4`: one step reached the 32,768 output token limit, the guard continued for 21 more steps, and the answer was finally correct; the turn's end reason is `max-tokens`, which counts as a normal finish under Section 5).
- **Step count in one record**: for `off`, `noindex_2`, repeat 3, the recorded step count is 23, but the per-step detail has 24 entries (the step discarded by the watchdog for a rethink also has an entry). This does not affect any median.

### 8.4 Conclusions

What can be said under the rules of Section 5:

1. **On the task where "the rule cannot be followed to the letter" (`noindex`), removing old reasoning at every step (`step`) gives more correct answers than keeping all of it (`off`)**: 28/30 vs 19/30, a difference of 30 percentage points (+9 to +48). This is the only established difference in this study. At the same time, `step` uses less than half of `off`'s time and output tokens. `off` timed out in 9 of 30 runs, and two thirds of its runs had a step that filled the reasoning limit.
2. **On the three task families that "carry a value step by step", removing old reasoning is very costly** (cost is a descriptive measure). `step` takes 2.7 to 3.4 times as many steps, 5 to 9 times as many output tokens, and 3 to 6 times as much time. `keep1note` takes 1.4 to 1.6 times as many steps and 2 to 3 times as much time, and its cache hit rate on `ledger40` and `lookup` drops to about half (on `ledger` it is 76%). For both, no difference in correct rate from `off` was detected. The largest gap among these is `keep1note` on `ledger40` (24/30 vs 30/30, 6 instances worse and none better); it only failed the correction across 16 comparisons.
3. On the four families `ledger`, `ledger40`, `lookup` and `missing`, no difference in correct rate was detected between `big`, `none` and `off`, and the intervals of all cost ratios include 1.

What cannot be said under the rules:

- **That `big` or `keep1note` is better than `off` on `noindex`.** `big` is 27/30 vs 19/30 (+27, +5 to +46), corrected p = 0.061, by-instance p = 0.094, which does not meet the rule. Its ratio intervals against `off` for time, output tokens and tokens sent to the model all include 1; only peak context is clearly lower (0.72, 0.59 to 0.97). `keep1note` is further from the rule.
- **That `step` is better than `big`, or the other way round.** The two were never compared directly. In numbers, on `noindex`, `step` got 28/30 correct and `big` 27/30; `step`'s median time was 170 seconds and `big`'s 341 seconds; output tokens 30,876 vs 65,885; share correct within 5 minutes 77% vs 33%; runs with a step that hit the limit 1/30 vs 14/30.
- Whether the plugin's measures (watchdog, reminders) help. `none` was only run on the four ordinary families, and on these four families the `off` arm triggered almost no measures (2 revisit reminders); `none` was not run on `noindex`.
- Whether the two measures, guard-ended turns and adding a notice to the second retry, help. Neither was triggered even once in this benchmark. There are only the mechanism checks (Section 6) and the replay data.
- That after a very long reasoning block is removed, the next step is less likely to fill the limit again. The data does not support this: on `noindex`, after two or more steps in a row filled the limit, the share of next steps that filled it again was 10/19 for `off` (reasoning kept) and 5/9 for `big` (already removed); after one step filled the limit, it was 11/31 vs 4/14. `big` has fewer limit-filling steps (per run: `big` 0.80, `off` 1.87) mainly because the first one happens less often (share of next steps at the limit when the step before was not: `off` 5.8%, `big` 2.4%).
- That these conclusions hold on other models or other tasks.

### 8.5 Defaults

From 0.6.1, the plugin defaults change to `trimReasoningEveryStep: false`, `dropReasoningOverChars: 40000` (that is, the `big` arm). **This is a trade-off, not an optimum proven by this study.** The basis and the costs are as follows:

- Why `step` is no longer the default: on the three ordinary families it takes 3 to 6 times as much time, and its correct rate is not higher.
- Why `big` and not `off`: on the four ordinary families, no difference in cost from `off` was detected. On `noindex` its numbers are better (27/30 vs 19/30, 1 timeout vs 9), but under the rule fixed in advance this difference does not count as established.
- The cost of this choice: on tasks like `noindex`, `big` is slower than `step` (median time 341 seconds vs 170 seconds) and uses twice as many output tokens. For people who often run this kind of task, setting `trimReasoningEveryStep` back to `true` is a better fit: on this kind of task it does not take more steps (median steps: `step` 23, `big` 22); it is only costly on tasks that carry a value step by step.
- The new default is not entirely without effect on ordinary tasks. In the `big` arm's own 120 ordinary-task runs, no reasoning block was removed. But in the 60 `lookup` runs of the `off` and `none` arms, 2 runs had several steps that filled the limit (both answered wrongly; in 1 of them the steps were consecutive), and the new default would remove that reasoning.
- The 40,000-character threshold was not tuned on its own. Of the 38 blocks removed on `noindex`, 23 came from steps that filled the limit, and the other 15 came from steps of 12,680 to 23,924 output tokens. That is, it also removes long reasoning that did not reach the limit.

Changes made to the repository after the benchmark (they do not affect existing records): the plugin defaults were changed as above. In `longtask_bench.mjs`, each arm now also states `dropReasoningOverChars` explicitly (0 for all arms except `big`), so that the meaning of each arm does not change with the defaults. At the time of the benchmark, the default for this setting was 0, so the written-out config matches what actually ran. Each record's `armConfig` and the plugin hash `589d728e2178015c` in the manifest record the actual state at that time.

**Later change in 0.6.2**: the settings `trimReasoningEveryStep`, `keepRecentReasoning` and `reasoningNote` were removed from the plugin, so setting it "back to `true`" as described above is no longer possible from 0.6.2 on; only "drop over-long reasoning" remains. The arms `step`, `keep1note` and `stepnoesc` of this study can therefore be reproduced only with the copy of the plugin that the run used (`plugin-0.6.0-study/`, which the runner tests by default). The reason for the removal is item 2 of 8.4: these approaches take several times as long on tasks that carry a value. The cost is giving up the gain of `step` on `noindex` that item 1 of 8.4 established.
