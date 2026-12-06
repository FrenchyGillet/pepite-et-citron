import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockLookup } = vi.hoisted(() => ({ mockLookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: mockLookup, default: { lookup: mockLookup } }));

import {
  CalendarError, ICAL_ERRORS, fetchCalendar, isPrivateAddress, normalizeFeedUrl, parseCalendar, parseFeedLink,
} from './ical';

// Shaped like the real Sportlink team feeds checked on 19/11/2026 (Belgian
// hockey, a Gents team without « U »): VTIMEZONE Europe/Amsterdam, events out
// of order, DTEND always DTSTART + 2 h. UIDs and teams are made up.
const FEED = readFileSync(resolve(process.cwd(), 'api/_lib/__fixtures__/sportlink-gents.ics'), 'utf8');
const NOW = new Date('2026-10-20T10:00:00Z');

const TOKEN = 'abcdef1234567890';
const FEED_URL = `https://data.sportlink.com/ical-team?token=${TOKEN}`;

describe('a Sportlink team feed', () => {
  const cal = parseCalendar(FEED, NOW);

  it('reads the team name and every match still to come, sorted by kick-off', () => {
    expect(cal.name).toBe('Sportlink - Embourg G-3');
    expect(cal.events.map(e => e.uid)).toEqual([
      '20261102T083000Z-1@sportlink.com',
      '20261105T190000Z-1@sportlink.com',
      '20261221T015705Z-1@sportlink.com',
      '20270110T120000Z-1@sportlink.com',
    ]);
  });

  it('keeps the title as is: team names hold dashes themselves', () => {
    expect(cal.events.find(e => e.uid.startsWith('20261221'))?.label).toBe('Embourg G-3-Verviers G-1');
  });

  it('puts a winter evening match at 20:30 in Brussels (UTC+1)', () => {
    expect(cal.events.find(e => e.uid.startsWith('20261221'))?.starts_at).toBe('2026-11-30T19:30:00.000Z');
  });

  it('gets the clock changes right, autumn and spring', () => {
    // 25/10/2026: back to UTC+1 at 03:00; a 10:00 match is at 09:00 UTC.
    expect(cal.events.find(e => e.uid.startsWith('20261102'))?.starts_at).toBe('2026-10-25T09:00:00.000Z');
    // 28/03/2027: UTC+2 from 02:00; a 14:30 match is at 12:30 UTC.
    expect(cal.events.find(e => e.uid.startsWith('20270110'))?.starts_at).toBe('2027-03-28T12:30:00.000Z');
  });

  it('leaves out the matches already played', () => {
    expect(cal.events.some(e => e.uid.startsWith('20261003'))).toBe(false);
  });
});

describe('a pasted Sportlink link', () => {
  it('is rebuilt on data.sportlink.com from its token, whatever its form', () => {
    for (const link of [
      FEED_URL,
      ` ${FEED_URL} `,
      `webcal://data.sportlink.com/ical-team?token=${TOKEN}`,
      `https://purl.sportlink.nl/ical/team?token=${TOKEN}`,
      `webcal://purl.sportlink.nl/ical/team?token=${TOKEN}&utm_source=mail`,
      `https://eur02.safelinks.protection.outlook.com/?url=${encodeURIComponent(`https://purl.sportlink.nl/ical/team?token=${TOKEN}`)}&data=05%7C02&reserved=0`,
      TOKEN,
    ]) {
      expect(parseFeedLink(link), link).toBe(FEED_URL);
    }
  });

  it('says to copy the Apple Calendar button for the /agenda/ help page without token', () => {
    for (const link of ['https://purl.sportlink.nl/agenda/', 'https://purl.sportlink.nl/agenda']) {
      expect(() => parseFeedLink(link)).toThrow(ICAL_ERRORS.sportlinkHelpPage);
    }
    expect(normalizeFeedUrl('https://purl.sportlink.nl/agenda/')).toBeNull();
  });

  it('refuses a missing or malformed token', () => {
    for (const link of [
      'https://data.sportlink.com/ical-team',
      'https://data.sportlink.com/ical-team?token=short',
      'https://data.sportlink.com/ical-team?token=ABCDEF1234567890',
      'https://data.sportlink.com/ical-team?token=abc-def-1234567890',
      `https://data.sportlink.com/ical-team?token=${'a'.repeat(65)}`,
    ]) {
      expect(() => parseFeedLink(link), link).toThrow(CalendarError);
    }
  });

  it('never keeps a host or path other than the feed address', () => {
    expect(parseFeedLink(`https://evil.sportlink.com/../../admin?token=${TOKEN}`)).toBe(FEED_URL);
  });
});

describe('isPrivateAddress', () => {
  it('spots loopback, private, link-local and reserved addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
      '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a00:1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '185.12.4.1', '172.32.0.1', '2a00:1450:4007::200e']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
});

describe('reading a calendar', () => {
  const response = (status: number, body = '', headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (h: string) => headers[h.toLowerCase()] ?? null },
    text: () => Promise.resolve(body),
  });

  beforeEach(() => {
    mockLookup.mockReset();
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads Sportlink from the rebuilt address, even for a link saved before (purl)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, FEED));
    vi.stubGlobal('fetch', fetchMock);
    const cal = await fetchCalendar(`https://purl.sportlink.nl/ical/team?token=${TOKEN}`, NOW);
    expect(cal.events).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(FEED_URL);
  });

  it('says the link expired on an invalid or expired token (401, code 4011)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      response(401, '{"error":{"message":"Invalid or expired token","code":4011}}')));
    const err = await fetchCalendar(FEED_URL, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect((err as CalendarError).code).toBe('expired');
    expect((err as CalendarError).message).toBe(ICAL_ERRORS.expired);
  });

  it('never follows a redirect away from Sportlink', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(302, '', { location: 'https://elsewhere.example.org/x.ics' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchCalendar(FEED_URL, NOW)).rejects.toThrow(ICAL_ERRORS.unreachable);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says Sportlink is unreachable when it fails or times out', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(503, 'Service Unavailable')));
    await expect(fetchCalendar(FEED_URL, NOW)).rejects.toThrow(ICAL_ERRORS.unreachable);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError')));
    await expect(fetchCalendar(FEED_URL, NOW)).rejects.toThrow(ICAL_ERRORS.unreachable);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, '<html>Maintenance</html>')));
    await expect(fetchCalendar(FEED_URL, NOW)).rejects.toThrow(ICAL_ERRORS.notCalendar);
  });

  it('refuses another calendar whose host resolves to a private address', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]);
    await expect(fetchCalendar('https://club.example.org/cal.ics', NOW)).rejects.toThrow(ICAL_ERRORS.unreachable);
    mockLookup.mockRejectedValue(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    await expect(fetchCalendar('https://club.example.org/cal.ics', NOW)).rejects.toThrow(ICAL_ERRORS.unreachable);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks every host of a redirect again', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(302, '', { location: 'https://rebind.example.net/cal.ics' }));
    vi.stubGlobal('fetch', fetchMock);
    mockLookup.mockImplementation((host: string) => Promise.resolve(
      [{ address: host === 'rebind.example.net' ? '127.0.0.1' : '93.184.216.34', family: 4 }]));
    await expect(fetchCalendar('https://club.example.org/cal.ics', NOW)).rejects.toThrow(ICAL_ERRORS.unreachable);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
