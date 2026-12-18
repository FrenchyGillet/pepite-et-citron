/**
 * Web Share for the Android app. The Android WebView has no navigator.share:
 * this polyfill hands texts, links and images to the system share sheet
 * (@capacitor/share), so every existing "Partager" button works unchanged.
 */

export interface NativeShareDeps {
  share(options: { title?: string; text?: string; url?: string; files?: string[] }): Promise<unknown>;
  /** Writes a base64 file to the app cache and returns its URI. */
  writeCacheFile(name: string, base64: string): Promise<string>;
}

/** Same name as the browser's, so the callers' "cancelled" branches still apply. */
function abortError(): DOMException {
  return new DOMException('Share cancelled', 'AbortError');
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Keeps the name readable and safe as a file name in the cache. */
export function safeFileName(name: string): string {
  return name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'image.png';
}

export function makeNativeShare(deps: NativeShareDeps) {
  const share = async (data: ShareData = {}): Promise<void> => {
    const files: string[] = [];
    for (const file of data.files ?? []) {
      files.push(await deps.writeCacheFile(safeFileName(file.name), await fileToBase64(file)));
    }
    try {
      await deps.share({
        title: data.title,
        text:  data.text,
        url:   data.url,
        files: files.length ? files : undefined,
      });
    } catch (err) {
      // The plugin rejects when the person closes the sheet
      if (err instanceof Error && /cancel/i.test(err.message)) throw abortError();
      throw err;
    }
  };
  const canShare = (data: ShareData = {}): boolean =>
    Boolean(data.text || data.url || data.title || data.files?.length);
  return { share, canShare };
}

/** Installs the polyfill on navigator (Android app only). */
export async function installNativeShare(): Promise<void> {
  const [{ Share }, { Filesystem, Directory }] = await Promise.all([
    import('@capacitor/share'),
    import('@capacitor/filesystem'),
  ]);
  const native = makeNativeShare({
    share: options => Share.share(options),
    writeCacheFile: async (name, data) =>
      (await Filesystem.writeFile({ path: name, data, directory: Directory.Cache })).uri,
  });
  Object.defineProperty(navigator, 'share',    { configurable: true, value: native.share });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: native.canShare });
}
