# Browser smoke test at 375/768/1440. Run: build web, `npx wrangler dev` in apps/api, then `python apps/web/e2e/smoke.py <screenshot-dir>`.
import sys, time, json
from playwright.sync_api import sync_playwright, expect
import os, hmac, hashlib, re
BASE = os.environ.get('BASE', 'http://localhost:8787')
OUT = sys.argv[1]
FAKE = 'gsk_' + 'FAKEFAKE' + '1234567890abcd'
errors = []
def shot(page, name):
    page.wait_for_timeout(350)
    dlg = page.locator('dialog[open]').count() > 0
    page.screenshot(path=f'{OUT}/{name}.png', full_page=not dlg)
def no_hscroll(page, where):
    w = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
    assert w[0] <= w[1], f'horizontal scroll at {where}: {w}'

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    # Local only: a per-run test IP so repeated runs don't hit the sign-up limit (Cloudflare overwrites this header in production).
    run_ip = {'cf-connecting-ip': f'198.18.{int(time.time()) % 250}.{int(time.time() * 7) % 250}'}
    ctx = b.new_context(viewport={'width': 375, 'height': 812}, device_scale_factor=2, is_mobile=True, has_touch=True, extra_http_headers=run_ip)
    page = ctx.new_page()
    page.set_default_timeout(12000)
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(BASE); page.wait_for_load_state('networkidle')
    page.get_by_role('heading', level=1).wait_for()
    assert 'sound like a bot' in page.get_by_role('heading', level=1).get_attribute('aria-label')
    # phone menu opens, lists the page links, closes with Escape
    page.get_by_role('button', name='Open the menu').click()
    expect(page.locator('#lp-menu').get_by_role('link', name='Networks')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.locator('#lp-menu')).to_be_hidden()
    no_hscroll(page, 'landing'); page.screenshot(path=f'{OUT}/m-landing-full.png', full_page=True)
    for w, h, tag in [(768, 1024, 't'), (1440, 900, 'd')]:
        page.set_viewport_size({'width': w, 'height': h}); page.wait_for_timeout(200)
        no_hscroll(page, f'{tag} landing'); shot(page, f'{tag}-landing')
    page.set_viewport_size({'width': 375, 'height': 812})
    page.locator('.finale__fine').get_by_role('link', name='Sign in').click()
    page.wait_for_url('**/sign-in')
    shot(page, 'm-signin')
    page.get_by_role('link', name='Create an account').click()
    email = f'e2e{int(time.time())}@example.com'
    page.get_by_label('Email').fill(email)
    page.get_by_label('Password').fill('correct-horse-battery')
    shot(page, 'm-signup')
    page.get_by_role('button', name='Create account').click()
    page.get_by_role('heading', name='Get set up').wait_for()
    page.wait_for_load_state('networkidle')
    no_hscroll(page, 'home'); shot(page, 'm-home')
    assert page.locator('.tabbar').is_visible() and not page.locator('.sidebar').is_visible()
    # Help tip opens
    page.get_by_role('button', name='Help: Setup').click()
    page.locator('.help-pop').wait_for(); shot(page, 'm-help'); page.keyboard.press('Escape')
    # Keys
    page.get_by_role('link', name='Add an AI key').click()
    page.get_by_role('heading', name='No keys yet').wait_for(); shot(page, 'm-keys-empty')
    page.get_by_role('button', name='Add key').click()
    page.locator('dialog[open] .pick').first.wait_for(); shot(page, 'm-add-picker')
    page.locator('dialog[open] .pick', has_text='Groq').click()
    page.get_by_role('textbox', name='API key', exact=True).fill('  ' + FAKE + '  ')
    shot(page, 'm-add-form')
    page.get_by_role('button', name='Save key').click()
    page.locator('.list-row').first.wait_for()
    txt = page.content()
    assert 'FAKEFAKE' not in txt, 'plain key in page!'
    assert 'gsk…abcd' in txt, 'masked key missing'
    no_hscroll(page, 'keys'); shot(page, 'm-keys-list')
    # More sheet
    page.locator('.tabbar').get_by_role('button', name='More').click()
    page.locator('dialog[open]').wait_for(); shot(page, 'm-more')
    page.locator('dialog[open]').get_by_role('link', name='Models').click()
    page.get_by_role('heading', name='Write').wait_for()
    expect(page.get_by_role('button', name='Add model').first).to_be_enabled()
    page.get_by_role('button', name='Add model').first.click()
    page.get_by_role('combobox', name='Model').first.fill('llama-3.3-70b-versatile')
    page.keyboard.press('Enter')
    page.get_by_role('button', name='Save').click()
    page.get_by_role('button', name='Write', exact=True, expanded=False).click()  # saving folds the step
    page.get_by_text('Try it').first.wait_for()
    no_hscroll(page, 'models'); shot(page, 'm-models')
    # ---- Sources ----
    page.goto(BASE + '/sources'); page.wait_for_load_state('networkidle')
    page.get_by_role('tab', name='Catalogue').wait_for()
    page.get_by_label('Search catalogue').fill('verge')
    expect(page.locator('.list-row', has_text='The Verge (AI)')).to_have_count(1)
    page.get_by_role('button', name='Add The Verge', exact=True).click()
    page.locator('.added').first.wait_for()
    page.get_by_label('Search catalogue').fill('')
    page.wait_for_timeout(400); no_hscroll(page, 'catalogue'); shot(page, 'm-catalogue')
    page.get_by_label('Search catalogue').fill('subreddit')
    expect(page.locator('.list-row')).to_have_count(1)
    page.get_by_role('button', name='Set up').click()
    sub = f'e2e{int(time.time()) % 10**8}'
    page.get_by_role('textbox', name='Subreddit name').fill(sub)
    page.get_by_role('textbox', name='Keywords').fill('ai, phone')
    shot(page, 'm-connect')
    page.get_by_role('button', name='Connect', exact=True).click()
    page.wait_for_selector('dialog[open]', state='detached')
    page.get_by_role('tab', name='Mine').click()
    expect(page.locator('.list-row')).to_have_count(2)
    no_hscroll(page, 'mine'); shot(page, 'm-sources-mine')
    # Add URL: private address refused
    page.get_by_role('button', name='Add URL').click()
    page.get_by_role('textbox', name='Website or feed address').fill('http://10.0.0.1/feed')
    page.locator('dialog[open]').get_by_role('button', name='Check', exact=True).click()
    page.locator('dialog[open] .field-error').wait_for()
    assert 'rivate' in page.locator('dialog[open] .field-error').inner_text()
    shot(page, 'm-addurl-blocked'); page.keyboard.press('Escape')
    # Seed the inbox through the signed ingest endpoint, like the Actions fetcher does.
    secret = re.search(r'^INGEST_SECRET=(.+)$', open(os.path.join(os.path.dirname(__file__), '..', '..', 'api', '.dev.vars')).read(), re.M).group(1).strip()
    def signed(method, path, body=''):
        ts = str(int(time.time() * 1000))
        sig = hmac.new(secret.encode(), f'{ts}.{method}.{path}.{body}'.encode(), hashlib.sha256).hexdigest()
        return {'x-ingest-timestamp': ts, 'x-ingest-signature': sig, 'content-type': 'application/json'}
    due = page.request.get(BASE + '/api/ingest/due', headers=signed('GET', '/api/ingest/due')).json()
    target = next(s for s in due['sources'] if f'/r/{sub}/' in s['url'])
    items = [
        {'guid': f'g{i}', 'title': t, 'url': f'https://www.theverge.com/e2e/{i}', 'summary': sm, 'publishedAt': int(time.time() * 1000) - i * 3600_000}
        for i, (t, sm) in enumerate([
            ('A phone with a week of battery is finally here', '<script>alert(1)</script>Reviewers ran it for nine days on one charge.'),
            ('<b>Bold</b> claims about chips', '<script>alert(1)</script>Arm and RISC-V compared, again.'),
            ('Why every app now has an AI button, and who asked for it', 'A long look at the feature nobody can turn off. ' * 4),
        ])]
    body = json.dumps({'results': [{'sourceId': target['id'], 'ok': True, 'items': items}]})
    r = page.request.post(BASE + '/api/ingest', data=body, headers=signed('POST', '/api/ingest', body))
    assert r.status == 200 and r.json()['added'] == 3, r.text()
    page.locator('.tabbar').get_by_role('link', name='Inbox').click()
    page.locator('.feed-item:not(.skeleton)').first.wait_for()
    mine = page.locator('.feed-item', has_text=f'Subreddit: {sub}')
    expect(mine).to_have_count(2)  # keywords 'ai, phone' hide the chips story
    assert '<script>' not in page.locator('.feed').inner_html() and 'alert(1)' not in page.locator('.feed').inner_text()
    no_hscroll(page, 'inbox'); shot(page, 'm-inbox')
    mine.nth(1).get_by_role('button', name='Save').click()
    mine.first.get_by_role('button', name='Dismiss').click()
    expect(mine).to_have_count(1)
    page.get_by_role('tab', name='Saved').click()
    expect(page.locator('.feed-item')).to_have_count(1)
    shot(page, 'm-inbox-saved')
    # ---- Studio ----
    page.locator('.feed-item').first.get_by_role('link', name='Draft').click()
    page.wait_for_url('**/studio/dr_*')
    draft_path = '/' + page.url.split('/', 3)[3]
    page.get_by_label('X text').fill("In today's fast-paced world we delve into a game-changer!! " + 'x' * 250)
    expect(page.locator('.slop-list mark').first).to_be_visible()
    assert page.locator('.editor-foot .over').count() == 1, 'over-limit counter not shown'
    page.get_by_role('button', name='LinkedIn', exact=True).click()
    page.get_by_role('tab', name='X').click()
    page.get_by_role('button', name='Copy to empty').click()
    expect(page.locator('.save-state')).to_have_text('Saved', timeout=5000)
    no_hscroll(page, 'studio'); shot(page, 'm-studio')
    page.get_by_role('button', name='Write').click()
    page.locator('.toast-bad').wait_for(timeout=30000)  # fake Groq key: clear error, no crash
    page.reload(); page.wait_for_load_state('networkidle')
    expect(page.get_by_label('X text')).to_have_value(re.compile('^In today'))
    page.get_by_role('tab', name='LinkedIn').click()
    expect(page.get_by_label('LinkedIn text')).to_have_value(re.compile('^In today'))
    # ---- Images ----
    page.get_by_role('tab', name='X').click()
    page.get_by_role('button', name='Image', exact=True).click()
    page.get_by_role('tab', name='AI').click()
    expect(page.get_by_role('link', name='Set one in Models')).to_be_visible()
    page.get_by_role('tab', name='Card').click()
    page.get_by_role('button', name='Pine').click()
    page.get_by_role('textbox', name='Top line').fill('Daily brief')
    page.wait_for_timeout(300)
    shot(page, 'm-card')
    page.get_by_role('button', name='Use card').click()
    page.wait_for_selector('dialog[open]', state='detached')
    expect(page.locator('.media-thumb')).to_have_count(1)
    expect(page.locator('.preview-img')).to_be_visible()
    # Upload: a tiny real PNG from a canvas in the page.
    png = page.evaluate('''() => { const c = document.createElement('canvas'); c.width = 40; c.height = 30;
      const x = c.getContext('2d'); x.fillStyle = '#1e6b55'; x.fillRect(0, 0, 40, 30); return c.toDataURL('image/png').split(',')[1]; }''')
    import base64
    page.get_by_role('button', name='Image', exact=True).click()
    page.get_by_role('tab', name='Upload').click()
    page.locator('input[type=file]').set_input_files(files=[{'name': 'square.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(png)}])
    page.wait_for_selector('dialog[open]', state='detached')
    expect(page.locator('.media-thumb')).to_have_count(2)
    expect(page.locator('.save-state')).to_have_text('Saved', timeout=5000)
    no_hscroll(page, 'studio images'); shot(page, 'm-studio-images')
    page.reload(); page.wait_for_load_state('networkidle')
    expect(page.locator('.media-thumb')).to_have_count(2)
    page.locator('.media-thumb').first.get_by_role('button', name='Remove image').click()
    expect(page.locator('.media-thumb')).to_have_count(1)
    # SVG must be refused by the server, even when posted directly.
    st = page.evaluate('''async () => (await fetch('/api/media/upload?kind=upload', { method: 'POST', headers: { 'content-type': 'image/svg+xml' }, body: '<svg xmlns="http://www.w3.org/2000/svg"/>' })).status''')
    assert st == 400, f'svg upload status {st}'
    # ---- Channels + publish ----
    page.goto(BASE + '/channels'); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='Add channel').click()
    page.get_by_role('button', name='Telegram').click()
    page.get_by_role('radio', name='Own bot').click()
    expect(page.get_by_text('Your own bot is a Pro feature')).to_be_visible()
    page.get_by_role('button', name='All types').click()
    page.get_by_role('button', name='Webhook').click()
    page.get_by_role('textbox', name='URL', exact=True).fill('https://hooks.example.com/in')
    page.get_by_role('textbox', name='Name (optional)').fill('My hook')
    shot(page, 'm-channel-add')
    page.get_by_role('button', name='Check and add').click()
    page.wait_for_selector('dialog[open]', state='detached')
    expect(page.locator('.list-row', has_text='My hook')).to_have_count(1)
    no_hscroll(page, 'channels'); shot(page, 'm-channels')
    # Sign-in channel: own app setup, then the Sign in button (not clicked: it leaves the site).
    page.get_by_role('button', name='Add').click()
    page.get_by_role('button', name='LinkedIn').click()
    expect(page.get_by_role('textbox', name='Redirect URL')).to_have_value(BASE + '/api/oauth/callback/linkedin')
    page.get_by_role('textbox', name='Client ID').fill('86testclient')
    page.get_by_role('textbox', name='Client secret').fill('test-secret-value-123')
    shot(page, 'm-oauth-setup')
    page.get_by_role('button', name='Save app').click()
    expect(page.get_by_role('button', name='Sign in with LinkedIn')).to_be_visible()
    shot(page, 'm-oauth-ready')
    page.get_by_role('button', name='Close').click()
    # A failed sign-in comes back with a notice; an unknown grant shows an expiry message.
    page.goto(BASE + '/channels?oauth=error&msg=Redirect%20URL%20mismatch'); page.wait_for_load_state('networkidle')
    expect(page.get_by_role('alert')).to_contain_text('Redirect URL mismatch')
    page.goto(BASE + '/channels?grant=og_unknown'); page.wait_for_load_state('networkidle')
    expect(page.locator('dialog[open]').get_by_role('alert')).to_contain_text('expired')
    page.get_by_role('button', name='Close', exact=True).last.click()
    page.goto(BASE + draft_path); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='Publish').click()
    expect(page.locator('.check-row', has_text='My hook')).to_be_visible()
    expect(page.get_by_role('link', name='Open').first).to_be_visible()
    page.locator('.check-row', has_text='My hook').locator('input').check()
    page.get_by_role('tab', name='Later').click()
    shot(page, 'm-publish')
    page.get_by_role('button', name='Schedule').click()
    page.get_by_text('Scheduled for').wait_for()
    page.goto(BASE + '/queue'); page.wait_for_load_state('networkidle')
    expect(page.locator('.q-row', has_text='My hook')).to_have_count(1)
    no_hscroll(page, 'queue'); shot(page, 'm-queue')
    page.get_by_role('button', name='Cancel post').click()
    expect(page.locator('.q-row')).to_have_count(0)
    # ---- Prompts ----
    page.goto(BASE + '/prompts'); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='Opinion').click()
    page.get_by_role('button', name='Copy and edit').click()
    page.get_by_role('textbox', name='Name').fill('My opinion')
    shot(page, 'm-prompt-edit')
    page.get_by_role('button', name='Save prompt').click()
    page.wait_for_selector('dialog[open]', state='detached')
    expect(page.locator('.list-row', has_text='My opinion')).to_have_count(1)
    page.get_by_role('tab', name='Style').click()
    page.get_by_role('textbox', name='Tone').fill('dry')
    page.get_by_role('button', name='Save style').click()
    page.get_by_text('Style saved.').wait_for()
    no_hscroll(page, 'prompts'); shot(page, 'm-style')
    # ---- Automations ----
    page.goto(BASE + '/automations'); page.wait_for_load_state('networkidle')
    page.get_by_role('heading', name='No rules yet').wait_for(); shot(page, 'm-auto-empty')
    page.get_by_role('button', name='New rule').click()
    page.get_by_role('textbox', name='Name').fill('Robot news')
    page.get_by_role('textbox', name='Match words').fill('robots, ai')
    page.get_by_role('textbox', name='Match words').press_sequentially('blockch')
    page.get_by_role('group', name='Suggested for Match words').get_by_role('button', name='blockchain', exact=True).click()
    expect(page.locator('dialog[open] .tag')).to_have_text(['robots', 'ai', 'blockchain'])
    page.get_by_role('button', name='Help: Match words').click()
    page.locator('dialog[open] .help-pop').wait_for(); page.keyboard.press('Escape')
    page.get_by_role('radio', name='Autopilot').click()
    page.locator('input[name=dailyCap]').fill('10')
    page.get_by_label('Quiet from').fill('22:00')
    page.get_by_label('Quiet until').fill('07:00')
    shot(page, 'm-rule-form')
    page.get_by_role('button', name='Save').click()
    page.wait_for_selector('dialog[open]', state='detached')
    row = page.locator('.list-row', has_text='Robot news')
    expect(row).to_have_count(1)
    expect(row).to_contain_text('Autopilot')
    row.get_by_role('switch').click()
    page.get_by_text('Rule off.').wait_for()
    no_hscroll(page, 'automations'); shot(page, 'm-automations')
    # ---- My flow ----
    page.goto(BASE + '/flow'); page.wait_for_load_state('networkidle')
    expect(page.locator('.flow [data-node].flow-node')).to_have_count(8)
    no_hscroll(page, 'flow'); shot(page, 'm-flow')
    page.get_by_role('button', name='Words match').click()
    expect(page.locator('dialog[open] .flow-items > li')).to_have_count(8)
    expect(page.locator('#flow-words')).to_contain_text('Change: Match words'); page.keyboard.press('Escape')
    # ---- Settings ----
    page.goto(BASE + '/settings'); page.wait_for_load_state('networkidle')
    page.get_by_role('heading', name='Telegram').wait_for()
    no_hscroll(page, 'settings'); shot(page, 'm-settings')
    page.get_by_role('button', name='Delete account').click()
    page.get_by_role('textbox', name='to confirm').fill('wrong@example.com')
    page.locator('dialog[open]').get_by_role('button', name='Delete account').click()
    expect(page.locator('dialog[open]').get_by_role('alert')).to_contain_text('Type your email')
    shot(page, 'm-delete-account')
    page.get_by_role('button', name='Cancel').click()
    # Legal pages are public.
    anon = b.new_context(viewport={'width': 375, 'height': 812}, extra_http_headers=run_ip)
    ap = anon.new_page()
    for path, heading in [('/privacy', 'Privacy'), ('/terms', 'Terms'), ('/data-deletion', 'Delete your data')]:
        ap.goto(BASE + path); ap.wait_for_load_state('networkidle')
        ap.get_by_role('heading', name=heading, exact=True).wait_for()
        no_hscroll(ap, path)
    shot(ap, 'm-privacy')
    anon.close()
    cookies = ctx.cookies()
    # Tablet + desktop, loaded side by side to halve the wait
    wide = []
    for w, h, tag in [(768, 1024, 't'), (1440, 900, 'd')]:
        c2 = b.new_context(viewport={'width': w, 'height': h}, extra_http_headers=run_ip); c2.add_cookies(cookies)
        pg = c2.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
        wide.append((tag, pg))
    for path, name in [('/', 'home'), ('/keys', 'keys'), ('/models', 'models'), ('/sources', 'sources'), ('/inbox', 'inbox'), (draft_path, 'studio'), ('/prompts', 'prompts'), ('/channels', 'channels'), ('/queue', 'queue'), ('/automations', 'automations'), ('/flow', 'flow'), ('/settings', 'settings')]:
        for tag, pg in wide: pg.goto(BASE + path, wait_until='commit')
        for tag, pg in wide:
            pg.wait_for_load_state('networkidle')
            no_hscroll(pg, f'{tag}{path}'); shot(pg, f'{tag}-{name}')
    for tag, pg in wide:
        print(tag, 'sidebar', pg.locator('.sidebar').is_visible(), 'tabbar', pg.locator('.tabbar').is_visible())
        pg.context.close()
    # PWA
    man = page.request.get(BASE + '/manifest.webmanifest')
    print('manifest', man.status, json.loads(man.text())['display'])
    print('sw', page.request.get(BASE + '/sw.js').status)
    hdr = page.request.get(BASE + '/').headers
    print('csp', 'content-security-policy' in hdr)
    b.close()
print('console errors:', errors)
print('E2E OK')
