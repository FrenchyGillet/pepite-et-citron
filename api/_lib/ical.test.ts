import { describe, it, expect, vi, afterEach } from 'vitest';

// Every host of these tests resolves to a public address (see sportlink.test.ts).
vi.mock('node:dns/promises', () => {
  const lookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  return { lookup, default: { lookup } };
});
import { CalendarError, fetchCalendar, normalizeFeedUrl, parseCalendar, zonedTimeToUtc } from './ical';

const NOW = new Date('2026-09-01T10:00:00Z');

// Shaped like a Sportlink team feed: TZID times, folded lines, escapes.
const SPORTLINK = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Sportlink//Agenda//NL',
  'X-WR-CALNAME:Royal Lions H1',
  'X-WR-TIMEZONE:Europe/Brussels',
  'BEGIN:VEVENT',
  'UID:wedstrijd-1001@sportlink',
  'DTSTART;TZID=Europe/Brussels:20260913T143000',
  'DTEND;TZID=Europe/Brussels:20260913T160000',
  'SUMMARY:Royal Lions H1 - Dragons H1',
  'LOCATION:Terrain 1\\, Spa',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:wedstrijd-1002@sportlink',
  'DTSTART;TZID=Europe/Brussels:20261108T110000',
  'SUMMARY:Eagles H1 - Royal Lions H1 (Coupe\\, ',
  ' 1/8e)',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:wedstrijd-0999@sportlink',
  'DTSTART:20260830T120000Z',
  'SUMMARY:Match déjà joué',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:wedstrijd-1003@sportlink',
  'DTSTART:20260920T120000Z',
  'STATUS:CANCELLED',
  'SUMMARY:Match annulé',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:tournoi@sportlink',
  'DTSTART;VALUE=DATE:20261003',
  'SUMMARY:Tournoi (journée)',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('parseCalendar', () => {
  it('reads the matches still to come, soonest first, in UTC', () => {
    const cal = parseCalendar(SPORTLINK, NOW);
    expect(cal.name).toBe('Royal Lions H1');
    expect(cal.events).toEqual([
      // 14:30 in Brussels (summer time, UTC+2)
      { uid: 'wedstrijd-1001@sportlink', starts_at: '2026-09-13T12:30:00.000Z', label: 'Royal Lions H1 - Dragons H1' },
      // 11:00 in Brussels (winter time, UTC+1); folded line and \, unescaped
      { uid: 'wedstrijd-1002@sportlink', starts_at: '2026-11-08T10:00:00.000Z', label: 'Eagles H1 - Royal Lions H1 (Coupe, 1/8e)' },
    ]);
  });

  it('takes the calendar timezone for floating times, and Brussels without one', () => {
    const at = (head: string[]) => parseCalendar(['BEGIN:VCALENDAR', ...head,
      'BEGIN:VEVENT', 'UID:a', 'DTSTART:20261010T200000', 'END:VEVENT', 'END:VCALENDAR'].join('\n'), NOW).events[0].starts_at;
    expect(at([])).toBe('2026-10-10T18:00:00.000Z');
    expect(at(['X-WR-TIMEZONE:Europe/London'])).toBe('2026-10-10T19:00:00.000Z');
  });

  it('falls back on the calendar timezone for an unknown TZID', () => {
    const cal = parseCalendar(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a',
      'DTSTART;TZID="W. Europe Standard Time":20261010T200000', 'END:VEVENT', 'END:VCALENDAR'].join('\n'), NOW);
    expect(cal.events[0].starts_at).toBe('2026-10-10T18:00:00.000Z');
  });

  it('makes a UID from start and title when there is none, keeps one event per UID', () => {
    const cal = parseCalendar(['BEGIN:VCALENDAR',
      'BEGIN:VEVENT', 'DTSTART:20261010T200000Z', 'SUMMARY:Sans UID', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:x', 'DTSTART:20261011T200000Z', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:x', 'DTSTART:20261012T200000Z', 'END:VEVENT',
      'END:VCALENDAR'].join('\n'), NOW);
    expect(cal.events.map(e => [e.uid, e.label])).toEqual([
      ['20261010T200000Z|Sans UID', 'Sans UID'],
      ['x', null],
    ]);
  });

  it('cuts long titles to 100 characters', () => {
    const long = 'A'.repeat(150);
    const cal = parseCalendar(`BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nDTSTART:20261010T200000Z\nSUMMARY:${long}\nEND:VEVENT\nEND:VCALENDAR`, NOW);
    expect(cal.events[0].label).toHaveLength(100);
  });

  it('refuses what is not a calendar', () => {
    expect(() => parseCalendar('<html>Login</html>', NOW)).toThrow(CalendarError);
  });
});

describe('zonedTimeToUtc', () => {
  it('handles both sides of the autumn clock change', () => {
    expect(new Date(zonedTimeToUtc(2026, 10, 24, 20, 0, 0, 'Europe/Brussels')).toISOString()).toBe('2026-10-24T18:00:00.000Z');
    expect(new Date(zonedTimeToUtc(2026, 10, 25, 20, 0, 0, 'Europe/Brussels')).toISOString()).toBe('2026-10-25T19:00:00.000Z');
  });
});

describe('normalizeFeedUrl', () => {
  it('keeps an https link and turns webcal:// and http:// into https://', () => {
    expect(normalizeFeedUrl(' https://club.example.org/cal.ics?key=abc ')).toBe('https://club.example.org/cal.ics?key=abc');
    expect(normalizeFeedUrl('webcal://club.example.org/cal.ics')).toBe('https://club.example.org/cal.ics');
    expect(normalizeFeedUrl('http://example.org/cal.ics')).toBe('https://example.org/cal.ics');
  });

  it('unwraps an Outlook safelink copied from an email', () => {
    const safelink = 'https://emea01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fclub.example.org%2Fcal.ics&data=05%7C02&reserved=0';
    expect(normalizeFeedUrl(safelink)).toBe('https://club.example.org/cal.ics');
  });

  it('refuses local hosts, IP addresses, credentials, ports and other schemes', () => {
    for (const bad of ['', 'not a url', 'ftp://example.org/a.ics', 'https://localhost/a.ics', 'https://127.0.0.1/a.ics',
      'https://[::1]/a.ics', 'https://intranet/a.ics', 'https://user:pw@example.org/a.ics', 'https://example.org:8080/a.ics',
      'https://router.local/a.ics', 'https://emea01.safelinks.protection.outlook.com/?data=1']) {
      expect(normalizeFeedUrl(bad), bad).toBeNull();
    }
  });
});

describe('fetchCalendar', () => {
  afterEach(() => vi.unstubAllGlobals());

  const response = (status: number, body = '', headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (h: string) => headers[h.toLowerCase()] ?? null },
    text: () => Promise.resolve(body),
  });

  it('follows a redirect to a public https host', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(302, '', { location: 'https://cdn.example.net/feed.ics' }))
      .mockResolvedValueOnce(response(200, SPORTLINK));
    vi.stubGlobal('fetch', fetchMock);
    const cal = await fetchCalendar('https://club.example.org/cal.ics', NOW);
    expect(cal.events).toHaveLength(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://cdn.example.net/feed.ics');
  });

  it('refuses a redirect to a local host', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(302, '', { location: 'http://127.0.0.1/admin' })));
    await expect(fetchCalendar('https://example.org/a.ics', NOW)).rejects.toThrow('injoignable');
  });

  it('says the calendar is unreachable on an error or a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(404)));
    await expect(fetchCalendar('https://example.org/a.ics', NOW)).rejects.toThrow(CalendarError);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(fetchCalendar('https://example.org/a.ics', NOW)).rejects.toThrow('injoignable');
  });
});
