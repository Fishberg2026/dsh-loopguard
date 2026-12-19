# Adds the two hard many-step tasks to a set made by gen_tasks.py:
#   trail40   a 40-memo chain among 240 memos, read-only, no scripts
#   ledger30  a 30-memo chain where the next memo depends on a running total (even/odd),
#             so a value has to be carried from step to step
#
#   python gen_trail.py <set-dir> [seed=20261217] [name:hops:stateful:offset[:index],...]
import json, os, random, shutil, sys

out = sys.argv[1]
seed = int(sys.argv[2]) if len(sys.argv) > 2 else 20261217

FIRST = ['Ada', 'Bram', 'Cleo', 'Dov', 'Elin', 'Fitz', 'Gwen', 'Hale', 'Ines', 'Jory', 'Kai', 'Lena', 'Milo', 'Nell', 'Otis',
         'Pia', 'Quin', 'Rhea', 'Sol', 'Tess', 'Uri', 'Vera', 'Wim', 'Xena', 'Yann', 'Zora']
LAST = ['Abbot', 'Brandt', 'Corwin', 'Dunmore', 'Ellery', 'Fenwick', 'Garrow', 'Hollis', 'Ingram', 'Jessup', 'Kettle', 'Lorne',
        'Marsh', 'Nadir', 'Orrin', 'Pruett', 'Quill', 'Rowan', 'Sayer', 'Thorne']
WORDS = ['amber', 'basalt', 'cobalt', 'dune', 'ember', 'fjord', 'garnet', 'harbor', 'indigo', 'juniper', 'kelp', 'lichen', 'marble',
         'nectar', 'onyx', 'pollen', 'quartz', 'russet', 'saffron', 'tundra', 'umber', 'velvet', 'willow', 'xenon', 'yarrow',
         'zephyr', 'anvil', 'birch', 'cedar', 'delta', 'ecru', 'flint', 'grove', 'heron', 'iris', 'jade', 'krill', 'lotus',
         'mesa', 'north', 'opal', 'plume', 'quail', 'reed', 'slate', 'thyme', 'urchin', 'vale', 'wren', 'yew']
CITIES = ['Leeds', 'Porto', 'Turku', 'Graz', 'Gdansk', 'Malmo', 'Cork', 'Brno', 'Lyon', 'Bergen', 'Tartu', 'Split']
RULES = """
Rules:
- Work only with the files in the current directory. Do not use the web.
- When you are done, the file answer.json must exist in the current directory in exactly the
  format described above. Then reply with one short sentence. Only answer.json is graded.
"""
END = 'END (this is the last memo of the chain)'


def write(task, rel, text):
    p = os.path.join(out, 'tasks', task, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)


def gen_trail(task, hops, stateful, offset, index=False):
    rnd = random.Random(seed + offset)
    shutil.rmtree(os.path.join(out, 'tasks', task), ignore_errors=True)
    names = [f'{a} {b}' for a in FIRST for b in LAST]
    rnd.shuffle(names)
    people = names[:240]
    teams = [f'{w.capitalize()}-{k}' for k, w in enumerate(rnd.sample(WORDS, 24), 1)]
    team_of = {p: teams[i % 24] for i, p in enumerate(people)}
    manager = {t: [p for p in people if team_of[p] == t][0] for t in teams}
    badge = dict(zip(people, rnd.sample(range(10000, 99999), 240)))
    city = {}
    for t in teams:   # within a team every member has a different city
        members = [p for p in people if team_of[p] == t]
        for p, c in zip(members, rnd.sample(CITIES, len(members))):
            city[p] = c
    ids = rnd.sample(range(1000, 9999), 240)
    memo_of = {p: f'M-{ids[i]}' for i, p in enumerate(people)}
    tokens = [f'{a}-{b}' for a in WORDS for b in WORDS[:6]]
    rnd.shuffle(tokens)
    token_of = dict(zip(people, tokens))
    value = {p: rnd.randrange(11, 98) for p in people}

    def clue(target):
        t = team_of[target]
        options = [f'the person with badge number {badge[target]}', f'the member of team {t} who is based in {city[target]}']
        if manager[t] == target:
            options += [f'the manager of team {t}'] * 2
        return rnd.choice(options)

    def say(who):
        return END if who is None else f'the memo written by {clue(who)}'

    def branch(even, odd):
        return ("Next: add this memo's value to your running total. If the running total is now even, go to "
                f'{say(even)}; if it is odd, go to {say(odd)}.')

    order = people[:]
    rnd.shuffle(order)
    path, rest = order[:hops], order[hops:]
    lines = {}
    total = 0
    for i, p in enumerate(path):
        total += value[p]
        right = None if i == hops - 1 else path[i + 1]
        if stateful:
            wrong = rnd.choice(rest)   # the other branch leads off the chain
            lines[p] = branch(right, wrong) if total % 2 == 0 else branch(wrong, right)
        else:
            lines[p] = f'Next: {say(right)}.'
    for p in rest:                     # memos off the chain look the same and lead to each other or end
        if stateful:
            lines[p] = branch(rnd.choice(rest), rnd.choice(rest + [None] * 20))
        else:
            lines[p] = f'Next: {say(rnd.choice(rest + [None] * 30))}.'
    for p in people:
        body = [f'# Memo {memo_of[p]}', f'Author: {p}', f'Token: {token_of[p]}'] + ([f'Value: {value[p]}'] if stateful else []) + [lines[p], '']
        write(task, f'memos/{memo_of[p]}.md', '\n'.join(body))
    write(task, 'directory/people.md', '# People\n\n| Name | Team | City | Badge |\n|---|---|---|---|\n' +
          ''.join(f'| {p} | {team_of[p]} | {city[p]} | {badge[p]} |\n' for p in sorted(people)))
    write(task, 'directory/teams.md', '# Teams\n\n| Team | Manager |\n|---|---|\n' + ''.join(f'| {t} | {manager[t]} |\n' for t in teams))
    if index:   # with an index the chain can really be followed one memo at a time
        write(task, 'directory/index.md', '# Memo index\n\n| Author | Memo |\n|---|---|\n' + ''.join(f'| {p} | {memo_of[p]} |\n' for p in sorted(people)))
    index_text = 'directory/index.md lists which memo each author wrote.\n' if index else ''
    state_text = ('Each memo also has a "Value:" line. Keep a running total that starts at 0. At every memo, add its value to the\n'
                  'running total first; the "Next:" line then tells you where to go depending on whether the total is even or odd.\n'
                  if stateful else '')
    answer = '{"tokens": ["first", "second", ...], "final_total": 0}' if stateful else '{"tokens": ["first", "second", ...]}'
    prompt = (
        'The folder memos/ holds 240 memos (one file per memo, named by its id); directory/people.md and directory/teams.md\n'
        'describe the authors. Each memo has a "Token:" line and a "Next:" line that points to another memo by describing its author.\n'
        f'{index_text}{state_text}'
        f'Follow the chain that starts at memo {memo_of[path[0]]} until a "Next:" line sends you to END, and collect the tokens in the\n'
        "order you visit the memos (the starting memo's token first).\n\n"
        'For this task, follow the chain by reading the files yourself. Read only the memos on your chain, one memo per step.\n'
        'Do not write or run any script and do not use search commands: only read files.\n\n'
        f'Write answer.json as: {answer}\n{RULES}')
    key = {'tokens': [token_of[p] for p in path]}
    if stateful:
        key['final_total'] = total
    open(os.path.join(out, 'prompts', task + '.txt'), 'w', encoding='utf-8', newline='\n').write(prompt)
    json.dump(key, open(os.path.join(out, 'keys', task + '.json'), 'w', encoding='utf-8'), indent=1)
    print(task, len(key['tokens']), key.get('final_total'))


# Optional third argument picks other sizes: name:hops:stateful(0/1):seed-offset, comma separated.
SPEC = sys.argv[3] if len(sys.argv) > 3 else 'trail40:40:0:5,ledger30:30:1:6'
for item in SPEC.split(','):
    name, hops, stateful, offset, *more = item.split(':')
    gen_trail(name, int(hops), stateful == '1', int(offset), index=bool(more) and more[0] == '1')
