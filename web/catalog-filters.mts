import type { Music, Shelf } from '../shared/contracts.mts';
export const facets = {
  kind: 'Type',
  year: 'Year',
  type: 'Release type',
  genres: 'Genre',
  labels: 'Label',
  language: 'Language',
  country: 'Country',
  secondaryTypes: 'Tags',
  duration: 'Duration',
  availability: 'Availability',
  series: 'Series',
};
export type Facet = keyof typeof facets;
export type Filters = Partial<Record<Facet, string>>;
export function values(item: Music, key: Facet): string[] {
  if (key === 'duration')
    return item.duration
      ? [
          item.duration < 1800
            ? 'Under 30 min'
            : item.duration < 3600
              ? '30–60 min'
              : '60+ min',
        ]
      : [];
  const field = item[key];
  if (key === 'availability')
    return [
      ...(item.library ? ['In library'] : []),
      ...(item.availability
        ? [item.availability]
        : item.library
          ? []
          : ['Unchecked']),
    ];
  return Array.isArray(field) ? field : field ? [String(field)] : [];
}
export const unique = (items: Music[]) => [
  ...new Map(
    items.map((i) => [
      [
        i.kind,
        i.mbid ? (i.artistMbid ?? '') : (i.source ?? ''),
        i.mbid || i.id,
      ].join('-'),
      i,
    ]),
  ).values(),
];
export function refine(
  shelves: Shelf[],
  filters: Filters,
  query: string,
  order: string,
) {
  const phrase = query.toLocaleLowerCase().trim();
  return shelves
    .map((row) => {
      const items = row.items.filter(
        (item) =>
          (!phrase ||
            [
              item.title,
              item.artist,
              ...(item.aliases ?? []),
              ...(item.credits ?? []),
            ].some((name) => name?.toLocaleLowerCase().includes(phrase))) &&
          (Object.keys(filters) as Facet[]).every(
            (key) => !filters[key] || values(item, key).includes(filters[key]!),
          ),
      );
      if (order === 'title')
        items.sort((a, b) => a.title.localeCompare(b.title));
      if (order === 'newest')
        items.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
      if (order === 'rating')
        items.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      return { ...row, items };
    })
    .filter((s) => s.items.length);
}
export function collections(items: Music[]) {
  const groups = new Map<string, Music[]>();
  for (const i of unique(items)) {
    const candidates = [
      ...(i.genres ?? []).map((t) => 'Genre · ' + t),
      ...(i.labels ?? []).map((t) => 'Label · ' + t),
      ...(i.series ?? []).map((t) => 'Series · ' + t),
    ];
    if (i.kind === 'album' && i.editions?.some((e) => /box set/i.test(e.name)))
      candidates.push('Box sets');
    if (i.kind === 'album' && i.type === 'EP') candidates.push('EPs');
    if (i.kind === 'album' && i.rating && i.rating >= 8)
      candidates.push('Top rated');
    if (i.kind === 'album' && i.secondaryTypes?.includes('Compilation'))
      candidates.push('Compilations');
    for (const name of candidates)
      groups.set(name, [...(groups.get(name) ?? []), i]);
  }
  return [...groups].map(([title, items]) => ({ title, items }));
}
