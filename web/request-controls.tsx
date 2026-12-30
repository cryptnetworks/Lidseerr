import { useState } from 'react';
import { translate as t } from './locale.mts';
import type { Session, Music } from '../shared/contracts.mts';
import type {
  ExtendedPolicy,
  Entry,
  RequestDetails,
} from '../shared/request-parity.mts';
import { requestDelays } from '../shared/request-parity.mts';
import { Button } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';
import { notifyRequests, selection } from './request-discovery.tsx';

export function OnBehalf({
  session,
  item,
  saved,
}: {
  session: Session;
  item: Music;
  saved: () => void;
}) {
  const [open, set] = useState(false);
  if (!open)
    return (
      <Button onClick={() => set(true)}>{t('Request for a member')}</Button>
    );
  return (
    <Delegate
      session={session}
      item={item}
      saved={saved}
      cancel={() => set(false)}
    />
  );
}
function Delegate({
  session,
  item,
  saved,
  cancel,
}: {
  session: Session;
  item: Music;
  saved: () => void;
  cancel: () => void;
}) {
  const { data, busy, feedback, error, change } = usePanel<ExtendedPolicy>(
    session,
    'requests/policy',
  );
  return (
    <div className="request-delegate">
      {feedback}
      {data && !error && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const beneficiary = String(
              new FormData(e.currentTarget).get('beneficiary'),
            );
            void change(async () => {
              await request<RequestDetails>('requests/for', session, {
                ...selection(item),
                follow: '',
                beneficiary,
              });
              notifyRequests();
              saved();
              cancel();
              return data;
            });
          }}
        >
          <label>
            Request on behalf of
            <select required name="beneficiary" disabled={busy}>
              <option value="">Choose a member</option>
              {data.members
                .filter((m) => m.id !== session.user.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.username}
                  </option>
                ))}
            </select>
          </label>
          <p>
            This uses one of the member’s requests and always goes to review.
            Confirm their permission first.
          </p>
          <Button disabled={busy} type="submit" className="primary">
            Confirm member request
          </Button>
        </form>
      )}
      <Button disabled={busy} onClick={cancel}>
        Cancel
      </Button>
    </div>
  );
}

export type PolicyAction = (
  path: string,
  fields: Record<string, string>,
  message: string,
  logout?: boolean,
) => void;

export function WindowPolicy({
  data,
  save,
}: {
  data: ExtendedPolicy;
  save: PolicyAction;
}) {
  return (
    <article>
      <h2>Limits by release type</h2>
      <p>
        Both limits apply alongside the weekly member limit. Existing charges
        count immediately. Leave a limit blank for no additional cap.
      </p>
      <form
        className="request-window-form"
        onSubmit={(e) => {
          e.preventDefault();
          const fields = Object.fromEntries(
            new FormData(e.currentTarget),
          ) as Record<string, string>;
          save(
            'windows',
            { ...fields, revision: data.revision },
            'Release limits saved.',
          );
        }}
      >
        {data.rules.map((rule) => (
          <div key={rule.type}>
            <label>
              {rule.type} limit
              <input
                name={rule.type}
                type="number"
                min="0"
                max="1000"
                step="1"
                defaultValue={rule.limit ?? ''}
                placeholder="Unlimited"
              />
            </label>
            <label>
              {rule.type} window (days)
              <input
                name={rule.type + 'Days'}
                type="number"
                min="1"
                max="365"
                step="1"
                required
                defaultValue={rule.days}
              />
            </label>
          </div>
        ))}
        <Button type="submit" className="primary">
          Save release limits
        </Button>
      </form>
    </article>
  );
}

const modes = {
  off: 'Manual review',
  both: 'Albums and EPs',
  Album: 'Albums only',
  EP: 'EPs only',
};
export function ApprovalPolicy({
  data,
  save,
  session,
}: {
  data: ExtendedPolicy;
  save: PolicyAction;
  session: Session;
}) {
  const [selected, set] = useState<number[]>([]);
  return (
    <article>
      <h2>Automatic approval</h2>
      <p>
        Choose up to 20 members. Changes sign them out. Approval never bypasses
        request limits or existing profile restrictions.
      </p>
      <form
        className="request-approval"
        onSubmit={(e) => {
          e.preventDefault();
          const mode = String(
            new FormData(e.currentTarget).get('mode'),
          ) as keyof typeof modes;
          if (
            !confirm(
              'Apply “' +
                modes[mode] +
                '” to ' +
                selected.length +
                ' selected members?',
            )
          )
            return;
          save(
            'bulk-auto',
            { revision: data.revision, ids: selected.join(','), mode },
            'Automatic approval updated.',
            selected.includes(session.user.id) &&
              data.modes[session.user.id] !== mode,
          );
          set([]);
        }}
      >
        <div className="request-picks">
          {data.members.map((m) => (
            <label key={m.id}>
              <input
                type="checkbox"
                checked={selected.includes(m.id)}
                disabled={!selected.includes(m.id) && selected.length >= 20}
                onChange={(e) =>
                  set(
                    e.target.checked
                      ? [...selected, m.id]
                      : selected.filter((id) => id !== m.id),
                  )
                }
              />
              <span>
                {m.username}
                {m.id === session.user.id ? ' (you)' : ''}
              </span>
              <small>{modes[data.modes[m.id]]}</small>
            </label>
          ))}
        </div>
        <label>
          Automatic approval for selected members
          <select name="mode">
            {Object.entries(modes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button disabled={!selected.length} type="submit" className="primary">
          Apply to {selected.length} members
        </Button>
      </form>
    </article>
  );
}

export function Schedule({ after }: { after?: number }) {
  return (
    <label>
      {after === undefined
        ? 'Start delivery'
        : 'Start delivery after confirming changes'}
      <select name="delay" defaultValue={String(after ?? 0)}>
        {Object.entries(requestDelays).map(([value, label]) => (
          <option key={value} value={value}>
            {after === undefined
              ? label
              : value === '0'
                ? 'Immediately'
                : label.replace('approval', 'confirmation')}
          </option>
        ))}
      </select>
    </label>
  );
}

export type Act = (
  path: string,
  fields: Record<string, string>,
  note: string,
) => void;
export function BatchReview({
  selected,
  act,
  advanced,
}: {
  selected: Entry[];
  act: Act;
  advanced: boolean;
}) {
  const [approve, set] = useState(true);
  if (!selected.length) return null;
  return (
    <form
      className="request-decision request-batch"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        if (
          !confirm(
            (approve ? 'Approve ' : 'Decline ') +
              selected.length +
              ' requests?',
          )
        )
          return;
        act(
          'batch',
          {
            ids: selected.map((r) => r.id).join(','),
            decision: approve ? 'approved' : 'declined',
            reason: String(fields.get('reason')).trim(),
            ...(fields.has('delay') && { delay: String(fields.get('delay')) }),
          },
          'Reviewed ' + selected.length + ' requests.',
        );
      }}
    >
      <p>
        {selected.length} selected ·{' '}
        {selected.map((s) => s.artist + ' — ' + s.title).join(', ')}
      </p>
      <label>
        Batch decision
        <select
          value={approve ? 'approve' : 'decline'}
          onChange={(e) => set(e.target.value === 'approve')}
        >
          <option value="approve">Approve selected</option>
          <option value="decline">Decline selected</option>
        </select>
      </label>
      {approve && advanced && <Schedule />}
      <label>
        {approve
          ? 'Public approval note (optional)'
          : 'Public reason for declining'}
        <input name="reason" maxLength={240} required={!approve} />
        <span>
          Visible to each selected requester and their followers. Omit personal
          details, URLs and credentials.
        </span>
      </label>
      <Button
        disabled={approve && selected.some((s) => s.blocked)}
        type="submit"
        className={approve ? 'primary' : 'request-danger'}
      >
        {approve ? 'Approve selected' : 'Decline selected'}
      </Button>
    </form>
  );
}
