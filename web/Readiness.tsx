import {
  CheckCircleIcon,
  ExclamationCircleIcon,
  ClockIcon,
} from '@heroicons/react/24/outline';
import type { Session, Source } from '../shared/contracts.mts';
import { usePanel } from './Panel.tsx';
import { Button } from './components/Controls.tsx';
type Status = {
  catalog: boolean;
  review: boolean;
  configured: boolean;
  writes: boolean;
  ready: boolean;
  checked?: number;
  imported: number;
};
export function Readiness({
  session,
  configure,
}: {
  session: Session;
  configure?: (source: Source) => void;
}) {
  const {
    data: s,
    feedback,
    error,
  } = usePanel<Status>(session, 'integrations/readiness', { poll: true });
  if (!s || error) return feedback;
  const verified = s.catalog && s.configured;
  const steps: [string, boolean | undefined, string][] = [
    [
      'Catalog',
      s.catalog,
      s.catalog
        ? 'Lidarr is connected.'
        : 'Administrator · Test Lidarr and save the connection.',
    ],
    [
      'Requests',
      verified,
      verified
        ? 'Members with permission and quota can request music.'
        : 'Administrator · Verify the root folder and both profiles.',
    ],
    [
      'Review',
      s.review,
      s.review
        ? 'Reviewers can approve or decline pending requests.'
        : 'Operator · Restore administrator access.',
    ],
    [
      'Delivery',
      verified && s.writes && s.ready,
      !s.writes
        ? 'Operator · Delivery paused. Set LIDARR_SUBMISSION_URL to the approved Lidarr URL and restart Lidseerr.'
        : !s.ready
          ? 'Operator · Check the background worker.'
          : !verified
            ? 'Administrator · Complete Lidarr setup.'
            : 'Approved requests can be sent to Lidarr.',
    ],
    [
      'Import',
      s.imported ? true : undefined,
      s.imported
        ? s.imported + ' requests verified in Lidarr.'
        : s.checked
          ? 'Waiting for complete track coverage. Staff can check Import Assistance.'
          : 'Waiting for the first import check.',
    ],
  ];
  return (
    <details className="readiness" open={!verified}>
      <summary>
        Request readiness · {steps.filter((s) => s[1]).length} of 5 verified
      </summary>
      <ol>
        {steps.map(([title, ok, text]) => {
          const Icon = ok
            ? CheckCircleIcon
            : ok === false
              ? ExclamationCircleIcon
              : ClockIcon;
          return (
            <li
              key={title}
              className={ok ? 'good' : ok === false ? 'blocked' : ''}
            >
              <Icon aria-hidden="true" />
              <div>
                <strong>{title}</strong>
                <p>{text}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="row">
        <a href="#requests/review">Review requests</a>
        <a href="#imports">Import Assistance</a>
        {session.user.role === 'admin' && (
          <a href="#people">Member permissions</a>
        )}
      </div>
      {session.user.role === 'admin' && !verified && (
        <Button
          onClick={() => {
            if (configure) configure('Lidarr');
            else
              document
                .querySelector<HTMLButtonElement>('.setup-steps button')
                ?.click();
          }}
        >
          Configure Lidarr
        </Button>
      )}
    </details>
  );
}
