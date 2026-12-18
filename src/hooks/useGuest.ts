import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, DEMO_MODE } from '@/api';
import { useAppStore } from '@/store/appStore';
import { track, EVENTS } from '@/utils/analytics';

export function useGuest() {
  const navigate       = useNavigate();
  const [searchParams] = useSearchParams();

  const setGuestToken      = useAppStore(s => s.setGuestToken);
  const setGuestName       = useAppStore(s => s.setGuestName);
  const setGuestStatus     = useAppStore(s => s.setGuestStatus);
  const setIsVoterSession  = useAppStore(s => s.setIsVoterSession);
  const openLinkOrg        = useAppStore(s => s.openLinkOrg);
  const setPendingOrgId    = useAppStore(s => s.setPendingOrgId);
  const setPendingOrgName  = useAppStore(s => s.setPendingOrgName);

  useEffect(() => {
    const guestParam = searchParams.get('guest');
    const orgSlug    = searchParams.get('org');

    if (guestParam) {
      track(EVENTS.VOTER_LINK_OPENED, { type: 'guest' });
      setIsVoterSession(true);
      setGuestStatus('checking');

      // Safety net: never leave the guest stuck on "Vérification…" if the
      // network hangs. 8 s matches the timeout budget used in useAuth.
      const timeout = setTimeout(() => {
        if (useAppStore.getState().guestStatus === 'checking') {
          track(EVENTS.GUEST_LINK_INVALID, { reason: 'timeout' });
          setGuestStatus('invalid');
        }
      }, 8000);

      void (async () => {
        try {
          const result = await api.validateGuestToken(guestParam);
          if (result && !result.used) {
            // The guest is not a member: matches are members only (20260033),
            // the link's team comes from get_vote_screen.
            const screen = await api.getVoteScreen({ guestToken: guestParam });
            const org = screen?.org;
            // The link's team wins, even over a signed-in user's own team.
            // (The demo has a single team: nothing to switch to.)
            // The token first: the team's reads then go through the guest link.
            setGuestToken(guestParam);
            if (org?.id && !DEMO_MODE) openLinkOrg({ id: org.id, name: org.name, slug: '' });
            setGuestName(result.name);
            setGuestStatus('valid');
            navigate('/vote', { replace: true });
          } else {
            track(EVENTS.GUEST_LINK_INVALID, { reason: result ? 'used' : 'unknown' });
            setGuestStatus('invalid');
          }
        } catch {
          track(EVENTS.GUEST_LINK_INVALID, { reason: 'error' });
          setGuestStatus('invalid');
        } finally {
          clearTimeout(timeout);
        }
      })();
    } else if (orgSlug && !DEMO_MODE) {
      setIsVoterSession(true);
      void api.getOrgBySlug(orgSlug).then(org => {
        track(EVENTS.VOTER_LINK_OPENED, { type: 'org', found: !!org });
        if (org) {
          // The link's team wins, even over a signed-in user's own team: they
          // vote there like any link voter, member or not (joining is offered
          // after the vote, never automatic).
          openLinkOrg(org);
          // Remember this org so we can auto-join after signup (instead of OrgSetupView)
          setPendingOrgId(org.id);
          setPendingOrgName(org.name);
        }
      }).catch(() => {
        // Slug lookup failed — leave the user on the normal (non-org) screen.
      });
    }
    // Reads the initial URL params once on mount; the store setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
