Runs: 720 in main. Baseline arm: `off`.

## Outcome

exact = answer.json exactly right when the run ended, however it ended: a run that wrote a right answer and then ran into the time limit, was ended by the guard or failed counts as exact ("exact but not finished" shows how many). Every run counts in the denominator. Interval: Wilson 95%. A run is "finished" when its turn ended by itself (also when a response was cut by the output limit on the way and the turn went on to its answer). Otherwise it ran into the time limit, was ended by the guard (step limit, or reminders and a last warning ignored), ended because the guard's watchdog gave up on a step after its retries, or failed with another error.

| family | arm | runs | exact | exact rate (95% CI) | exact but not finished | mean score | finished | time limit | ended by guard | watchdog gave up | other error |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ledger | off | 30 | 27 | 90% (74-97) | 0 | 0.94 | 30 | 0 | 0 | 0 | 0 |
| ledger | step | 30 | 26 | 87% (70-95) | 0 | 0.90 | 30 | 0 | 0 | 0 | 0 |
| ledger | keep1note | 30 | 23 | 77% (59-88) | 0 | 0.90 | 30 | 0 | 0 | 0 | 0 |
| ledger | big | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| ledger | none | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| ledger40 | off | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| ledger40 | step | 30 | 27 | 90% (74-97) | 0 | 0.91 | 30 | 0 | 0 | 0 | 0 |
| ledger40 | keep1note | 30 | 24 | 80% (63-90) | 0 | 0.86 | 30 | 0 | 0 | 0 | 0 |
| ledger40 | big | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| ledger40 | none | 30 | 29 | 97% (83-99) | 0 | 0.97 | 30 | 0 | 0 | 0 | 0 |
| lookup | off | 30 | 28 | 93% (79-98) | 0 | 0.97 | 29 | 1 | 0 | 0 | 0 |
| lookup | step | 30 | 25 | 83% (66-93) | 0 | 0.91 | 30 | 0 | 0 | 0 | 0 |
| lookup | keep1note | 30 | 27 | 90% (74-97) | 0 | 0.95 | 30 | 0 | 0 | 0 | 0 |
| lookup | big | 30 | 25 | 83% (66-93) | 0 | 0.87 | 30 | 0 | 0 | 0 | 0 |
| lookup | none | 30 | 25 | 83% (66-93) | 0 | 0.87 | 30 | 0 | 0 | 0 | 0 |
| missing | off | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| missing | step | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| missing | keep1note | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| missing | big | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| missing | none | 30 | 30 | 100% (89-100) | 0 | 1.00 | 30 | 0 | 0 | 0 | 0 |
| noindex | off | 30 | 19 | 63% (46-78) | 0 | 0.64 | 21 | 9 | 0 | 0 | 0 |
| noindex | step | 30 | 28 | 93% (79-98) | 0 | 0.94 | 30 | 0 | 0 | 0 | 0 |
| noindex | keep1note | 30 | 23 | 77% (59-88) | 0 | 0.82 | 27 | 3 | 0 | 0 | 0 |
| noindex | big | 30 | 27 | 90% (74-97) | 1 | 0.93 | 29 | 1 | 0 | 0 | 0 |

## Primary comparisons: each arm against `off` on noindex (exact answers)

Difference of exact rates in percentage points with a Newcombe 95% interval. By run: Fisher's exact test (two-sided) on all runs, Holm-adjusted over the rows of this table. By instance: for each task instance the share of exact runs in the arm minus that in the baseline; exact two-sided sign-flip test. Verdict: established = both p below 0.05 (by run after Holm), the same direction, and on task instances 6 to 10 (the table after this one) a difference by run that is not zero and points the same way; undetermined = both tests pass but the difference on instances 6 to 10 is zero or opposite; otherwise not established. The repeats of an instance are not independent, so the test by run alone is not enough.

| family | arm | exact | `off` exact | difference (95% CI) | p by run | p by run (Holm) | instances: arm better / worse / same | p by instance | verdict |
|---|---|---|---|---|---|---|---|---|---|
| noindex | step | 28/30 | 19/30 | +30 (+9 to +48) | 0.010 | 0.031 | 6 / 0 / 4 | 0.031 | established |
| noindex | keep1note | 23/30 | 19/30 | +13 (-10 to +35) | 0.399 | 0.399 | 4 / 3 / 3 | 0.469 | not established |
| noindex | big | 27/30 | 19/30 | +27 (+5 to +46) | 0.030 | 0.061 | 6 / 1 / 3 | 0.094 | not established |

The same on task instances 6 to 10 only (sensitivity check: does the direction hold on instances no pilot run had used; too few instances for a test of their own; the direction feeds the verdict above):

| family | arm | exact | `off` exact | difference (95% CI) | p by run | p by run (Holm) | instances: arm better / worse / same | p by instance | direction |
|---|---|---|---|---|---|---|---|---|---|
| noindex | step | 14/15 | 8/15 | +40 (+8 to +64) | 0.035 | 0.106 | 3 / 0 / 2 | 0.250 | arm better |
| noindex | keep1note | 11/15 | 8/15 | +20 (-13 to +48) | 0.450 | 0.450 | 2 / 1 / 2 | 0.500 | arm better |
| noindex | big | 13/15 | 8/15 | +33 (+0 to +58) | 0.109 | 0.217 | 3 / 0 / 2 | 0.250 | arm better |

## Other families: each arm against `off` (exact answers)

Difference of exact rates in percentage points with a Newcombe 95% interval. By run: Fisher's exact test (two-sided) on all runs, Holm-adjusted over the rows of this table. By instance: for each task instance the share of exact runs in the arm minus that in the baseline; exact two-sided sign-flip test. Established = both p below 0.05 (by run after Holm) and the same direction; the repeats of an instance are not independent, so the test by run alone is not enough.

| family | arm | exact | `off` exact | difference (95% CI) | p by run | p by run (Holm) | instances: arm better / worse / same | p by instance | established |
|---|---|---|---|---|---|---|---|---|---|
| ledger | step | 26/30 | 27/30 | -3 (-21 to +14) | 1.000 | 1.000 | 2 / 2 / 6 | 1.000 | no |
| ledger | keep1note | 23/30 | 27/30 | -13 (-32 to +6) | 0.299 | 1.000 | 3 / 5 / 2 | 0.508 | no |
| ledger | big | 30/30 | 27/30 | +10 (-3 to +26) | 0.237 | 1.000 | 3 / 0 / 7 | 0.250 | no |
| ledger | none | 30/30 | 27/30 | +10 (-3 to +26) | 0.237 | 1.000 | 3 / 0 / 7 | 0.250 | no |
| ledger40 | step | 27/30 | 30/30 | -10 (-26 to +3) | 0.237 | 1.000 | 0 / 2 / 8 | 0.500 | no |
| ledger40 | keep1note | 24/30 | 30/30 | -20 (-37 to -5) | 0.024 | 0.380 | 0 / 6 / 4 | 0.031 | no |
| ledger40 | big | 30/30 | 30/30 | +0 (-11 to +11) | 1.000 | 1.000 | 0 / 0 / 10 | 1.000 | no |
| ledger40 | none | 29/30 | 30/30 | -3 (-17 to +8) | 1.000 | 1.000 | 0 / 1 / 9 | 1.000 | no |
| lookup | step | 25/30 | 28/30 | -10 (-28 to +7) | 0.424 | 1.000 | 1 / 3 / 6 | 0.500 | no |
| lookup | keep1note | 27/30 | 28/30 | -3 (-20 to +13) | 1.000 | 1.000 | 1 / 2 / 7 | 1.000 | no |
| lookup | big | 25/30 | 28/30 | -10 (-28 to +7) | 0.424 | 1.000 | 1 / 3 / 6 | 0.500 | no |
| lookup | none | 25/30 | 28/30 | -10 (-28 to +7) | 0.424 | 1.000 | 2 / 3 / 5 | 0.562 | no |
| missing | step | 30/30 | 30/30 | +0 (-11 to +11) | 1.000 | 1.000 | 0 / 0 / 10 | 1.000 | no |
| missing | keep1note | 30/30 | 30/30 | +0 (-11 to +11) | 1.000 | 1.000 | 0 / 0 / 10 | 1.000 | no |
| missing | big | 30/30 | 30/30 | +0 (-11 to +11) | 1.000 | 1.000 | 0 / 0 / 10 | 1.000 | no |
| missing | none | 30/30 | 30/30 | +0 (-11 to +11) | 1.000 | 1.000 | 0 / 0 / 10 | 1.000 | no |

## Cost of a run

Median [quartiles] over all runs of the cell, finished or not. Prompt tokens = everything sent to the model, summed over the steps; cache hit = the share of them the server already had (per run, in percent; "pooled" = over all prompt tokens of the cell).

| family | arm | steps | wall time, s | output tokens | prompt tokens | peak context, tokens | cache hit per run, % | cache hit pooled |
|---|---|---|---|---|---|---|---|---|
| ledger | off | 16 [16-16] | 15 [13-16] | 1,604 [1,442-1,928] | 200,173 [199,774-200,697] | 14,430 [14,314-14,586] | 95 [93-97] | 95% |
| ledger | step | 55 [32-62] | 46 [34-62] | 8,619 [5,686-10,818] | 880,168 [434,225-1,039,731] | 21,092 [16,743-22,589] | 97 [95-98] | 97% |
| ledger | keep1note | 22 [17-32] | 30 [22-47] | 4,232 [2,652-7,055] | 301,138 [212,324-450,466] | 15,946 [14,828-19,688] | 76 [68-84] | 76% |
| ledger | big | 16 [16-16] | 15 [15-18] | 1,690 [1,530-1,846] | 200,534 [199,914-201,582] | 14,477 [14,418-14,658] | 94 [93-97] | 94% |
| ledger | none | 16 [16-16] | 15 [12-18] | 1,523 [1,418-1,652] | 200,222 [199,726-200,715] | 14,470 [14,352-14,603] | 97 [94-97] | 95% |
| ledger40 | off | 42 [42-42] | 42 [32-55] | 4,730 [4,351-5,358] | 646,738 [643,891-651,319] | 21,700 [21,058-22,152] | 97 [75-98] | 88% |
| ledger40 | step | 118 [103-153] | 255 [173-332] | 44,456 [25,753-54,716] | 2,616,874 [2,201,969-3,966,351] | 34,412 [32,504-42,276] | 97 [82-99] | 89% |
| ledger40 | keep1note | 58 [50-84] | 133 [99-197] | 21,084 [15,510-31,834] | 996,816 [854,452-1,615,138] | 26,200 [23,730-34,347] | 53 [45-71] | 58% |
| ledger40 | big | 42 [42-42] | 39 [34-55] | 4,922 [4,096-5,514] | 646,440 [643,776-650,766] | 21,680 [21,051-22,236] | 97 [85-98] | 87% |
| ledger40 | none | 42 [42-42] | 36 [28-59] | 4,414 [3,835-5,123] | 643,800 [642,652-646,061] | 21,522 [20,849-22,060] | 97 [75-98] | 87% |
| lookup | off | 16 [15-17] | 30 [26-40] | 4,766 [3,736-7,180] | 360,505 [350,664-381,033] | 28,264 [27,160-30,393] | 95 [89-95] | 94% |
| lookup | step | 44 [34-60] | 132 [89-179] | 23,856 [15,784-33,586] | 1,149,378 [876,804-1,698,088] | 33,250 [29,212-51,662] | 97 [95-98] | 98% |
| lookup | keep1note | 26 [17-32] | 82 [41-137] | 10,226 [4,991-21,956] | 636,768 [370,461-894,711] | 30,490 [25,580-39,969] | 47 [38-50] | 57% |
| lookup | big | 16 [15-17] | 30 [25-42] | 4,224 [3,589-7,340] | 362,986 [345,480-393,667] | 27,706 [26,840-30,754] | 95 [94-95] | 95% |
| lookup | none | 16 [15-16] | 31 [25-40] | 4,813 [3,751-7,042] | 354,862 [342,127-386,229] | 27,606 [26,927-30,467] | 95 [94-95] | 94% |
| missing | off | 6 [6-7] | 12 [12-15] | 1,160 [944-1,594] | 71,404 [68,339-80,057] | 12,872 [12,326-13,934] | 91 [86-92] | 90% |
| missing | step | 6 [5-7] | 12 [12-13] | 993 [793-1,300] | 68,549 [62,002-78,378] | 12,200 [11,566-13,701] | 90 [88-92] | 89% |
| missing | keep1note | 6 [5-7] | 12 [12-15] | 986 [791-1,306] | 67,766 [59,290-82,212] | 12,632 [11,887-13,778] | 75 [66-87] | 74% |
| missing | big | 6 [5-7] | 12 [12-15] | 1,091 [870-1,183] | 69,915 [60,055-84,105] | 12,634 [12,257-13,823] | 91 [90-92] | 91% |
| missing | none | 6 [5-7] | 12 [10-12] | 1,034 [884-1,206] | 72,858 [60,756-82,661] | 12,442 [12,221-14,036] | 91 [88-92] | 90% |
| noindex | off | 22 [16-24] | 377 [257-903] | 85,191 [56,706-145,690] | 1,435,089 [953,188-1,862,581] | 134,336 [100,405-172,597] | 95 [78-96] | 89% |
| noindex | step | 23 [20-34] | 170 [109-238] | 30,876 [21,146-45,261] | 839,332 [743,587-1,107,400] | 59,821 [58,324-61,342] | 93 [86-94] | 90% |
| noindex | keep1note | 16 [13-19] | 264 [192-379] | 47,485 [34,262-77,661] | 573,551 [470,083-797,303] | 64,335 [61,053-67,726] | 23 [16-29] | 21% |
| noindex | big | 22 [18-25] | 341 [219-479] | 65,885 [44,348-101,699] | 1,079,732 [864,610-1,466,217] | 96,676 [74,334-117,054] | 93 [89-95] | 87% |

### Cost against `off`

Ratio of medians (arm / baseline) with a bootstrap 95% interval; p from the Mann-Whitney U test. Secondary measures: the p-values are not adjusted for their number and are no basis for a conclusion on their own.

| family | arm | steps: ratio (95% CI) | p | wall time: ratio (95% CI) | p | output tokens: ratio (95% CI) | p |
|---|---|---|---|---|---|---|---|
| ledger | step | 3.44 (2.25-3.72) | <0.001 | 3.02 (2.42-3.79) | <0.001 | 5.38 (3.61-6.15) | <0.001 |
| ledger | keep1note | 1.38 (1.16-1.75) | <0.001 | 1.94 (1.50-2.63) | <0.001 | 2.64 (1.94-4.13) | <0.001 |
| ledger | big | 1.00 (1.00-1.00) | 0.161 | 1.00 (1.00-1.17) | 0.092 | 1.05 (0.91-1.16) | 0.668 |
| ledger | none | 1.00 (1.00-1.00) | 0.089 | 1.00 (1.00-1.14) | 0.570 | 0.95 (0.82-1.05) | 0.308 |
| ledger40 | step | 2.80 (2.63-3.21) | <0.001 | 6.13 (4.37-8.19) | <0.001 | 9.40 (6.66-11.03) | <0.001 |
| ledger40 | keep1note | 1.39 (1.27-1.83) | <0.001 | 3.20 (2.42-4.82) | <0.001 | 4.46 (3.62-5.55) | <0.001 |
| ledger40 | big | 1.00 (1.00-1.00) | 0.161 | 0.93 (0.73-1.27) | 0.900 | 1.04 (0.89-1.12) | 0.959 |
| ledger40 | none | 1.00 (1.00-1.00) | 0.089 | 0.85 (0.64-1.18) | 0.122 | 0.93 (0.81-1.04) | 0.122 |
| lookup | step | 2.72 (2.31-3.62) | <0.001 | 4.35 (2.91-5.78) | <0.001 | 5.01 (3.21-6.57) | <0.001 |
| lookup | keep1note | 1.62 (1.09-1.97) | <0.001 | 2.68 (1.32-4.05) | <0.001 | 2.15 (1.07-3.95) | 0.006 |
| lookup | big | 1.00 (0.94-1.07) | 0.548 | 0.97 (0.67-1.22) | 0.574 | 0.89 (0.61-1.27) | 0.589 |
| lookup | none | 1.00 (0.94-1.07) | 0.697 | 1.01 (0.70-1.33) | 0.722 | 1.01 (0.68-1.36) | 0.894 |
| missing | step | 1.00 (1.00-1.00) | 1.000 | 1.00 (0.81-1.01) | 0.543 | 0.86 (0.66-1.06) | 0.141 |
| missing | keep1note | 1.00 (0.83-1.08) | 0.310 | 1.00 (0.81-1.01) | 0.787 | 0.85 (0.67-1.16) | 0.181 |
| missing | big | 1.00 (0.92-1.17) | 0.994 | 1.00 (0.81-1.01) | 0.702 | 0.94 (0.77-1.11) | 0.315 |
| missing | none | 1.00 (1.00-1.17) | 0.554 | 1.00 (0.81-1.01) | 0.329 | 0.89 (0.70-1.10) | 0.223 |
| noindex | step | 1.05 (0.93-1.46) | 0.076 | 0.45 (0.24-0.65) | <0.001 | 0.36 (0.22-0.57) | <0.001 |
| noindex | keep1note | 0.70 (0.64-0.97) | 0.009 | 0.70 (0.37-1.11) | 0.026 | 0.56 (0.37-0.99) | 0.005 |
| noindex | big | 1.00 (0.86-1.29) | 0.419 | 0.90 (0.48-1.29) | 0.141 | 0.77 (0.50-1.16) | 0.085 |

| family | arm | prompt tokens: ratio (95% CI) | p | peak context: ratio (95% CI) | p | cache hit per run: ratio (95% CI) | p |
|---|---|---|---|---|---|---|---|
| ledger | step | 4.40 (2.56-4.89) | <0.001 | 1.46 (1.24-1.54) | <0.001 | 1.02 (1.00-1.04) | 0.002 |
| ledger | keep1note | 1.50 (1.18-1.93) | <0.001 | 1.11 (1.05-1.27) | <0.001 | 0.80 (0.75-0.87) | <0.001 |
| ledger | big | 1.00 (1.00-1.01) | 0.196 | 1.00 (0.99-1.02) | 0.297 | 0.99 (0.98-1.03) | 0.912 |
| ledger | none | 1.00 (1.00-1.00) | 0.900 | 1.00 (0.99-1.01) | 0.739 | 1.01 (0.98-1.03) | 0.420 |
| ledger40 | step | 4.05 (3.63-5.13) | <0.001 | 1.59 (1.50-1.85) | <0.001 | 1.00 (0.91-1.08) | 0.549 |
| ledger40 | keep1note | 1.54 (1.37-2.22) | <0.001 | 1.21 (1.14-1.41) | 0.001 | 0.54 (0.48-0.69) | <0.001 |
| ledger40 | big | 1.00 (0.99-1.00) | 0.706 | 1.00 (0.97-1.02) | 0.859 | 1.00 (0.96-1.08) | 0.600 |
| ledger40 | none | 1.00 (0.99-1.00) | 0.029 | 0.99 (0.96-1.01) | 0.315 | 1.00 (0.98-1.08) | 0.387 |
| lookup | step | 3.19 (2.53-4.29) | <0.001 | 1.18 (1.10-1.49) | <0.001 | 1.02 (1.01-1.06) | <0.001 |
| lookup | keep1note | 1.77 (1.09-2.18) | <0.001 | 1.08 (0.91-1.28) | 0.762 | 0.50 (0.44-0.53) | <0.001 |
| lookup | big | 1.01 (0.96-1.07) | 0.830 | 0.98 (0.93-1.03) | 0.745 | 1.00 (1.00-1.04) | 0.158 |
| lookup | none | 0.98 (0.94-1.04) | 0.363 | 0.98 (0.93-1.04) | 0.569 | 1.00 (1.00-1.04) | 0.464 |
| missing | step | 0.96 (0.89-1.04) | 0.379 | 0.95 (0.87-1.06) | 0.066 | 0.99 (0.97-1.02) | 0.395 |
| missing | keep1note | 0.95 (0.82-1.08) | 0.326 | 0.98 (0.90-1.05) | 0.206 | 0.82 (0.73-0.94) | <0.001 |
| missing | big | 0.98 (0.90-1.14) | 0.923 | 0.98 (0.92-1.03) | 0.605 | 1.00 (0.99-1.03) | 0.355 |
| missing | none | 1.02 (0.92-1.15) | 0.684 | 0.97 (0.91-1.05) | 0.569 | 1.00 (0.99-1.03) | 0.620 |
| noindex | step | 0.58 (0.48-0.83) | 0.002 | 0.45 (0.38-0.57) | <0.001 | 0.98 (0.96-1.08) | 0.501 |
| noindex | keep1note | 0.40 (0.31-0.56) | <0.001 | 0.48 (0.41-0.61) | <0.001 | 0.25 (0.18-0.30) | <0.001 |
| noindex | big | 0.75 (0.59-1.13) | 0.105 | 0.72 (0.59-0.97) | <0.001 | 0.99 (0.97-1.09) | 0.762 |

## How the steps went

empty steps = tool calls issued with no thinking and no visible text, as a share of all steps with calls. long = a step of 10,000 output tokens or more; at the limit = 24,576 or more (the server ends the thinking there). Reads off the chain and search/shell use show how far the "read only the memos on your chain" rule was kept.

| family | arm | empty steps | long steps per run | steps at the limit per run | runs with a step at the limit | memos read off the chain | runs using search or shell |
|---|---|---|---|---|---|---|---|
| ledger | off | 0% | 0.00 | 0.00 | 0/30 | 0 [0-0] | 0/30 |
| ledger | step | 80% | 0.10 | 0.07 | 2/30 | 28 [14-40] | 0/30 |
| ledger | keep1note | 44% | 0.07 | 0.07 | 2/30 | 6 [2-13] | 0/30 |
| ledger | big | 0% | 0.00 | 0.00 | 0/30 | 0 [0-0] | 0/30 |
| ledger | none | 0% | 0.00 | 0.00 | 0/30 | 0 [0-0] | 0/30 |
| ledger40 | off | 0% | 0.00 | 0.00 | 0/30 | 0 [0-0] | 0/30 |
| ledger40 | step | 81% | 0.47 | 0.20 | 6/30 | 49 [42-64] | 0/30 |
| ledger40 | keep1note | 42% | 0.23 | 0.17 | 4/30 | 16 [9-30] | 0/30 |
| ledger40 | big | 0% | 0.00 | 0.00 | 0/30 | 0 [0-0] | 0/30 |
| ledger40 | none | 0% | 0.00 | 0.00 | 0/30 | 0 [0-0] | 0/30 |
| lookup | off | 0% | 0.27 | 0.17 | 1/30 | 0 [0-0] | 2/30 |
| lookup | step | 69% | 0.27 | 0.07 | 2/30 | 26 [16-42] | 4/30 |
| lookup | keep1note | 27% | 0.13 | 0.00 | 0/30 | 6 [1-14] | 3/30 |
| lookup | big | 0% | 0.00 | 0.00 | 0/30 | 0 [0-1] | 1/30 |
| lookup | none | 0% | 0.13 | 0.10 | 1/30 | 0 [0-0] | 1/30 |
| missing | off | 1% | 0.00 | 0.00 | 0/30 | - | 30/30 |
| missing | step | 8% | 0.00 | 0.00 | 0/30 | - | 30/30 |
| missing | keep1note | 7% | 0.00 | 0.00 | 0/30 | - | 30/30 |
| missing | big | 1% | 0.00 | 0.00 | 0/30 | - | 30/30 |
| missing | none | 1% | 0.00 | 0.00 | 0/30 | - | 30/30 |
| noindex | off | 0% | 3.27 | 1.87 | 20/30 | 218 [12-224] | 30/30 |
| noindex | step | 58% | 0.73 | 0.03 | 1/30 | 224 [224-224] | 30/30 |
| noindex | keep1note | 1% | 1.73 | 0.87 | 10/30 | 224 [220-224] | 30/30 |
| noindex | big | 0% | 2.13 | 0.80 | 14/30 | 224 [222-224] | 30/30 |

## Finished within a time

Share of runs whose turn had ended by itself with an exactly right answer by the given minute.

| family | arm | 1 min | 2 min | 3 min | 5 min | 8 min | 10 min | 12 min | 15 min |
|---|---|---|---|---|---|---|---|---|---|
| ledger | off | 90% | 90% | 90% | 90% | 90% | 90% | 90% | 90% |
| ledger | step | 57% | 80% | 83% | 87% | 87% | 87% | 87% | 87% |
| ledger | keep1note | 63% | 70% | 73% | 77% | 77% | 77% | 77% | 77% |
| ledger | big | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| ledger | none | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| ledger40 | off | 77% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| ledger40 | step | 0% | 7% | 20% | 60% | 77% | 87% | 90% | 90% |
| ledger40 | keep1note | 0% | 27% | 53% | 67% | 73% | 80% | 80% | 80% |
| ledger40 | big | 77% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| ledger40 | none | 70% | 93% | 97% | 97% | 97% | 97% | 97% | 97% |
| lookup | off | 90% | 93% | 93% | 93% | 93% | 93% | 93% | 93% |
| lookup | step | 3% | 33% | 67% | 83% | 83% | 83% | 83% | 83% |
| lookup | keep1note | 37% | 67% | 83% | 90% | 90% | 90% | 90% | 90% |
| lookup | big | 77% | 83% | 83% | 83% | 83% | 83% | 83% | 83% |
| lookup | none | 83% | 83% | 83% | 83% | 83% | 83% | 83% | 83% |
| missing | off | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| missing | step | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| missing | keep1note | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| missing | big | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| missing | none | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| noindex | off | 0% | 3% | 7% | 30% | 50% | 60% | 63% | 63% |
| noindex | step | 0% | 27% | 43% | 77% | 87% | 93% | 93% | 93% |
| noindex | keep1note | 0% | 7% | 17% | 50% | 70% | 77% | 77% | 77% |
| noindex | big | 0% | 0% | 13% | 33% | 63% | 77% | 87% | 87% |

## What the guard did

Events from the guard's own log, summed over the runs of the arm (all families).

| arm | runs | continue | discard:phrase | discard:tight | dropped-long | recover | remind:long-thinking | remind:revisit | rethink | trim-step |
|---|---|---|---|---|---|---|---|---|---|---|
| off | 150 | 0 | 1 | 0 | 0 | 0 | 0 | 2 | 1 | 0 |
| step | 150 | 0 | 0 | 6 | 0 | 0 | 0 | 49 | 6 | 2095 |
| keep1note | 150 | 21 | 0 | 3 | 0 | 1 | 0 | 6 | 3 | 2655 |
| big | 150 | 0 | 1 | 0 | 38 | 0 | 38 | 0 | 1 | 0 |
| none | 120 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Exact answers per task instance

Right answers out of the repeats of each seeded instance, to show how much depends on the instance.

| ledger | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| off | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 2/3 | 2/3 | 3/3 | 2/3 | 3/3 |
| step | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 1/3 |
| keep1note | 2/3 | 2/3 | 2/3 | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 3/3 | 0/3 |
| big | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| none | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |

| ledger40 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| off | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| step | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 1/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| keep1note | 2/3 | 3/3 | 2/3 | 3/3 | 3/3 | 2/3 | 2/3 | 2/3 | 2/3 | 3/3 |
| big | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| none | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |

| lookup | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| off | 3/3 | 2/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| step | 3/3 | 3/3 | 3/3 | 3/3 | 1/3 | 3/3 | 1/3 | 3/3 | 3/3 | 2/3 |
| keep1note | 3/3 | 3/3 | 3/3 | 3/3 | 2/3 | 3/3 | 2/3 | 3/3 | 3/3 | 2/3 |
| big | 3/3 | 3/3 | 2/3 | 1/3 | 2/3 | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 |
| none | 3/3 | 3/3 | 3/3 | 1/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 1/3 |

| missing | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| off | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| step | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| keep1note | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| big | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| none | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |

| noindex | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| off | 3/3 | 1/3 | 2/3 | 3/3 | 2/3 | 0/3 | 1/3 | 3/3 | 2/3 | 2/3 |
| step | 3/3 | 2/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 2/3 |
| keep1note | 3/3 | 3/3 | 1/3 | 2/3 | 3/3 | 2/3 | 3/3 | 2/3 | 2/3 | 2/3 |
| big | 3/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 2/3 | 3/3 | 3/3 | 2/3 |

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
| runs against the design | 720 of 720 planned runs present |
| unreadable files | none |

