# Draws the two charts on the repository's front page from bench/results/summary.json.
#   python docs/img/make_charts.py        (standard library only; writes docs/img/*.svg)
import json, os
here = os.path.dirname(os.path.abspath(__file__))
S = json.load(open(os.path.join(here, '..', '..', 'bench', 'results', 'summary.json'), encoding='utf-8'))
ARMS = ['off', 'step', 'keep1note', 'big', 'none']
COLOR = {'off': '#257de0', 'step': '#f47230', 'keep1note': '#00b894', 'big': '#f2a600', 'none': '#ee7fac'}
NAME = {
    'zh': {'off': '全部保留', 'step': '每步全丢', 'keep1note': '留最近一段+说明', 'big': '只丢超长（现默认）', 'none': '插件关闭'},
    'en': {'off': 'keep all', 'step': 'drop all every step', 'keep1note': 'keep newest + note', 'big': 'drop over-long only (default)', 'none': 'plugin off'},
}
TEXT = {
    'zh': {'t1': '答对次数（每格 30 次运行，Qwen4）', 's1': 'noindex 上“每步全丢”对“全部保留”是唯一按预定规则成立的差别；插件关闭组没有在 noindex 上跑',
           't2': '耗时相对“全部保留”的倍数（中位数之比）', 's2': '虚线 = 1 倍（与全部保留相同）；竖线是 95% 区间', 'x': '倍'},
    'en': {'t1': 'Right answers (30 runs per cell, Qwen4)', 's1': 'On noindex, "drop all every step" vs "keep all" is the only difference established under the pre-set rule; "plugin off" was not run on noindex',
           't2': 'Wall time relative to "keep all" (ratio of medians)', 's2': 'Dashed line = 1x (same as keep all); whiskers are 95% intervals', 'x': 'x'},
}
FONT = "font-family=\"-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif\""
INK, SOFT, GRID = '#191919', '#666666', '#e4e4e4'

def bar(x, y, w, h, fill):
    r = min(4, w / 2, h)
    return f'<path d="M{x:.1f},{y + h:.1f} V{y + r:.1f} Q{x:.1f},{y:.1f} {x + r:.1f},{y:.1f} H{x + w - r:.1f} Q{x + w:.1f},{y:.1f} {x + w:.1f},{y + r:.1f} V{y + h:.1f} Z" fill="{fill}"/>'

def legend(arms, lang, x, y):
    out = []
    for arm in arms:
        out.append(f'<rect x="{x}" y="{y - 10}" width="12" height="12" rx="2" fill="{COLOR[arm]}"/><text x="{x + 17}" y="{y}" font-size="12" fill="{INK}">{NAME[lang][arm]}</text>')
        x += 17 + sum(13 if ord(c) > 255 else 6.6 for c in NAME[lang][arm]) + 18
    return ''.join(out)

def frame(w, h, title, sub, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" {FONT}>'
            f'<rect width="{w}" height="{h}" fill="#ffffff"/><text x="24" y="30" font-size="16" font-weight="600" fill="{INK}">{title}</text>'
            f'<text x="24" y="50" font-size="12" fill="{SOFT}">{sub}</text>{body}</svg>')

def chart_exact(lang):
    fams = ['ledger', 'ledger40', 'lookup', 'missing', 'noindex']
    w, h, left, top, plot_h = 860, 400, 56, 100, 240
    group = (w - left - 24) / len(fams)
    bw, gap = 24, 2
    out = [legend(ARMS, lang, 24, 78)]
    for v in (0, 10, 20, 30):
        y = top + plot_h - plot_h * v / 30
        out.append(f'<line x1="{left}" x2="{w - 24}" y1="{y}" y2="{y}" stroke="{GRID}"/><text x="{left - 8}" y="{y + 4}" font-size="11" fill="{SOFT}" text-anchor="end">{v}</text>')
    for i, fam in enumerate(fams):
        arms = [a for a in ARMS if f'{fam}/{a}' in S['cells']]
        x0 = left + group * i + (group - len(arms) * (bw + gap)) / 2
        for j, arm in enumerate(arms):
            k = S['cells'][f'{fam}/{arm}']['exact']
            x, bh = x0 + j * (bw + gap), plot_h * k / 30
            out.append(bar(x, top + plot_h - bh, bw, bh, COLOR[arm]))
            out.append(f'<text x="{x + bw / 2}" y="{top + plot_h - bh - 5}" font-size="11" fill="{INK}" text-anchor="middle">{k}</text>')
        out.append(f'<text x="{left + group * (i + .5)}" y="{top + plot_h + 20}" font-size="12" fill="{INK}" text-anchor="middle">{fam}</text>')
    out.append(f'<line x1="{left}" x2="{w - 24}" y1="{top + plot_h}" y2="{top + plot_h}" stroke="{SOFT}"/>')
    return frame(w, h, TEXT[lang]['t1'], TEXT[lang]['s1'], ''.join(out))

def chart_time(lang):
    fams, arms = ['ledger', 'ledger40', 'lookup', 'noindex'], ['step', 'keep1note', 'big']
    ratio = {(c['family'], c['arm']): c['ratio'] for c in S['cost'] if c['measure'] == 'seconds'}
    w, h, left, top, plot_h, top_v = 860, 400, 56, 100, 240, 9
    group = (w - left - 24) / len(fams)
    bw, gap = 34, 2
    Y = lambda v: top + plot_h - plot_h * min(v, top_v) / top_v
    out = [legend(arms, lang, 24, 78)]
    for v in range(0, top_v + 1, 2):
        out.append(f'<line x1="{left}" x2="{w - 24}" y1="{Y(v)}" y2="{Y(v)}" stroke="{GRID}"/><text x="{left - 8}" y="{Y(v) + 4}" font-size="11" fill="{SOFT}" text-anchor="end">{v}{TEXT[lang]["x"]}</text>')
    for i, fam in enumerate(fams):
        x0 = left + group * i + (group - len(arms) * (bw + gap)) / 2
        for j, arm in enumerate(arms):
            mid, lo, hi = ratio[(fam, arm)]
            x = x0 + j * (bw + gap)
            out.append(bar(x, Y(mid), bw, top + plot_h - Y(mid), COLOR[arm]))
            cx = x + bw / 2
            out.append(f'<line x1="{cx}" x2="{cx}" y1="{Y(lo)}" y2="{Y(hi)}" stroke="{INK}" stroke-width="1.5"/>')
            out.append(f'<text x="{cx}" y="{Y(hi) - 5}" font-size="11" fill="{INK}" text-anchor="middle">{mid:.2f}</text>')
        out.append(f'<text x="{left + group * (i + .5)}" y="{top + plot_h + 20}" font-size="12" fill="{INK}" text-anchor="middle">{fam}</text>')
    out.append(f'<line x1="{left}" x2="{w - 24}" y1="{Y(1)}" y2="{Y(1)}" stroke="{INK}" stroke-dasharray="5 4"/>')
    out.append(f'<line x1="{left}" x2="{w - 24}" y1="{top + plot_h}" y2="{top + plot_h}" stroke="{SOFT}"/>')
    return frame(w, h, TEXT[lang]['t2'], TEXT[lang]['s2'], ''.join(out))

for lang in ('zh', 'en'):
    for name, make in (('exact', chart_exact), ('time', chart_time)):
        open(os.path.join(here, f'{name}.{lang}.svg'), 'w', encoding='utf-8', newline='\n').write(make(lang))
print('written')
