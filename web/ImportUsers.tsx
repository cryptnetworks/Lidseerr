// Selection and modal layout adapted from Seerr's Plex and Jellyfin import
// dialogs. See docs/provisioning.md for the source inventory and differences.
import { useEffect, useRef, useState } from 'react';
import {
  CheckIcon,
  ClipboardDocumentIcon,
  CloudArrowDownIcon,
  UsersIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import {
  maxDirectory,
  maxImport,
  navidromeRoster,
  type DirectoryPreview,
  type ImportRow,
  type ImportStatus,
  type IssuedClaim,
} from '../shared/provision.mts';
import { request } from './api.mts';
import {
  Alert,
  Button,
  LoadingSpinner,
  Timestamp,
} from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import './import-users.css';

type Props = { session: Session; refresh?: () => void };
const usernamePattern = /^[a-zA-Z0-9_.-]{3,40}$/;

function Claim({ entry }: { entry: IssuedClaim }) {
  const [label, setLabel] = useState('Copy code');
  return (
    <div className="user-claim">
      <strong>
        {entry.name} → {entry.username}
      </strong>
      <small>Invitation #{entry.id}</small>
      <code>{entry.code}</code>
      <Button
        aria-label={label + ' for ' + entry.username}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(entry.code);
            setLabel('Copied');
          } catch {
            setLabel('Copy manually');
          }
        }}
      >
        {label === 'Copied' ? <CheckIcon /> : <ClipboardDocumentIcon />}
        <span role="status">{label}</span>
      </Button>
    </div>
  );
}
function ImportDialog({
  session,
  close,
}: {
  session: Session;
  close: (changed: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { data: status, feedback } = usePanel<ImportStatus>(
    session,
    'provision/status',
  );
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [preview, show] = useState<DirectoryPreview>();
  const [selected, select] = useState<number[]>([]);
  const [aliases, edit] = useState<Record<number, string>>({});
  const [filter, search] = useState('');
  const [issued, finish] = useState<IssuedClaim[]>();
  const [review, confirm] = useState(false);
  const [attested, attest] = useState(false);
  const [page, move] = useState(0);
  const [attempted, attempt] = useState(false);
  const source = status?.source;
  const rows = preview?.rows ?? [];
  const matches = rows.filter((row) =>
    row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const visible = matches.slice(page * maxImport, (page + 1) * maxImport);
  const eligible = visible.filter(
    (row) => row.state === 'ready' || row.state === 'taken',
  );
  const all =
    eligible.length > 0 &&
    eligible.every((row) => selected.includes(row.index));
  const selection = selected.map((index) => ({
    index,
    username: aliases[index] ?? rows[index].username,
  }));
  const valid =
    selection.length > 0 &&
    selection.every(
      ({ index, username }) =>
        usernamePattern.test(username) &&
        (rows[index].state !== 'taken' ||
          rows[index].username.toLowerCase() !== username.toLowerCase()),
    ) &&
    new Set(selection.map((s) => s.username.toLowerCase())).size ===
      selection.length;
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const dismiss = () => {
    if (!busy) close(attempted);
  };
  function reset() {
    show(undefined);
    move(0);
    search('');
    select([]);
    edit({});
    fail('');
    confirm(false);
    attest(false);
  }
  async function load(file?: File) {
    if (!status?.revision || busy) return;
    wait(true);
    reset();
    try {
      let roster = '';
      if (file) {
        try {
          if (file.size > 4 * 1024 * 1024) throw Error();
          roster = JSON.stringify(navidromeRoster(await file.text()));
        } catch {
          throw Error(
            'Choose a Navidrome user list in JSON format with up to ' +
              maxDirectory +
              ' users and a maximum size of 4 MB.',
          );
        }
      }
      show(
        await request<DirectoryPreview>('provision/preview', session, {
          revision: status.revision,
          roster,
        }),
      );
    } catch (err) {
      fail(
        err instanceof Error ? err.message : 'Could not load the directory.',
      );
    } finally {
      wait(false);
    }
  }
  async function issue() {
    if (!preview || busy || !valid || !review || !attested) return;
    wait(true);
    fail('');
    attempt(true);
    try {
      const data = await request<{ issued: IssuedClaim[] }>(
        'provision/import',
        session,
        { receipt: preview.receipt, selection: JSON.stringify(selection) },
      );
      finish(data.issued);
      reset();
      ref.current?.scrollTo(0, 0);
    } catch (err) {
      reset();
      fail(
        err instanceof TypeError
          ? 'Connection interrupted. Check pending invitations before retrying.'
          : err instanceof Error
            ? err.message
            : 'Could not import users.',
      );
    } finally {
      wait(false);
    }
  }
  function toggle(row: ImportRow) {
    if (selected.includes(row.index))
      select(selected.filter((i) => i !== row.index));
    else if (selected.length < maxImport) select([...selected, row.index]);
  }
  const title = issued
    ? 'Invitations ready'
    : review
      ? 'Review users'
      : source
        ? 'Import from ' + source
        : 'Import Users';
  return (
    <dialog
      className="user-import"
      ref={ref}
      aria-labelledby="directory-heading"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <div className="directory-heading">
        <UsersIcon />
        <h2 id="directory-heading">{title}</h2>
        <Button disabled={busy} aria-label="Close import" onClick={dismiss}>
          <XMarkIcon />
        </Button>
      </div>
      <div className="directory-content">
        {feedback}
        {error && <Alert>{error}</Alert>}
        {status && !source && (
          <p>
            Connect a single media server in Settings before importing users.
          </p>
        )}
        {source && !preview && !issued && (
          <>
            <p>
              Choose which {source} users to invite as listeners. Each person
              sets a private Lidseerr password. Existing accounts stay separate.
            </p>
            {source === 'Navidrome' ? (
              <div className="directory-file">
                <strong>Import all users from Navidrome</strong>
                <p>
                  Run <code>navidrome user list --format json</code> on your
                  server and save its output as a JSON file. Only usernames and
                  user IDs leave this browser.
                </p>
                <label>
                  Navidrome user export
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void load(file);
                    }}
                  />
                </label>
              </div>
            ) : null}
            <p>
              {source === 'Navidrome'
                ? 'A live lookup may only return the connected account or require a Navidrome administrator.'
                : source === 'Jellyfin'
                  ? 'Only enabled users with access to all selected music libraries are eligible.'
                  : 'Plex lists accounts known to this server. Confirm each person should have access to the shared music library.'}
            </p>
            <Button disabled={busy} onClick={() => void load()}>
              <CloudArrowDownIcon />
              Load {source} users
            </Button>
          </>
        )}
        {busy && (
          <LoadingSpinner
            label={review ? 'Creating invitations…' : 'Loading users…'}
          />
        )}
        {preview && !review && (
          <>
            <p>
              Choose up to {maxImport} listeners. You can edit the suggested
              Lidseerr usernames.
            </p>
            {source === 'Navidrome' && !preview.exported && (
              <p>
                The live directory may only include the connected account. Go
                back to select a Navidrome user export.
              </p>
            )}
            <input
              type="search"
              aria-label="Filter users"
              placeholder="Filter users"
              value={filter}
              onChange={(e) => {
                search(e.target.value);
                move(0);
              }}
            />
            <div className="directory-list">
              <div className="directory-item directory-label">
                <input
                  type="checkbox"
                  aria-label="Select this page"
                  checked={all}
                  disabled={
                    !eligible.length ||
                    (!all &&
                      new Set([...selected, ...eligible.map((r) => r.index)])
                        .size > maxImport)
                  }
                  onChange={() =>
                    select(
                      all
                        ? selected.filter(
                            (i) => !eligible.some((r) => r.index === i),
                          )
                        : [
                            ...new Set([
                              ...selected,
                              ...eligible.map((r) => r.index),
                            ]),
                          ],
                    )
                  }
                />
                <span>{source} user</span>
                <span>Lidseerr username</span>
              </div>
              {visible.map((row) => {
                const checked = selected.includes(row.index),
                  done = row.state === 'pending' || row.state === 'imported';
                return (
                  <div
                    key={row.index}
                    className={'directory-item' + (checked ? ' chosen' : '')}
                  >
                    <input
                      type="checkbox"
                      aria-label={'Select ' + row.name}
                      disabled={
                        done || (!checked && selected.length === maxImport)
                      }
                      checked={checked}
                      onChange={() => toggle(row)}
                    />
                    <span>{row.name}</span>
                    {done ? (
                      <small>
                        {row.state === 'imported'
                          ? 'Imported'
                          : 'Invitation pending'}
                      </small>
                    ) : (
                      <div>
                        <input
                          aria-label={'Local username for ' + row.name}
                          maxLength={40}
                          autoComplete="off"
                          spellCheck={false}
                          value={aliases[row.index] ?? row.username}
                          onChange={(e) =>
                            edit({ ...aliases, [row.index]: e.target.value })
                          }
                        />
                        {row.state === 'taken' && (
                          <small>Username taken. Choose another.</small>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {!visible.length && <p>No matching users</p>}
            </div>
            {matches.length > maxImport && (
              <div className="directory-pages">
                <Button disabled={page === 0} onClick={() => move(page - 1)}>
                  Previous
                </Button>
                <span>
                  Page {page + 1} of {Math.ceil(matches.length / maxImport)}
                </span>
                <Button
                  disabled={(page + 1) * maxImport >= matches.length}
                  onClick={() => move(page + 1)}
                >
                  Next
                </Button>
              </div>
            )}
            {selected.length > 0 && !valid && (
              <p role="status">
                Use unique, available names with 3–40 letters, numbers,
                underscores, dots or dashes.
              </p>
            )}
          </>
        )}
        {preview && review && (
          <>
            <p>
              New listeners can browse the shared music catalog. Their access
              follows your default listener permissions.
            </p>
            <ul>
              {selection.map((s) => (
                <li key={s.index}>
                  {rows[s.index].name} → <strong>{s.username}</strong>
                </li>
              ))}
            </ul>
            <label className="directory-consent">
              <input
                type="checkbox"
                checked={attested}
                disabled={busy}
                onChange={(e) => attest(e.target.checked)}
              />
              I verified these {source} accounts
              {preview.exported ? ' against the connected server' : ''} and
              approve access to this music library.
            </label>
            <p>
              Each code is shown once. Share it privately with the intended
              user.
            </p>
          </>
        )}
        {issued && (
          <>
            <p role="status">
              Share each username and code privately. The recipient chooses{' '}
              <strong>Use an invitation</strong> on the sign-in screen. Codes
              expire <Timestamp value={issued[0].expires} /> and cannot be
              displayed again.
            </p>
            {issued.map((entry) => (
              <Claim key={entry.id} entry={entry} />
            ))}
          </>
        )}
      </div>
      <div className="directory-bottom">
        {preview ? (
          <>
            <Button
              disabled={busy}
              onClick={() => {
                if (review) {
                  confirm(false);
                  attest(false);
                } else reset();
              }}
            >
              Back
            </Button>
            {review ? (
              <Button
                className="primary"
                disabled={busy || !attested}
                onClick={() => void issue()}
              >
                Create invitations
              </Button>
            ) : (
              <Button
                className="primary"
                disabled={!valid || busy}
                onClick={() => {
                  confirm(true);
                  ref.current?.scrollTo(0, 0);
                }}
              >
                Review selected ({selected.length})
              </Button>
            )}
          </>
        ) : (
          <Button disabled={busy} onClick={dismiss}>
            {issued ? 'Done' : 'Cancel'}
          </Button>
        )}
      </div>
    </dialog>
  );
}

export function ImportUsers({ session, refresh }: Props) {
  const [open, toggle] = useState(false);
  if (session.user.role !== 'admin') return null;
  return (
    <>
      <Button onClick={() => toggle(true)}>
        <CloudArrowDownIcon />
        Import Users
      </Button>
      {open && (
        <ImportDialog
          session={session}
          close={(changed) => {
            toggle(false);
            if (changed) refresh?.();
          }}
        />
      )}
    </>
  );
}
