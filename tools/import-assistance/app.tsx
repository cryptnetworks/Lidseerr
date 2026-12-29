import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { Card } from './service.mts';
import './style.css';
const reasons: Record<string, string> = {
  missing: 'Missing tracks',
  unmatched: 'Unmatched tracks',
  similarity: 'Low match confidence',
  path: 'File access',
  multiple: 'Multiple versions',
  metadata: 'Metadata',
  unknown: 'Needs investigation',
  review: 'Ready for review',
  imported: 'Verified import',
};
type Snapshot = { cards: Card[]; lidarr: string; errors?: number };
function App() {
  const [token, code] = useState(''),
    [data, show] = useState<Snapshot>(),
    [busy, loading] = useState(false),
    [message, note] = useState(''),
    [history, filter] = useState(false);
  async function run(action = '') {
    loading(true);
    note('');
    try {
      const res = await fetch('/api/holds' + (action ? '/' + action : ''), {
        method: action ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token },
      });
      if (res.status === 401) {
        show(undefined);
        code('');
        note(
          'Invalid or expired code. Use the current terminal code or restart the console.',
        );
        return;
      }
      if (!res.ok) throw Error();
      const next: Snapshot = await res.json();
      show(next);
      note(
        next.errors
          ? 'Some queue entries could not be checked. Scan again.'
          : action === 'scan'
            ? 'Scan complete. Recheck existing holds individually.'
            : action
              ? next.cards.find((c) => c.key === action)?.finding === 'imported'
                ? 'Import verified. See the Verified tab.'
                : 'Still on hold. Review the updated guidance.'
              : '',
      );
    } catch {
      note(
        'Check unavailable. Previous results are unchanged. Check the Lidarr connection and try again.',
      );
    } finally {
      loading(false);
    }
  }
  const open = data?.cards.filter((c) => c.finding !== 'imported') || [];
  const done = data?.cards.filter((c) => c.finding === 'imported') || [];
  const cards = history ? done : open;
  return (
    <>
      <header>
        <b>
          <span>◉</span> Lidseerr
        </b>
        <small>LOCAL ADMIN</small>
        {data && <button onClick={() => location.reload()}>Lock</button>}
      </header>
      <main>
        <section>
          <div>
            <h1>Import Assistance</h1>
            <p>
              Review album matches, make corrections in Lidarr, then verify the
              files here.
            </p>
          </div>
          {data && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => run('scan')}
            >
              Scan queue
            </button>
          )}
        </section>
        <p role="status">{busy ? 'Checking…' : message}</p>
        {!data ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <label>
              Local access code
              <input
                required
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => code(e.target.value)}
              />
            </label>
            <button disabled={busy} className="primary">
              Unlock
            </button>
          </form>
        ) : (
          <>
            <nav>
              <button aria-pressed={!history} onClick={() => filter(false)}>
                On hold · {open.length}
              </button>
              <button aria-pressed={history} onClick={() => filter(true)}>
                Verified · {done.length}
              </button>
            </nav>
            {!cards.length && (
              <article>
                {history
                  ? 'No verified imports yet.'
                  : 'No saved holds. Scan the Lidarr queue for blocked imports.'}
              </article>
            )}
            {cards.map((c) => (
              <article key={c.key}>
                <small>{reasons[c.finding]}</small>
                <h2>{c.title}</h2>
                {c.artist && <p>{c.artist}</p>}
                <dl>
                  {[
                    ['Monitored', c.monitored],
                    ['Detected', c.edition],
                    [
                      'Mapped',
                      c.mapped != null ? c.mapped + ' / ' + c.expected : null,
                    ],
                    [
                      'Imported',
                      c.covered != null ? c.covered + ' / ' + c.expected : null,
                    ],
                  ].map(([k, v]) =>
                    v ? (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ) : null,
                  )}
                </dl>
                <p>{c.guidance}</p>
                <footer>
                  <time>Checked {new Date(c.checked).toLocaleString()}</time>
                  {!history && (
                    <>
                      <a target="_blank" rel="noreferrer" href={data.lidarr}>
                        Open Lidarr ↗
                      </a>
                      <button disabled={busy} onClick={() => run(c.key)}>
                        Recheck import
                      </button>
                    </>
                  )}
                </footer>
              </article>
            ))}
          </>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
