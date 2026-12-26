import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Dev only: fill landing.html with the rendered landing page on each request, as scripts/prerender.mjs does at build.
// Open http://localhost:5173/landing.html to see it (the Worker serves it at "/" in production).
const devLanding = (): Plugin => ({
  name: 'quilark-dev-landing',
  apply: 'serve',
  async transformIndexHtml(html, ctx) {
    if (!ctx.server || !html.includes('<!--landing-->')) return html;
    const { render } = (await ctx.server.ssrLoadModule('/src/landing/render.tsx')) as { render: () => string };
    return html.replace('<!--landing-->', render());
  },
});

export default defineConfig({
  plugins: [
    react(),
    devLanding(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script',
      includeAssets: ['icons/icon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Quilark',
        short_name: 'Quilark',
        description: 'Find content, write it well, post it everywhere.',
        start_url: '/?app',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#F4F6F3',
        theme_color: '#F4F6F3',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The plugin only sets this for its own register code, not for injectRegister 'script'. Without it a new version
        // waits until every window is closed, which a phone app rarely is. lib/update.ts then reloads the screen.
        skipWaiting: true,
        // App shell only. API responses are never cached.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['landing.html'],
        // Off, or the precache would answer "/" with index.html before the denylist below is checked.
        directoryIndex: '',
        navigateFallback: '/index.html',
        // "/" goes to the network: the Worker picks the landing page or the app by session cookie.
        // The installed app starts at /?app, which the offline fallback still covers.
        navigateFallbackDenylist: [/^\/api\//, /^\/m\//, /^\/$/],
        runtimeCaching: [],
      },
    }),
  ],
  server: { proxy: { '/api': 'http://localhost:8787' } },
  build: {
    sourcemap: false,
    rollupOptions: { input: { main: 'index.html', landing: 'landing.html' } },
  },
});
