Runs: 60 in main. Baseline arm: `step`.

## Outcome

exact = answer.json exactly right when the run ended, however it ended: a run that wrote a right answer and then ran into the time limit, was ended by the guard or failed counts as exact ("exact but not finished" shows how many). Every run counts in the denominator. Interval: Wilson 95%. A run is "finished" when its turn ended by itself (also when a response was cut by the output limit on the way and the turn went on to its answer). Otherwise it ran into the time limit, was ended by the guard (step limit, or reminders and a last warning ignored), ended because the guard's watchdog gave up on a step after its retries, or failed with another error.

| family | arm | runs | exact | exact rate (95% CI) | exact but not finished | mean score | finished | time limit | ended by guard | watchdog gave up | other error |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ledger40 | step | 30 | 27 | 90% (74-97) | 0 | 0.91 | 30 | 0 | 0 | 0 | 0 |
| ledger40 | stepnoesc | 30 | 25 | 83% (66-93) | 0 | 0.87 | 29 | 1 | 0 | 0 | 0 |

## Each arm against `step` (exact answers)

Difference of exact rates in percentage points with a Newcombe 95% interval. By run: Fisher's exact test (two-sided) on all runs, Holm-adjusted over the rows of this table. By instance: for each task instance the share of exact runs in the arm minus that in the baseline; exact two-sided sign-flip test. Established = both p below 0.05 (by run after Holm) and the same direction; the repeats of an instance are not independent, so the test by run alone is not enough.

| family | arm | exact | `step` exact | difference (95% CI) | p by run | p by run (Holm) | instances: arm better / worse / same | p by instance | established |
|---|---|---|---|---|---|---|---|---|---|
| ledger40 | stepnoesc | 25/30 | 27/30 | -7 (-25 to +12) | 0.706 | 0.706 | 2 / 5 / 3 | 0.766 | no |

## Cost of a run

Median [quartiles] over all runs of the cell, finished or not. Prompt tokens = everything sent to the model, summed over the steps; cache hit = the share of them the server already had (per run, in percent; "pooled" = over all prompt tokens of the cell).

| family | arm | steps | wall time, s | output tokens | prompt tokens | peak context, tokens | cache hit per run, % | cache hit pooled |
|---|---|---|---|---|---|---|---|---|
| ledger40 | step | 118 [103-153] | 255 [173-332] | 44,456 [25,753-54,716] | 2,616,874 [2,201,969-3,966,351] | 34,412 [32,504-42,276] | 97 [82-99] | 89% |
| ledger40 | stepnoesc | 125 [104-146] | 249 [141-393] | 35,294 [24,838-57,887] | 2,915,005 [2,136,718-3,692,707] | 36,216 [31,086-41,581] | 97 [79-99] | 87% |

### Cost against `step`

Ratio of medians (arm / baseline) with a bootstrap 95% interval; p from the Mann-Whitney U test. Secondary measures: the p-values are not adjusted for their number and are no basis for a conclusion on their own.

| family | arm | steps: ratio (95% CI) | p | wall time: ratio (95% CI) | p | output tokens: ratio (95% CI) | p |
|---|---|---|---|---|---|---|---|
| ledger40 | stepnoesc | 1.06 (0.87-1.27) | 0.734 | 0.98 (0.62-1.51) | 0.971 | 0.79 (0.62-1.28) | 0.620 |

| family | arm | prompt tokens: ratio (95% CI) | p | peak context: ratio (95% CI) | p | cache hit per run: ratio (95% CI) | p |
|---|---|---|---|---|---|---|---|
| ledger40 | stepnoesc | 1.11 (0.79-1.46) | 0.773 | 1.05 (0.84-1.22) | 0.796 | 1.00 (0.92-1.10) | 0.912 |

## How the steps went

empty steps = tool calls issued with no thinking and no visible text, as a share of all steps with calls. long = a step of 10,000 output tokens or more; at the limit = 24,576 or more (the server ends the thinking there). Reads off the chain and search/shell use show how far the "read only the memos on your chain" rule was kept.

| family | arm | empty steps | long steps per run | steps at the limit per run | runs with a step at the limit | memos read off the chain | runs using search or shell |
|---|---|---|---|---|---|---|---|
| ledger40 | step | 81% | 0.47 | 0.20 | 6/30 | 49 [42-64] | 0/30 |
| ledger40 | stepnoesc | 84% | 0.30 | 0.23 | 5/30 | 58 [49-66] | 2/30 |

## Finished within a time

Share of runs whose turn had ended by itself with an exactly right answer by the given minute.

| family | arm | 1 min | 2 min | 3 min | 5 min | 8 min | 10 min | 12 min | 15 min |
|---|---|---|---|---|---|---|---|---|---|
| ledger40 | step | 0% | 7% | 20% | 60% | 77% | 87% | 90% | 90% |
| ledger40 | stepnoesc | 3% | 13% | 23% | 43% | 80% | 83% | 83% | 83% |

## What the guard did

Events from the guard's own log, summed over the runs of the arm (all families).

| arm | runs | discard:tight | remind:revisit | rethink | trim-step |
|---|---|---|---|---|---|
| step | 30 | 4 | 44 | 4 | 643 |
| stepnoesc | 30 | 1 | 39 | 1 | 595 |

## Runs the guard ended, and the same task and sample without that measure

No `step` run was ended by the guard.

## Exact answers per task instance

Right answers out of the repeats of each seeded instance, to show how much depends on the instance.

| ledger40 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| step | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 1/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| stepnoesc | 3/3 | 3/3 | 2/3 | 2/3 | 2/3 | 3/3 | 3/3 | 2/3 | 3/3 | 2/3 |

## Made with

From the manifests the runner wrote (one per invocation) and the host version each run recorded. More than one value in a row means the runs are not comparable.

| what | values |
|---|---|
| manifests | manifest-2026-12-18T09-00-01-198Z.json, manifest-2026-12-18T10-16-49-715Z.json, manifest-2026-12-18T12-04-35-742Z.json |
| host (DSH) | 0.3.0-rc.4 |
| plugin | 589d728e2178015c |
| runner | 2cb4ed585cde58fb |
| grader | 8d083ec624430894 |
| task set | e83e0d52ca4de12f |
| base overlay | 3a025d12c26df3cc |
| model | qwen4-35b-a3b-basalt |
| node | v24.22.1 |
| time limit, min | 15 |
| workers | 4 |
| host (DSH), per run | 0.3.0-rc.4 |
| runs against the design | 60 of 60 planned runs present |
| unreadable files | none |

