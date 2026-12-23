// An artifact's thumbnail in the library (docs/designs/kestrel-artifacts.md, Additions after approval, 2026-12-22): the
// current version's first lines of text, its picture, or its PDF's first page; else the kind's icon. Only from the copy
// on this computer and under a bound by kind (the row's `preview`, decided by the server), only once the row is near the
// screen, and kept per version (a version never changes), so scrolling back or switching Table and Grid asks nothing
// again. A thumbnail is data: text is drawn as text (no Markdown pictures or links, no HTML), a picture is an <img> of a
// blob, a PDF page is painted once into a picture by pdf.js with scripting off. Nothing in it can be clicked or focused.
import { memo, useEffect, useRef, useState } from 'react';
import { FileArchive, FileCode, FileImage, FileTerminal, FileText, File as FileIcon } from 'lucide-react';
import type { ArtifactRow } from '@kestrel/artifacts';
import { fetchFile } from '../store.ts';

export const KIND_ICONS = { code: FileTerminal, image: FileImage, svg: FileImage, html: FileCode, markdown: FileText, text: FileText, pdf: FileText, file: FileIcon } as const;

type Thumb = { kind: 'text'; text: string; markdown: boolean } | { kind: 'picture'; url: string } | { kind: 'none' };

/** Versions kept at once; past it the oldest goes and its picture is let go. */
const CACHE_MAX = 300;
/** The width a PDF's first page is painted at, in pixels. */
const PDF_WIDTH = 320;
/** The tallest a PDF's first page is drawn: a very tall page is scaled down to fit, so its canvas stays small. */
const PDF_HEIGHT = 480;

/** The scale that fits a page of this size in the thumbnail's box, or null for a page with no usable size. */
export function pdfThumbScale(width: number, height: number): number | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const scale = Math.min(PDF_WIDTH / width, PDF_HEIGHT / height);
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}
const cache = new Map<string, Promise<Thumb>>();

function remember(key: string, made: Promise<Thumb>): Promise<Thumb> {
  cache.set(key, made);
  while (cache.size > CACHE_MAX) {
    const [oldest, value] = cache.entries().next().value as [string, Promise<Thumb>];
    cache.delete(oldest);
    void value.then((t) => t.kind === 'picture' && URL.revokeObjectURL(t.url));
  }
  return made;
}

async function pdfPicture(blob: Blob): Promise<Thumb> {
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({ data: new Uint8Array(await blob.arrayBuffer()), enableXfa: false });
  try {
    const page = await (await task.promise).getPage(1);
    const unit = page.getViewport({ scale: 1 });
    const scale = pdfThumbScale(unit.width, unit.height);
    if (scale === null) return { kind: 'none' };
    const viewport = page.getViewport({ scale });
    if (!(viewport.width >= 1 && viewport.height >= 1 && viewport.width <= PDF_WIDTH + 1 && viewport.height <= PDF_HEIGHT + 1)) return { kind: 'none' };
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return png ? { kind: 'picture', url: URL.createObjectURL(png) } : { kind: 'none' };
  } finally {
    void task.destroy();
  }
}

/** The thumbnail of one version, made once. */
export function thumbOf(row: Pick<ArtifactRow, 'id' | 'versionId' | 'preview'>): Promise<Thumb> {
  const key = `${row.versionId}:${row.preview ?? ''}`;
  const held = cache.get(key);
  if (held) return held;
  if (!row.preview) return remember(key, Promise.resolve({ kind: 'none' }));
  const made = (async (): Promise<Thumb> => {
    const blob = await fetchFile(`/api/artifacts/${encodeURIComponent(row.id)}/preview/${encodeURIComponent(row.versionId)}`);
    if (blob.type.startsWith('application/json')) {
      const answer = JSON.parse(await blob.text()) as { preview: string | null; text?: string; markdown?: boolean };
      return answer.preview === 'text' && typeof answer.text === 'string' ? { kind: 'text', text: answer.text, markdown: !!answer.markdown } : { kind: 'none' };
    }
    if (row.preview === 'pdf') return pdfPicture(blob);
    return row.preview === 'image' && blob.type.startsWith('image/') ? { kind: 'picture', url: URL.createObjectURL(blob) } : { kind: 'none' };
  })().catch((): Thumb => ({ kind: 'none' }));
  return remember(key, made);
}

/** Markdown's text without its markup: headings apart, pictures dropped, links as their words. */
function plainBlocks(text: string): { heading: boolean; text: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^(```|---|\|)/.test(line))
    .map((line) => ({
      heading: /^#{1,6}\s/.test(line),
      text: line
        .replace(/^#{1,6}\s+/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^[-*+]\s+|^\d+\.\s+/, '')
        .replace(/[*_`~]/g, ''),
    }))
    .filter((b) => b.text);
}

/** Becomes true once the element is near the screen, and stays so. */
function useNear<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

export const ArtifactThumb = memo(function ArtifactThumb({ row }: { row: Pick<ArtifactRow, 'id' | 'versionId' | 'preview' | 'kind'> }) {
  const [ref, near] = useNear<HTMLSpanElement>();
  const [thumb, setThumb] = useState<Thumb | null>(null);
  useEffect(() => {
    if (!near) return;
    let live = true;
    void thumbOf(row).then((t) => live && setThumb(t));
    return () => {
      live = false;
    };
  }, [near, row.id, row.versionId, row.preview]);
  const Icon = row.kind === 'file' ? FileArchive : KIND_ICONS[row.kind] ?? FileIcon;
  const shown = thumb ?? { kind: 'none' as const };
  return (
    <span ref={ref} className={`art-thumb art-thumb-${shown.kind === 'none' ? 'icon' : shown.kind}`} aria-hidden inert>
      {shown.kind === 'picture' ? (
        <img src={shown.url} alt="" draggable={false} />
      ) : shown.kind === 'text' && shown.markdown ? (
        <span className="art-thumb-prose">
          {plainBlocks(shown.text).slice(0, 8).map((b, i) => (b.heading ? <strong key={i}>{b.text}</strong> : <span key={i}>{b.text}</span>))}
        </span>
      ) : shown.kind === 'text' ? (
        <span className="art-thumb-code">{shown.text}</span>
      ) : (
        <Icon />
      )}
    </span>
  );
});
