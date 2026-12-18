import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// The store app (Capacitor): Google Play and App Store payment rules.
vi.mock('@/utils/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform')>()),
  IS_NATIVE: true,
}));

import { UpgradeModal } from '@/components/UpgradeModal';
import { ManageSubscriptionButton } from '@/components/admin/ManageSubscriptionButton';
import { StatsLockedView } from '@/components/StatsLockedView';
import { t } from '@/i18n';

describe('store app: no purchase, no payment link', () => {
  it('the Pro window sells nothing and shows no price', () => {
    render(<UpgradeModal orgId="org-1" onClose={() => {}} />);
    expect(screen.getByText(t('subscription.webOnly'))).toBeInTheDocument();
    expect(screen.queryByText(t('upgrade.ctaAnnual'))).toBeNull();
    expect(screen.queryByText(t('upgrade.ctaMonthly'))).toBeNull();
    expect(document.body.textContent).not.toMatch(/€/);
    expect(document.querySelector('a[href]')).toBeNull();
  });

  it('a Pro team manages its subscription on the website, without a link', () => {
    render(<ManageSubscriptionButton orgId="org-1" />);
    expect(screen.getByText(t('subscription.webOnlyManage'))).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('a[href]')).toBeNull();
  });

  it('the locked season stats show no price', () => {
    render(<StatsLockedView onUpgrade={() => {}} players={[]} />);
    expect(screen.getByText(t('statsLocked.ctaApp'))).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/€/);
  });
});
