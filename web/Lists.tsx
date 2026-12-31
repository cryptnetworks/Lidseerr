import { translate as t } from './locale.mts';
import { useState, useMemo, useEffect } from 'react';
import {
  ArrowPathIcon,
  BellIcon,
  BookmarkIcon,
  CheckIcon,
  ChatBubbleLeftRightIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  MinusCircleIcon,
  MusicalNoteIcon,
  NoSymbolIcon,
  UserIcon,
} from '@heroicons/react/24/outline';
import type { Session, Music } from '../shared/contracts.mts';
import { can } from '../shared/access.mts';
import {
  blockKinds,
  type Block,
  type ListState,
  type Watchlist,
} from '../shared/lists.mts';
import { Button, Timestamp } from './components/Controls.tsx';
import { request } from './api.mts';
import { usePanel } from './Panel.tsx';
import { IssueList, ReportFields } from './IssueList.tsx';
import './lists.css';

type Props = {
  session: Session;
  searchMusic?: (term: string) => void;
  openImports?: (requestId?: number) => void;
};
const changed = 'lidseerr:saved';
const refreshShelf = () => window.dispatchEvent(new Event(changed));

function BlockFields({ album, tags }: { album?: boolean; tags?: string[] }) {
  return (
    <>
      {tags ? (
        <label>
          {t('Block for everyone')}
          <select name="target">
            {album && (
              <option value="group">{t('This album and its editions')}</option>
            )}
            <option value="artist">{t('This artist and all releases')}</option>
            {tags.map((tag) => (
              <option key={tag} value={'tag:' + tag}>
                {t('Tag')} · {tag}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label>
          {t('Genre or release tag')}
          <input
            name="tag"
            required
            maxLength={64}
            placeholder={t('e.g. compilation')}
          />
        </label>
      )}
      <label>
        {t('Reason for staff')}
        <input
          name="reason"
          maxLength={240}
          required
          placeholder={t('Why should this music be restricted?')}
        />
      </label>
      <label>
        {t('Duration')}
        <select name="days">
          <option value="7">{t('7 days')}</option>
          <option value="30">{t('30 days')}</option>
          <option value="90">{t('90 days')}</option>
          <option value="365">{t('One year')}</option>
          <option value="0">{t('Until removed')}</option>
        </select>
      </label>
      <p>
        {t(
          'This hides matches and stops future requests and delivery. Staff can undo the restriction in Blocklist.',
        )}
      </p>
    </>
  );
}
function blockInput(data: FormData) {
  return { reason: String(data.get('reason')), days: String(data.get('days')) };
}

// Mount the controls only on an identified Lidarr result. Remount when the
// selection changes so a draft or an old success cannot follow another album.
export function ListActions({
  session,
  item,
}: {
  session: Session;
  item: Music;
}) {
  if (
    !item.mbid ||
    (item.kind === 'album' && !item.artistMbid) ||
    !(
      can(session.user, 'lists') ||
      can(session.user, 'blocklist') ||
      (item.kind === 'album' && can(session.user, 'issues'))
    )
  )
    return null;
  return (
    <Actions
      key={[item.kind, item.id, item.mbid, item.artistMbid].join(':')}
      session={session}
      item={item}
    />
  );
}
function Actions({ session, item }: { session: Session; item: Music }) {
  const album = item.kind === 'album';
  const input = useMemo(
    () => ({
      source: 'Lidarr',
      id: item.id,
      group: album ? item.mbid! : '',
      artist: (album ? item.artistMbid : item.mbid)!,
    }),
    [album, item.id, item.mbid, item.artistMbid],
  );
  const [action, set] = useState<'report' | 'block'>();
  const panel = usePanel<ListState>(session, 'lists/inspect', { body: input });
  const [blocked, hide] = useState(false);
  const [announcement, note] = useState('');
  const saved = panel.data?.saved;
  if (blocked)
    return (
      <p className="request-success" role="status">
        {t('Restriction added. Refresh Discover to hide this result.')}
      </p>
    );
  const disabled = panel.busy || !!panel.error;
  return (
    <div className="list-actions">
      <div className="list-row">
        {can(session.user, 'lists') && (
          <Button
            disabled={disabled}
            aria-pressed={!!saved}
            onClick={() => {
              note('');
              void panel.change(
                async () => {
                  let next;
                  if (saved) {
                    await request('lists/remove', session, {
                      id: String(saved),
                    });
                    next = { tags: panel.data!.tags };
                  } else
                    next = await request<ListState>(
                      'lists/save',
                      session,
                      input,
                    );
                  refreshShelf();
                  return next;
                },
                saved
                  ? t('Removed from your watchlist.')
                  : t('Saved to your private watchlist.'),
              );
            }}
          >
            {saved ? <CheckIcon /> : <BookmarkIcon />}
            {saved ? t('Remove from watchlist') : t('Save to watchlist')}
          </Button>
        )}
        {album && can(session.user, 'issues') && (
          <Button
            disabled={disabled}
            aria-expanded={action === 'report'}
            onClick={() => {
              set(action === 'report' ? undefined : 'report');
              note('');
            }}
          >
            <ExclamationTriangleIcon />
            {t('Report issue')}
          </Button>
        )}
        {can(session.user, 'blocklist') && (
          <Button
            disabled={disabled}
            aria-expanded={action === 'block'}
            onClick={() => {
              set(action === 'block' ? undefined : 'block');
              note('');
            }}
          >
            <NoSymbolIcon />
            {t('Block')}
          </Button>
        )}
      </div>
      {panel.feedback}
      {announcement && (
        <p className="request-success" role="status">
          {announcement}
        </p>
      )}
      {action && panel.data && (
        <form
          key={action}
          className="list-form"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void panel.change(async () => {
              if (action === 'report') {
                const result = await request<{ id: number }>(
                  'lists/report',
                  session,
                  {
                    ...input,
                    category: String(data.get('category')),
                    message: String(data.get('message')),
                  },
                );
                note(
                  t(
                    'Issue #{id} reported. Follow the conversation in Issues.',
                  ).replace('{id}', String(result.id)),
                );
              } else {
                const target = String(data.get('target'));
                await request('lists/block', session, {
                  ...input,
                  kind: target.startsWith('tag:') ? 'tag' : target,
                  tag: target.startsWith('tag:') ? target.slice(4) : '',
                  ...blockInput(data),
                });
                hide(true);
                refreshShelf();
              }
              set(undefined);
              return panel.data!;
            });
          }}
        >
          {action === 'report' ? (
            <ReportFields />
          ) : (
            <BlockFields album={album} tags={panel.data.tags} />
          )}
          <div className="list-row">
            <Button
              type="submit"
              disabled={disabled}
              className={action === 'block' ? 'list-danger' : 'primary'}
            >
              {action === 'report' ? t('Send report') : t('Confirm block')}
            </Button>
            <Button disabled={panel.busy} onClick={() => set(undefined)}>
              {t('Cancel')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function Saved({
  session,
  searchMusic,
  compact = false,
}: Props & { compact?: boolean }) {
  const panel = usePanel<Watchlist>(session, 'lists', { poll: true });
  const { data, change, busy, error } = panel;
  const [query, search] = useState('');
  const [kind, filter] = useState('');
  useEffect(() => {
    const update = () => panel.reload();
    window.addEventListener(changed, update);
    return () => window.removeEventListener(changed, update);
  }, [panel.reload]);
  if (compact && !data?.saved.length) return null;
  const saved = data?.saved.filter(
    (row) =>
      (!kind || row.kind === kind) &&
      (row.name + ' ' + row.title)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const notices = data?.notices ?? [];
  return (
    <div className={compact ? 'saved-shelf' : 'watchlist'}>
      {compact && <h2>{t('My watchlist')}</h2>}
      {panel.feedback}
      {data && (
        <>
          {!!notices.length && (
            <div className="new-releases">
              <h3>
                <BellIcon />
                {t('New from artists you follow')}
              </h3>
              {notices.slice(0, compact ? 2 : 50).map((notice) => (
                <div key={notice.id} className="list-row">
                  <div>
                    <strong>{notice.title}</strong>
                    <p>
                      {notice.name} ·{' '}
                      {new Date(notice.released).toISOString().slice(0, 10)}
                    </p>
                  </div>
                  {searchMusic && (
                    <Button onClick={() => searchMusic(notice.title)}>
                      {t('Find album')}
                    </Button>
                  )}
                  <Button
                    onClick={() =>
                      void change(() =>
                        request('lists/read', session, {
                          id: String(notice.id),
                        }),
                      )
                    }
                    disabled={busy || !!error}
                    aria-label={t('Dismiss') + ' ' + notice.title}
                  >
                    <CheckIcon />
                    {t('Dismiss')}
                  </Button>
                </div>
              ))}
            </div>
          )}
          {!compact && !!data.saved.length && (
            <div className="list-row list-filters">
              <label>
                {t('Search watchlist')}
                <input
                  type="search"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder={t('Artist or album')}
                />
              </label>
              <label>
                {t('Show')}
                <select value={kind} onChange={(e) => filter(e.target.value)}>
                  <option value="">{t('All saved music')}</option>
                  <option value="artist">{t('Artists')}</option>
                  <option value="album">{t('Albums')}</option>
                </select>
              </label>
              <Button disabled={busy} onClick={panel.reload}>
                <ArrowPathIcon />
                {t('Refresh')}
              </Button>
            </div>
          )}
          {saved?.length ? (
            <div className="saved-grid">
              {saved.slice(0, compact ? 6 : 500).map((row) => (
                <article key={row.id} className="saved-item">
                  <div className="list-row">
                    <span
                      className={'list-symbol ' + row.kind}
                      aria-hidden="true"
                    >
                      {row.restricted ? (
                        <NoSymbolIcon />
                      ) : row.kind === 'artist' ? (
                        <UserIcon />
                      ) : (
                        <MusicalNoteIcon />
                      )}
                    </span>
                    <div>
                      <strong>
                        {row.restricted
                          ? t('Restricted music')
                          : row.title || row.name}
                      </strong>
                      <p>
                        {row.title
                          ? row.name
                          : row.restricted
                            ? t('Unavailable')
                            : t('Artist')}
                      </p>
                    </div>
                  </div>
                  <div className="list-row">
                    {searchMusic && !row.restricted && (
                      <Button
                        aria-label={t('Find') + ' ' + (row.title || row.name)}
                        onClick={() => searchMusic(row.title || row.name)}
                      >
                        <MagnifyingGlassIcon />
                        {t('Find')}
                      </Button>
                    )}
                    <Button
                      disabled={busy || !!error}
                      aria-label={t('Remove {music} from watchlist').replace(
                        '{music}',
                        () =>
                          row.title ||
                          (row.restricted ? t('Restricted music') : row.name),
                      )}
                      onClick={() =>
                        void change(async () => {
                          const next = await request<Watchlist>(
                            'lists/remove',
                            session,
                            { id: String(row.id) },
                          );
                          return next;
                        }, t('Removed from your watchlist.'))
                      }
                    >
                      <MinusCircleIcon />
                      {t('Remove')}
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <article className="empty">
              <BookmarkIcon />
              <h2>
                {data.saved.length
                  ? t('No matches')
                  : t('Save music for later')}
              </h2>
              <p>
                {data.saved.length
                  ? t('Try another title or clear the filters.')
                  : t(
                      'Open a Lidarr artist or album in Discover and choose Save to watchlist.',
                    )}
              </p>
            </article>
          )}
        </>
      )}
    </div>
  );
}
export function SavedShelf(props: Props) {
  return can(props.session.user, 'lists') ? <Saved {...props} compact /> : null;
}

function Blocks({ session }: Props) {
  type Data = { blocks: Block[]; now: number };
  const { busy, error, change, data, feedback, reload } = usePanel<Data>(
    session,
    'lists/blocks',
  );
  const [query, search] = useState('');
  const [filter, choose] = useState('active');
  const [add, show] = useState(false);
  const expired = (row: Block) =>
    row.expires != null && row.expires <= data!.now;
  const rows = data?.blocks.filter(
    (row) =>
      (filter === 'all' || expired(row) === (filter === 'expired')) &&
      [row.label, row.reason, t(blockKinds[row.kind])]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="list-row list-filters">
        <label>
          {t('Search blocklist')}
          <input
            type="search"
            placeholder={t('Artist, album, tag or reason')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label>
          {t('Restrictions')}
          <select value={filter} onChange={(e) => choose(e.target.value)}>
            <option value="active">{t('Active')}</option>
            <option value="expired">{t('Expired')}</option>
            <option value="all">{t('All')}</option>
          </select>
        </label>
        <Button disabled={busy} onClick={reload}>
          <ArrowPathIcon />
          {t('Refresh')}
        </Button>
        <Button
          className="primary"
          aria-expanded={add}
          onClick={() => show(!add)}
        >
          <NoSymbolIcon />
          {t('Block a tag')}
        </Button>
      </div>
      {feedback}
      {add && (
        <form
          className="list-form"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void change(async () => {
              await request('lists/tag', session, {
                tag: String(data.get('tag')),
                ...blockInput(data),
              });
              show(false);
              choose('active');
              search('');
              return request('lists/blocks', session);
            }, t('Tag blocked.'));
          }}
        >
          <BlockFields />
          <div className="list-row">
            <Button
              className="list-danger"
              type="submit"
              disabled={busy || !!error}
            >
              {t('Confirm block')}
            </Button>
            <Button disabled={busy} onClick={() => show(false)}>
              {t('Cancel')}
            </Button>
          </div>
        </form>
      )}
      {rows?.length === 0 && (
        <article className="empty">
          <NoSymbolIcon />
          <h2>{t('No matching restrictions')}</h2>
          <p>
            {t(
              'Block an artist or album from its details in Discover. Tags match catalog genres and release types.',
            )}
          </p>
        </article>
      )}
      {rows?.map((row) => (
        <article key={row.id} className="list-row list-block">
          <div>
            <small>
              {t(blockKinds[row.kind])} ·{' '}
              {expired(row)
                ? t('Expired')
                : row.expires
                  ? t('Active')
                  : t('Until removed')}
            </small>
            <h2>{row.label}</h2>
            <p>{row.reason}</p>
            <p>
              {t('Added')} <Timestamp value={row.created} />
              {row.expires && (
                <>
                  {' '}
                  · {expired(row) ? t('Expired') : t('Expires')}{' '}
                  <Timestamp value={row.expires} />
                </>
              )}
            </p>
          </div>
          <Button
            disabled={busy || !!error}
            onClick={() => {
              if (
                confirm(
                  t('Remove the restriction on {music}?').replace(
                    '{music}',
                    () => row.label,
                  ),
                )
              )
                void change(
                  () =>
                    request<Data>('lists/unblock', session, {
                      id: String(row.id),
                    }),
                  t('Restriction removed.'),
                );
            }}
          >
            {expired(row) ? t('Remove') : t('Undo block')}
          </Button>
        </article>
      ))}
    </>
  );
}

export function Lists(props: Props & { section?: string }) {
  const { user } = props.session;
  const tabs = [
    ...(can(user, 'lists')
      ? [
          {
            name: 'Watchlist',
            Icon: BookmarkIcon,
            description:
              'Only you can see your saved music. Follow an artist for new releases found in Lidarr.',
          },
        ]
      : []),
    ...(can(user, 'issues') || can(user, 'manageIssues')
      ? [
          {
            name: 'Issues',
            Icon: ChatBubbleLeftRightIcon,
            description: can(user, 'manageIssues')
              ? 'Review reports and reply to listeners. Staff notes remain private.'
              : 'Report a problem from an album in Discover, then follow up here.',
          },
        ]
      : []),
    ...(can(user, 'blocklist')
      ? [
          {
            name: 'Blocklist',
            Icon: NoSymbolIcon,
            description:
              'Control which music is visible and eligible for requests.',
          },
        ]
      : []),
  ];
  const [tab, choose] = useState(props.section ?? tabs[0]?.name);
  const current = tabs.find((t) => t.name === tab) ?? tabs[0];
  if (!current) return null;
  return (
    <div className="request-page personal-lists">
      <h1>{t(current.name)}</h1>
      <p>{t(current.description)}</p>
      {!props.section && tabs.length > 1 && (
        <div className="tabs" role="group" aria-label={t('Lists and support')}>
          {tabs.map(({ name, Icon }) => (
            <Button
              key={name}
              aria-pressed={name === current.name}
              onClick={() => choose(name)}
            >
              <Icon />
              {t(name)}
            </Button>
          ))}
        </div>
      )}
      {current.name === 'Watchlist' ? (
        <Saved {...props} />
      ) : current.name === 'Issues' ? (
        <IssueList {...props} />
      ) : (
        <Blocks {...props} />
      )}
    </div>
  );
}
