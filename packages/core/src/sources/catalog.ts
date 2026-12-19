export type SourceCost = 'free' | 'free_key' | 'paid';
export type NewsApi = 'guardian' | 'newsapi' | 'gnews' | 'newsdata' | 'gdelt' | 'hn';

export interface CatalogParam {
  name: string;
  label: string;
  pattern: string; // anchored regex the value must match
  placeholder?: string;
  default?: string;
}

export interface CatalogSource {
  id: string;
  name: string;
  url: string; // may contain {param} placeholders
  kind: 'rss' | 'api';
  api?: NewsApi;
  topics: string[];
  lang: string;
  region?: string;
  cost: SourceCost;
  params?: CatalogParam[];
  keyUrl?: string; // where to get an API key (free_key / paid)
  note?: string; // licence / terms note shown behind (?)
}

/** Fill {param} placeholders. Each value must match its pattern; it is then URL-encoded. */
export function fillTemplate(src: CatalogSource, values: Record<string, string | undefined>): string {
  let url = src.url;
  for (const p of src.params ?? []) {
    const v = (values[p.name] ?? '').trim() || p.default || '';
    if (!v || !new RegExp(p.pattern, 'u').test(v)) throw new Error(`${p.label}: check the value.`);
    url = url.split(`{${p.name}}`).join(encodeURIComponent(v));
  }
  if (/\{[a-z_]+\}/i.test(url)) throw new Error('Missing value.');
  return url;
}

export function searchCatalog(list: CatalogSource[], q: string, topic?: string): CatalogSource[] {
  const needle = q.trim().toLowerCase();
  return list.filter((s) =>
    (!topic || s.topics.includes(topic)) &&
    (!needle || s.name.toLowerCase().includes(needle) || s.topics.some((t) => t.includes(needle)) || (s.region ?? '').toLowerCase() === needle),
  );
}
