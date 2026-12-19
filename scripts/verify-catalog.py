"""Check every fixed-URL catalogue feed once. Usage: python scripts/verify-catalog.py [--json out.json]
Prints FAIL lines for feeds that don't answer with a feed. Templates ({param}) are skipped."""
import json, sys, re, gzip, glob, os, concurrent.futures as cf, urllib.request

ROOT = os.path.join(os.path.dirname(__file__), '..', 'catalog', 'sources')
UA = 'Mozilla/5.0 (compatible; ContentAutopilotCatalogCheck/1.0)'

def check(src):
    req = urllib.request.Request(src['url'], headers={'User-Agent': UA, 'Accept': 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8', 'Accept-Encoding': 'gzip'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read(3_000_000)
            if r.headers.get('Content-Encoding') == 'gzip':
                body = gzip.decompress(body)
            text = body.decode('utf-8', 'replace')
            head = text[:3000]
            if not re.search(r'<rss\b|<feed\b|<rdf:RDF\b', head, re.I):
                return src['id'], False, f'not a feed ({r.headers.get("Content-Type")})'
            n = len(re.findall(r'<item\b|<entry\b', text, re.I))
            return src['id'], n > 0, f'{n} items'
    except Exception as e:
        return src['id'], False, type(e).__name__ + ': ' + str(e)[:80]

sources = []
for f in sorted(glob.glob(os.path.join(ROOT, '*.json'))):
    sources += [s for s in json.load(open(f, encoding='utf-8')) if s['kind'] == 'rss' and '{' not in s['url']]
with cf.ThreadPoolExecutor(16) as ex:
    results = list(ex.map(check, sources))
bad = [r for r in results if not r[1]]
for r in bad:
    print('FAIL', r[0], r[2])
print(f'{len(results) - len(bad)}/{len(results)} ok')
if '--json' in sys.argv:
    json.dump({r[0]: r[2] for r in bad}, open(sys.argv[sys.argv.index('--json') + 1], 'w'), indent=1)
