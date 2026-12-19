import type { CatalogSource } from '@autopilot/core';
import adapters from '../../../catalog/sources/adapters.json';
import world from '../../../catalog/sources/world.json';
import regional from '../../../catalog/sources/regional.json';
import tech from '../../../catalog/sources/tech.json';
import ai from '../../../catalog/sources/ai.json';
import business from '../../../catalog/sources/business.json';
import crypto from '../../../catalog/sources/crypto.json';
import science from '../../../catalog/sources/science.json';
import health from '../../../catalog/sources/health.json';
import sports from '../../../catalog/sources/sports.json';
import gaming from '../../../catalog/sources/gaming.json';
import design from '../../../catalog/sources/design.json';
import marketing from '../../../catalog/sources/marketing.json';
import entertainment from '../../../catalog/sources/entertainment.json';
import dev from '../../../catalog/sources/dev.json';

export const CATALOG = [
  adapters, world, regional, tech, ai, business, crypto, science, health, sports, gaming, design, marketing, entertainment, dev,
].flat() as CatalogSource[];

export const CATALOG_BY_ID = new Map(CATALOG.map((s) => [s.id, s]));

const counts = new Map<string, number>();
for (const s of CATALOG) for (const t of s.topics) counts.set(t, (counts.get(t) ?? 0) + 1);
/** Topics with at least 3 sources, most common first. */
export const TOPICS = [...counts].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).map(([t]) => t);
