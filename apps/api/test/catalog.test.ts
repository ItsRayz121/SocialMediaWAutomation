import { describe, it, expect } from 'vitest';
import { assertPublicUrl } from '@autopilot/core';
import { CATALOG, TOPICS } from '../src/catalog';

describe('catalogue data', () => {
  it('has unique ids and valid fields', () => {
    const ids = new Set<string>();
    for (const s of CATALOG) {
      expect(ids.has(s.id), s.id).toBe(false);
      ids.add(s.id);
      expect(s.id).toMatch(/^[a-z0-9-]+$/);
      expect(s.name.length).toBeGreaterThan(1);
      expect(['rss', 'api']).toContain(s.kind);
      expect(['free', 'free_key', 'paid']).toContain(s.cost);
      expect(s.topics.length).toBeGreaterThan(0);
      if (s.kind === 'api') expect(s.api, s.id).toBeTruthy();
      if (s.cost !== 'free') expect(s.keyUrl, s.id).toMatch(/^https:\/\//);
      const placeholders = [...s.url.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]);
      expect(placeholders.sort(), s.id).toEqual((s.params ?? []).map((p) => p.name).sort());
      for (const p of s.params ?? []) {
        expect(() => new RegExp(p.pattern, 'u'), `${s.id}.${p.name}`).not.toThrow();
        expect(p.pattern.startsWith('^') && p.pattern.endsWith('$'), `${s.id}.${p.name} anchored`).toBe(true);
      }
      expect(() => assertPublicUrl(s.url.replace(/\{[a-z_]+\}/g, 'x'))).not.toThrow();
    }
    expect(CATALOG.length).toBeGreaterThan(150);
    expect(TOPICS).toContain('news');
  });
});
