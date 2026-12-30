import type { DatabaseSync } from 'node:sqlite';
import type { Music, Shelf } from '../shared/contracts.mts';
type Row = Record<string, unknown>;
function plain(value: unknown, max = 100) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\p{C}<>\\]|\/\/|(?:^|\s)\/|(?:api.?key|password|token)\s*[:=]|[a-f0-9]{32}/iu.test(
      value,
    )
  )
    return '';
  return value.trim();
}
function names(raw: unknown, field = 'name') {
  if (!Array.isArray(raw)) return;
  const result = [
    ...new Set(
      raw
        .slice(0, 12)
        .map((value) =>
          plain(typeof value === 'object' && value ? value[field] : value),
        )
        .filter(Boolean),
    ),
  ];
  return result.length ? result : undefined;
}
export function catalogInfo(row: Row): Partial<Music> {
  const result: Partial<Music> = {};
  const releases: Row[] = Array.isArray(row.releases)
    ? row.releases
        .filter(
          (r) => r && typeof r === 'object' && typeof r.monitored === 'boolean',
        )
        .slice(0, 50)
    : [];
  const selected = releases.filter((r) => r.monitored);
  const active = selected.length === 1 ? selected[0] : undefined;
  const labels = names(
    active?.label ?? active?.labels ?? row.labels ?? row.label,
  );
  const aliases = names(row.aliases ?? row.alternateTitles);
  const series = names(row.series);
  const credits = names(row.artistCredits);
  const bio = plain(row.overview, 1800);
  const country =
    plain(row.country ?? active?.country, 70) || names(active?.country)?.[0];
  const language = plain(row.language ?? active?.language, 60);
  const ratings = row.ratings as Row | undefined;
  if (labels) result.labels = labels;
  if (aliases) result.aliases = aliases;
  if (series) result.series = series;
  if (credits) result.credits = credits;
  if (bio) result.bio = bio;
  if (country) result.country = country;
  if (language) result.language = language;
  if (
    typeof row.duration === 'number' &&
    row.duration > 0 &&
    row.duration <= 86400000
  )
    result.duration = Math.round(row.duration / 1000);
  if (
    typeof ratings?.value === 'number' &&
    ratings.value > 0 &&
    ratings.value <= 10 &&
    Number.isSafeInteger(ratings.votes) &&
    Number(ratings.votes) > 0
  ) {
    result.rating = ratings.value;
    result.votes = Number(ratings.votes);
  }
  const editions = releases
    .map((r) => ({
      name: [
        plain(r.disambiguation),
        plain(r.format),
        Number.isSafeInteger(r.trackCount)
          ? String(r.trackCount) + ' tracks'
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
      monitored: r.monitored === true,
    }))
    .filter((r) => r.name);
  if (editions.length) result.editions = editions;
  return result;
}
// Private, contextual chart. Rankings never identify requesters or expose
// filenames. Only show aggregate popularity after three independent members.
export function annotate(
  db: DatabaseSync,
  scope: string,
  shelves: Shelf[],
  evidence: Map<string, { state: Music['availability']; until: number }>,
  userId: number,
  home: boolean,
  showActivity: boolean,
  canReadLists: boolean,
) {
  const query = db.prepare(
    `SELECT r.decision,p.library,p.checked,p.failed FROM requests r JOIN request_context c ON r.id=c.requestId LEFT JOIN request_progress p ON p.requestId=r.id WHERE r.releaseGroup=? AND c.scope=? AND r.decision IN ('pending','approved') ORDER BY r.id DESC LIMIT 1`,
  );
  const chart = db.prepare(`SELECT count(DISTINCT member) AS total FROM (
 SELECT owner AS member FROM requests r JOIN request_context c ON r.id=c.requestId WHERE c.scope=@scope AND releaseGroup=@group AND decision IN ('pending','approved') AND r.created>=@since
 UNION ALL SELECT f.userId FROM followers f JOIN requests r ON r.id=f.requestId JOIN request_context c ON r.id=c.requestId WHERE c.scope=@scope AND releaseGroup=@group AND decision IN ('pending','approved') AND f.created>=@since)`);
  const now = Date.now();
  const result = shelves.map((s) => ({
    ...s,
    items: s.items.map((item) => {
      if (!item.mbid || item.kind !== 'album') return item;
      const row = query.get(item.mbid, scope);
      const fresh = evidence.get(item.mbid);
      const state =
        fresh && fresh.until > now
          ? fresh.state
          : row?.library === 'imported' &&
              !row.failed &&
              Number(row.checked) >= now - 7200000
            ? 'Imported'
            : row?.decision === 'pending'
              ? 'Pending'
              : row?.decision === 'approved'
                ? 'Approved'
                : undefined;
      const total =
        home && showActivity
          ? Number(
              chart.get({ scope, group: item.mbid, since: now - 30 * 86400000 })
                ?.total,
            )
          : 0;
      return {
        ...item,
        ...(state ? { availability: state as Music['availability'] } : {}),
        ...(total >= 3 ? { activity: total } : {}),
      };
    }),
  }));
  if (home) {
    const items = result.flatMap((row) => row.items);
    const popular = items
      .filter((i) => i.activity)
      .sort((a, b) => b.activity! - a.activity!);
    if (popular.length)
      result.push({ title: 'Popular here · 30 days', items: popular });
    if (!canReadLists) return result;
    const followed = new Set(
      db
        .prepare(
          "SELECT artistMbid FROM watchlist WHERE userId=? AND releaseGroup=''",
        )
        .all(userId)
        .map((r) => r.artistMbid),
    );
    const tags = new Set(
      items
        .filter((i) => i.kind === 'artist' && followed.has(i.mbid ?? ''))
        .flatMap((i) => i.genres ?? []),
    );
    const picks = items.filter(
      (i) =>
        i.kind === 'album' &&
        (followed.has(i.artistMbid ?? '') ||
          i.genres?.some((g) => tags.has(g))),
    );
    if (picks.length)
      result.push({
        title: 'Based on artists you follow',
        items: picks.slice(0, 20),
      });
  }
  return result;
}
