// After `vite build`: renders routes/Landing.tsx to HTML and writes it into dist/landing.html,
// which the Worker serves at "/" to signed-out visitors. Fails the build if anything is off.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const file = fileURLToPath(new URL('../dist/landing.html', import.meta.url));

const vite = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' });
try {
  const { render } = await vite.ssrLoadModule('/src/landing/render.tsx');
  const body = render();
  const html = await readFile(file, 'utf8');
  if (!html.includes('<!--landing-->')) throw new Error('dist/landing.html has no <!--landing--> marker');
  if (/\sstyle="/.test(body)) throw new Error('landing markup has a style attribute: the CSP blocks it, move it to landing.css');
  // The service worker is the app's (offline shell); registering it here costs a ~100 ms long task on a page that
  // doesn't use it. It registers when the visitor opens the app.
  const sw = /\s*<script id="vite-plugin-pwa:register-sw" src="\/registerSW\.js"><\/script>/;
  if (!sw.test(html)) console.warn('prerender: registerSW script tag not found (vite-plugin-pwa changed?)');
  await writeFile(file, html.replace(sw, '').replace('<!--landing-->', body));
  console.log(`prerender: dist/landing.html (${Math.round(body.length / 1024)} kB of markup)`);
} finally {
  await vite.close();
}
