"""Check the generated demo and export example responses for UI development."""
from pathlib import Path
from datetime import date, timedelta
from decimal import Decimal
from copy import deepcopy
import json

root = Path(__file__).resolve().parents[1] / 'data'
db = json.loads((root / 'demo.json').read_text())
out = root / 'api'
out.mkdir(exist_ok=True)


def write(name, obj):
    (out / (name + '.json')).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n')


for key in ('products', 'ads', 'contacts', 'tasks'):
    assert all(obj['id'] == i for i, obj in enumerate(db[key]))
ids = {o['id'] for o in db['orders']}
assert len(ids) == len(db['orders'])
assert all(t['order'] in ids for t in db['tasks'])
for row in db['orders'] + db['insights']:
    assert row['date'] == str(date(2026, 11, 16) + timedelta(days=row['day']))
    if row['ad'] is not None:
        assert 0 <= row['ad'] < len(db['ads'])
for order in db['orders']:
    assert 0 <= order['contact'] < len(db['contacts'])
    assert order['amount'] == db['products'][order['product']]['price']
    assert order['ad'] is None or db['ads'][order['ad']]['product'] == order['product']
assert len(db['insights']) == len({(r['ad'], r['day']) for r in db['insights']}) == 180

for f in db['flows']:
    nodes = {n['id']: n for n in f['nodes']}
    seen = set()

    def visit(key, path):
        assert key not in path
        seen.add(key)
        children = [e for e in f['edges'] if e[0] == key]
        kind = nodes[key]['kind']
        assert len(children) == {'condition': 2, 'end': 0}.get(kind, 1)
        for edge in children:
            visit(edge[1], path | {key})

    visit(0, set())
    assert seen == set(nodes)


def stats(lo, hi):
    orders = [o for o in db['orders'] if lo <= o['day'] <= hi and o['status'] == 'Lunas']
    revenue = sum(o['amount'] for o in orders)
    spend = sum(i['spend'] for i in db['insights'] if lo <= i['day'] <= hi)
    finance = db['finance']
    gross = revenue - len(orders) * finance['unitCost']
    fee = round(Decimal(str(finance['feeRate'])) * revenue)
    profit = gross - spend - fee - (hi - lo + 1) * finance['overheadDaily']
    return dict(paid_revenue=str(revenue), paid_orders=len(orders), gross_profit=str(gross),
                ad_spend=str(spend), operating_profit=str(profit))


now = stats(15, 29)
assert now == dict(paid_revenue='52007000', paid_orders=523, gross_profit='45731000',
                   ad_spend='12729000', operating_profit='28176825')
series = [dict(date=str(date(2026, 11, 16) + timedelta(days=i)), **stats(i, i)) for i in range(30)]
assert all(sum(int(r[k]) for r in series[15:]) == int(v) for k, v in now.items())
base = dict(revision='demo-1', simulation=True, as_of=db['asOf'],
            scope=dict(store_id='demo', timezone='Asia/Jakarta', currency='IDR'),
            filters={'from': '2026-12-01', 'to': '2026-12-15'},
            sources={k: dict(status=s, last_success_at='2026-12-15T' + t.replace('.', ':') + ':00+07:00')
                     for (k, s), t in zip([('scalev', 'live'), ('meta', 'live'), ('woowa', 'connected')],
                                           [db['sources'][n] for n in ('Scalev','Meta Ads','WooWa')])})
overview = dict(**base, metrics={k: dict(value=v, state='complete') for k, v in now.items()},
                previous=stats(0, 14), series=series,
                target=dict(month='2026-12', basis='paid_revenue', value=str(db['goal']),
                            daily_required=str((max(0, db['goal'] - int(now['paid_revenue'])) + 15) // 16)),
                recommendations=dict(enabled=True, reasons=[]),
                permissions=['overview.read', 'orders.read', 'ads.read', 'finance.read'],
                links=dict(paid_orders='#data', ad_spend='#iklan', operating_profit='#keuangan'),
                actions=[dict(kind='open_tasks', count=len(db['tasks'])), dict(kind='review_ad', id='AD-004'),
                         dict(kind='ready_product', id='product-5')])
write('overview', overview)
late = deepcopy(overview)
late['revision'] = 'demo-2'
late['sources']['meta'] = dict(status='stale', last_success_at='2026-12-15T21:30:00+07:00')
late['recommendations'] = dict(enabled=False, reasons=['META_STALE'])
late['actions'][1] = dict(kind='check_source', id='meta')
for k in ('ad_spend', 'operating_profit'):
    late['metrics'][k]['state'] = 'stale'
write('overview-meta-stale', late)
paid = [o for o in db['orders'] if o['day'] >= 15 and o['status'] == 'Lunas']
rows = []
for a in db['ads']:
    ins = [r for r in db['insights'] if r['day'] >= 15 and r['ad'] == a['id']]
    sold = [o for o in paid if o['ad'] == a['id']]
    spend = sum(r['spend'] for r in ins)
    rows.append(dict(ad_id='AD-%03d' % (a['id'] + 1), name=a['name'], campaign_name=a['campaign'],
                     product_id='product-' + str(a['product']), spend=str(spend),
                     impressions=sum(r['impressions'] for r in ins), link_clicks=sum(r['linkClicks'] for r in ins),
                     frequency=a['frequency'], frequency_previous=a['prevFreq'], paid_orders=len(sold),
                     paid_revenue=str(sum(o['amount'] for o in sold)),
                     cpa_paid=str(round(spend / len(sold))) if sold else None))
unmapped = [o for o in paid if o['ad'] is None]
assert sum(int(r['spend']) for r in rows) == int(now['ad_spend'])
assert sum(r['paid_orders'] for r in rows) == 438 and len(unmapped) == 85
assert sum(int(r['paid_revenue']) for r in rows) + sum(o['amount'] for o in unmapped) == int(now['paid_revenue'])
write('ads-insights', dict(**base, level='ad', unattributed_paid_orders=len(unmapped), items=rows))
print('OK · 4 graphs, 995 orders, 180 daily ad rows, totals, 3 API fixtures')

