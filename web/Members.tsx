import { ImportUsers } from './ImportUsers.tsx';
import { InviteByEmail } from './MemberMail.tsx';
import { MemberTools } from './Profiles.tsx';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowPathIcon,
  ClipboardDocumentIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  TicketIcon,
  UserPlusIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { Role, Session, User } from '../shared/contracts.mts';
import { request } from './api.mts';
import { Button, Timestamp } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import './members.css';

type Member = User & {
  enabled: number;
  automatic: boolean;
  limit: 'inherit' | number | null;
  revision: number;
};
type Access = {
  members: Member[];
  invites: {
    id: number;
    expires: number;
    source?: string;
    username?: string;
  }[];
  limit: number | null;
};
const presets = {
  listener: ['Listener', 'Request albums and follow their progress.'],
  trusted: [
    'Trusted listener',
    'Eligible requests skip staff review. Request limits still apply.',
  ],
  moderator: ['Moderator', 'Review requests and view import diagnostics.'],
  admin: ['Administrator', 'Manage people, settings, requests and imports.'],
};
function preset(role: Role, automatic: boolean) {
  return role === 'listener' && automatic ? 'trusted' : role;
}
function quota(limit: Member['limit'], fallback: number | null) {
  const inherited = limit === 'inherit';
  const value = inherited ? fallback : limit;
  return (
    (value === null ? 'Unlimited' : String(value)) +
    (inherited ? ' · Default' : '')
  );
}

function Invitation({ code, hide }: { code: string; hide: () => void }) {
  const [message, note] = useState('');
  return (
    <div className="people-code">
      <h2>Invitation code</h2>
      <p>
        Share this single-use code privately. It expires in 24 hours and cannot
        be shown again.
      </p>
      <code>{code}</code>
      <div className="people-actions">
        <Button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              note('Copied');
            } catch {
              note('Select the code above to copy it manually.');
            }
          }}
        >
          <ClipboardDocumentIcon />
          Copy code
        </Button>
        <Button onClick={hide}>Hide code</Button>
        <span role="status">{message}</span>
      </div>
    </div>
  );
}

function Editor({
  member,
  fallback,
  close,
  save,
}: {
  member: Member;
  fallback: Access['limit'];
  close: () => void;
  save: (policy: Record<string, string>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [review, setReview] = useState(false);
  const [enabled, enable] = useState(!!member.enabled);
  const [role, setRole] = useState(member.role);
  const [automatic, grant] = useState(member.automatic);
  const [mode, setMode] = useState(
    member.limit === 'inherit'
      ? 'inherit'
      : member.limit === null
        ? 'unlimited'
        : 'custom',
  );
  const [count, setCount] = useState(
    typeof member.limit === 'number' ? String(member.limit) : '',
  );
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    title.current?.focus();
  }, [review]);

  // Changing account availability preserves the saved role and allowance.
  // Re-enabling an account never restores an automatic approval grant.
  const editable = !!member.enabled && enabled;
  const target = editable ? role : member.role;
  const auto = editable && automatic;
  const selected = preset(target, auto);
  const limit = !editable
    ? member.limit
    : mode === 'custom'
      ? Number(count)
      : mode === 'unlimited'
        ? null
        : 'inherit';
  const changed =
    enabled !== !!member.enabled ||
    target !== member.role ||
    auto !== member.automatic ||
    limit !== member.limit;
  const valid =
    !editable || mode !== 'custom' || /^(0|[1-9]\d{0,2}|1000)$/.test(count);
  return (
    <dialog
      ref={dialog}
      className="people-editor"
      onClose={close}
      aria-labelledby="people-title"
    >
      <div className="people-actions">
        <h2 ref={title} tabIndex={-1} id="people-title">
          {review ? 'Confirm access for ' : 'Edit access for '}
          {member.username}
        </h2>
        <Button aria-label="Close" onClick={close}>
          <XMarkIcon />
        </Button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!changed || !valid) return;
          if (!review) return setReview(true);
          save({
            id: String(member.id),
            role: target,
            enabled: enabled ? '1' : '0',
            automatic: auto ? '1' : '0',
            limit: limit === null ? 'unlimited' : String(limit),
            revision: String(member.revision),
          });
        }}
      >
        {review ? (
          <dl>
            <div>
              <dt>Account</dt>
              <dd>{enabled ? 'Enabled' : 'Disabled'}</dd>
            </div>
            <div>
              <dt>Access preset</dt>
              <dd>{presets[selected][0]}</dd>
            </div>
            <div>
              <dt>Automatic approval</dt>
              <dd>{auto ? 'On' : 'Off'}</dd>
            </div>
            <div>
              <dt>7-day limit</dt>
              <dd>{quota(limit, fallback)}</dd>
            </div>
          </dl>
        ) : (
          <>
            <label>
              Account access
              <select
                name="enabled"
                value={enabled ? '1' : '0'}
                onChange={(e) => enable(e.target.value === '1')}
              >
                <option value="1">Enabled</option>
                <option value="0">Disabled</option>
              </select>
            </label>
            {editable && (
              <>
                <div>
                  <label>
                    Access preset
                    <select
                      name="role"
                      value={selected}
                      aria-describedby="people-preset"
                      onChange={(e) => {
                        const value = e.target.value as keyof typeof presets;
                        setRole(value === 'trusted' ? 'listener' : value);
                        grant(value === 'trusted');
                      }}
                    >
                      {Object.entries(presets).map(([value, [name]]) => (
                        <option key={value} value={value}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="hint" id="people-preset" aria-live="polite">
                    {presets[selected][1]}
                  </p>
                </div>
                <div className="people-grant">
                  <label>
                    <input
                      type="checkbox"
                      name="automatic"
                      checked={auto}
                      onChange={(e) => grant(e.target.checked)}
                      aria-describedby="people-auto"
                    />
                    Automatic approval
                  </label>
                  <p id="people-auto" className="hint">
                    Approve this member’s eligible requests without a staff
                    decision. All roles follow their request limit.
                  </p>
                </div>
                <div>
                  <div className="people-limit">
                    <label>
                      7-day request limit
                      <select
                        name="limit"
                        value={mode}
                        onChange={(e) => setMode(e.target.value)}
                      >
                        <option value="inherit">
                          Use default ({quota(fallback, fallback)})
                        </option>
                        <option value="unlimited">Unlimited</option>
                        <option value="custom">Custom limit</option>
                      </select>
                    </label>
                    {mode === 'custom' && (
                      <label>
                        Requests
                        <input
                          name="count"
                          type="number"
                          inputMode="numeric"
                          value={count}
                          min="0"
                          max="1000"
                          step="1"
                          required
                          aria-describedby="people-quota"
                          onChange={(e) => setCount(e.target.value)}
                        />
                      </label>
                    )}
                  </div>
                  <p className="hint" id="people-quota">
                    Counts new requests in the last seven days. Zero pauses new
                    requests.
                  </p>
                  {mode === 'custom' && !valid && (
                    <p className="hint" role="status">
                      Enter a whole number from 0 to 1000.
                    </p>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {!editable && (
          <p className="people-warning" role="status">
            {member.enabled
              ? 'Disabling this account removes automatic approval. The role and limit stay saved.'
              : 'Enable and save this account before changing permissions. Automatic approval stays off until granted separately.'}
          </p>
        )}
        {review && (
          <p>Saving these changes signs this member out of all sessions.</p>
        )}
        {review &&
          member.role === 'admin' &&
          (!enabled || target !== 'admin') && (
            <p className="people-warning">
              This also revokes the member’s pending invitations.
            </p>
          )}
        <div className="people-actions">
          <Button onClick={() => (review ? setReview(false) : close())}>
            {review ? 'Back' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            className={review && !enabled ? 'request-danger' : 'primary'}
            disabled={!valid || !changed}
          >
            {review ? 'Save access' : 'Review changes'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

export function Members({ session }: { session: Session }) {
  const { data, busy, change, feedback, reload, error } = usePanel<Access>(
    session,
    'access',
  );
  const [code, reveal] = useState('');
  const [editing, edit] = useState<Member>();
  const [filter, search] = useState('');
  const disabled = busy || !!error;
  const members = data?.members.filter((m) =>
    m.username.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  function update(path: string, values: Record<string, string>, success = '') {
    void change(async () => {
      const result = await request<{ code?: string }>(path, session, values);
      reveal(result.code ?? '');
      return request<Access>('access', session);
    }, success);
  }
  return (
    <div className="people">
      <section>
        <div>
          <h1>Users</h1>
          <p>
            New members join as listeners. Staff review their requests by
            default.
          </p>
        </div>
        <ImportUsers session={session} refresh={reload} />
        <Button
          className="primary"
          disabled={disabled || !!code}
          onClick={() => update('invite', {})}
        >
          <UserPlusIcon />
          Create invitation
        </Button>
      </section>
      {feedback}
      {code && <Invitation code={code} hide={() => reveal('')} />}
      {data && (
        <>
          <InviteByEmail session={session} refreshed={reload} />
          <MemberTools
            session={session}
            members={data.members}
            update={update}
            disabled={disabled}
          />
          {data.invites.length > 0 && (
            <div className="people-pending">
              <h2>Pending invitations</h2>
              {data.invites.map((invite) => (
                <div className="people-actions" key={invite.id}>
                  <TicketIcon />
                  <p>
                    {invite.username
                      ? invite.username + ' · ' + invite.source + ' · '
                      : ''}
                    Invitation #{invite.id} · Expires{' '}
                    <Timestamp value={invite.expires} />
                  </p>
                  <Button
                    disabled={disabled}
                    aria-label={'Revoke invitation ' + invite.id}
                    onClick={() =>
                      update(
                        'revoke',
                        { id: String(invite.id) },
                        'Invitation revoked.',
                      )
                    }
                  >
                    Revoke
                  </Button>
                </div>
              ))}
            </div>
          )}
          <div className="people-actions people-toolbar">
            <h2>
              Members <span>{data.members.length}</span>
            </h2>
            <label>
              <MagnifyingGlassIcon />
              <input
                type="search"
                aria-label="Search members"
                placeholder="Search members"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <Button
              aria-label="Refresh members"
              disabled={disabled}
              onClick={reload}
            >
              <ArrowPathIcon />
            </Button>
          </div>
          <ul className="people-list">
            {members?.map((m) => {
              const self = m.id === session.user.id;
              return (
                <li key={m.id}>
                  <span aria-hidden="true" className="people-avatar">
                    {m.username[0].toUpperCase()}
                  </span>
                  <div className="people-name">
                    <b>{m.username}</b>
                    <p>
                      {presets[preset(m.role, m.automatic)][0]}
                      {!m.enabled && <strong> · Disabled</strong>}
                    </p>
                  </div>
                  <span className="people-auto" data-on={m.automatic}>
                    Auto-approval {m.automatic ? 'on' : 'off'}
                  </span>
                  <div className="people-allowance">
                    <p>7-day limit</p>
                    {quota(m.limit, data.limit)}
                  </div>
                  {self ? (
                    <span className="people-self">You</span>
                  ) : (
                    <Button
                      aria-label={'Edit access for ' + m.username}
                      aria-haspopup="dialog"
                      disabled={disabled}
                      onClick={() => edit(m)}
                    >
                      <PencilSquareIcon />
                      Edit access
                    </Button>
                  )}
                </li>
              );
            })}
            {!members?.length && (
              <li className="people-empty">No matching members</li>
            )}
          </ul>
          <p className="hint">
            To manage access or invitations, sign in again if it’s been more
            than five minutes.
          </p>
          {editing && !disabled && (
            <Editor
              member={editing}
              fallback={data.limit}
              close={() => edit(undefined)}
              save={(values) => {
                edit(undefined);
                update(
                  'member/policy',
                  values,
                  'Access saved for ' + editing.username + '.',
                );
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
