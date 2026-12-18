import { PushNotifications } from '@capacitor/push-notifications';
import { appLinkAction } from '@/native/deepLinks';

/**
 * FCM registration of the store app (no Web Push in the WebView). Firebase
 * itself is configured by android/app/google-services.json (kept out of git).
 */

export type NativePermission = 'granted' | 'denied' | 'prompt';

export async function nativePushPermission(): Promise<NativePermission> {
  const { receive } = await PushNotifications.checkPermissions();
  return receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt';
}

/**
 * Asks for the permission (Android 13+), then registers with FCM.
 * Resolves with the device token, or null when the person refuses.
 */
export async function registerNativePush(): Promise<string | null> {
  const { receive } = await PushNotifications.requestPermissions();
  if (receive !== 'granted') return null;
  return new Promise<string>((resolve, reject) => {
    const handles = [
      PushNotifications.addListener('registration', ({ value }) => { cleanup(); resolve(value); }),
      PushNotifications.addListener('registrationError', ({ error }) => { cleanup(); reject(new Error(error)); }),
    ];
    function cleanup() { for (const h of handles) void h.then(l => l.remove()); }
    void PushNotifications.register().catch((err: unknown) => { cleanup(); reject(err); });
  });
}

/** Signed out: this device stops receiving; the server drops the stale token. */
export async function unregisterNativePush(): Promise<void> {
  await PushNotifications.unregister();
}

/**
 * Screen a tapped notification opens. The server sends absolute links of the
 * site (https://pepite-citron.com/vote); anything else opens the vote tab.
 */
export function notificationPath(url: unknown): string {
  if (typeof url !== 'string') return '/vote';
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  const action = appLinkAction(url);
  return action?.kind === 'navigate' ? action.path : '/vote';
}

/** Calls `open(path)` when a notification is tapped. */
export function onNotificationTap(open: (path: string) => void): () => void {
  const handle = PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    open(notificationPath((notification.data as { url?: unknown } | undefined)?.url));
  });
  return () => { void handle.then(l => l.remove()); };
}
