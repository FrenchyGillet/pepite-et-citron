import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { api } from '@/api';
import { appLinkAction } from '@/native/deepLinks';
import { onNotificationTap } from '@/native/push';
import { useAppStore } from '@/store/appStore';

/** Screen the Android back button leaves the app from. */
const HOME_PATH = '/vote';

/**
 * Android / iOS glue, mounted only in the store app (App.tsx, IS_NATIVE):
 *  - back button: closes the open dialog, then goes back, then leaves;
 *  - App Links (vote links, password reset) open the right screen;
 *  - a tapped notification opens its screen;
 *  - status bar follows the light / dark theme.
 * Renders nothing.
 */
export function NativeBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  const theme    = useAppStore(s => s.theme);
  const setPasswordRecovery = useAppStore(s => s.setPasswordRecovery);

  // Listeners are registered once: they read the current path from a ref.
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;

  useEffect(() => {
    const openLink = async (rawUrl: string) => {
      const action = appLinkAction(rawUrl);
      if (!action) return;
      if (action.kind === 'navigate') {
        navigate(action.path);
        return;
      }
      try {
        await api.setRecoverySession(action.accessToken, action.refreshToken);
        setPasswordRecovery(true);
        navigate('/login');
      } catch (err) {
        // Expired or already used link: the login screen offers a new one
        console.error('recovery link:', err instanceof Error ? err.message : 'failed');
        navigate('/login');
      }
    };

    const handles = [
      CapApp.addListener('appUrlOpen', ({ url }) => { void openLink(url); }),
      CapApp.addListener('backButton', ({ canGoBack }) => {
        // useModalA11y closes dialogs on Escape
        if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        } else if (canGoBack) {
          navigate(-1);
        } else if (pathRef.current !== HOME_PATH) {
          navigate(HOME_PATH, { replace: true });
        } else {
          void CapApp.exitApp();
        }
      }),
    ];
    // Link that started the app (cold start)
    void CapApp.getLaunchUrl().then(launch => { if (launch?.url) void openLink(launch.url); });

    const stopTaps = onNotificationTap(path => navigate(path));

    return () => {
      for (const h of handles) void h.then(l => l.remove());
      stopTaps();
    };
    // navigate and the store setter are stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Style.Dark = light text, for the dark theme
    void StatusBar.setStyle({ style: theme === 'light' ? Style.Light : Style.Dark }).catch(() => {});
  }, [theme]);

  return null;
}
