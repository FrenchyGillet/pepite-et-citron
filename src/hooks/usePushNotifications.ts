/**
 * usePushNotifications — manages the push subscription lifecycle: Web Push
 * on the website, FCM in the store app (src/native/push.ts).
 *
 * - Reads the VAPID public key from config
 * - Requests notification permission
 * - Subscribes / unsubscribes the device via the API
 * - Persists a flag in localStorage so the banner only shows once
 */
import { useState, useCallback } from 'react';
import { api } from '@/api';
import { VAPID_PUBLIC_KEY } from '@/config';
import { track, EVENTS } from '@/utils/analytics';
import { IS_NATIVE } from '@/utils/platform';

const STORAGE_KEY = 'pepite_push_subscribed';

/** Convert a URL-safe base64 string to a Uint8Array (required by PushManager). */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from(rawData.split('').map(c => c.charCodeAt(0)));
}

export type PushStatus = 'idle' | 'loading' | 'subscribed' | 'denied' | 'unsupported' | 'error';

interface UsePushNotificationsReturn {
  status: PushStatus;
  subscribe: (orgId: string) => Promise<void>;
  unsubscribe: (orgId: string) => Promise<void>;
  isSupported: boolean;
}

export function usePushNotifications(): UsePushNotificationsReturn {
  const isSupported = IS_NATIVE || (
    typeof window !== 'undefined' &&
    'Notification'       in window &&
    'serviceWorker'      in navigator &&
    'PushManager'        in window &&
    !!VAPID_PUBLIC_KEY);

  const [status, setStatus] = useState<PushStatus>(() => {
    if (!isSupported) return 'unsupported';
    if (localStorage.getItem(STORAGE_KEY) === '1') return 'subscribed';
    if (!IS_NATIVE && Notification.permission === 'denied') return 'denied';
    return 'idle';
  });

  const subscribe = useCallback(async (orgId: string) => {
    if (!isSupported) return;
    setStatus('loading');
    if (IS_NATIVE) {
      try {
        const { registerNativePush } = await import('@/native/push');
        const token = await registerNativePush();
        if (!token) {
          track(EVENTS.PUSH_DENIED);
          setStatus('denied');
          return;
        }
        await api.subscribeNativePush(orgId, token);
        localStorage.setItem(STORAGE_KEY, '1');
        track(EVENTS.PUSH_ENABLED);
        setStatus('subscribed');
      } catch (err) {
        console.error('Push subscribe failed:', err instanceof Error ? err.message : err);
        track(EVENTS.PUSH_FAILED);
        setStatus('error');
      }
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        track(EVENTS.PUSH_DENIED);
        setStatus('denied');
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly:     true,
        // Uint8Array is a valid applicationServerKey at runtime; the lib's
        // BufferSource type is over-narrow across @types/react versions.
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
      });

      // La souscription doit être persistée en DB pour que le serveur puisse
      // pousser : ne marquer "activé" qu'après une sauvegarde réussie, sinon
      // l'utilisateur croit les notifs actives alors qu'aucune ligne n'existe.
      await api.subscribePush(orgId, sub.toJSON());
      localStorage.setItem(STORAGE_KEY, '1');
      track(EVENTS.PUSH_ENABLED);
      setStatus('subscribed');
    } catch (err) {
      console.error('Push subscribe failed:', err);
      track(EVENTS.PUSH_FAILED);
      setStatus('error');
    }
  }, [isSupported]);

  const unsubscribe = useCallback(async (orgId: string) => {
    if (!isSupported) return;
    setStatus('loading');
    try {
      if (IS_NATIVE) {
        // The server drops the token at the next send (FCM: UNREGISTERED)
        await (await import('@/native/push')).unregisterNativePush();
        localStorage.removeItem(STORAGE_KEY);
        track(EVENTS.PUSH_DISABLED);
        setStatus('idle');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api.unsubscribePush(orgId, sub.endpoint);
        await sub.unsubscribe();
      }
      localStorage.removeItem(STORAGE_KEY);
      track(EVENTS.PUSH_DISABLED);
      setStatus('idle');
    } catch (err) {
      console.error('Push unsubscribe failed:', err);
      setStatus('error');
    }
  }, [isSupported]);

  return { status, subscribe, unsubscribe, isSupported };
}
