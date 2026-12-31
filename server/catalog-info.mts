import type { DatabaseSync } from 'node:sqlite';
import type { Music, Shelf, Preferences } from '../shared/contracts.mts';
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
    ? row.releases.filter(
        (r) => r && typeof r === 'object' && typeof r.monitored === 'boolean',
      )
    : [];
  const selected = releases.filter((r) => r.monitored);
  const active = selected.length === 1 ? selected[0] : undefined;
  if (
    typeof row.id === 'number' &&
    Number.isSafeInteger(row.id) &&
    row.id > 0
  ) {
    // A provider summary can suggest files, but is never verified playback
    // or an import. Those require independent edition and track checks.
    const stats = row.statistics as Row | undefined;
    const files = stats?.trackFileCount;
    const expected = active?.trackCount ?? stats?.trackCount;
    if (typeof files === 'number' && Number.isSafeInteger(files) && files > 0) {
      result.availability =
        typeof row.foreignAlbumId === 'string' &&
        typeof expected === 'number' &&
        Number.isSafeInteger(expected) &&
        files < expected
          ? 'Partial'
          : 'Files';
    }
  }
  const releaseId = active?.foreignReleaseId;
  if (
    typeof releaseId === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(releaseId) &&
    /[a-f1-9]/i.test(releaseId) &&
    (active?.albumId == null || active.albumId === row.id) &&
    Array.isArray(row.releases) &&
    releases.length === row.releases.length &&
    !releases.some(
      (r) =>
        r !== active &&
        ((active?.id != null && r.id === active.id) ||
          (typeof r.foreignReleaseId === 'string' &&
            r.foreignReleaseId.toLowerCase() === releaseId.toLowerCase())),
    )
  )
    result.releaseMbid = releaseId.toLowerCase();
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
    .slice(0, 50)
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
export function albumRef(item: Music) {
  return item.kind === 'album' && item.artistMbid && item.mbid
    ? item.artistMbid + ':' + item.mbid
    : '';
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
  options: Pick<
    Preferences,
    'hideRequested' | 'hideAvailable' | 'libraryHours'
  >,
) {
  // Read scoped status and popularity in bulk, never one lookup per tile.
  const groups = JSON.stringify([
    ...new Set(
      shelves.flatMap((s) =>
        s.items.flatMap((i) => (albumRef(i) ? [i.mbid] : [])),
      ),
    ),
  ]);
  const target = `SELECT r.id,r.owner,r.created,r.decision,r.processing,
     lower(s.artistMbid)||':'||lower(r.releaseGroup) AS identity
     FROM requests r JOIN request_context c ON r.id=c.requestId
     JOIN album_snapshots s ON s.id=r.snapshotId AND s.releaseGroup=r.releaseGroup
     WHERE r.releaseGroup IN (SELECT value FROM json_each(@groups)) AND c.scope=@scope
       AND r.decision IN ('pending','approved')`;
  const query = db.prepare(`WITH target AS (${target})
     SELECT r.identity,r.decision,r.processing,p.library,p.checked,p.failed
     FROM target r LEFT JOIN request_progress p ON p.requestId=r.id
     ORDER BY r.id ASC`);
  const states = new Map(
    query.all({ scope, groups }).map((r) => [r.identity, r]),
  );
  const now = Date.now();
  const totals = new Map<string, number>();
  if (home && showActivity) {
    const chart = db.prepare(`WITH target AS (${target})
      SELECT identity,count(DISTINCT member) AS total FROM (
        SELECT identity,owner AS member FROM target WHERE created>=@since
        UNION ALL SELECT r.identity,f.userId FROM followers f JOIN target r ON r.id=f.requestId WHERE f.created>=@since
      ) GROUP BY identity HAVING count(DISTINCT member)>=3`);
    for (const row of chart.all({ scope, groups, since: now - 30 * 86400000 }))
      totals.set(String(row.identity), Number(row.total));
  }
  const result = shelves
    .map((s) => ({
      ...s,
      items: s.items.flatMap((item): Music[] => {
        const key = albumRef(item);
        if (!key) return [item];
        const row = states.get(key);
        const recent = evidence.get(key);
        const checked = recent && recent.until > now ? recent.state : undefined;
        const current =
          row &&
          !row.failed &&
          Number(row.checked) <= now &&
          Number(row.checked) >= now - options.libraryHours * 7200000;
        const imported = checked
          ? checked === 'Imported'
          : current && row.library === 'imported';
        const requested = row && row.processing !== 'finished';
        if (
          home &&
          ((requested && options.hideRequested) ||
            (imported && options.hideAvailable))
        )
          return [];
        const state: Music['availability'] = imported
          ? 'Imported'
          : requested
            ? row.decision === 'pending'
              ? 'Pending'
              : 'Approved'
            : (checked ??
              (current && row.library === 'partial'
                ? 'Partial'
                : item.availability));
        const total = totals.get(key);
        return [
          {
            ...item,
            ...(state ? { availability: state } : {}),
            ...(total ? { activity: total } : {}),
          },
        ];
      }),
    }))
    .filter((s) => s.items.length);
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
