// The full-screen design canvas's zoom (DesignReviewFull.tsx `FullScreenShot`): a zoom is a percentage of the canvas's
// width, 0 for Fit (the whole picture in the canvas). The wheel and a trackpad pinch zoom around the pointer, the
// buttons step, and all of them read and write the one value, so they stay in step. Pure, so the rules are tested apart
// from the canvas.

/** The zoom the buttons step from and to, and the bounds the wheel keeps within, as a percentage of the canvas's width. */
export const WIDTH_ZOOM = 100;
export const MIN_ZOOM = 10;
export const MAX_ZOOM = 300;
export const ZOOM_STEP = 25;

/** How far one pixel of wheel turns the zoom; a pinch (the wheel with Ctrl held, as browsers send it) turns it further. */
const WHEEL_RATE = 0.002;
const PINCH_RATE = 0.01;
/** A wheel's delta in lines or pages, in pixels. */
const LINE_PX = 16;
const PAGE_PX = 800;

/** A kept zoom read back: Fit (0) unless it is within the bounds. */
export const keptZoom = (value: number): number => (Number.isFinite(value) && value >= MIN_ZOOM && value <= MAX_ZOOM ? value : 0);

/**
 * The percentage of the canvas's width the picture takes at Fit: all of it for a picture wider than the canvas's shape,
 * less for a taller one. `box` is the canvas's inner size, `natural` the picture's own.
 */
export function fitZoom(box: { width: number; height: number }, natural: { width: number; height: number }): number {
  if (box.width <= 0 || box.height <= 0 || natural.width <= 0 || natural.height <= 0) return WIDTH_ZOOM;
  return Math.min(WIDTH_ZOOM, ((box.height * natural.width) / natural.height / box.width) * WIDTH_ZOOM);
}

/** The zoom actually drawn: Fit's own percentage for 0. */
export const drawnZoom = (zoom: number, fit: number): number => (zoom || fit);

export interface WheelTurn {
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages (WheelEvent.deltaMode). */
  deltaMode: number;
  /** A trackpad pinch arrives as the wheel with Ctrl held. */
  ctrlKey: boolean;
}

/**
 * The zoom after one turn of the wheel or a pinch, from the zoom drawn now: within the bounds, rounded to a whole
 * percent, and Fit (0) once zooming out comes down to Fit's size.
 */
export function wheelZoom(zoom: number, fit: number, turn: WheelTurn): number {
  const px = turn.deltaY * (turn.deltaMode === 1 ? LINE_PX : turn.deltaMode === 2 ? PAGE_PX : 1);
  return scaledZoom(zoom, fit, Math.exp(-px * (turn.ctrlKey ? PINCH_RATE : WHEEL_RATE)));
}

/** The zoom drawn now scaled by `factor` (a pinch's scale), with the same bounds and Fit as the wheel. */
export function scaledZoom(zoom: number, fit: number, factor: number): number {
  const from = drawnZoom(zoom, fit);
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, from * factor));
  // Coming down to Fit's size, or below it: Fit, the one view that always shows the whole picture.
  if (factor < 1 && next <= fit) return 0;
  return Math.round(next);
}

/** The + button: a step up from the zoom drawn now; from Fit, the canvas's width (a step further when Fit is that already). */
export function zoomedIn(zoom: number, fit: number): number {
  if (!zoom) return fit >= WIDTH_ZOOM - 0.5 ? WIDTH_ZOOM + ZOOM_STEP : WIDTH_ZOOM;
  return Math.min(MAX_ZOOM, zoom + ZOOM_STEP);
}

/** The − button: a step down, and Fit once it would come to Fit's size or the bounds. */
export function zoomedOut(zoom: number, fit: number): number {
  const next = zoom - ZOOM_STEP;
  return !zoom || next <= fit || next < MIN_ZOOM ? 0 : next;
}

/**
 * Where the point of the picture under the pointer is, as fractions of the picture drawn (`rect`), so it can be put back
 * under the pointer once the picture is drawn at its new size.
 */
export function anchorAt(rect: { left: number; top: number; width: number; height: number }, pointer: { x: number; y: number }): { fx: number; fy: number } {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { fx: rect.width ? clamp((pointer.x - rect.left) / rect.width) : 0.5, fy: rect.height ? clamp((pointer.y - rect.top) / rect.height) : 0.5 };
}

/** How far to scroll the canvas so the anchored point of the picture drawn at `rect` is under the pointer again. */
export function anchoredScroll(rect: { left: number; top: number; width: number; height: number }, anchor: { fx: number; fy: number }, pointer: { x: number; y: number }): { dx: number; dy: number } {
  return { dx: rect.left + anchor.fx * rect.width - pointer.x, dy: rect.top + anchor.fy * rect.height - pointer.y };
}

/**
 * The picture as drawn in its element: at Fit the element fills the canvas and the picture is contained in it, centred;
 * zoomed, the element is the picture.
 */
export function drawnRect(element: { left: number; top: number; width: number; height: number }, natural: { width: number; height: number }, fit: boolean): { left: number; top: number; width: number; height: number } {
  if (!fit || natural.width <= 0 || natural.height <= 0 || element.width <= 0 || element.height <= 0) return element;
  const scale = Math.min(element.width / natural.width, element.height / natural.height);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return { left: element.left + (element.width - width) / 2, top: element.top + (element.height - height) / 2, width, height };
}

/** Whether the picture runs past the canvas, so it can be dragged (a pixel's rounding is not overflow). */
export const overflows = (canvas: { scrollWidth: number; scrollHeight: number; clientWidth: number; clientHeight: number }): boolean =>
  canvas.scrollWidth > canvas.clientWidth + 1 || canvas.scrollHeight > canvas.clientHeight + 1;
