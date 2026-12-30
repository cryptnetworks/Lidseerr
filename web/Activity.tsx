import { useEffect, useRef, useState } from 'react';
import {
  ArrowPathIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CpuChipIcon,
  FunnelIcon,
  InboxArrowDownIcon,
  MusicalNoteIcon,
  UserGroupIcon,
  AdjustmentsHorizontalIcon,
} from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import { Button, LoadingSpinner, Timestamp } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';
import './activity.css';

const groups = {
  access: { name: 'Access', icon: UserGroupIcon },
  configuration: { name: 'Configuration', icon: AdjustmentsHorizontalIcon },
  requests: { name: 'Requests', icon: MusicalNoteIcon },
  imports: { name: 'Import checks', icon: InboxArrowDownIcon },
  operations: { name: 'Automated checks', icon: CpuChipIcon },
};
type Entry = {
  time: number;
  actor: string;
  entity: string;
  action: string;
  outcome: string;
  category: keyof typeof groups | 'other';
  severity: 'info' | 'warning' | 'error';
};
type Result = { items: Entry[]; next: string };
const labels: Record<string, string> = {
  'request-preset': 'Request preset changed',
  'request-options': 'Request options changed',
  'maintenance-run': 'Housekeeping queued',
  'maintenance-cancel': 'Housekeeping cancelled',
  'maintenance-schedule': 'Housekeeping schedule changed',
  'release-check': 'Release check',
  'request-transfer': 'Request transferred',
  'request-scheduled': 'Request scheduled',
  'request-retry': 'Delivery retried',
  'request-on-behalf': 'Request on behalf of member',
  permissions: 'Permissions changed',
  join: 'Account created',
  invite: 'Invitation issued',
  revoke: 'Invitation revoked',
  disable: 'Account disabled',
  'administrator-recovery': 'Administrator recovery',
  'password-change': 'Password changed',
  'request-quota': 'Weekly limit changed',
  'member-quota': 'Member limit changed',
  'request-grant-auto': 'Auto-approval granted',
  'request-revoke-auto': 'Auto-approval revoked',
  'request-follow': 'Request followed',
  'request-unfollow': 'Request unfollowed',
  'request-review': 'Request held for review',
  'request-auto-approved': 'Request approved automatically',
  'album-submission': 'Lidarr submission',
  'finish-setup': 'Setup completed',
  'staff-alerts': 'Staff alerts updated',
  'progress-check': 'Request check',
  detect: 'Import issue detected',
  scan: 'Queue scan',
  recheck: 'Import recheck',
  'grant-listener': 'Listener access granted',
  'grant-moderator': 'Moderator access granted',
  'grant-admin': 'Administrator access granted',
  other: 'Unrecognized event',
};
function action(value: string) {
  if (labels[value]) return labels[value];
  const text = value.replaceAll('-', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function row(entry: Entry, index: number) {
  const Icon =
    entry.category === 'other' ? ClockIcon : groups[entry.category].icon;
  const status =
    entry.severity !== 'info'
      ? 'attention'
      : ['success', 'imported', 'complete', 'finished', 'submitted'].includes(
            entry.outcome,
          )
        ? 'positive'
        : 'neutral';
  return (
    <li key={index}>
      <div className="audit-event">
        <span className="audit-icon">
          <Icon aria-hidden="true" />
        </span>
        <div>
          <strong>{action(entry.action)}</strong>
          <span>{entry.entity}</span>
        </div>
      </div>
      <span className="audit-actor">
        <span>By </span>
        {entry.actor}
      </span>
      <span className={'audit-outcome ' + status}>
        {entry.severity} · {entry.outcome}
      </span>
      <Timestamp value={entry.time} />
    </li>
  );
}
const blank = {
  category: '',
  actor: '',
  request: '',
  before: '',
  query: '',
  severity: '',
};
const initial = { filter: blank, history: [] as string[] };
export function Activity({ session }: { session: Session }) {
  const [{ filter, history }, set] = useState(initial);
  const [live, stream] = useState(false);
  const [exporting, download] = useState(false);
  const [message, notify] = useState('');
  const { data, feedback, error, busy } = usePanel<Result>(
    session,
    'events/filter',
    { body: filter },
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!live || history.length || error || busy) return;
    // Filter requests count as session activity. Require actual interaction
    // before refreshing the first page of a visible tab.
    let interacted = false;
    function active() {
      interacted = true;
    }
    const events = ['pointerdown', 'keydown', 'scroll'];
    for (const name of events) window.addEventListener(name, active);
    const timer = setInterval(() => {
      const refresh = interacted && !document.hidden;
      interacted = false;
      if (!refresh) return;
      set((prior) => ({ ...prior, filter: { ...prior.filter } }));
    }, 30000);
    return () => {
      clearInterval(timer);
      for (const name of events) window.removeEventListener(name, active);
    };
  }, [live, history.length, busy, error]);
  async function exportFile() {
    download(true);
    notify('');
    try {
      const result = await request<{ events: unknown[]; truncated: boolean }>(
        'events/export',
        session,
        { ...filter, before: '' },
      );
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(result, null, 2)], {
          type: 'application/json',
        }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = 'lidseerr-diagnostics.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(
        result.truncated
          ? 'Exported the latest 250 matching events.'
          : 'Exported ' + result.events.length + ' matching events.',
      );
    } catch {
      notify('Could not export these events. Refresh and try again.');
    } finally {
      download(false);
    }
  }
  const active = [
    filter.category && groups[filter.category as keyof typeof groups].name,
    filter.actor,
    filter.request && 'Request #' + filter.request,
    filter.query,
    filter.severity,
  ]
    .filter(Boolean)
    .join(' · ');
  function move(older: boolean) {
    stream(false);
    set({
      filter: { ...filter, before: older ? data!.next : history.at(-1)! },
      history: older ? [...history, filter.before] : history.slice(0, -1),
    });
    heading.current?.focus();
  }
  return (
    <div className="audit-page">
      <div className="audit-title">
        <h1>Activity</h1>
        <Button
          disabled={busy}
          onClick={() =>
            set({ filter: { ...filter, before: '' }, history: [] })
          }
        >
          <ArrowPathIcon aria-hidden="true" /> Refresh
        </Button>
      </div>
      <p>Audit history covers 90 days. Automated checks cover 30 days.</p>
      <div className="setting-cache">
        <Button
          aria-pressed={live}
          disabled={!!history.length}
          onClick={() => stream(!live)}
        >
          {live ? 'Pause live updates' : 'Resume live updates'}
        </Button>
        <Button
          disabled={busy || !!error || exporting || !data?.items.length}
          onClick={() => void exportFile()}
        >
          Export redacted JSON
        </Button>
      </div>
      <p className="hint">
        Exports include up to 250 matching events without names, identifiers or
        search terms.
      </p>
      {message && <p role="status">{message}</p>}
      <form
        className="audit-filters"
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          set({
            filter: {
              category: String(values.get('category')),
              actor: String(values.get('actor')).trim(),
              request: String(values.get('request')).trim(),
              query: String(values.get('query')).trim(),
              severity: String(values.get('severity')),
              before: '',
            },
            history: [],
          });
        }}
        onReset={() => set({ ...initial, filter: { ...blank } })}
      >
        <label>
          Event or outcome
          <input
            name="query"
            type="search"
            autoComplete="off"
            maxLength={64}
            placeholder="Approved, scan, failed…"
          />
        </label>
        <label>
          Severity
          <select name="severity">
            <option value="">All levels</option>
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="error">Error</option>
          </select>
        </label>
        <label>
          Category
          <select name="category">
            <option value="">All activity</option>
            {Object.entries(groups).map(([id, group]) => (
              <option value={id} key={id}>
                {group.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Actor
          <input
            name="actor"
            autoComplete="off"
            maxLength={40}
            placeholder="Username or @worker"
          />
        </label>
        <label>
          Request number
          <input
            name="request"
            inputMode="numeric"
            pattern="[1-9][0-9]*"
            maxLength={16}
            placeholder="Any request"
          />
        </label>
        <div>
          <Button type="submit" disabled={busy} className="primary">
            <FunnelIcon aria-hidden="true" />
            Apply
          </Button>
          <Button type="reset" disabled={busy}>
            Clear
          </Button>
        </div>
      </form>
      <div className="audit-list" aria-busy={busy}>
        <h2 ref={heading} tabIndex={-1} aria-live="polite">
          {active || 'All activity'}
          {history.length > 0 && ' · Page ' + (history.length + 1)}
        </h2>
        {feedback}
        {busy && data && !error && <LoadingSpinner label="Loading activity…" />}
        {data &&
          !busy &&
          !error &&
          (data.items.length ? (
            <>
              <div className="audit-columns" aria-hidden="true">
                <span>Event</span>
                <span>Actor</span>
                <span>Outcome</span>
                <span>Local time</span>
              </div>
              <ol aria-label="Activity, newest first">{data.items.map(row)}</ol>
            </>
          ) : (
            <div className="audit-empty">
              <ClockIcon aria-hidden="true" />
              <p>
                {active
                  ? 'No events match these filters.'
                  : 'No recent activity.'}
              </p>
            </div>
          ))}
        {(history.length > 0 || data?.next) && (
          <div className="audit-navigation">
            <Button
              disabled={busy || !history.length}
              onClick={() => move(false)}
            >
              <ChevronLeftIcon aria-hidden="true" />
              Newer
            </Button>
            <span>Page {history.length + 1}</span>
            <Button
              disabled={busy || !!error || !data?.next}
              onClick={() => move(true)}
            >
              Older
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
