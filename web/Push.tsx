import type { Session } from '../shared/contracts.mts';
import { usePanel } from './Panel.tsx';
import { Button } from './components/Controls.tsx';
import { request } from './api.mts';
type Status = { subscribed: boolean };
export function Push({ session }: { session: Session }) {
  const { data, change, error, feedback, busy } = usePanel<Status>(
    session,
    'push',
  );
  const supported =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext;
  async function subscribe() {
    if ((await Notification.requestPermission()) !== 'granted')
      throw Error('Allow notifications in this browser to subscribe.');
    try {
      await navigator.serviceWorker.register('/push.js');
      const { pushManager } = await navigator.serviceWorker.ready;
      const { publicKey } = await request<{ publicKey: string }>(
        'push/key',
        session,
        {},
      );
      const prior = await pushManager.getSubscription();
      if (prior) await prior.unsubscribe();
      const subscription = await pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      });
      const { endpoint, keys } = subscription.toJSON();
      if (!endpoint || !keys) throw Error();
      return await request<Status>('push/subscribe', session, {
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
  async function unsubscribe() {
    const status = await request<Status>('push/unsubscribe', session, {});
    if (supported)
      await navigator.serviceWorker
        .getRegistration('/')
        .then(async (sw) =>
          (await sw?.pushManager.getSubscription())?.unsubscribe(),
        )
        .catch(() => {});
    return status;
  }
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
