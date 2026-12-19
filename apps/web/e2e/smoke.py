# Browser smoke test at 375/768/1440. Run: build web, `npx wrangler dev` in apps/api, then `python apps/web/e2e/smoke.py <screenshot-dir>`.
import sys, time, json
from playwright.sync_api import sync_playwright, expect
import os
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
    ctx = b.new_context(viewport={'width': 375, 'height': 812}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(BASE); page.wait_for_load_state('networkidle')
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
    page.get_by_role('button', name='Add model').first.click()
    page.get_by_placeholder('Model').first.fill('llama-3.3-70b-versatile')
    page.get_by_role('button', name='Save').click()
    page.get_by_text('Try it').first.wait_for()
    no_hscroll(page, 'models'); shot(page, 'm-models')
    cookies = ctx.cookies()
    # Tablet + desktop
    for w, h, tag in [(768, 1024, 't'), (1440, 900, 'd')]:
        c2 = b.new_context(viewport={'width': w, 'height': h}); c2.add_cookies(cookies)
        pg = c2.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
        for path, name in [('/', 'home'), ('/keys', 'keys'), ('/models', 'models')]:
            pg.goto(BASE + path); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(300)
            no_hscroll(pg, f'{tag}{path}'); shot(pg, f'{tag}-{name}')
        side = pg.locator('.sidebar').is_visible(); tab = pg.locator('.tabbar').is_visible()
        print(tag, 'sidebar', side, 'tabbar', tab)
        c2.close()
    # PWA
    man = page.request.get(BASE + '/manifest.webmanifest')
    print('manifest', man.status, json.loads(man.text())['display'])
    print('sw', page.request.get(BASE + '/sw.js').status)
    hdr = page.request.get(BASE + '/').headers
    print('csp', 'content-security-policy' in hdr)
    b.close()
print('console errors:', errors)
print('E2E OK')
