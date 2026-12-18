import { useState } from 'react';
import { humanizeError } from '@/utils/errors';
import { postToApi } from '@/lib/serverApi';
import { track, EVENTS } from '@/utils/analytics';
import { t } from '@/i18n';
import { IS_NATIVE } from '@/utils/platform';

// ── Manage subscription (Stripe billing portal) ───────────────────────────────
export function ManageSubscriptionButton({ orgId }: { orgId: string }) {
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);
  const [detail,  setDetail]  = useState<string | null>(null);

  const openPortal = async () => {
    track(EVENTS.BILLING_PORTAL_OPENED);
    setLoading(true);
    setError(null);
    setDetail(null);
    try {
      const res  = await postToApi('/api/create-portal-session', { orgId });
      const data = await res.json().catch(() => ({})) as { url?: string; error?: string; detail?: string };
      if (!res.ok || !data.url) {
        setDetail(data.detail ?? `HTTP ${res.status}`);
        throw new Error(data.error || t('subscription.unexpected'));
      }
      window.location.href = data.url;
    } catch (err) {
      setError(humanizeError(err));
      setLoading(false);
    }
  };

  // Store app: the subscription is managed on the website only, no link
  if (IS_NATIVE) {
    return (
      <p style={{ fontSize: 13, color: 'var(--label2)', lineHeight: 1.5, marginBottom: 8 }}>
        {t('subscription.webOnlyManage')}
      </p>
    );
  }

  return (
    <div style={{ marginBottom: 8 }}>
      <button
        className="btn btn-secondary btn-full"
        style={{ fontSize: 13 }}
        onClick={openPortal}
        disabled={loading}
      >
        {loading ? t('subscription.redirecting') : t('subscription.manage')}
      </button>
      {error && (
        <p role="alert" style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>
          {error}
          {detail && <span style={{ display: 'block', fontSize: 11, color: 'var(--label3)', marginTop: 2 }}>{t('upgrade.detail', { detail })}</span>}
        </p>
      )}
    </div>
  );
}
