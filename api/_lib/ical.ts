/**
 * Federation calendars (20260029): read a team's iCal feed (Sportlink
 * « Agenda », a federation, a club site) into the events sync_ical_feed
 * applies. Pure helpers, plus fetchCalendar for the network.
 *
 * Sportlink (Belgian hockey, 20260030): whatever form the link takes (https,
 * webcal://, the purl.sportlink.nl redirect, an Outlook safelink, the token
 * alone), only its token is kept and the address is rebuilt on
 * data.sportlink.com: no Sportlink link is ever read as pasted. Any other
 * calendar must resolve to public addresses only.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** What sync_ical_feed receives for each match. */
export interface CalendarEvent {
  uid: string;
  /** ISO 8601, UTC. */
  starts_at: string;
  label: string | null;
}

export interface Calendar {
  name: string | null;
  events: CalendarEvent[];
}

/** Our own messages, French as every server message (errors.server in i18n). */
export const ICAL_ERRORS = {
  badUrl:      "Ce lien n'est pas un lien de calendrier (https:// ou webcal://).",
  unreachable: 'Calendrier injoignable : vérifie le lien.',
  notCalendar: "Ce lien ne mène pas à un calendrier iCal.",
  empty:       'Aucun match à venir dans ce calendrier.',
  // The « Ajouter au calendrier Outlook ou Google » buttons of the Sportlink
  // email lead to a help page without token.
  sportlinkHelpPage: 'Ce lien Sportlink ne contient pas ton calendrier : copie le lien du bouton « Ajouter au Apple Calendar », ou un lien qui contient « token= ».',
  sportlinkToken: 'Ce lien Sportlink est incomplet : copie un lien qui contient « token= ».',
  expired:     'Ce lien de calendrier a expiré ou n’est plus valide : colle un nouveau lien.',
} as const;

export class CalendarError extends Error {
  constructor(message: string, readonly code: 'expired' | 'other' = 'other') {
    super(message);
    this.name = 'CalendarError';
  }
}

const DEFAULT_TIMEZONE = 'Europe/Brussels';
const MAX_BYTES = 2_000_000;
const MAX_EVENTS = 300;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;

/** A Sportlink team token, as the app Hockey Belgium hands it out. */
export const SPORTLINK_TOKEN = /^[a-z0-9]{10,64}$/;
const SPORTLINK_FEED = 'https://data.sportlink.com/ical-team?token=';

/** The only address a Sportlink calendar is ever read from. */
export function sportlinkFeedUrl(token: string): string {
  if (!SPORTLINK_TOKEN.test(token)) throw new CalendarError(ICAL_ERRORS.sportlinkToken);
  return SPORTLINK_FEED + token;
}

function isSportlinkHost(host: string): boolean {
  return /(^|\.)sportlink\.(com|nl)$/i.test(host);
}

/**
 * The link as pasted → the https URL to read. Unwraps Outlook « safelinks »
 * (a link copied from an email), turns webcal:// into https://, rebuilds a
 * Sportlink link from its token, and refuses what is not a public host.
 * Throws a CalendarError saying what is wrong with a Sportlink link.
 */
export function parseFeedLink(input: string): string | null {
  let raw = input.trim();
  if (!raw || raw.length > 2000) return null;
  if (SPORTLINK_TOKEN.test(raw)) return sportlinkFeedUrl(raw);
  if (/^webcals?:\/\//i.test(raw)) raw = raw.replace(/^webcals?:\/\//i, 'https://');

  let url: URL;
  try { url = new URL(raw); } catch { return null; }

  if (/(^|\.)safelinks\.protection\.outlook\.com$/i.test(url.hostname)) {
    const inner = url.searchParams.get('url');
    return inner && !/safelinks\.protection\.outlook\.com/i.test(inner) ? parseFeedLink(inner) : null;
  }
  if (isSportlinkHost(url.hostname)) {
    const token = url.searchParams.get('token');
    if (token == null) {
      throw new CalendarError(/^\/agenda\b/i.test(url.pathname) ? ICAL_ERRORS.sportlinkHelpPage : ICAL_ERRORS.sportlinkToken);
    }
    return sportlinkFeedUrl(token.trim());
  }
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!isPublicHost(url.hostname)) return null;
  url.hash = '';
  return url.toString();
}

/** parseFeedLink without the reason: the URL to read, or null. */
export function normalizeFeedUrl(input: string): string | null {
  try { return parseFeedLink(input); } catch { return null; }
}

/** A host name with a dot, never an IP literal or a local name. */
function isPublicHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!h.includes('.') || h.startsWith('[') || /^[\d.]+$/.test(h)) return false;
  return !/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h);
}

/** Loopback, private, link-local, carrier-grade NAT, multicast, reserved. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19));
  }
  const h = ip.toLowerCase();
  return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h) || h.startsWith('::ffff:');
}

/** Refuses a host that resolves to an address inside a private network. */
async function assertPublicAddress(host: string): Promise<void> {
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new CalendarError(ICAL_ERRORS.unreachable);
  }
  if (!addresses.length || addresses.some(a => !isIP(a.address) || isPrivateAddress(a.address))) {
    throw new CalendarError(ICAL_ERRORS.unreachable);
  }
}

/**
 * Reads the calendar at `url` (already normalized). A Sportlink calendar is
 * read from its rebuilt address only, without redirect; another one may
 * follow a few redirects to public hosts.
 */
export async function fetchCalendar(url: string, now: Date = new Date()): Promise<Calendar> {
  // Feeds saved before 20260030 may hold a purl.sportlink.nl link.
  const start = parseFeedLink(url);
  if (!start) throw new CalendarError(ICAL_ERRORS.badUrl);
  let current: string = start;
  const sportlink = current.startsWith(SPORTLINK_FEED);
  const maxRedirects = sportlink ? 0 : MAX_REDIRECTS;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!sportlink) await assertPublicAddress(new URL(current).hostname);
    let res: Response;
    try {
      res = await fetch(current, {
        redirect: 'manual',
        headers: { Accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5', 'User-Agent': 'PepiteCitron/1.0 (+https://pepite-citron.com)' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new CalendarError(ICAL_ERRORS.unreachable);
    }
    // Sportlink answers 401 {"error":{"code":4011}} to an invalid or expired token.
    if (res.status === 401 || res.status === 403) throw new CalendarError(ICAL_ERRORS.expired, 'expired');
    if (res.status >= 300 && res.status < 400) {
      if (sportlink) throw new CalendarError(ICAL_ERRORS.unreachable);
      const next = res.headers.get('location');
      const safe: string | null = next ? normalizeFeedUrl(new URL(next, current).toString()) : null;
      if (!safe) throw new CalendarError(ICAL_ERRORS.unreachable);
      current = safe;
      continue;
    }
    if (!res.ok) throw new CalendarError(ICAL_ERRORS.unreachable);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) throw new CalendarError(ICAL_ERRORS.notCalendar);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new CalendarError(ICAL_ERRORS.notCalendar);
    return parseCalendar(text, now);
  }
  throw new CalendarError(ICAL_ERRORS.unreachable);
}

interface Property {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** "DTSTART;TZID=Europe/Brussels:20260913T143000" → its parts. */
function parseLine(line: string): Property | null {
  // The value starts at the first colon outside a quoted parameter.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) { colon = i; break; }
  }
  if (colon < 0) return null;
  const [name, ...rawParams] = line.slice(0, colon).split(';');
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

/** TEXT value: \n, \, \; \\ unescaped, blanks collapsed, control characters dropped. */
function unescapeText(value: string): string {
  return value
    .replace(/\\([nN])/g, ' ')
    .replace(/\\([,;\\])/g, '$1')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTimezone(tz: string | undefined): tz is string {
  if (!tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** Offset of `tz` from UTC at instant `ts`, in ms. */
function offsetAt(ts: number, tz: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}

/** A wall-clock time in `tz` → UTC ms (DST-proof). */
export function zonedTimeToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let ts = wall - offsetAt(wall, tz);
  ts = wall - offsetAt(ts, tz);
  return ts;
}

/** DTSTART → UTC ms, or null for an all-day event or an unreadable date. */
function parseStart(p: Property, defaultTz: string): number | null {
  if (p.params.VALUE === 'DATE') return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(p.value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '0', z] = m;
  if (z) return Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  const tz = isTimezone(p.params.TZID) ? p.params.TZID : defaultTz;
  return zonedTimeToUtc(+y, +mo, +d, +h, +mi, +s, tz);
}

/**
 * The calendar's name and its matches still to come (soonest first, at most
 * 300). Skips all-day and cancelled events; an event without UID gets one
 * from its start and title.
 */
export function parseCalendar(text: string, now: Date = new Date()): Calendar {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new CalendarError(ICAL_ERRORS.notCalendar);

  // Unfold: a line starting with a space or a tab continues the previous one.
  const lines = text.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');

  let name: string | null = null;
  let defaultTz = DEFAULT_TIMEZONE;
  let event: Property[] | null = null;
  const raw: Property[][] = [];

  for (const line of lines) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN' && p.value.toUpperCase() === 'VEVENT') { event = []; continue; }
    if (p.name === 'END' && p.value.toUpperCase() === 'VEVENT') { if (event) raw.push(event); event = null; continue; }
    if (event) { event.push(p); continue; }
    if (p.name === 'X-WR-CALNAME') name = unescapeText(p.value).slice(0, 100) || null;
    if (p.name === 'X-WR-TIMEZONE' && isTimezone(p.value.trim())) defaultTz = p.value.trim();
  }

  const nowMs = now.getTime();
  const byUid = new Map<string, CalendarEvent>();
  for (const props of raw) {
    const get = (n: string) => props.find(p => p.name === n);
    if (get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED') continue;
    const dtstart = get('DTSTART');
    const start = dtstart ? parseStart(dtstart, defaultTz) : null;
    if (start == null || start <= nowMs) continue;

    const summary = get('SUMMARY');
    const title = summary ? unescapeText(summary.value) : '';
    const label = title ? (title.length > 100 ? `${title.slice(0, 99)}…` : title) : null;
    const uid = (get('UID')?.value.trim() || `${dtstart?.value}|${title}`).slice(0, 500);
    byUid.set(uid, { uid, starts_at: new Date(start).toISOString(), label });
  }

  const events = [...byUid.values()]
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, MAX_EVENTS);
  return { name, events };
}
