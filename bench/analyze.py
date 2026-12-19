# Tables for a finished benchmark: one row per task family and arm, with intervals and tests.
# Standard library only, so the numbers can be recomputed anywhere.
#
#   python analyze.py <results-dir> [more results-dirs ...] [--baseline off] [--arms off,step,...]
#                     [--families ledger,...] [--primary noindex] [--fresh 6-10]
#                     [--out report.md] [--json summary.json]
#   python analyze.py --selftest
#
# <results-dir> holds runs/<arm>/<task>__s<n>.json as written by longtask_bench.mjs. Several
# folders are pooled (same arm names are the same arm).
#
# Fixed before the main run was started:
#   primary endpoint   exact = answer.json is exactly right when the run ends, however it ended (turn end,
#                      time limit, ended by the guard, error): a run that wrote a right answer and then ran
#                      into the time limit counts as exact. Every run counts in the denominator.
#   comparison         each arm against --baseline within a family, two tests:
#                        by run       Fisher's exact test, two-sided, on all runs of the two cells.
#                                     Primary comparisons (the families given with --primary) are
#                                     Holm-adjusted among themselves, all other families among themselves.
#                        by instance  the repeats of one task instance are not independent, so the
#                                     same comparison is made on the instances: for each instance the
#                                     share of exact runs in the arm minus that in the baseline, and
#                                     an exact two-sided sign-flip (permutation) test of "the mean
#                                     difference is zero".
#                      A difference is called established only when the Holm-adjusted p by run and
#                      the p by instance are both below 0.05 and point the same way.
#                      --fresh a-b shows the primary comparisons again on task instances a..b only
#                      (those no pilot run had used); with five instances no test by instance can
#                      reach 0.05, so that table only shows whether the direction holds. With --fresh
#                      the primary table gives a final verdict instead of yes/no:
#                        established      both tests pass, same direction, and the difference by run on
#                                         instances a..b is not zero and has the same sign
#                        undetermined     both tests pass, but on a..b the difference is zero or opposite
#                        not established  otherwise
#   intervals          Wilson 95% for a rate; Newcombe 95% for a difference of two rates;
#                      percentile bootstrap 95% (5000 resamples, fixed seed) for a ratio of medians,
#                      not given ('-') when a resampled baseline median is 0 or a side has under 2 runs
#   design check       the runs present are checked against the manifests (arms x tasks x repeats);
#                      missing or unreadable records and unequal cells in one table are warned about
#   secondary          steps, wall time, output tokens, prompt tokens processed, peak context and
#                      cache hit per run: medians, ratio of medians, the Mann-Whitney U test (normal
#                      approximation with tie correction). Descriptive: not adjusted for their number.
import glob, json, math, os, random, statistics, sys
from collections import Counter, defaultdict


# ---- statistics --------------------------------------------------------------

def wilson(k, n, z=1.959964):
    if n == 0:
        return (0.0, 1.0)
    p = k / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return (max(0.0, centre - half), min(1.0, centre + half))


def newcombe(k1, n1, k2, n2):
    """95% interval for p1 - p2 (Newcombe 1998, method 10)."""
    p1, p2 = k1 / n1, k2 / n2
    l1, u1 = wilson(k1, n1)
    l2, u2 = wilson(k2, n2)
    d = p1 - p2
    return (d - math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2))


def fisher(a, b, c, d):
    """Two-sided Fisher exact p for the table [[a, b], [c, d]]: tables no more likely than the observed one."""
    row1, row2, col1, n = a + b, c + d, a + c, a + b + c + d
    if n == 0:
        return 1.0
    def prob(x):
        return math.comb(row1, x) * math.comb(row2, col1 - x) / math.comb(n, col1)
    observed = prob(a)
    low, high = max(0, col1 - row2), min(row1, col1)
    return min(1.0, sum(p for p in (prob(x) for x in range(low, high + 1)) if p <= observed * (1 + 1e-9)))


def mann_whitney(xs, ys):
    """Two-sided p, normal approximation with tie and continuity correction. None when a sample is empty."""
    n1, n2 = len(xs), len(ys)
    if n1 == 0 or n2 == 0:
        return None
    ranked = sorted([(v, 0) for v in xs] + [(v, 1) for v in ys])
    ranks, ties, i = [0.0] * len(ranked), 0.0, 0
    while i < len(ranked):
        j = i
        while j + 1 < len(ranked) and ranked[j + 1][0] == ranked[i][0]:
            j += 1
        for k in range(i, j + 1):
            ranks[k] = (i + j) / 2 + 1
        t = j - i + 1
        ties += t ** 3 - t
        i = j + 1
    r1 = sum(rank for rank, (_, group) in zip(ranks, ranked) if group == 0)
    u = r1 - n1 * (n1 + 1) / 2
    n = n1 + n2
    var = n1 * n2 / 12 * ((n + 1) - ties / (n * (n - 1)))
    if var <= 0:
        return 1.0
    z = (abs(u - n1 * n2 / 2) - 0.5) / math.sqrt(var)
    return max(0.0, min(1.0, math.erfc(max(z, 0.0) / math.sqrt(2))))


def median_ratio_ci(xs, ys, seed=20261218, rounds=5000):
    """median(xs) / median(ys) with a percentile bootstrap interval. None when either side has fewer
    than 2 values or when the baseline median is 0 in the data or in any resample (the ratio, and so
    the interval's upper end, has no bound then)."""
    if len(xs) < 2 or len(ys) < 2 or statistics.median(ys) == 0:
        return None
    rnd = random.Random(seed)
    ratios = []
    for _ in range(rounds):
        b = statistics.median(rnd.choices(ys, k=len(ys)))
        if not b:
            return None
        ratios.append(statistics.median(rnd.choices(xs, k=len(xs))) / b)
    ratios.sort()
    return (statistics.median(xs) / statistics.median(ys), ratios[int(0.025 * len(ratios))], ratios[min(len(ratios) - 1, int(0.975 * len(ratios)))])


def sign_flip(diffs, seed=20261218, samples=200000):
    """Two-sided p for "the mean of the paired differences is zero": the share of sign assignments
    whose sum is at least as far from zero as the observed one. Exact up to 20 non-zero differences,
    sampled (fixed seed) beyond. Pairs without a difference say nothing either way and are left out."""
    d = [x for x in diffs if abs(x) > 1e-12]
    if not d:
        return 1.0
    observed = abs(sum(d)) - 1e-9
    if len(d) <= 20:
        hits = sum(1 for mask in range(1 << len(d)) if abs(sum(x if mask >> i & 1 else -x for i, x in enumerate(d))) >= observed)
        return hits / (1 << len(d))
    rnd = random.Random(seed)
    hits = sum(1 for _ in range(samples) if abs(sum(x if rnd.random() < 0.5 else -x for x in d)) >= observed)
    return (hits + 1) / (samples + 1)


def holm(pvalues):
    """Holm-adjusted p-values, in the order given."""
    order = sorted(range(len(pvalues)), key=lambda i: pvalues[i])
    adjusted, running = [0.0] * len(pvalues), 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (len(pvalues) - rank) * pvalues[i]))
        adjusted[i] = running
    return adjusted


def final_verdict(established, diff, fresh_diff):
    """The primary verdict when --fresh is given. established: both tests passed in the same direction;
    diff: difference by run on all instances; fresh_diff: the same on the fresh instances (None = no runs)."""
    if not established:
        return 'not established'
    if fresh_diff is not None and abs(fresh_diff) > 1e-12 and fresh_diff * diff > 0:
        return 'established'
    return 'undetermined'


def quartiles(values):
    if not values:
        return (None, None, None)
    if len(values) == 1:
        return (values[0], values[0], values[0])
    q = statistics.quantiles(values, n=4, method='inclusive')
    return (q[1], q[0], q[2])


def selftest():
    assert abs(fisher(1, 9, 11, 3) - 0.002759) < 1e-5, fisher(1, 9, 11, 3)          # R: fisher.test(matrix(c(1,11,9,3),2))
    assert abs(fisher(3, 0, 0, 3) - 0.1) < 1e-12
    assert fisher(5, 5, 5, 5) == 1.0
    lo, hi = wilson(15, 20)
    assert abs(lo - 0.5313) < 1e-3 and abs(hi - 0.8881) < 1e-3, (lo, hi)
    assert wilson(0, 10)[0] == 0.0 and abs(wilson(0, 10)[1] - 0.2775) < 1e-3
    lo, hi = newcombe(56, 70, 48, 80)                                               # Newcombe 1998, example
    assert abs(lo - 0.0524) < 2e-3 and abs(hi - 0.3339) < 2e-3, (lo, hi)
    p = mann_whitney([1, 2, 3, 4, 5], [6, 7, 8, 9, 10])
    assert abs(p - 0.0122) < 1e-3, p                                                # normal approximation with continuity correction
    assert mann_whitney([1, 2, 3], [1, 2, 3]) > 0.9
    adjusted = holm([0.01, 0.04, 0.03])
    assert all(abs(a - b) < 1e-12 for a, b in zip(adjusted, [0.03, 0.06, 0.06])), adjusted
    assert quartiles([1, 2, 3, 4, 5]) == (3, 2, 4)
    assert sign_flip([]) == 1.0 and sign_flip([0, 0]) == 1.0
    assert sign_flip([1] * 6) == 2 / 64 and sign_flip([0, 0] + [1 / 3] * 6) == 2 / 64      # R: 2 * 0.5^6
    assert sign_flip([1, 1, 1, -1]) == 10 / 16                                          # sums 4, 2 x4, 0 x6, -2 x4, -4
    assert sign_flip([1] * 4) == 2 / 16                                                 # four instances cannot reach 0.05
    assert abs(sign_flip([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) - 2 / 1024) < 1e-12
    # ratio of medians: no interval when a resampled baseline median can be 0, or a side has one value
    assert median_ratio_ci([5, 6, 7], [0, 0, 0, 0, 1, 1, 1, 1, 1]) is None          # baseline median 1, but 0 in resamples
    assert median_ratio_ci([10] * 29 + [400], [0] * 14 + [5] * 16) is None
    assert median_ratio_ci([3], [2]) is None and median_ratio_ci([3, 4], [2]) is None and median_ratio_ci([], [1, 2]) is None
    assert median_ratio_ci([1, 2], [0, 0]) is None
    r = median_ratio_ci([10, 12, 14, 16, 18], [5, 6, 7, 8, 9])
    assert r[0] == 2.0 and r[1] <= r[0] <= r[2] and r == median_ratio_ci([10, 12, 14, 16, 18], [5, 6, 7, 8, 9]), r   # fixed seed
    # final verdict with --fresh
    assert final_verdict(True, 0.3, 0.2) == 'established' and final_verdict(True, -0.3, -0.1) == 'established'
    assert final_verdict(True, 0.3, 0.0) == 'undetermined' and final_verdict(True, 0.3, -0.1) == 'undetermined'
    assert final_verdict(True, 0.3, None) == 'undetermined'
    assert final_verdict(False, 0.3, 0.2) == 'not established' and final_verdict(False, 0.0, 0.0) == 'not established'
    run = {'task': 'ledger_1', 'arm': 'big', 'sample': 0, 'final': 'error', 'error': 'LOOP_GUARD_LOOP_IGNORED', 'guardEvents': {'stop:loop-ignored': 1, 'remind:final': 1}}
    assert facts(run)['final'] == 'guard'
    assert facts({**run, 'error': 'LOOP_GUARD_STEP_BUDGET'})['final'] == 'guard'
    assert facts({**run, 'final': 'aborted', 'error': 'LOOP_GUARD_LOOP_IGNORED: loop guard: the turn was ended'})['final'] == 'guard'   # ended by cancel
    assert facts({**run, 'guardEvents': {}, 'error': 'PROVIDER_DOWN'})['final'] == 'error'
    assert facts({**run, 'error': 'LOOP_GUARD_REASONING_LOOP', 'guardEvents': {'give-up': 1}})['final'] == 'gave-up'
    assert facts({**run, 'final': 'timeout'})['final'] == 'timeout'                 # the time limit came first
    assert facts({**run, 'final': 'blocked', 'error': None, 'guardEvents': {}})['final'] == 'guard'   # before 0.6.0
    assert facts({**run, 'final': 'completed', 'error': None, 'guardEvents': {'remind:final': 1}})['final'] == 'finished'
    assert facts({**run, 'final': 'max-tokens', 'error': None, 'guardEvents': {}})['final'] == 'finished'   # cut once, went on, answered
    # a stop the guard logged and then withdrew (another guard's instruction came in) did not end the turn
    assert facts({**run, 'final': 'completed', 'error': None, 'guardEvents': {'stop:loop-ignored': 1, 'stop-withdrawn': 1}})['final'] == 'finished'
    print('selftest ok')


# ---- loading -----------------------------------------------------------------

def ending(final, error, events):
    """How a run ended, one of:
      finished  the turn ended by itself: 'completed', or 'max-tokens' (a response was cut by the
                output limit at some point; the host keeps that as the turn's reason even when the
                turn went on and gave its answer)
      timeout   the run's time limit
      guard     the guard ended the turn: the step limit, or reminders and a last warning ignored.
                The host reports error LOOP_GUARD_STEP_BUDGET / LOOP_GUARD_LOOP_IGNORED, or an abort
                whose cause names that code (a provider that retries every failure); versions
                before 0.6.0 ended such a turn as 'blocked'
      gave-up   the guard's watchdog discarded a response maxRethinks + 1 times in one step and
                let the failure through (error LOOP_GUARD_REASONING_LOOP and the like)
      error     anything else
    """
    final, error = final or 'none', str(error or '')
    if final in ('completed', 'max-tokens'):
        return 'finished'
    if final == 'timeout':
        return 'timeout'
    if final == 'blocked' or 'LOOP_GUARD_STEP_BUDGET' in error or 'LOOP_GUARD_LOOP_IGNORED' in error:
        return 'guard'
    if error.startswith('LOOP_GUARD_'):
        return 'gave-up'
    return 'error'


def load(folders):
    """The run records, and the files that could not be read as one (file, reason): those are listed
    in the report, not skipped silently."""
    runs, bad = [], []
    for folder in folders:
        for file in sorted(glob.glob(os.path.join(folder, 'runs', '*', '*.json'))):
            try:
                with open(file, encoding='utf-8') as f:
                    run = json.load(f)
                if not isinstance(run, dict) or not all(key in run for key in ('arm', 'task', 'sample')):
                    raise ValueError('no arm, task or sample')
            except Exception as e:
                bad.append((file, f'{type(e).__name__}: {e}'[:120]))
                continue
            run['_file'], run['_folder'] = file, folder
            runs.append(run)
    return runs, bad


def manifests(folder):
    """The manifests the runner wrote into a results folder (one per invocation): [(file, content)], [unreadable files]."""
    found, bad = [], []
    for file in sorted(glob.glob(os.path.join(folder, 'manifest-*.json'))):
        try:
            with open(file, encoding='utf-8') as f:
                found.append((file, json.load(f)))
        except Exception as e:
            bad.append((file, f'{type(e).__name__}: {e}'[:120]))
    return found, bad


def family_of(task):
    return task.rsplit('_', 1)[0]


def design(folders, arms, families):
    """The runs the manifests call for: {(folder, arm, task, sample)} over arms x tasks x repeats of
    every manifest, restricted to the arms and families reported; and the folders with no usable manifest."""
    expected, unchecked = set(), []
    for folder in folders:
        usable = False
        for _, m in manifests(folder)[0]:
            planned = m.get('arms')
            planned = list(planned) if isinstance(planned, (dict, list)) else []
            tasks, repeats = m.get('tasks') or [], m.get('repeats')
            if not planned or not isinstance(tasks, list) or not tasks or not isinstance(repeats, int):
                continue
            usable = True
            for arm in planned:
                for task in tasks:
                    if arm in arms and family_of(task) in families:
                        expected.update((folder, arm, task, sample) for sample in range(repeats))
        if not usable:
            unchecked.append(folder)
    return expected, unchecked


def facts(run):
    """The numbers of one run that the tables use."""
    steps = [s for s in run.get('stepLog', [])]
    usage = run.get('usage', {})
    prompt = sum(s[4] for s in steps)
    with_calls = [s for s in steps if s[2] > 0]
    events = run.get('guardEvents') or {}
    final = ending(run.get('final'), run.get('error'), events)
    return {
        'folder': run.get('_folder'), 'hasDsh': 'dsh' in run,
        'family': run.get('family') or family_of(run['task']), 'arm': run['arm'], 'task': run['task'], 'sample': run['sample'],
        'exact': bool((run.get('detail') or {}).get('exact')), 'score': run.get('score', 0.0),
        'final': final, 'seconds': run.get('seconds', 0.0), 'steps': run.get('steps', 0),
        'calls': run.get('toolCalls', 0), 'out': usage.get('outputTokens', 0), 'prompt': prompt,
        'uncached': sum(s[4] - s[5] for s in steps), 'cached': sum(s[5] for s in steps), 'peak': run.get('peakPrompt') or 0,
        'hit': sum(s[5] for s in steps) / prompt if prompt else None, 'dsh': run.get('dsh'),
        'empty': sum(1 for s in with_calls if s[0] == 0 and s[1] == 0), 'withCalls': len(with_calls),
        'long': sum(1 for s in steps if s[3] >= 10000), 'capped': sum(1 for s in steps if s[3] >= 24576),
        'offChain': run.get('offChainMemos'), 'search': run.get('usedSearchOrShell', 0), 'events': events,
        'answer': bool(run.get('answerWritten')),
    }


# ---- report ------------------------------------------------------------------

def pct(k, n):
    return f'{100 * k / n:.0f}%' if n else '-'


def fmt(value, digits=0):
    if value is None:
        return '-'
    if digits == 0:
        return f'{value:,.0f}'
    return f'{value:,.{digits}f}'


def med(values, digits=0):
    m, q1, q3 = quartiles(values)
    return '-' if m is None else f'{fmt(m, digits)} [{fmt(q1, digits)}-{fmt(q3, digits)}]'


def pval(p):
    if p is None:
        return '-'
    return '<0.001' if p < 0.001 else f'{p:.3f}'


def main(argv):
    if '--selftest' in argv:
        return selftest()
    opts, folders = {}, []
    i = 0
    while i < len(argv):
        if argv[i].startswith('--'):
            if argv[i][2:] not in ('baseline', 'arms', 'families', 'primary', 'fresh', 'out', 'json') or i + 1 >= len(argv):
                sys.exit('unknown option, or an option without its value: ' + argv[i])
            opts[argv[i][2:]] = argv[i + 1]
            i += 2
        else:
            folders.append(argv[i])
            i += 1
    loaded, unreadable = load(folders)
    rows = [facts(run) for run in loaded]
    if not rows:
        sys.exit('no runs found under ' + ', '.join(folders))
    # A name that matches nothing is an error, not an empty table: a mistyped --primary would
    # otherwise move the primary comparisons into the other table and change their adjustment.
    baseline = opts.get('baseline', 'off')
    have_arms, have_families = {r['arm'] for r in rows}, {r['family'] for r in rows}
    arms = opts['arms'].split(',') if 'arms' in opts else sorted(have_arms, key=lambda a: (a != baseline, a))
    families = opts['families'].split(',') if 'families' in opts else sorted(have_families)
    primary = [family for family in opts.get('primary', '').split(',') if family]
    for what, names, known in (('arm', arms + [baseline], have_arms), ('family', families, have_families), ('--primary family', primary, set(families))):
        missing = [name for name in names if name not in known]
        if missing:
            sys.exit(f'no runs of {what} {", ".join(missing)} (have: {", ".join(sorted(known))})')
    if 'fresh' in opts and not primary:
        sys.exit('--fresh needs --primary')
    if baseline not in arms:
        sys.exit(f'the baseline arm {baseline} is not among --arms')
    # Folders whose records carry a host version at all (older pilots have no such field): there a run
    # without one counts as 'unknown', so that it cannot hide next to a known version.
    dsh_folders = {r['folder'] for r in rows if r['hasDsh']}
    rows = [r for r in rows if r['arm'] in arms and r['family'] in families]
    cell = defaultdict(list)
    for r in rows:
        cell[(r['family'], r['arm'])].append(r)
    out, summary = [], {'baseline': baseline, 'cells': {}, 'comparisons': []}
    w = out.append
    top = []        # warnings, placed at the top of the report once everything is known

    w(f'Runs: {len(rows)} in {", ".join(os.path.basename(os.path.normpath(f)) for f in folders)}. Baseline arm: `{baseline}`.')
    w('')
    at_top = len(out)

    # Missing records: the runs the manifests call for (arms x tasks x repeats) against those present.
    expected, unchecked = design(folders, arms, families)
    present = {(r['folder'], r['arm'], r['task'], r['sample']) for r in rows}
    missing = expected - present
    planned, have = Counter(), Counter()
    for folder, arm, task, sample in expected:
        planned[(family_of(task), arm)] += 1
        have[(family_of(task), arm)] += (folder, arm, task, sample) in present
    short = [f'{family}/{arm} {have[(family, arm)]} of {planned[(family, arm)]}' for family in families for arm in arms
             if planned[(family, arm)] and have[(family, arm)] < planned[(family, arm)]]
    if missing:
        top.append(f'**WARNING: {len(missing)} of the {len(expected)} runs the manifests call for have no readable record. '
                   f'Cells with fewer runs than planned: {", ".join(short)}. The tables below use only the runs present.**')
    if unchecked:
        top.append(f'The runs could not be checked against the design for {", ".join(os.path.basename(os.path.normpath(f)) for f in unchecked)}: no manifest found.')

    # What the runs were made with, from the manifest each invocation of the runner wrote and from
    # the host version each run recorded. Everything must be one value for the arms to be comparable.
    made = defaultdict(set)
    for folder in folders:
        found, bad = manifests(folder)
        unreadable += bad
        for file, m in found:
            made['manifests'].add(os.path.basename(file))
            for name, value in (('host (DSH)', m.get('dsh')), ('plugin', (m.get('plugin') or {}).get('sha256')), ('runner', (m.get('runner') or {}).get('sha256')),
                                ('grader', (m.get('runner') or {}).get('grader')), ('task set', (m.get('set') or {}).get('sha256')),
                                ('base overlay', (m.get('base') or {}).get('sha256')), ('model', (m.get('server') or {}).get('model')), ('node', m.get('node')),
                                ('time limit, min', m.get('timeoutMinutes')), ('workers', m.get('workers'))):
                made[name].add(str(value))
    for r in rows:
        if r['dsh']:
            made['host (DSH), per run'].add(str(r['dsh']))
        elif r['folder'] in dsh_folders:
            made['host (DSH), per run'].add('unknown')
    mixed = [name for name, values in made.items() if name != 'manifests' and len(values) > 1]
    summary['madeWith'] = {name: sorted(values) for name, values in made.items()}
    summary['design'] = {'expected': len(expected), 'missing': len(missing), 'short': short, 'unchecked': unchecked,
                         'unreadable': [file for file, _ in unreadable]}
    if unreadable:
        top.insert(0, f'**WARNING: {len(unreadable)} file(s) could not be read and are left out (listed under "Made with").**')
    if mixed:
        top.append(f'**WARNING: the runs were not all made with the same {", ".join(mixed)} (see "Made with" at the end). Arms run under different conditions cannot be compared.**')
    w('## Outcome')
    w('')
    w('exact = answer.json exactly right when the run ended, however it ended: a run that wrote a right answer and then ran into the time limit, was ended by the guard or failed counts as exact ("exact but not finished" shows how many). Every run counts in the denominator. Interval: Wilson 95%. '
      'A run is "finished" when its turn ended by itself (also when a response was cut by the output limit on the way and the turn went on to its answer). Otherwise it ran into the time limit, was ended by the guard (step limit, or reminders and a last warning ignored), ended because the guard\'s watchdog gave up on a step after its retries, or failed with another error.')
    w('')
    w('| family | arm | runs | exact | exact rate (95% CI) | exact but not finished | mean score | finished | time limit | ended by guard | watchdog gave up | other error |')
    w('|---|---|---|---|---|---|---|---|---|---|---|---|')
    for family in families:
        for arm in arms:
            rs = cell.get((family, arm), [])
            if not rs:
                continue
            n, k = len(rs), sum(r['exact'] for r in rs)
            lo, hi = wilson(k, n)
            finals = Counter(r['final'] for r in rs)
            other = n - finals['finished'] - finals['timeout'] - finals['guard'] - finals['gave-up']
            unfinished = sum(1 for r in rs if r['exact'] and r['final'] != 'finished')
            w(f'| {family} | {arm} | {n} | {k} | {pct(k, n)} ({100 * lo:.0f}-{100 * hi:.0f}) | {unfinished} | {statistics.mean(r["score"] for r in rs):.2f} | '
              f'{finals["finished"]} | {finals["timeout"]} | {finals["guard"]} | {finals["gave-up"]} | {other} |')
            summary['cells'][f'{family}/{arm}'] = {
                'n': n, 'exact': k, 'exactNotFinished': unfinished, 'ci': [lo, hi], 'finals': dict(finals),
                'median': {field: quartiles([r[field] for r in rs])[0] for field in ('steps', 'seconds', 'out', 'prompt', 'peak')},
                'cacheHit': sum(r['cached'] for r in rs) / max(1, sum(r['prompt'] for r in rs)),
                'emptySteps': sum(r['empty'] for r in rs) / max(1, sum(r['withCalls'] for r in rs)),
            }
    w('')

    def compare(subset, chosen):
        """Each arm against the baseline on the exact rate, for the given families; Holm over the rows returned."""
        found = []
        for family in chosen:
            base = [r for r in subset if r['family'] == family and r['arm'] == baseline]
            for arm in arms:
                rs = [r for r in subset if r['family'] == family and r['arm'] == arm]
                if arm == baseline or not rs or not base:
                    continue
                k1, n1, k2, n2 = sum(r['exact'] for r in rs), len(rs), sum(r['exact'] for r in base), len(base)
                # By instance: the share of exact runs of each task instance, arm minus baseline.
                share = lambda runs, task: (lambda own: sum(r['exact'] for r in own) / len(own) if own else None)([r for r in runs if r['task'] == task])
                diffs = [a - b for a, b in ((share(rs, task), share(base, task)) for task in sorted({r['task'] for r in rs + base})) if a is not None and b is not None]
                found.append({'family': family, 'arm': arm, 'k': k1, 'n': n1, 'k0': k2, 'n0': n2,
                              'diff': k1 / n1 - k2 / n2, 'ci': newcombe(k1, n1, k2, n2), 'p': fisher(k1, n1 - k1, k2, n2 - k2),
                              'instances': len(diffs), 'better': sum(d > 1e-12 for d in diffs), 'worse': sum(d < -1e-12 for d in diffs),
                              'instanceDiff': sum(diffs) / len(diffs) if diffs else 0.0, 'pInstance': sign_flip(diffs)})
        for comparison, adjusted in zip(found, holm([c['p'] for c in found])):
            comparison['holm'] = adjusted
            comparison['established'] = bool(adjusted < 0.05 and comparison['pInstance'] < 0.05 and comparison['diff'] * comparison['instanceDiff'] > 0)
        return found

    def comparison_table(found, title, last_column='established'):
        """last_column: 'established' (yes/no), 'verdict' (the final verdict with --fresh) or 'direction'."""
        w(f'| family | arm | exact | `{baseline}` exact | difference (95% CI) | p by run | p by run (Holm) | instances: arm better / worse / same | p by instance | {last_column} |')
        w('|---|---|---|---|---|---|---|---|---|---|')
        for c in found:
            last = {'established': 'yes' if c['established'] else 'no', 'verdict': c.get('verdict'),
                    'direction': 'arm better' if c['diff'] > 0 else 'arm worse' if c['diff'] < 0 else 'no difference'}[last_column]
            w(f'| {c["family"]} | {c["arm"]} | {c["k"]}/{c["n"]} | {c["k0"]}/{c["n0"]} | {100 * c["diff"]:+.0f} ({100 * c["ci"][0]:+.0f} to {100 * c["ci"][1]:+.0f}) | {pval(c["p"])} | {pval(c["holm"])} | '
              f'{c["better"]} / {c["worse"]} / {c["instances"] - c["better"] - c["worse"]} | {pval(c["pInstance"])} | {last} |')
        w('')
        counts = sorted({c['n'] for c in found} | {c['n0'] for c in found})
        if len(counts) > 1:
            top.append(f'**WARNING: the cells compared in the table "{title}" do not all have the same number of runs ({", ".join(map(str, counts))}).**')

    # Primary comparisons (families named before the run, --primary): their own table and their own
    # Holm adjustment; the remaining families are adjusted among themselves.
    method = ('Difference of exact rates in percentage points with a Newcombe 95% interval. By run: Fisher\'s exact test (two-sided) on all runs, Holm-adjusted over the rows of this table. '
              'By instance: for each task instance the share of exact runs in the arm minus that in the baseline; exact two-sided sign-flip test. '
              'Established = both p below 0.05 (by run after Holm) and the same direction; the repeats of an instance are not independent, so the test by run alone is not enough.')
    if primary:
        w(f'## Primary comparisons: each arm against `{baseline}` on {", ".join(primary)} (exact answers)')
        w('')
        summary['primary'] = compare(rows, primary)
        if 'fresh' in opts:
            first, last = (int(x) for x in opts['fresh'].split('-'))
            subset = [r for r in rows if first <= int(r['task'].rsplit('_', 1)[1]) <= last]
            summary['primaryFresh'] = compare(subset, primary)
            fresh = {(c['family'], c['arm']): c['diff'] for c in summary['primaryFresh']}
            for c in summary['primary']:
                c['verdict'] = final_verdict(c['established'], c['diff'], fresh.get((c['family'], c['arm'])))
            w(method[:method.index('Established = ')] +
              f'Verdict: established = both p below 0.05 (by run after Holm), the same direction, and on task instances {first} to {last} (the table after this one) a difference by run that is not zero and points the same way; '
              f'undetermined = both tests pass but the difference on instances {first} to {last} is zero or opposite; otherwise not established. '
              'The repeats of an instance are not independent, so the test by run alone is not enough.')
            w('')
            comparison_table(summary['primary'], 'Primary comparisons', 'verdict')
            w(f'The same on task instances {first} to {last} only (sensitivity check: does the direction hold on instances no pilot run had used; too few instances for a test of their own; the direction feeds the verdict above):')
            w('')
            comparison_table(summary['primaryFresh'], f'Primary comparisons, instances {first} to {last}', 'direction')
        else:
            w(method)
            w('')
            comparison_table(summary['primary'], 'Primary comparisons')

    w(f'## {"Other families: each" if primary else "Each"} arm against `{baseline}` (exact answers)')
    w('')
    w(method)
    w('')
    comparisons = compare(rows, [family for family in families if family not in primary])
    comparison_table(comparisons, 'Other families' if primary else 'Each arm against the baseline')
    summary['comparisons'] = comparisons

    w('## Cost of a run')
    w('')
    w('Median [quartiles] over all runs of the cell, finished or not. Prompt tokens = everything sent to the model, summed over the steps; cache hit = the share of them the server already had (per run, in percent; "pooled" = over all prompt tokens of the cell).')
    w('')
    w('| family | arm | steps | wall time, s | output tokens | prompt tokens | peak context, tokens | cache hit per run, % | cache hit pooled |')
    w('|---|---|---|---|---|---|---|---|---|')
    for family in families:
        for arm in arms:
            rs = cell.get((family, arm), [])
            if not rs:
                continue
            hit = sum(r['cached'] for r in rs) / max(1, sum(r['prompt'] for r in rs))
            w(f'| {family} | {arm} | {med([r["steps"] for r in rs])} | {med([r["seconds"] for r in rs])} | {med([r["out"] for r in rs])} | '
              f'{med([r["prompt"] for r in rs])} | {med([r["peak"] for r in rs])} | {med([100 * r["hit"] for r in rs if r["hit"] is not None])} | {100 * hit:.0f}% |')
    w('')
    w(f'### Cost against `{baseline}`')
    w('')
    w('Ratio of medians (arm / baseline) with a bootstrap 95% interval; p from the Mann-Whitney U test. Secondary measures: the p-values are not adjusted for their number and are no basis for a conclusion on their own.')
    w('')
    summary['cost'] = []
    for title, fields in (('steps | wall time | output tokens', ('steps', 'seconds', 'out')), ('prompt tokens | peak context | cache hit per run', ('prompt', 'peak', 'hit'))):
        w('| family | arm | ' + ' | '.join(f'{name}: ratio (95% CI) | p' for name in title.split(' | ')) + ' |')
        w('|---|---|' + '---|' * (2 * len(fields)))
        for family in families:
            base = cell.get((family, baseline), [])
            for arm in arms:
                rs = cell.get((family, arm), [])
                if arm == baseline or not rs or not base:
                    continue
                parts = []
                for field in fields:
                    xs, ys = [r[field] for r in rs if r[field] is not None], [r[field] for r in base if r[field] is not None]
                    ratio, p = median_ratio_ci(xs, ys), mann_whitney(xs, ys)
                    parts.append('-' if ratio is None else f'{ratio[0]:.2f} ({ratio[1]:.2f}-{ratio[2]:.2f})')
                    parts.append(pval(p))
                    summary['cost'].append({'family': family, 'arm': arm, 'measure': field, 'ratio': ratio, 'p': p})
                w(f'| {family} | {arm} | ' + ' | '.join(parts) + ' |')
        w('')

    w('## How the steps went')
    w('')
    w('empty steps = tool calls issued with no thinking and no visible text, as a share of all steps with calls. long = a step of 10,000 output tokens or more; at the limit = 24,576 or more (the server ends the thinking there). Reads off the chain and search/shell use show how far the "read only the memos on your chain" rule was kept.')
    w('')
    w('| family | arm | empty steps | long steps per run | steps at the limit per run | runs with a step at the limit | memos read off the chain | runs using search or shell |')
    w('|---|---|---|---|---|---|---|---|')
    for family in families:
        for arm in arms:
            rs = cell.get((family, arm), [])
            if not rs:
                continue
            n = len(rs)
            off = [r['offChain'] for r in rs if r['offChain'] is not None]
            w(f'| {family} | {arm} | {pct(sum(r["empty"] for r in rs), sum(r["withCalls"] for r in rs))} | {statistics.mean(r["long"] for r in rs):.2f} | '
              f'{statistics.mean(r["capped"] for r in rs):.2f} | {sum(1 for r in rs if r["capped"])}/{n} | {med(off) if off else "-"} | {sum(1 for r in rs if r["search"])}/{n} |')
    w('')

    w('## Finished within a time')
    w('')
    w('Share of runs whose turn had ended by itself with an exactly right answer by the given minute.')
    w('')
    marks = [1, 2, 3, 5, 8, 10, 12, 15]
    w('| family | arm | ' + ' | '.join(f'{m} min' for m in marks) + ' |')
    w('|---|---|' + '---|' * len(marks))
    for family in families:
        for arm in arms:
            rs = cell.get((family, arm), [])
            if not rs:
                continue
            w(f'| {family} | {arm} | ' + ' | '.join(pct(sum(1 for r in rs if r['exact'] and r['final'] == 'finished' and r['seconds'] <= 60 * m), len(rs)) for m in marks) + ' |')
    w('')

    w('## What the guard did')
    w('')
    w('Events from the guard\'s own log, summed over the runs of the arm (all families).')
    w('')
    names = sorted({name for r in rows for name in r['events']})
    if names:
        w('| arm | runs | ' + ' | '.join(names) + ' |')
        w('|---|---|' + '---|' * len(names))
        for arm in arms:
            rs = [r for r in rows if r['arm'] == arm]
            if rs:
                w(f'| {arm} | {len(rs)} | ' + ' | '.join(str(sum(r['events'].get(name, 0) for r in rs)) for name in names) + ' |')
    w('')
    # The same definition as the Outcome table's two guard columns.
    stopped = [r for r in rows if r['final'] in ('guard', 'gave-up')]
    if stopped:
        w(f'Runs the guard ended: {sum(r["final"] == "guard" for r in stopped)}; runs that ended because its watchdog gave up on a step: {sum(r["final"] == "gave-up" for r in stopped)}; '
          f'of all these with an exactly right answer: {sum(r["exact"] for r in stopped)}.')
        w('')
        w('| family | arm | task | sample | how | guard log | steps | exact | score |')
        w('|---|---|---|---|---|---|---|---|---|')
        for r in sorted(stopped, key=lambda r: (r['family'], r['arm'], r['task'], r['sample'])):
            noted = ", ".join(n for n in r["events"] if n.startswith("stop") or n == "give-up") or "-"
            w(f'| {r["family"]} | {r["arm"]} | {r["task"]} | {r["sample"]} | {"ended by guard" if r["final"] == "guard" else "watchdog gave up"} | {noted} | {r["steps"]} | {r["exact"]} | {r["score"]:.2f} |')
        w('')

    # The escalation control: stepnoesc is step without the measure that ends a turn (its records never
    # mark the runs that would have been ended), so each step run the guard ended is paired with the
    # stepnoesc run of the same task and sample (same results folder).
    if baseline == 'step' and 'stepnoesc' in arms:
        w('## Runs the guard ended, and the same task and sample without that measure')
        w('')
        ended = sorted((r for r in rows if r['arm'] == 'step' and r['final'] == 'guard'), key=lambda r: (r['family'], r['task'], r['sample'], r['folder']))
        noesc = {(r['folder'], r['task'], r['sample']): r for r in rows if r['arm'] == 'stepnoesc'}
        summary['escalation'] = []
        if not ended:
            w('No `step` run was ended by the guard.')
            w('')
        else:
            w('Each `step` run that the guard ended, next to the `stepnoesc` run of the same task and sample ("-": no such run).')
            w('')
            w('| task | sample | `step`: steps | seconds | exact | `stepnoesc`: steps | seconds | exact |')
            w('|---|---|---|---|---|---|---|---|')
            for r in ended:
                o = noesc.get((r['folder'], r['task'], r['sample']))
                w(f'| {r["task"]} | {r["sample"]} | {r["steps"]} | {fmt(r["seconds"], 1)} | {r["exact"]} | '
                  + (f'{o["steps"]} | {fmt(o["seconds"], 1)} | {o["exact"]} |' if o else '- | - | - |'))
                summary['escalation'].append({'task': r['task'], 'sample': r['sample'], 'step': {k: r[k] for k in ('steps', 'seconds', 'exact')},
                                              'stepnoesc': {k: o[k] for k in ('steps', 'seconds', 'exact')} if o else None})
            pairs = [o for o in (noesc.get((r['folder'], r['task'], r['sample'])) for r in ended) if o]
            w(f'| total ({len(ended)} runs; {len(pairs)} with a `stepnoesc` run) | | {sum(r["steps"] for r in ended)} | {fmt(sum(r["seconds"] for r in ended), 1)} | {sum(r["exact"] for r in ended)} | '
              f'{sum(o["steps"] for o in pairs)} | {fmt(sum(o["seconds"] for o in pairs), 1)} | {sum(o["exact"] for o in pairs)} |')
            w('')

    w('## Exact answers per task instance')
    w('')
    w('Right answers out of the repeats of each seeded instance, to show how much depends on the instance.')
    w('')
    for family in families:
        tasks = sorted({r['task'] for r in rows if r['family'] == family}, key=lambda t: (len(t), t))
        present = [arm for arm in arms if cell.get((family, arm))]
        if not tasks or not present:
            continue
        w(f'| {family} | ' + ' | '.join(t.rsplit('_', 1)[-1] for t in tasks) + ' |')
        w('|---|' + '---|' * len(tasks))
        for arm in present:
            line = []
            for task in tasks:
                rs = [r for r in cell[(family, arm)] if r['task'] == task]
                line.append(f'{sum(r["exact"] for r in rs)}/{len(rs)}' if rs else '-')
            w(f'| {arm} | ' + ' | '.join(line) + ' |')
        w('')

    w('## Made with')
    w('')
    w('From the manifests the runner wrote (one per invocation) and the host version each run recorded. More than one value in a row means the runs are not comparable.')
    w('')
    w('| what | values |')
    w('|---|---|')
    for name, values in made.items():
        w(f'| {name} | {", ".join(sorted(values))} |')
    if not made['manifests']:
        w('| manifests | none found |')
    w(f'| runs against the design | {len(expected) - len(missing)} of {len(expected)} planned runs present'
      + (f'; not checked for {", ".join(os.path.basename(os.path.normpath(f)) for f in unchecked)} (no manifest)' if unchecked else '') + ' |')
    w(f'| unreadable files | {"; ".join(f"{file} ({why})" for file, why in unreadable) if unreadable else "none"} |')
    w('')
    if missing:
        w('Planned runs without a readable record:')
        w('')
        for folder, arm, task, sample in sorted(missing)[:50]:
            w(f'- {os.path.basename(os.path.normpath(folder))}: {arm} {task} sample {sample}')
        if len(missing) > 50:
            w(f'- and {len(missing) - 50} more')
        w('')

    out[at_top:at_top] = [line for warning in top for line in (warning, '')]
    text = '\n'.join(out) + '\n'
    if 'out' in opts:
        open(opts['out'], 'w', encoding='utf-8', newline='\n').write(text)
    else:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stdout.write(text)
    if 'json' in opts:
        json.dump(summary, open(opts['json'], 'w', encoding='utf-8'), indent=1)


if __name__ == '__main__':
    main(sys.argv[1:])
