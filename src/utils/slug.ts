/** URL-safe team slug from its name ("Les Lions d'Été" → "les-lions-d-ete"). */
export function toSlug(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

const SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * 6 random characters (36^6 ≈ 2 billion values) appended to a new team's
 * slug: the vote link must not be guessable from the team's name, since it
 * opens the roster to anyone who has it (get_vote_screen, 20260033).
 */
export function randomSlugSuffix(random: (n: number) => Uint8Array = n => crypto.getRandomValues(new Uint8Array(n))): string {
  // 252 = 7 × 36: rejecting bytes above it keeps every character equally likely.
  let out = '';
  while (out.length < 6) {
    for (const b of random(12)) {
      if (b < 252 && out.length < 6) out += SUFFIX_ALPHABET[b % 36];
    }
  }
  return out;
}

/** The slug a new team gets: its name, then a random suffix ("fc-lions-k3x9q2"). */
export function unguessableSlug(base: string, suffix: string = randomSlugSuffix()): string {
  return `${base}-${suffix}`;
}
