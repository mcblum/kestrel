// A section of the Overview dashboard: its heading, which opens the whole list, its count or the range on show with
// arrows that page in place, and the page itself, which keeps its height whatever it holds.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { localOpener } from '../route.ts';
import { keepOverviewPlace } from './overviewPlace.ts';
import { SECTION_TITLE } from './previewParts.ts';
import type { Preview } from './usePreview.ts';

/**
 * The height a section had when the user began to page, held until they are back on the first page: a shorter page keeps
 * the room and a taller one scrolls in it. Let go when the section's width changes, since its rows wrap anew.
 */
function useSteadyHeight(paging: boolean) {
  const slice = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    if (!paging) setHeight(null);
  }, [paging]);
  useEffect(() => {
    const element = slice.current;
    if (height === null || !element || typeof ResizeObserver === 'undefined') return;
    const width = element.offsetWidth;
    const watch = new ResizeObserver(() => {
      if (element.offsetWidth !== width) setHeight(null);
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [height]);
  const keep = () => setHeight((held) => held ?? slice.current?.getBoundingClientRect().height ?? null);
  return { slice, height: paging ? height : null, keep };
}

export function PreviewSection({ preview, children }: { preview: Preview; children: ReactNode }) {
  const { section, total, range, page, pages } = preview;
  const title = SECTION_TITLE[section];
  const { slice, height, keep } = useSteadyHeight(page > 0);
  const step = (by: -1 | 1) => {
    if (page + by < 0 || page + by >= pages) return;
    keep();
    preview.step(by);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  };
  const open = localOpener({ kind: 'overview', section });
  return (
    <section className="page-section overview-section" data-section={section} aria-label={title} {...preview.surface}>
      <div className="overview-section-head">
        <h2>
          <button type="button" className="link-button overview-link" data-opens={section} aria-label={`View all ${title}, ${total}`} title={`View all ${total.toLocaleString()}`} {...open}
            onClick={(event) => { keepOverviewPlace({ opened: section }); open.onClick(event); }}>
            {title} {range === null && <span className="section-count">· {total.toLocaleString()}</span>}
            <ArrowRight aria-hidden />
          </button>
        </h2>
        {range !== null && (
          <div className="overview-pager" role="group" aria-label={`${title} pages`} onKeyDown={onKeyDown}>
            <span role="status">{range}</span>
            <button type="button" className="icon-button inbox-row-menu" aria-label={`Previous ${title}`} title={`Previous ${title}`} aria-disabled={page === 0} onClick={() => step(-1)}><ChevronLeft aria-hidden /></button>
            <button type="button" className="icon-button inbox-row-menu" aria-label={`Next ${title}`} title={`Next ${title}`} aria-disabled={page === pages - 1} onClick={() => step(1)}><ChevronRight aria-hidden /></button>
          </div>
        )}
      </div>
      <div className="overview-slice" ref={slice} style={height === null ? undefined : { height }}>{total === 0 ? <p className="empty-quiet">Nothing left here.</p> : children}</div>
    </section>
  );
}
