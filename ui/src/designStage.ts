// The docked design card's screenshot area keeps one size whichever screen or appearance is on show (Matt, 2026-12-12):
// it is as tall, for its width, as the tallest of the card's screenshots, so each one fills its width and sits centred
// in what height is left. The sizes are read from the pictures themselves once they have loaded.
import { useEffect, useState } from 'react';

/** Height over width of the tallest picture, or null until one has been measured. */
export function stageRatio(sizes: readonly { width: number; height: number }[]): number | null {
  const ratios = sizes.filter((s) => s.width > 0 && s.height > 0).map((s) => s.height / s.width);
  return ratios.length ? Math.max(...ratios) : null;
}

/** The tallest ratio among these pictures, measured as each loads. */
export function useStageRatio(urls: readonly string[]): number | null {
  const [sizes, setSizes] = useState<Readonly<Record<string, { width: number; height: number }>>>({});
  const key = urls.join('\u0000');
  useEffect(() => {
    let live = true;
    for (const url of urls) {
      if (!url || sizes[url]) continue;
      const picture = new Image();
      picture.onload = () => { if (live) setSizes((now) => ({ ...now, [url]: { width: picture.naturalWidth, height: picture.naturalHeight } })); };
      picture.src = url;
    }
    return () => { live = false; };
    // `key` says everything `urls` does; `sizes` only skips pictures already measured.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return stageRatio(urls.flatMap((url) => (sizes[url] ? [sizes[url]] : [])));
}
