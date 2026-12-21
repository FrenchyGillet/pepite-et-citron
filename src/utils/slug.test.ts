import { describe, expect, it } from 'vitest';
import { randomSlugSuffix, toSlug, unguessableSlug } from '@/utils/slug';

describe('toSlug', () => {
  it('keeps letters and digits, joined by dashes', () => {
    expect(toSlug("Les Lions d'Été")).toBe('les-lions-d-ete');
  });
});

describe('randomSlugSuffix', () => {
  it('gives 6 lowercase letters or digits', () => {
    for (let i = 0; i < 50; i++) expect(randomSlugSuffix()).toMatch(/^[a-z0-9]{6}$/);
  });

  it('is not the same twice', () => {
    const seen = new Set(Array.from({ length: 200 }, () => randomSlugSuffix()));
    expect(seen.size).toBe(200);
  });

  it('skips bytes that would favour some characters', () => {
    // 252..255 are dropped; 0 → "a", 35 → "9", 36 → "a".
    const bytes = [255, 252, 0, 35, 36, 1, 2, 3, 4, 5, 6, 7];
    expect(randomSlugSuffix(n => Uint8Array.from(bytes.slice(0, n)))).toBe('a9abcd');
  });
});

describe('unguessableSlug', () => {
  it('adds the suffix after the name', () => {
    expect(unguessableSlug('fc-lions', 'k3x9q2')).toBe('fc-lions-k3x9q2');
    expect(unguessableSlug('fc-lions')).toMatch(/^fc-lions-[a-z0-9]{6}$/);
  });
});
