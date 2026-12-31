import { useState } from 'react';
import { can, permissions, type Permission } from '../shared/access.mts';
import { avatars, languages, type Overview } from '../shared/profile.mts';
import type { Session, User } from '../shared/contracts.mts';
import { usePanel } from './Panel.tsx';
import { Button } from './components/Controls.tsx';
import { request } from './api.mts';
import { translate } from './locale.mts';

export function ProfileSettings({ session }: { session: Session }) {
  const { data, busy, error, change, feedback } = usePanel<Overview>(
    session,
    'profile',
  );
  const t = translate;
  if (!data || error) return feedback;
  const { profile, requested, available, saved, following, open } = data;
  return (
    <>
      <dl className="profile-summary">
        {[
          ['Requests', requested],
          ['Imported', available],
          ['Following', following],
          ['Saved', saved],
          ['Open issues', open],
        ].map(([key, n]) => (
          <div key={key}>
            <dt>{t(String(key))}</dt>
            <dd>{Number(n).toLocaleString(profile.language)}</dd>
          </div>
        ))}
      </dl>
      <div className="row">
        <a href="#requests/mine">{t('My Requests')}</a>
        {can(session.user, 'lists') && (
          <a href="#watchlist">{t('Watchlist')}</a>
        )}
        {(can(session.user, 'issues') || can(session.user, 'manageIssues')) && (
          <a href="#issues">{t('Issues')}</a>
        )}
      </div>
      <article>
        <h2>{t('Profile')}</h2>
        <form
          className="profile-fields"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void change(async () => {
              const result = await request<Overview>('profile', session, {
                ...Object.fromEntries(
                  [...form].map(([k, v]) => [k, String(v)]),
                ),
                revision: String(profile.revision),
              });
              location.reload();
              return result;
            });
          }}
        >
          <label>
            {t('Display name')}
            <input
              name="display"
              autoComplete="nickname"
              maxLength={48}
              placeholder={session.user.username}
              defaultValue={profile.display}
            />
          </label>
          <label>
            {t('Avatar color')}
            <select name="avatar" defaultValue={profile.avatar}>
              {Object.entries(avatars).map(([id, label]) => (
                <option key={id} value={id}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Language')}
            <select
              aria-label={t('Language')}
              name="language"
              defaultValue={profile.language}
            >
              {Object.entries(languages).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Time zone')}
            <select name="zone" defaultValue={profile.zone}>
              <option value="">{t('Device time zone')}</option>
              {['UTC', ...Intl.supportedValuesOf('timeZone')].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
          <Button type="submit" busy={busy} className="primary">
            {t('Save profile')}
          </Button>
        </form>
        {feedback}
      </article>
      {session.user.role !== 'admin' && <Delegated session={session} />}
    </>
  );
}
function Delegated({ session }: { session: Session }) {
  const [message, note] = useState('');
  const [title, edit] = useState(session.title || 'Lidseerr');
  const [busy, setBusy] = useState(false);
  async function submit(invite: boolean) {
    setBusy(true);
    note('');
    try {
      if (invite) {
        const data = await request<{ code: string }>('invite', session, {});
        note('Invitation code · ' + data.code);
      } else {
        await request('branding', session, {
          title,
          previous: session.title || 'Lidseerr',
        });
        location.reload();
      }
    } catch (err) {
      note(err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  }
  if (!can(session.user, 'accounts') && !can(session.user, 'settings'))
    return null;
  return (
    <article>
      <h2>Delegated access</h2>
      <p>Sign in within the last five minutes to use these controls.</p>
      {can(session.user, 'accounts') && (
        <Button disabled={busy} onClick={() => void submit(true)}>
          Invite listener
        </Button>
      )}
      {can(session.user, 'settings') && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(false);
          }}
        >
          <label>
            Application name
            <input
              maxLength={40}
              value={title}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={busy}>
            Save application name
          </Button>
        </form>
      )}
      <p role="status">{message}</p>
    </article>
  );
}
type Member = User & { revision: number; enabled: number };
type Rules = {
  revision: number;
  rules: { subject: string; permission: Permission; enabled: number }[];
};
export function MemberTools({
  session,
  members,
  update,
  disabled,
}: {
  session: Session;
  members: Member[];
  update: (
    path: string,
    values: Record<string, string>,
    success: string,
  ) => void;
  disabled: boolean;
}) {
  const [subject, select] = useState('listener');
  const rules = usePanel<Rules>(session, 'permissions');
  const [action, choose] = useState('disable');
  const editable = members.filter((m) => m.role !== 'admin');
  const target = editable.find((m) => String(m.id) === subject);
  const role =
    target?.role ?? (subject === 'moderator' ? 'moderator' : 'listener');
  return (
    <div className="member-tools">
      <details>
        <summary>Create a listener account</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            e.currentTarget.reset();
            update(
              'member/create',
              {
                username: String(form.get('name')),
                password: String(form.get('password')),
              },
              'Account created.',
            );
          }}
        >
          <label>
            Login name
            <input
              name="name"
              required
              autoComplete="off"
              pattern="[a-zA-Z0-9_.\-]{3,40}"
            />
          </label>
          <label>
            Initial password
            <input
              name="password"
              type="password"
              minLength={15}
              maxLength={256}
              autoComplete="new-password"
              required
            />
          </label>
          <Button type="submit" disabled={disabled}>
            Create listener
          </Button>
        </form>
      </details>
      <details>
        <summary>Permissions and role defaults</summary>
        <p>
          Changing access ends affected sessions. Individual decisions override
          role defaults. Changing a role or disabling an account clears its
          individual permissions.
        </p>
        <label>
          Apply to
          <select value={subject} onChange={(e) => select(e.target.value)}>
            <option value="listener">Listener defaults</option>
            <option value="moderator">Moderator defaults</option>
            {editable
              .filter((m) => m.enabled)
              .map((m) => (
                <option value={m.id} key={m.id}>
                  {m.username}
                </option>
              ))}
          </select>
        </label>
        {rules.data && (
          <form
            key={subject + '-' + rules.data.revision}
            className="permission-grid"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const list = (choice: string) =>
                [...data]
                  .filter(([, v]) => v === choice)
                  .map(([key]) => key)
                  .join(',');
              void rules.change(
                () =>
                  request<Rules>('permissions', session, {
                    subject,
                    grants: list('1'),
                    denials: list('0'),
                    revision: String(rules.data!.revision),
                  }),
                'Permissions saved.',
              );
            }}
          >
            {Object.entries(permissions).map(([name, label]) => {
              const rule = (id: string) =>
                rules.data?.rules.find(
                  (r) => r.subject === id && r.permission === name,
                )?.enabled;
              const inherited = target ? rule(role) : undefined;
              const on =
                inherited === undefined
                  ? can({ role }, name as Permission)
                  : !!inherited;
              return (
                <label key={name}>
                  {label}
                  <select
                    name={name}
                    defaultValue={String(rule(subject) ?? '')}
                  >
                    <option value="">Default · {on ? 'Allow' : 'Deny'}</option>
                    <option value="1">Allow</option>
                    <option value="0">Deny</option>
                  </select>
                </label>
              );
            })}
            <Button
              className="primary"
              type="submit"
              disabled={rules.busy || disabled || !!rules.error}
            >
              Save permissions
            </Button>
          </form>
        )}
        {rules.feedback}
      </details>
      {!!editable.length && (
        <details>
          <summary>Bulk access and transfer</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const values = new FormData(e.currentTarget).getAll('members');
              if (!values.length) return;
              if (
                confirm(
                  'Apply ' +
                    action +
                    ' to ' +
                    values.length +
                    ' accounts? This ends their sessions.',
                )
              )
                update(
                  'member/bulk',
                  { members: values.join(','), action },
                  'Accounts updated.',
                );
            }}
          >
            <label>
              Action
              <select value={action} onChange={(e) => choose(e.target.value)}>
                {['disable', 'enable', 'listener', 'moderator'].map((value) => (
                  <option value={value} key={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            {editable
              .filter((m) => !!m.enabled === (action !== 'enable'))
              .map((m) => (
                <label key={m.id}>
                  <input
                    name="members"
                    type="checkbox"
                    value={m.id + ':' + m.revision}
                  />{' '}
                  {m.username}
                </label>
              ))}
            <Button type="submit" disabled={disabled}>
              Apply to selected members
            </Button>
          </form>
          {editable.some((m) => !m.enabled) && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                if (
                  confirm(
                    'Transfer all pending requests? The new owner’s quota applies.',
                  )
                )
                  update(
                    'member/transfer',
                    {
                      from: String(data.get('from')),
                      to: String(data.get('to')),
                    },
                    'Pending requests transferred.',
                  );
              }}
            >
              <label>
                Disabled account
                <select name="from">
                  {editable
                    .filter((m) => !m.enabled)
                    .map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.username}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                New request owner
                <select name="to">
                  {members
                    .filter((m) => m.enabled)
                    .map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.username}
                      </option>
                    ))}
                </select>
              </label>
              <Button type="submit" disabled={disabled}>
                Transfer pending requests
              </Button>
            </form>
          )}
        </details>
      )}
    </div>
  );
}
