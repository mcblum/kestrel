// The full-screen design canvas (DesignReviewFull.tsx): the screenshot, Fit and the +/− buttons. With the pointer over
// it, the wheel (and a trackpad pinch) zooms around the pointer and the page does not scroll; a picture that runs past
// the canvas is dragged to any part of it. The zoom is one value (designZoom.ts) the wheel and the buttons share. Plain
// DOM events only, so it works in a browser as in the app.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Minus, Plus } from 'lucide-react';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { anchorAt, anchoredScroll, drawnRect, drawnZoom, fitZoom, keptZoom, MAX_ZOOM, overflows, scaledZoom, wheelZoom, zoomedIn, zoomedOut } from './designZoom.ts';

export interface CanvasShot {
  url: string;
  label: string;
}

interface Anchor {
  fx: number;
  fy: number;
  x: number;
  y: number;
}

/** Safari's pinch (GestureEvent): its scale since the gesture began, and where it is. */
type Gesture = Event & { scale: number; clientX: number; clientY: number };

export function DesignCanvas({ shot, name, zoomKey, caption }: { shot: CanvasShot | undefined; name: string | undefined; zoomKey: string | undefined; caption?: string }) {
  const canvas = useRef<HTMLElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const [localZoom, setLocalZoom] = useState(0);
  const savedZoom = Number(useCardSetting(zoomKey ?? 'design-review.unnamed.zoom', '0'));
  const zoom = zoomKey ? keptZoom(savedZoom) : localZoom;
  const setZoom = (value: number) => (zoomKey ? saveCardSetting(zoomKey, String(value)) : setLocalZoom(value));
  // The newest zoom, for the listeners added once: a turn of the wheel reads what the last one set before it is drawn.
  const current = useRef(zoom);
  current.current = zoom;
  // The point of the picture to keep under the pointer once the new zoom is drawn.
  const anchor = useRef<Anchor | null>(null);
  const [draggable, setDraggable] = useState(false);
  const [dragging, setDragging] = useState(false);
  // A drag under way: the pointer, where it was pressed and where the canvas was scrolled then. A press without a move does nothing.
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);

  /** Fit's percentage of the canvas's width for this picture, and the picture as drawn now. */
  const measure = () => {
    const box = canvas.current;
    const img = picture.current;
    if (!box || !img || !img.naturalWidth) return null;
    const style = getComputedStyle(box);
    const inner = {
      width: box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      height: box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
    };
    const natural = { width: img.naturalWidth, height: img.naturalHeight };
    return { fit: fitZoom(inner, natural), rect: drawnRect(img.getBoundingClientRect(), natural, current.current === 0) };
  };

  /** Zoom to `next` keeping the point under the pointer where it is (a button's zoom keeps the canvas's middle). */
  const zoomTo = (next: number, pointer?: { x: number; y: number }) => {
    const m = measure();
    const box = canvas.current;
    if (m && box) {
      const at = pointer ?? (() => { const r = box.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })();
      anchor.current = { ...anchorAt(m.rect, at), ...at };
    }
    current.current = next;
    setZoom(next);
  };

  // The wheel and a pinch, while the pointer is over the canvas: added by hand, as React's wheel listener cannot stop the page scrolling.
  useEffect(() => {
    const box = canvas.current;
    if (!box) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const m = measure();
      if (!m) return;
      const next = wheelZoom(current.current, m.fit, event);
      if (next !== current.current) zoomTo(next, { x: event.clientX, y: event.clientY });
    };
    let pinchFrom = 0;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      const m = measure();
      pinchFrom = m ? drawnZoom(current.current, m.fit) : 0;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const m = measure();
      const g = event as Gesture;
      if (!m || !pinchFrom) return;
      // Scaled from the zoom the pinch began at, as Safari's scale is.
      const next = scaledZoom(pinchFrom, m.fit, g.scale);
      if (next !== current.current) zoomTo(next, { x: g.clientX, y: g.clientY });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    box.addEventListener('gesturestart', onGestureStart);
    box.addEventListener('gesturechange', onGestureChange);
    return () => {
      box.removeEventListener('wheel', onWheel);
      box.removeEventListener('gesturestart', onGestureStart);
      box.removeEventListener('gesturechange', onGestureChange);
    };
  }, [name, shot?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once the new zoom is drawn: the anchored point back under the pointer, and whether the picture can be dragged now.
  useLayoutEffect(() => {
    const box = canvas.current;
    if (!box) return;
    const kept = anchor.current;
    anchor.current = null;
    const m = kept && measure();
    if (kept && m) {
      const { dx, dy } = anchoredScroll(m.rect, kept, kept);
      box.scrollLeft += dx;
      box.scrollTop += dy;
    }
    setDraggable(zoom !== 0 && overflows(box));
  }, [zoom, shot?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // The canvas resized (the sidebar dragged, the window): it may no longer overflow, or start to.
  useEffect(() => {
    const box = canvas.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setDraggable(current.current !== 0 && overflows(box)));
    watch.observe(box);
    return () => watch.disconnect();
  }, [name]);

  const press = (event: ReactPointerEvent<HTMLElement>) => {
    const box = canvas.current;
    if (!draggable || !box || event.button !== 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
    box.setPointerCapture?.(event.pointerId);
    setDragging(true);
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    const box = canvas.current;
    if (!d || !box || d.id !== event.pointerId) return;
    box.scrollLeft = d.left - (event.clientX - d.x);
    box.scrollTop = d.top - (event.clientY - d.y);
  };
  const release = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    canvas.current?.releasePointerCapture?.(event.pointerId);
    setDragging(false);
  };

  const label = zoom ? `${zoom}%` : 'Fit';
  return (
    <div className="dr-full-preview">
      <div className="dr-zoom" role="group" aria-label="Screenshot zoom">
        <button type="button" className="copy-button" title="Zoom out" aria-label="Zoom out"
          disabled={zoom === 0} onClick={() => zoomTo(zoomedOut(zoom, measure()?.fit ?? 100))}><Minus aria-hidden /></button>
        <button type="button" className="dr-zoom-level" title="Fit screenshot" aria-label={zoom ? `Fit screenshot (currently ${zoom}% of pane width)` : 'Fit screenshot'}
          onClick={() => zoomTo(0)}>{label}</button>
        <button type="button" className="copy-button" title="Zoom in" aria-label="Zoom in"
          disabled={zoom >= MAX_ZOOM} onClick={() => zoomTo(zoomedIn(zoom, measure()?.fit ?? 100))}><Plus aria-hidden /></button>
      </div>
      <figure ref={canvas} key={name} className={`dr-full-shot${zoom ? ' zoomed' : ''}${draggable ? ' draggable' : ''}${dragging ? ' dragging' : ''}`} tabIndex={0} aria-label="Screenshot preview"
        onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release}>
        {shot?.url && <img ref={picture} src={shot.url} alt={`${name} in ${shot.label}`} draggable={false} onLoad={() => canvas.current && setDraggable(current.current !== 0 && overflows(canvas.current))}
          style={zoom ? { width: `${zoom}%` } : undefined} />}
      </figure>
      {caption && <div className="dr-full-caption">{caption}</div>}
    </div>
  );
}
