import { describe, expect, it, vi } from 'vitest';
import { makeNativeShare, safeFileName } from '@/native/share';

function deps(shareImpl?: () => Promise<unknown>) {
  return {
    share: vi.fn(shareImpl ?? (() => Promise.resolve())),
    writeCacheFile: vi.fn((name: string) => Promise.resolve(`file:///cache/${name}`)),
  };
}

describe('native share polyfill', () => {
  it('shares a text', async () => {
    const d = deps();
    await makeNativeShare(d).share({ text: 'Pépite : Léa' });
    expect(d.share).toHaveBeenCalledWith({ title: undefined, text: 'Pépite : Léa', url: undefined, files: undefined });
    expect(d.writeCacheFile).not.toHaveBeenCalled();
  });

  it('writes an image to the cache, then shares its URI', async () => {
    const d = deps();
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'podium-Match 1.png', { type: 'image/png' });
    await makeNativeShare(d).share({ files: [file], title: 'Podium' });
    expect(d.writeCacheFile).toHaveBeenCalledWith('podium-Match-1.png', btoa(String.fromCharCode(137, 80, 78, 71)));
    expect(d.share).toHaveBeenCalledWith(expect.objectContaining({ files: ['file:///cache/podium-Match-1.png'] }));
  });

  it('turns a closed share sheet into an AbortError, like the browser', async () => {
    const d = deps(() => Promise.reject(new Error('Share canceled')));
    await expect(makeNativeShare(d).share({ text: 'x' })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('passes other errors on', async () => {
    const d = deps(() => Promise.reject(new Error('boom')));
    await expect(makeNativeShare(d).share({ text: 'x' })).rejects.toThrow('boom');
  });

  it('can share texts and files, not nothing', () => {
    const { canShare } = makeNativeShare(deps());
    expect(canShare({ files: [new File(['x'], 'a.png')] })).toBe(true);
    expect(canShare({ text: 'x' })).toBe(true);
    expect(canShare({})).toBe(false);
  });

  it('keeps file names safe', () => {
    expect(safeFileName('pépite-U12 vs Uccle/2.png')).toBe('pépite-U12-vs-Uccle-2.png');
    expect(safeFileName('')).toBe('image.png');
  });
});
