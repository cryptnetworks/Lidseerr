import { useEffect, useRef, useState } from 'react';
import { CheckCircleIcon } from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import { Alert, Button, LoadingSpinner } from './components/Controls.tsx';
import { request } from './api.mts';

function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : 'Connection interrupted. Refresh to check the latest status.';
}

type Options = { body?: Record<string, string>; poll?: boolean };
export function usePanel<T>(
  session: Session,
  path: string,
  { body, poll = false }: Options = {},
) {
  const [data, set] = useState<T>();
  const [busy, wait] = useState(true);
  const [error, fail] = useState('');
  const [offline, markOffline] = useState(false);
  const [message, note] = useState('');
  const [revision, refresh] = useState(0);
  // Discard any older response when a write or a manual refresh intervenes.
  const sequence = useRef(0);
  useEffect(() => {
    const id = ++sequence.current;
    wait(true);
    fail('');
    void request<T>(path, session, body)
      .then((value) => {
        if (id !== sequence.current) return;
        set(value);
        markOffline(false);
      })
      .catch((err) => {
        if (id === sequence.current) fail(errorText(err));
      })
      .finally(() => {
        if (id === sequence.current) wait(false);
      });
    return () => {
      sequence.current++;
    };
  }, [session, path, body, revision]);

  // GETs touch session activity. Never keep an unattended session alive.
  // Only poll read-only screens. Quiet updates do not hide saved data or
  // toggle form controls. A failed refresh is marked until a successful read.
  useEffect(() => {
    if (!poll || body || busy || error) return;
    const id = sequence.current;
    let active = false;
    let pending = false;
    const interacted = () => {
      active = true;
    };
    const events = ['pointerdown', 'keydown', 'scroll'];
    for (const event of events) window.addEventListener(event, interacted);
    const timer = setInterval(async () => {
      const read = active && !document.hidden && !pending;
      active = false;
      if (!read || id !== sequence.current) return;
      pending = true;
      try {
        const latest = await request<T>(path, session, undefined, {
          poll: true,
        });
        if (id !== sequence.current) return;
        set(latest);
        markOffline(false);
      } catch {
        if (id === sequence.current) markOffline(true);
      } finally {
        pending = false;
      }
    }, 45000);
    return () => {
      clearInterval(timer);
      for (const event of events) window.removeEventListener(event, interacted);
    };
  }, [session, path, body, busy, poll, error, revision]);

  async function change(
    task: () => Promise<T>,
    success: string | ((value: T) => string) = '',
  ) {
    if (busy || error) return;
    const id = ++sequence.current;
    wait(true);
    note('');
    try {
      const next = await task();
      if (id !== sequence.current) return;
      set(next);
      markOffline(false);
      note(typeof success === 'string' ? success : success(next));
    } catch (err) {
      if (id === sequence.current) fail(errorText(err));
    } finally {
      if (id === sequence.current) wait(false);
    }
  }
  const reload = () => {
    if (busy) return;
    sequence.current++;
    note('');
    refresh((n) => n + 1);
  };
  // A failed write can have reached the server. Reload before another action.
  const feedback = error ? (
    <Alert>
      {error}
      <Button disabled={busy} onClick={reload}>
        Refresh
      </Button>
    </Alert>
  ) : !data ? (
    <LoadingSpinner label="Loading…" />
  ) : offline ? (
    <p role="status" className="request-paused">
      Refresh failed. Showing saved information.
    </p>
  ) : message ? (
    <p role="status" className="request-success">
      <CheckCircleIcon />
      {message}
    </p>
  ) : null;
  return { data, busy, change, feedback, reload, error };
}
