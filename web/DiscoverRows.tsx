import { useState, type ReactNode } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  BookmarkIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Button } from './components/Controls.tsx';
import { request } from './api.mts';
import type { Session, Shelf } from '../shared/contracts.mts';
import { rows, type Layout, type Row } from '../shared/profile.mts';
import { usePanel } from './Panel.tsx';
import { translate as t, totalResults } from './locale.mts';
import {
  collections,
  facets,
  values,
  refine,
  type Filters,
  type Facet,
} from './catalog-filters.mts';

export function useLayout(session: Session) {
  const panel = usePanel<Layout>(session, 'layout');
  const data = panel.data ?? {
    order: Object.keys(rows) as Row[],
    hidden: [],
    searches: [],
    revision: 0,
  };
  function save(update: Partial<Layout>) {
    if (!panel.data) return;
    return panel.change(
      () =>
        request<Layout>('layout', session, {
          revision: String(data.revision),
          config: JSON.stringify({ ...data, ...update }),
        }),
      'Discover updated.',
    );
  }
  return { ...panel, data, save };
}
type LayoutPanel = ReturnType<typeof useLayout>;
export function Customize({ layout }: { layout: LayoutPanel }) {
  const [draft, set] = useState<Layout>();
  const state = draft ?? layout.data;
  const { order, hidden } = state;
  function move(at: number, delta: number) {
    const next = order.slice();
    next.splice(at + delta, 0, ...next.splice(at, 1));
    set({ ...state, order: next });
  }
  return (
    <details className="customize">
      <summary>
        <AdjustmentsHorizontalIcon />
        {t('Customize Discover')}
      </summary>
      {layout.feedback}
      <ol>
        {order.map((key, n) => (
          <li key={key}>
            <label>
              <input
                type="checkbox"
                checked={!hidden.includes(key)}
                onChange={(e) =>
                  set({
                    ...state,
                    hidden: e.target.checked
                      ? hidden.filter((r) => r !== key)
                      : hidden.concat(key),
                  })
                }
              />{' '}
              {t(rows[key])}
            </label>
            <Button
              disabled={!n}
              aria-label={'Move up ' + rows[key]}
              onClick={() => move(n, -1)}
            >
              <ArrowUpIcon />
            </Button>
            <Button
              disabled={n === order.length - 1}
              aria-label={'Move down ' + rows[key]}
              onClick={() => move(n, 1)}
            >
              <ArrowDownIcon />
            </Button>
          </li>
        ))}
      </ol>
      <div className="row">
        <Button
          className="primary"
          disabled={layout.busy || !draft}
          onClick={() => {
            void layout.save({ order, hidden });
            set(undefined);
          }}
        >
          Save layout
        </Button>
        <Button
          onClick={() =>
            set({ ...state, order: Object.keys(rows) as Row[], hidden: [] })
          }
        >
          {t('Reset')}
        </Button>
        <Button disabled={!draft} onClick={() => set(undefined)}>
          Cancel
        </Button>
      </div>
    </details>
  );
}
export function SaveSearch({
  layout,
  term,
}: {
  layout: LayoutPanel;
  term: string;
}) {
  const { searches } = layout.data;
  const saved = searches.includes(term);
  if (!term || term.length > 80) return null;
  return (
    <>
      <Button
        disabled={layout.busy || (!saved && searches.length >= 10)}
        aria-pressed={saved}
        onClick={() =>
          void layout.save({
            searches: saved
              ? searches.filter((s) => s !== term)
              : searches.concat(term),
          })
        }
      >
        <BookmarkIcon />
        {saved ? 'Remove saved search' : 'Save search'}
      </Button>
      {layout.feedback}
    </>
  );
}
type Props = {
  layout: LayoutPanel;
  shelves: Shelf[];
  find: (name: string) => void;
  recent: ReactNode;
  saved: ReactNode;
  render: (row: Shelf, expanded?: boolean) => ReactNode;
  picker: (row: Shelf) => ReactNode;
};
export function HomeRows({
  shelves,
  layout,
  find,
  recent,
  saved,
  render,
  picker,
}: Props) {
  const [collection, choose] = useState('');
  const { order, hidden, searches } = layout.data;
  const groups = collections(shelves.flatMap((s) => s.items));
  const selected = groups.find((g) => g.title === collection);
  const slots: Partial<Record<Row, ReactNode>> = {
    recent,
    saved,
    searches: searches.length > 0 && (
      <div className="catalog-group">
        <h2>Saved searches</h2>
        <div className="row">
          {searches.map((q) => (
            <span className="search-chip" key={q}>
              <Button onClick={() => find(q)}>{q}</Button>
              <Button
                aria-label={'Remove ' + q}
                disabled={layout.busy}
                onClick={() =>
                  void layout.save({
                    searches: searches.filter((t) => q !== t),
                  })
                }
              >
                <XMarkIcon />
              </Button>
            </span>
          ))}
        </div>
      </div>
    ),
    collections: !!groups.length && (
      <div className="catalog-group">
        <h2>Browse collections</h2>
        <div className="row">
          {groups.slice(0, 40).map((g) => (
            <Button key={g.title} onClick={() => choose(g.title)}>
              {g.title}
            </Button>
          ))}
        </div>
      </div>
    ),
  };
  const ids: Record<string, Row> = {
    'New Releases': 'new',
    'Recently Added Artists': 'artists',
    'Coming Soon': 'upcoming',
    'More Artists': 'more',
    'Popular here · 30 days': 'popular',
    'Based on artists you follow': 'recommended',
  };
  const page = (key: Row) => (
    <div key={key}>
      {slots[key]}
      {shelves
        .filter((s) => (ids[s.title] ?? 'new') === key)
        .map((s) => render(s))}
    </div>
  );
  if (selected)
    return (
      <div className="collection-page">
        <Button onClick={() => choose('')}>All collections</Button>
        <p>
          From the current library shelves. Recheck availability before
          submitting.
        </p>
        {picker(selected)}
        {selected.items.some(
          (i) => i.kind === 'album' && (!i.mbid || !i.artistMbid),
        ) && (
          <p>
            Some albums lack a verified artist and release group. Open each one
            to find a match.
          </p>
        )}
        {render(selected, true)}
      </div>
    );
  return <>{order.filter((key) => !hidden.includes(key)).map(page)}</>;
}

export function ResultRows({
  shelves,
  render,
  picker,
}: {
  shelves: Shelf[];
  render: Props['render'];
  picker?: Props['picker'];
}) {
  const [filters, set] = useState<Filters>({});
  const [query, find] = useState('');
  const [order, sort] = useState('');
  const [page, at] = useState(0);
  const all = shelves.flatMap((s) => s.items);
  const filtered = refine(shelves, filters, query, order);
  const results = filtered.flatMap((s) => s.items);
  const size = 48;
  const pages = Math.max(1, Math.ceil(results.length / size));
  const current = Math.min(pages - 1, page);
  let offset = 0;
  const clear = () => {
    set({});
    find('');
    sort('');
    at(0);
  };
  return (
    <>
      <details className="filter-panel">
        <summary>
          <AdjustmentsHorizontalIcon />
          {t('Filters')} · {totalResults(results.length)}
        </summary>
        <div className="filter-grid">
          <label>
            Title, artist or alias
            <input
              type="search"
              value={query}
              onChange={(e) => {
                at(0);
                find(e.target.value);
              }}
            />
          </label>
          <label>
            Sort
            <select
              value={order}
              onChange={(e) => {
                at(0);
                sort(e.target.value);
              }}
            >
              <option value="">Relevance</option>
              <option value="title">Title</option>
              <option value="newest">Newest first</option>
              <option value="rating">Highest rated</option>
            </select>
          </label>
          {(Object.keys(facets) as Facet[]).map((key) => {
            const options = [
              ...new Set(all.flatMap((i) => values(i, key))),
            ].sort();
            if (!options.length) return null;
            return (
              <label key={key}>
                {facets[key]}
                <select
                  value={filters[key] ?? ''}
                  onChange={(e) => {
                    at(0);
                    set({ ...filters, [key]: e.target.value });
                  }}
                >
                  <option value="">All</option>
                  {options.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            );
          })}
          <Button onClick={clear}>Clear filters</Button>
        </div>
        <p>
          Filters apply to loaded results. Unchecked albums need a fresh
          availability check.
        </p>
      </details>
      {!results.length && (
        <article className="empty">
          <h2>No matches for these filters</h2>
          <Button onClick={clear}>Clear filters</Button>
        </article>
      )}
      {picker?.({ title: 'Selected results', items: results })}
      {filtered.map((s) => {
        const start = offset;
        offset += s.items.length;
        const items = s.items.filter(
          (_, i) => Math.floor((i + start) / size) === current,
        );
        return items.length ? render({ ...s, items }, pages > 1) : null;
      })}
      {pages > 1 && (
        <div className="row">
          <Button disabled={!current} onClick={() => at(current - 1)}>
            Previous page
          </Button>
          {current + 1} / {pages}
          <Button
            disabled={current === pages - 1}
            onClick={() => at(current + 1)}
          >
            Next page
          </Button>
        </div>
      )}
    </>
  );
}
