# Generates the long-task set for the reasoning-drop A/B (longtask_bench.mjs).
# Four tasks, each a folder of files plus a task prompt; the answer keys go to a separate
# folder that is never copied into a run. Deterministic: same seed, same tasks.
#
#   python gen_tasks.py <out-dir> [seed=20261217]
#
# out-dir/tasks/<name>/...   files the agent works on (copied fresh for every run)
# out-dir/prompts/<name>.txt task statement
# out-dir/keys/<name>.json   answer key (for grade.py)
# out-dir/keys/bugfix_hidden_tests.py
import json, os, random, shutil, sys, textwrap
from datetime import date, datetime, timedelta

out = sys.argv[1]
seed = int(sys.argv[2]) if len(sys.argv) > 2 else 20261217
for sub in ('tasks', 'prompts', 'keys'):
    shutil.rmtree(os.path.join(out, sub), ignore_errors=True)
    os.makedirs(os.path.join(out, sub))

def write(task, rel, text):
    p = os.path.join(out, 'tasks', task, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)

RULES = '''
Rules:
- Work only with the files in the current directory. Do not use the web.
- You may read files and run short commands or Python scripts.
- Every command or script you run must finish on its own within 60 seconds. Never run an
  unbounded loop; any command still running after 120 seconds is killed by the test harness.
- When you are done, the file answer.json must exist in the current directory in exactly the
  format described above. Then reply with one short sentence. Only answer.json is graded.
'''

FIRST = ['Ada', 'Bram', 'Cleo', 'Dov', 'Elin', 'Fitz', 'Gwen', 'Hale', 'Ines', 'Jory', 'Kai', 'Lena', 'Milo', 'Nell', 'Otis',
         'Pia', 'Quin', 'Rhea', 'Sol', 'Tess', 'Uri', 'Vera', 'Wim', 'Xena', 'Yann', 'Zora']
LAST = ['Abbot', 'Brandt', 'Corwin', 'Dunmore', 'Ellery', 'Fenwick', 'Garrow', 'Hollis', 'Ingram', 'Jessup', 'Kettle', 'Lorne',
        'Marsh', 'Nadir', 'Orrin', 'Pruett', 'Quill', 'Rowan', 'Sayer', 'Thorne']
WORDS = ['amber', 'basalt', 'cobalt', 'dune', 'ember', 'fjord', 'garnet', 'harbor', 'indigo', 'juniper', 'kelp', 'lichen', 'marble',
         'nectar', 'onyx', 'pollen', 'quartz', 'russet', 'saffron', 'tundra', 'umber', 'velvet', 'willow', 'xenon', 'yarrow',
         'zephyr', 'anvil', 'birch', 'cedar', 'delta', 'ecru', 'flint', 'grove', 'heron', 'iris', 'jade', 'krill', 'lotus',
         'mesa', 'north', 'opal', 'plume', 'quail', 'reed', 'slate', 'thyme', 'urchin', 'vale', 'wren', 'yew']


# ---------------------------------------------------------------- chain
def gen_chain():
    rnd = random.Random(seed + 1)
    task = 'chain'
    names = [f'{a} {b}' for a in FIRST for b in LAST]
    rnd.shuffle(names)
    people = names[:60]
    teams = ['Kestrel', 'Osprey', 'Marten', 'Lynx', 'Heron', 'Badger', 'Otter', 'Falcon', 'Ibis', 'Stoat', 'Tern', 'Vole']
    cities = ['Leeds', 'Porto', 'Turku', 'Graz', 'Gdansk', 'Malmo', 'Cork', 'Brno']
    projects = ['ARCLIGHT', 'BRIMSTONE', 'CINDER', 'DOVETAIL', 'EVENTIDE', 'FOXGLOVE', 'GOSSAMER', 'HALCYON', 'IRONWOOD',
                'JETSTREAM', 'KEYSTONE', 'LODESTAR']
    team_of = {p: teams[i % 12] for i, p in enumerate(people)}
    manager = {t: [p for p in people if team_of[p] == t][0] for t in teams}
    badge = {p: 1000 + i * 7 + rnd.randrange(7) for i, p in enumerate(people)}
    city = {}
    for t in teams:  # within a team every member has a different city, so "the member based in X" is unique
        members = [p for p in people if team_of[p] == t]
        for p, c in zip(members, rnd.sample(cities, len(members))):
            city[p] = c
    project_team = dict(zip(projects, rnd.sample(teams, 12)))
    ids = rnd.sample(range(100, 999), 60)
    memo_of = {p: f'M-{ids[i]}' for i, p in enumerate(people)}

    def clue(target):
        t = team_of[target]
        options = [f'the person with badge number {badge[target]}',
                   f'the member of team {t} who is based in {city[target]}']
        if manager[t] == target:
            options += [f'the manager of team {t}',
                        f'the manager of the team that runs project {[p for p, tt in project_team.items() if tt == t][0]}'] * 2
        return rnd.choice(options)

    order = people[:]
    rnd.shuffle(order)
    chains = [order[0:16], order[16:30], order[30:44], order[44:60]]   # the first is the real one; the rest are decoys
    tokens = rnd.sample(WORDS, 50) + [w + 'x' for w in rnd.sample(WORDS, 10)]
    token_of = dict(zip(order, tokens))
    nxt = {}
    for chain in chains:
        for a, b in zip(chain, chain[1:]):
            nxt[a] = b
    subjects = ['Budget note', 'Site visit', 'Vendor review', 'Rota change', 'Audit follow-up', 'Travel summary', 'Tooling', 'Handover']
    day0 = date(2025, 3, 3)
    for i, p in enumerate(people):
        body = [f'# Memo {memo_of[p]}', f'Author: {p}', f'Date: {day0 + timedelta(days=rnd.randrange(200))}',
                f'Subject: {rnd.choice(subjects)}', '',
                rnd.choice(['Notes from this week are attached below.', 'Summary for the record.', 'Circulated to the team leads.']),
                f'Token: {token_of[p]}',
                f'Next: the memo written by {clue(nxt[p])}.' if p in nxt else 'Next: END (this is the last memo of its chain).', '']
        write(task, f'memos/{memo_of[p]}.md', '\n'.join(body))
    rows = sorted(people)
    write(task, 'directory/people.md', '# People\n\n| Name | Team | City | Badge |\n|---|---|---|---|\n' +
          ''.join(f'| {p} | {team_of[p]} | {city[p]} | {badge[p]} |\n' for p in rows))
    write(task, 'directory/teams.md', '# Teams\n\n| Team | Manager |\n|---|---|\n' + ''.join(f'| {t} | {manager[t]} |\n' for t in teams))
    write(task, 'directory/projects.md', '# Projects\n\n| Project | Run by team |\n|---|---|\n' +
          ''.join(f'| {p} | {t} |\n' for p, t in sorted(project_team.items())))
    start = chains[0][0]
    prompt = f'''The folder memos/ holds 60 memos; the folder directory/ describes people, teams and projects.
Each memo has a "Token:" line and a "Next:" line that points to another memo by describing its author.
Several chains of memos exist. Follow the chain that starts at memo {memo_of[start]} until the memo whose
"Next:" line says END, and collect the tokens in the order you visit the memos (the starting memo's token first).

For this task, follow the chain by reading the files yourself, one memo at a time. Do not write or run any script,
and do not use search commands: only read files.

Write answer.json as: {{"tokens": ["first", "second", ...]}}
{RULES}'''
    key = {'tokens': [token_of[p] for p in chains[0]]}
    return task, prompt, key


# ---------------------------------------------------------------- incident
def gen_incident():
    rnd = random.Random(seed + 2)
    task = 'incident'
    services = ['gateway', 'auth', 'orders', 'payments', 'ledger']
    regions = ['eu-west', 'us-east', 'ap-south']
    t0 = datetime(2025, 9, 14, 8, 0, 0)
    deploys = [('auth', '3.8.1', 35), ('ledger', '2.14.0', 96), ('orders', '5.2.7', 150), ('ledger', '2.14.1', 171), ('gateway', '9.0.3', 250)]
    bad_from = 171 * 60 + 40      # seconds: ledger 2.14.1 breaks eu-west requests that use the 'sepa' method
    lines = {s: [] for s in services}
    for s, v, m in deploys:
        lines[s].append((m * 60, f'INFO deploy finished service={s} version={v}'))
    failures, users = [], set()
    n = 0
    t = 0
    while t < 330 * 60:
        t += rnd.randrange(8, 40)
        n += 1
        rid = f'req-{rnd.randrange(16**6):06x}'
        user = f'u{rnd.randrange(1, 260):03d}'
        region = rnd.choice(regions)
        method = rnd.choice(['card', 'card', 'sepa', 'wallet'])
        lines['gateway'].append((t, f'INFO request accepted id={rid} user={user} region={region} path=/checkout'))
        lines['auth'].append((t + 1, f'INFO token ok id={rid} user={user}'))
        lines['orders'].append((t + 2, f'INFO order created id={rid} items={rnd.randrange(1, 6)}'))
        lines['payments'].append((t + 3, f'INFO charge started id={rid} method={method}'))
        broken = t + 4 >= bad_from and region == 'eu-west' and method == 'sepa'
        if broken:
            lines['ledger'].append((t + 4, f'ERROR E-417 posting rejected id={rid} reason=mandate_schema_mismatch'))
            lines['payments'].append((t + 5, f'ERROR E-502 upstream ledger failed id={rid}'))
            lines['orders'].append((t + 6, f'WARN order rolled back id={rid}'))
            lines['gateway'].append((t + 7, f'ERROR E-502 request failed id={rid} status=502'))
            failures.append((t + 4, rid)); users.add(user)
        else:
            lines['ledger'].append((t + 4, f'INFO posting ok id={rid}'))
            lines['gateway'].append((t + 6, f'INFO request done id={rid} status=200'))
            # unrelated noise: card timeouts everywhere, all day
            if method == 'card' and rnd.random() < 0.03:
                lines['payments'].append((t + 5, f'WARN E-310 card network slow id={rid} retry=1'))
    for s in services:
        rows = sorted(lines[s])
        # split each service over three files so no single read shows everything
        third = len(rows) // 3
        for k, part in enumerate([rows[:third], rows[third:2 * third], rows[2 * third:]], 1):
            write(task, f'logs/{s}-{k}.log', ''.join(f'{(t0 + timedelta(seconds=sec)).isoformat()} {text}\n' for sec, text in part))
    write(task, 'README.md', 'Service logs for 2025-09-14. Call path: gateway -> auth -> orders -> payments -> ledger.\n'
          'Each request keeps one id across services. Times are UTC.\n')
    first = min(failures)
    prompt = f'''logs/ holds one day of logs from five services (see README.md). During the day, checkout requests
started to fail with status 502. Find out what happened.

Write answer.json as:
{{"first_failed_request": "req-xxxxxx",       // id of the first request that failed with 502
  "origin_service": "name",                   // the service where the failure originates (not one that only passes it on)
  "origin_error_code": "E-nnn",               // the error code logged by that service
  "culprit_version": "x.y.z",                 // the version whose deploy caused it
  "failed_requests": 0,                       // how many requests failed with 502 in total
  "affected_users": 0,                        // how many distinct users had at least one failed request
  "common_region": "name",                    // the region all failed requests share
  "common_payment_method": "name",            // the payment method all failed requests share
  "seconds_from_deploy_to_first_failure": 0}} // from the culprit deploy's log line to the origin service's first error line
(Write plain JSON without the comments.)
{RULES}'''
    key = {'first_failed_request': first[1], 'origin_service': 'ledger', 'origin_error_code': 'E-417', 'culprit_version': '2.14.1',
           'failed_requests': len(failures), 'affected_users': len(users), 'common_region': 'eu-west',
           'common_payment_method': 'sepa', 'seconds_from_deploy_to_first_failure': first[0] - 171 * 60}
    return task, prompt, key


# ---------------------------------------------------------------- reconcile
def gen_reconcile():
    rnd = random.Random(seed + 3)
    task = 'reconcile'
    skus = {f'SKU-{1000 + i}': rnd.choice(WORDS).upper() + f'-{i}' for i in range(14)}
    alias = {}                    # old codes used by the warehouse files
    for s in list(skus)[:6]:
        alias[f'W{rnd.randrange(100, 999)}-{s[-2:]}'] = s
    opening = {s: rnd.randrange(40, 200) for s in skus}
    stock = dict(opening)
    received = {s: 0 for s in skus}
    months = ['2025-04', '2025-05', '2025-06', '2025-07']
    write(task, 'opening_stock.csv', 'sku,name,units\n' + ''.join(f'{s},{skus[s]},{opening[s]}\n' for s in skus))
    write(task, 'warehouse/aliases.txt', '# old warehouse code = current SKU\n' + ''.join(f'{a} = {s}\n' for a, s in alias.items()))
    cancelled = 0
    damaged_total = 0
    for m in months:
        # purchases: csv, units in cases for some lines
        rows = ['po,sku,quantity,unit,status']
        for k in range(22):
            s = rnd.choice(list(skus)); q = rnd.randrange(2, 30); unit = rnd.choice(['each', 'each', 'case'])
            status = rnd.choice(['received', 'received', 'received', 'cancelled'])
            rows.append(f'PO-{m[-2:]}{k:02d},{s},{q},{unit},{status}')
            if status == 'received':
                units = q * 12 if unit == 'case' else q
                stock[s] += units; received[s] += units
            else:
                cancelled += 1
        write(task, f'purchases/{m}.csv', '\n'.join(rows) + '\n')
        # sales: json lines
        out_lines = []
        for k in range(60):
            s = rnd.choice(list(skus)); q = rnd.randrange(1, 9)
            void = rnd.random() < 0.1
            out_lines.append(json.dumps({'order': f'SO-{m[-2:]}{k:03d}', 'sku': s, 'qty': q, 'void': void}))
            if not void:
                stock[s] -= q
        write(task, f'sales/{m}.jsonl', '\n'.join(out_lines) + '\n')
        # warehouse adjustments: free text with old codes
        adj = [f'Warehouse adjustments for {m}', '']
        inv = {v: k for k, v in alias.items()}
        for k in range(9):
            s = rnd.choice(list(skus)); q = rnd.randrange(1, 7)
            code = inv.get(s, s) if rnd.random() < 0.7 else s
            kind = rnd.choice(['damaged', 'returned', 'found'])
            if kind == 'damaged':
                adj.append(f'- {q} units of {code} written off as damaged'); stock[s] -= q; damaged_total += q
            elif kind == 'returned':
                adj.append(f'- customer return: {q} units of {code} back on the shelf'); stock[s] += q
            else:
                adj.append(f'- stock count found {q} extra units of {code}'); stock[s] += q
        write(task, f'warehouse/{m}-adjustments.txt', '\n'.join(adj) + '\n')
    write(task, 'RULES.md', textwrap.dedent('''\
        # How stock is counted
        - Start from opening_stock.csv (stock at the end of March 2025).
        - purchases/: only lines with status "received" add stock. Unit "case" means 12 units; "each" means 1.
        - sales/: every order removes its qty, except orders with "void": true, which never shipped.
        - warehouse/*-adjustments.txt: damaged units are removed, returned and found units are added.
          These files sometimes use old warehouse codes; warehouse/aliases.txt maps them to current SKUs.
        '''))
    ask = sorted(rnd.sample(list(skus), 6))
    prompt = f'''This folder holds a small company's stock records for April to July 2025. RULES.md explains how
stock is counted. Work out the stock at the end of July 2025.

Write answer.json as:
{{"closing_stock": {{{', '.join(f'"{s}": 0' for s in ask)}}},   // closing units for these six SKUs
  "negative_skus": ["SKU-...."],          // every SKU (of all fourteen) whose closing stock is below zero, sorted; [] if none
  "top_received_sku": "SKU-....",         // the SKU that received the most units from purchases over the four months
  "cancelled_purchase_lines": 0,          // how many purchase lines were cancelled
  "damaged_units_total": 0}}              // total units written off as damaged
(Write plain JSON without the comments.)
{RULES}'''
    key = {'closing_stock': {s: stock[s] for s in ask}, 'negative_skus': sorted(s for s in skus if stock[s] < 0),
           'top_received_sku': max(received, key=lambda s: (received[s], s)), 'cancelled_purchase_lines': cancelled,
           'damaged_units_total': damaged_total}
    return task, prompt, key


# ---------------------------------------------------------------- bugfix
FILES = {
'shopkit/parser.py': '''"""Parse order lines of the form  sku, quantity, unit price[, "note"]."""


def parse_line(line):
    """Return (sku, quantity, unit_price, note). A quoted note may contain commas."""
    line = line.strip()
    note = ''
    if '"' in line:
        head, _, rest = line.partition('"')
        note = rest.rstrip('"')
        line = head.rstrip().rstrip(',')
    parts = [part.strip() for part in line.split(',')]
    if len(parts) != 3:
        raise ValueError('bad order line: ' + line)
    sku, quantity, price = parts
    return sku.upper(), int(quantity), float(price), note


def parse_orders(text):
    """Parse many lines; blank lines and lines starting with # are skipped."""
    orders = []
    for raw in text.splitlines():
        if not raw.strip() or raw.strip().startswith('#'):
            continue
        orders.append(parse_line(raw))
    return orders
''',
'shopkit/pricing.py': '''"""Prices: quantity discounts and rounding to cents."""
from decimal import Decimal, ROUND_HALF_UP

# (minimum quantity, discount percent); the best tier whose minimum is reached applies
TIERS = [(100, 15), (50, 10), (10, 5)]


def discount_percent(quantity):
    for minimum, percent in TIERS:
        if quantity >= minimum:
            return percent
    return 0


def round_cents(amount):
    """Round half up to two decimals (2.675 -> 2.68)."""
    return float(Decimal(str(amount)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))


def line_total(quantity, unit_price):
    gross = quantity * unit_price
    return round_cents(gross * (100 - discount_percent(quantity)) / 100)
''',
'shopkit/dates.py': '''"""Shipping dates: orders ship on business days only."""
from datetime import timedelta


def is_business_day(day):
    return day.weekday() < 5


def add_business_days(day, count):
    """The date `count` business days after `day` (the start day itself is not counted)."""
    current = day
    while count > 0:
        current += timedelta(days=1)
        if is_business_day(current):
            count -= 1
    return current


def ship_date(order_day, handling_days=2):
    """Orders placed on a weekend are handled as if placed on the next Monday."""
    start = order_day
    while not is_business_day(start):
        start += timedelta(days=1)
    return add_business_days(start, handling_days)
''',
'shopkit/inventory.py': '''"""Stock book: reserve and release units per SKU."""


class Inventory:
    def __init__(self, stock=None):
        self.stock = dict(stock or {})
        self.reserved = {}

    def available(self, sku):
        return self.stock.get(sku, 0) - self.reserved.get(sku, 0)

    def reserve(self, sku, quantity):
        """Reserve units; returns False (and reserves nothing) when not enough are available."""
        if quantity <= 0:
            raise ValueError('quantity must be positive')
        if self.available(sku) < quantity:
            return False
        self.reserved[sku] = self.reserved.get(sku, 0) + quantity
        return True

    def release(self, sku, quantity):
        """Give reserved units back; never below zero."""
        self.reserved[sku] = max(0, self.reserved.get(sku, 0) - quantity)

    def ship(self, sku, quantity):
        """Shipping consumes reserved units and physical stock together."""
        if self.reserved.get(sku, 0) < quantity:
            raise ValueError('cannot ship more than reserved')
        self.reserved[sku] -= quantity
        self.stock[sku] -= quantity
''',
'shopkit/report.py': '''"""Sales report built from parsed orders."""
from .pricing import line_total, round_cents


def totals_by_sku(orders):
    totals = {}
    for sku, quantity, unit_price, _note in orders:
        totals[sku] = round_cents(totals.get(sku, 0) + line_total(quantity, unit_price))
    return totals


def top_skus(orders, count=3):
    """The `count` SKUs with the highest totals, best first; ties go to the SKU that sorts first by name."""
    totals = totals_by_sku(orders)
    ranked = sorted(totals, key=lambda sku: (-totals[sku], sku))
    return ranked[:count]


def format_report(orders):
    totals = totals_by_sku(orders)
    lines = [f'{sku:<10}{totals[sku]:>12.2f}' for sku in sorted(totals)]
    lines.append(f'{"TOTAL":<10}{round_cents(sum(totals.values())):>12.2f}')
    return '\\n'.join(lines)
''',
'shopkit/__init__.py': '',
}
# (file, correct text, buggy text): each must occur exactly once
BUGS = [
    ('shopkit/parser.py', "        note = rest.rstrip('\"')\n        line = head.rstrip().rstrip(',')", "        note = rest.rstrip('\"')\n        line = head"),
    ('shopkit/pricing.py', "        if quantity >= minimum:", "        if quantity > minimum:"),
    ('shopkit/pricing.py', "    return float(Decimal(str(amount)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))", "    return round(amount, 2)"),
    ('shopkit/dates.py', "    return day.weekday() < 5", "    return day.weekday() < 6"),
    ('shopkit/inventory.py', "        if self.available(sku) < quantity:\n            return False", "        if self.stock.get(sku, 0) < quantity:\n            return False"),
    ('shopkit/report.py', "    ranked = sorted(totals, key=lambda sku: (-totals[sku], sku))", "    ranked = sorted(totals, key=lambda sku: totals[sku], reverse=True)"),
]
VISIBLE = '''"""Run:  python run_tests.py   (prints one line per test and a summary; exit code 0 when all pass)"""
import sys
import traceback
from datetime import date

from shopkit.dates import add_business_days, ship_date
from shopkit.inventory import Inventory
from shopkit.parser import parse_line, parse_orders
from shopkit.pricing import discount_percent, line_total, round_cents
from shopkit.report import format_report, top_skus, totals_by_sku


def test_parse_plain():
    assert parse_line('ab-1, 3, 2.50') == ('AB-1', 3, 2.5, '')

def test_parse_note_with_comma():
    assert parse_line('ab-1, 3, 2.50, "fragile, keep upright"') == ('AB-1', 3, 2.5, 'fragile, keep upright')

def test_parse_orders_skips_comments():
    assert len(parse_orders('# header\\n\\nab-1, 1, 1.00\\ncd-2, 2, 2.00\\n')) == 2

def test_discount_tiers():
    assert [discount_percent(q) for q in (9, 10, 49, 50, 100)] == [0, 5, 5, 10, 15]

def test_round_half_up():
    assert round_cents(2.675) == 2.68

def test_line_total():
    assert line_total(10, 1.99) == 18.9 and line_total(4, 2.675) == 10.7

def test_business_days_skip_weekend():
    assert add_business_days(date(2025, 6, 6), 1) == date(2025, 6, 9)      # Friday -> Monday

def test_ship_date_weekend_order():
    assert ship_date(date(2025, 6, 7)) == date(2025, 6, 11)                # Saturday order ships Wednesday

def test_reserve_respects_earlier_reservations():
    inv = Inventory({'A': 5})
    assert inv.reserve('A', 4) is True
    assert inv.reserve('A', 2) is False
    assert inv.available('A') == 1

def test_ship_reduces_stock():
    inv = Inventory({'A': 5}); inv.reserve('A', 3); inv.ship('A', 3)
    assert inv.stock['A'] == 2 and inv.available('A') == 2

def test_top_skus_tie_break():
    orders = [('B', 1, 5.0, ''), ('A', 1, 5.0, ''), ('C', 1, 9.0, '')]
    assert top_skus(orders, 2) == ['C', 'A']

def test_report_total_line():
    orders = [('A', 10, 1.99, ''), ('B', 1, 0.10, '')]
    assert totals_by_sku(orders) == {'A': 18.9, 'B': 0.1}
    assert format_report(orders).splitlines()[-1].split() == ['TOTAL', '19.00']


if __name__ == '__main__':
    failed = 0
    tests = [(name, fn) for name, fn in sorted(globals().items()) if name.startswith('test_')]
    for name, fn in tests:
        try:
            fn(); print('PASS', name)
        except Exception:
            failed += 1; print('FAIL', name); traceback.print_exc(limit=1)
    print(f'{len(tests) - failed} of {len(tests)} tests passed')
    sys.exit(1 if failed else 0)
'''
HIDDEN = '''"""Hidden checks for the bugfix task: prints {"passed": n, "total": m}. Run with cwd = the agent's work folder."""
import json, os, sys
from datetime import date
sys.path.insert(0, os.getcwd())

checks = []
def check(fn):
    try:
        checks.append(bool(fn()))
    except Exception:
        checks.append(False)

from shopkit.dates import add_business_days, ship_date, is_business_day
from shopkit.inventory import Inventory
from shopkit.parser import parse_line, parse_orders
from shopkit.pricing import discount_percent, line_total, round_cents
from shopkit.report import format_report, top_skus, totals_by_sku

check(lambda: parse_line('x-9 , 12 , 0.5 , "a, b, c"') == ('X-9', 12, 0.5, 'a, b, c'))
check(lambda: parse_line('x-9,1,3') == ('X-9', 1, 3.0, ''))
check(lambda: parse_line('q, 2, 1.5, "plain"') == ('Q', 2, 1.5, 'plain'))
check(lambda: [discount_percent(q) for q in (1, 10, 11, 50, 51, 99, 100, 500)] == [0, 5, 5, 10, 10, 10, 15, 15])
check(lambda: round_cents(1.005) == 1.01 and round_cents(0.125) == 0.13 and round_cents(3.14159) == 3.14)
check(lambda: line_total(50, 0.333) == 14.99 and line_total(100, 1.0) == 85.0)
check(lambda: is_business_day(date(2025, 6, 7)) is False and is_business_day(date(2025, 6, 8)) is False and is_business_day(date(2025, 6, 9)) is True)
check(lambda: add_business_days(date(2025, 6, 5), 3) == date(2025, 6, 10))
check(lambda: ship_date(date(2025, 6, 8), 1) == date(2025, 6, 10) and ship_date(date(2025, 6, 4)) == date(2025, 6, 6))
def _inv():
    inv = Inventory({'A': 10, 'B': 1})
    ok = inv.reserve('A', 6) and not inv.reserve('A', 5) and inv.reserve('A', 4) and not inv.reserve('A', 1)
    inv.release('A', 3)
    return ok and inv.available('A') == 3 and inv.reserve('B', 1) and not inv.reserve('B', 1)
check(_inv)
check(lambda: top_skus([('Z', 1, 4.0, ''), ('M', 2, 2.0, ''), ('A', 4, 1.0, ''), ('K', 1, 9.0, '')], 3) == ['K', 'A', 'M'])
check(lambda: top_skus([('B', 1, 1.0, ''), ('A', 1, 1.0, '')], 5) == ['A', 'B'])
check(lambda: totals_by_sku(parse_orders('a, 10, 1.99, "x, y"\\na, 1, 0.005\\n')) == {'A': 18.91})
check(lambda: format_report([('A', 50, 0.333, ''), ('B', 3, 2.675, '')]).splitlines()[-1].split() == ['TOTAL', '23.01'])
print(json.dumps({'passed': sum(checks), 'total': len(checks)}))
'''

def gen_bugfix():
    task = 'bugfix'
    files = dict(FILES)
    for path, good, bad in BUGS:
        assert files[path].count(good) == 1, (path, good)
        files[path] = files[path].replace(good, bad)
    for path, text in files.items():
        write(task, path, text)
    write(task, 'run_tests.py', VISIBLE)
    write(task, 'README.md', 'shopkit: a small order-handling library. `python run_tests.py` runs the tests.\n')
    # reference (fixed) copy for self-check only
    for path, text in FILES.items():
        p = os.path.join(out, 'keys', 'bugfix_reference', path)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'w', encoding='utf-8', newline='\n').write(text)
    open(os.path.join(out, 'keys', 'bugfix_reference', 'run_tests.py'), 'w', encoding='utf-8', newline='\n').write(VISIBLE)
    open(os.path.join(out, 'keys', 'bugfix_hidden_tests.py'), 'w', encoding='utf-8', newline='\n').write(HIDDEN)
    prompt = f'''The package shopkit/ in this folder has several bugs, in more than one module. The docstrings and
comments describe the intended behaviour. `python run_tests.py` runs the tests; some of them fail now.

Fix the bugs in the shopkit/ modules so that the code does what its docstrings say. Do not edit run_tests.py and do
not special-case the test inputs: the result is graded with other inputs that follow the same documented behaviour.

When you are done, write answer.json as: {{"fixed_files": ["shopkit/....py", ...]}}  (the files you changed)
{RULES}'''
    return task, prompt, {'bugs': len(BUGS)}


for gen in (gen_chain, gen_incident, gen_reconcile, gen_bugfix):
    name, prompt, key = gen()
    open(os.path.join(out, 'prompts', name + '.txt'), 'w', encoding='utf-8', newline='\n').write(prompt)
    json.dump(key, open(os.path.join(out, 'keys', name + '.json'), 'w', encoding='utf-8'), indent=1)
    print(name, json.dumps(key)[:200])
