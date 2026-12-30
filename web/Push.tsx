import type { Session } from '../shared/contracts.mts';
import { usePanel } from './Panel.tsx';
import { Button } from './components/Controls.tsx';
import { request } from './api.mts';
export function supportsPush() {
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext
  );
}
export async function subscribeBrowser<T>(
  session: Session,
  route: string,
  additional: Record<string, string> = {},
) {
  if ((await Notification.requestPermission()) !== 'granted')
    throw Error('Allow notifications in this browser to subscribe.');
  try {
    await navigator.serviceWorker.register('/push.js');
    const { pushManager } = await navigator.serviceWorker.ready;
    const { publicKey } = await request<{ publicKey: string }>(
      route + '/key',
      session,
      {},
    );
    // The same browser may also be enrolled for a different alert class.
    const subscription = await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: publicKey,
    });
    const { endpoint, keys } = subscription.toJSON();
    if (!endpoint || !keys) throw Error();
    return await request<T>(route + '/subscribe', session, {
      ...additional,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      publicKey,
    });
  } catch {
    throw Error(
      'Could not subscribe. Check browser support and sign in again.',
    );
  }
}

type Status = { subscribed: boolean };
export function Push({ session }: { session: Session }) {
  const { data, change, error, feedback, busy } = usePanel<Status>(
    session,
    'push',
  );
  const supported = supportsPush();
  const subscribe = () => subscribeBrowser<Status>(session, 'push');
  const unsubscribe = () => request<Status>('push/unsubscribe', session, {});
  return (
    <div>
      <h3>Browser subscription</h3>
      {feedback}
      {data && !error && (
        <>
          <p>
            {data.subscribed
              ? 'One browser is subscribed to your account.'
              : 'No browser is subscribed to your account.'}{' '}
            Notifications can appear after you sign out. Use a private device.
          </p>
          {supported ? (
            <Button
              disabled={busy}
              onClick={() =>
                void change(subscribe, 'This browser is subscribed.')
              }
            >
              {data.subscribed
                ? 'Replace with this browser'
                : 'Subscribe this browser'}
            </Button>
          ) : (
            <p>
              Browser notifications require HTTPS or a supported local browser.
            </p>
          )}
          {data.subscribed && (
            <Button
              disabled={busy}
              onClick={() => void change(unsubscribe, 'Subscription removed.')}
            >
              Unsubscribe
            </Button>
          )}
        </>
      )}
    </div>
  );
}
