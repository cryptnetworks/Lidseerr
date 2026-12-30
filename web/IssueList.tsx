import { translate as t, dateText } from './locale.mts';
import { useState, useMemo, useEffect, useRef } from 'react';
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  LockClosedIcon,
  PencilSquareIcon,
} from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import { can } from '../shared/access.mts';
import {
  categories,
  type Issues,
  type Thread,
  type Category,
} from '../shared/lists.mts';
import { Button, Timestamp } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';

type Props = { session: Session; openImports?: (requestId?: number) => void };
const options = () =>
  Object.entries(categories).map(([key, title]) => (
    <option value={key} key={key}>
      {t(title)}
    </option>
  ));
function Text({ initial = '', title }: { initial?: string; title: string }) {
  return (
    <label>
      {t(title)}
      <textarea
        name="message"
        maxLength={1000}
        required
        rows={3}
        defaultValue={initial}
        placeholder={t('Leave out file paths, links and credentials.')}
      />
    </label>
  );
}
export function ReportFields({
  category,
  message,
}: {
  category?: Category;
  message?: string;
}) {
  return (
    <>
      <label>
        {t('Issue type')}
        <select name="category" defaultValue={category}>
          {options()}
        </select>
      </label>
      <Text initial={message} title="What went wrong?" />
      <p>{t('Only you and the support team can see this conversation.')}</p>
    </>
  );
}

function Conversation({
  session,
  id,
  openImports,
  back,
}: Props & { id: number; back: () => void }) {
  const selection = useMemo(() => ({ id: String(id) }), [id]);
  const { data, busy, error, feedback, change, reload } = usePanel<Thread>(
    session,
    'lists/thread',
    { body: selection },
  );
  const [editing, edit] = useState<number>();
  const [internal, setPrivate] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [data?.id]);
  const controls = (label: string, cancel: boolean) => (
    <div className="list-row">
      <Button type="submit" className="primary" disabled={busy || !!error}>
        {t(label)}
      </Button>
      {cancel && (
        <Button disabled={busy} onClick={() => edit(undefined)}>
          {t('Cancel')}
        </Button>
      )}
    </div>
  );
  function save(
    action: string,
    payload: Record<string, string>,
    success: string,
  ) {
    void change(async () => {
      const result = await request<Thread>('lists/' + action, session, {
        ...selection,
        ...payload,
      });
      edit(undefined);
      setPrivate(false);
      return result;
    }, success);
  }
  const revision = String(data?.revision);
  const disabled = busy || !!error;
  const linked = data?.staff?.holds.find((h) => h.key === data.staff?.linked);
  return (
    <div className="issue-thread">
      <div className="list-row">
        <Button disabled={busy} onClick={back}>
          <ArrowLeftIcon />
          {t('All issues')}
        </Button>
        <Button disabled={busy} onClick={reload}>
          <ArrowPathIcon />
          {t('Refresh')}
        </Button>
      </div>
      {feedback}
      {data && !error && (
        <>
          <article>
            <div className="list-row">
              <div>
                <small>
                  #{id} · {t(categories[data.category])} ·{' '}
                  {data.resolved ? t('Resolved') : t('Open')}
                </small>
                <h2 ref={heading} tabIndex={-1}>
                  {data.title}
                </h2>
                <p>{data.name}</p>
              </div>
              {data.staff && (
                <Button
                  disabled={disabled || editing !== undefined}
                  onClick={() => {
                    if (
                      !data.resolved &&
                      !confirm(
                        t('Resolve this report and close it to replies?'),
                      )
                    )
                      return;
                    save(
                      'resolve',
                      { revision, resolved: data.resolved ? '0' : '1' },
                      data.resolved
                        ? t('Issue reopened.')
                        : t('Issue resolved.'),
                    );
                  }}
                >
                  <CheckCircleIcon />
                  {data.resolved ? t('Reopen') : t('Resolve')}
                </Button>
              )}
            </div>
            {editing === 0 ? (
              <form
                className="list-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  save(
                    'edit',
                    {
                      revision,
                      category: String(form.get('category')),
                      message: String(form.get('message')),
                    },
                    t('Report updated.'),
                  );
                }}
              >
                <ReportFields category={data.category} message={data.message} />
                {controls('Save report', true)}
              </form>
            ) : (
              <div className="issue-message">
                <p>{data.message}</p>
                {data.mine &&
                  can(session.user, 'issues') &&
                  !data.resolved &&
                  editing === undefined && (
                    <Button onClick={() => edit(0)}>
                      <PencilSquareIcon />
                      {t('Edit report')}
                    </Button>
                  )}
              </div>
            )}
          </article>
          {data.staff && data.staff.holds.length > 0 && (
            <form
              key={data.staff.revision}
              className="list-row list-filters issue-hold"
              onSubmit={(e) => {
                e.preventDefault();
                const key = String(new FormData(e.currentTarget).get('key'));
                save(
                  'link',
                  { key, revision: String(data.staff!.revision) },
                  key ? t('Import hold linked.') : t('Import link removed.'),
                );
              }}
            >
              <label>
                {t('Import hold · Staff only')}
                <select name="key" defaultValue={data.staff.linked ?? ''}>
                  <option value="">{t('No linked hold')}</option>
                  {data.staff.holds.map((hold, i) => (
                    <option key={hold.key} value={hold.key}>
                      {hold.requestId
                        ? t('Request #') + hold.requestId
                        : t('Hold ') + (i + 1)}{' '}
                      · {dateText(new Date(hold.checked))}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" disabled={disabled}>
                {t('Save link')}
              </Button>
              {linked && openImports && session.user.role !== 'listener' && (
                <Button onClick={() => openImports(linked.requestId)}>
                  {t('Import Assistance')}
                </Button>
              )}
            </form>
          )}
          {data.comments.map((comment) => (
            <article
              key={comment.id}
              className={'issue-post' + (comment.private ? ' private' : '')}
            >
              <div className="list-row">
                <strong>
                  {comment.private && (
                    <>
                      <LockClosedIcon />
                      {t('Staff note')} ·{' '}
                    </>
                  )}
                  {comment.mine
                    ? t('You')
                    : comment.staff
                      ? t('Support')
                      : t('Reporter')}
                </strong>
                <Timestamp value={comment.created} />
                {comment.revision > 1 && <small>{t('Edited')}</small>}
                {!data.resolved &&
                  comment.mine &&
                  (!comment.staff || !!data.staff) &&
                  editing === undefined && (
                    <Button
                      disabled={disabled}
                      onClick={() => edit(comment.id)}
                    >
                      <PencilSquareIcon />
                      {t('Edit comment')}
                    </Button>
                  )}
              </div>
              {editing === comment.id ? (
                <form
                  className="list-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(
                      'edit-comment',
                      {
                        comment: String(comment.id),
                        revision: String(comment.revision),
                        message: String(
                          new FormData(e.currentTarget).get('message'),
                        ),
                      },
                      t('Comment updated.'),
                    );
                  }}
                >
                  <Text
                    title={comment.private ? 'Staff note' : 'Comment'}
                    initial={comment.message}
                  />
                  {controls('Save comment', true)}
                </form>
              ) : (
                <p>{comment.message}</p>
              )}
            </article>
          ))}
          {!data.resolved && editing === undefined && (
            <form
              className="list-form"
              key={data.revision + '-' + data.staff?.revision}
              onSubmit={(e) => {
                e.preventDefault();
                save(
                  'comment',
                  {
                    revision,
                    private: internal ? '1' : '0',
                    message: String(
                      new FormData(e.currentTarget).get('message'),
                    ),
                  },
                  internal ? t('Staff note added.') : t('Reply sent.'),
                );
              }}
            >
              {data.staff && (
                <label className="list-checkbox">
                  <input
                    type="checkbox"
                    checked={internal}
                    onChange={(e) => setPrivate(e.target.checked)}
                  />
                  {t('Private staff note')}
                </label>
              )}
              <Text
                title={
                  internal
                    ? 'Visible only to the support team'
                    : 'Reply to this report'
                }
              />
              {controls(internal ? 'Add staff note' : 'Send reply', false)}
            </form>
          )}
        </>
      )}
    </div>
  );
}

export function IssueList(props: Props) {
  const [id, select] = useState<number>();
  const [filter, set] = useState({
    category: '',
    state: 'open',
    query: '',
    page: '0',
  });
  const { data, busy, error, reload, feedback } = usePanel<Issues>(
    props.session,
    'lists/issues',
    { body: filter },
  );
  const [query, search] = useState('');
  const origin = useRef<HTMLButtonElement | null>(null);
  const [returning, reset] = useState(false);
  const heading = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!id && returning && !busy) {
      const button = origin.current;
      (button?.isConnected ? button : heading.current)?.focus();
      reset(false);
    }
  }, [id, busy, returning]);
  if (id)
    return (
      <Conversation
        {...props}
        id={id}
        back={() => {
          select(undefined);
          reload();
          reset(true);
        }}
      />
    );
  const page = Math.min(Number(filter.page), (data?.pages ?? 1) - 1);
  return (
    <>
      <form
        className="list-row list-filters"
        onSubmit={(e) => {
          e.preventDefault();
          set({ ...filter, page: '0', query });
        }}
      >
        <label>
          {t('Search reports')}
          <input
            type="search"
            maxLength={100}
            value={query}
            placeholder={t('Artist, album or #number')}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label>
          {t('Issue type')}
          <select
            value={filter.category}
            onChange={(e) =>
              set({ ...filter, page: '0', category: e.target.value })
            }
          >
            <option value="">{t('All types')}</option>
            {options()}
          </select>
        </label>
        <Button className="primary" type="submit" disabled={busy}>
          {t('Search')}
        </Button>
        <Button disabled={busy} onClick={reload}>
          <ArrowPathIcon />
          {t('Refresh')}
        </Button>
      </form>
      <div
        role="group"
        className="list-row issue-filters"
        aria-label={t('Issue status')}
      >
        {['open', 'resolved', 'all'].map((state) => (
          <button
            type="button"
            ref={state === 'open' ? heading : undefined}
            key={state}
            disabled={busy}
            aria-pressed={filter.state === state}
            onClick={() => set({ ...filter, page: '0', state })}
          >
            {t(state[0].toUpperCase() + state.slice(1))}{' '}
            {data &&
              ' · ' +
                (state === 'open'
                  ? data.open
                  : state === 'resolved'
                    ? data.resolved
                    : data.open + data.resolved)}
          </button>
        ))}
      </div>
      {feedback}
      {data && !error && (
        <>
          {!data.items.length ? (
            <article className="empty">
              <ChatBubbleLeftRightIcon />
              <h2>{t('No matching issues')}</h2>
              <p>
                {filter.query || filter.category
                  ? t('Change your search or issue type.')
                  : t('Open a Lidarr album in Discover to report a problem.')}
              </p>
            </article>
          ) : (
            <div className="issue-list">
              {data.items.map((issue) => (
                <button
                  type="button"
                  key={issue.id}
                  disabled={busy}
                  onClick={(e) => {
                    origin.current = e.currentTarget;
                    select(issue.id);
                  }}
                >
                  <span
                    className={'issue-state ' + (issue.resolved ? 'done' : '')}
                  >
                    {issue.resolved ? t('Resolved') : t('Open')}
                  </span>
                  <span>
                    <strong>
                      #{issue.id} · {issue.title}
                    </strong>
                    <span>
                      {issue.name} · {t(categories[issue.category])}
                    </span>
                  </span>
                  <Timestamp value={issue.updated} />
                  <ChevronRightIcon />
                </button>
              ))}
            </div>
          )}
          {data.pages > 1 && (
            <div className="list-row">
              <Button
                disabled={busy || page === 0}
                onClick={() => set({ ...filter, page: String(page - 1) })}
              >
                {t('Previous')}
              </Button>
              <span>
                {t('Page')} {page + 1} {t('of')} {data.pages}
              </span>
              <Button
                disabled={busy || page + 1 === data.pages}
                onClick={() => set({ ...filter, page: String(page + 1) })}
              >
                {t('Next')}
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
