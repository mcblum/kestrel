// The full-screen design canvas's zoom (src/components/designZoom.ts): the wheel and a pinch zoom around the pointer within the
// bounds and come back to Fit; the buttons step the same value; the point under the pointer stays there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anchorAt, anchoredScroll, drawnRect, fitZoom, keptZoom, MAX_ZOOM, MIN_ZOOM, overflows, scaledZoom, wheelZoom, zoomedIn, zoomedOut } from '../src/components/designZoom.ts';

const down = (deltaY: number, ctrlKey = false) => ({ deltaY, deltaMode: 0, ctrlKey });

test('Fit is the share of the canvas width the whole picture takes: all of it when wide, less when tall', () => {
  assert.equal(fitZoom({ width: 1000, height: 800 }, { width: 1600, height: 900 }), 100);
  assert.equal(fitZoom({ width: 1000, height: 800 }, { width: 400, height: 1600 }), 20);
  assert.equal(fitZoom({ width: 0, height: 800 }, { width: 400, height: 1600 }), 100);
});

test('the wheel zooms in from Fit and out back to Fit, within the bounds, a pinch faster than the wheel', () => {
  // Scrolling up (negative delta) zooms in, from what Fit draws.
  const in1 = wheelZoom(0, 100, down(-100));
  assert.ok(in1 > 100 && in1 < 130, String(in1));
  assert.ok(wheelZoom(0, 100, down(-100, true)) > in1);
  // Lines count as pixels sixteen at a time.
  assert.equal(wheelZoom(150, 100, { deltaY: -5, deltaMode: 1, ctrlKey: false }), wheelZoom(150, 100, down(-80)));
  // Down to Fit's size: Fit itself, never smaller.
  assert.equal(wheelZoom(110, 100, down(200)), 0);
  assert.equal(wheelZoom(0, 100, down(200)), 0);
  // A tall picture zooms in from Fit's own share, not from the canvas width.
  const tall = wheelZoom(0, 20, down(-100));
  assert.ok(tall > 20 && tall < 30, String(tall));
  assert.equal(wheelZoom(MAX_ZOOM, 100, down(-1000)), MAX_ZOOM);
  assert.equal(scaledZoom(0, 5, 1.2), MIN_ZOOM);
});

test('the buttons step the value the wheel set, and Fit is where zooming out ends', () => {
  assert.equal(zoomedIn(0, 100), 125);
  assert.equal(zoomedIn(0, 40), 100);
  assert.equal(zoomedIn(137, 100), 162);
  assert.equal(zoomedIn(290, 100), MAX_ZOOM);
  assert.equal(zoomedOut(137, 100), 112);
  assert.equal(zoomedOut(120, 100), 0);
  assert.equal(zoomedOut(60, 40), 0);
  assert.equal(zoomedOut(90, 40), 65);
});

test('a kept zoom outside the bounds reads back as Fit', () => {
  assert.equal(keptZoom(150), 150);
  assert.equal(keptZoom(55), 55);
  assert.equal(keptZoom(5), 0);
  assert.equal(keptZoom(Number.NaN), 0);
  assert.equal(keptZoom(400), 0);
});

test('the point under the pointer stays under it once the picture is drawn at its new size', () => {
  const before = { left: 100, top: 50, width: 400, height: 800 };
  const pointer = { x: 200, y: 250 };
  const anchor = anchorAt(before, pointer);
  assert.deepEqual(anchor, { fx: 0.25, fy: 0.25 });
  // Drawn twice as large from the same corner: scroll right and down by what the point moved.
  assert.deepEqual(anchoredScroll({ left: 100, top: 50, width: 800, height: 1600 }, anchor, pointer), { dx: 100, dy: 200 });
});

test('at Fit the picture is contained and centred in its element; zoomed, the element is the picture', () => {
  assert.deepEqual(drawnRect({ left: 0, top: 0, width: 1000, height: 800 }, { width: 400, height: 1600 }, true), { left: 400, top: 0, width: 200, height: 800 });
  const el = { left: 5, top: 6, width: 700, height: 900 };
  assert.equal(drawnRect(el, { width: 400, height: 1600 }, false), el);
});

test('only a picture that runs past the canvas can be dragged', () => {
  assert.equal(overflows({ scrollWidth: 1000, scrollHeight: 800, clientWidth: 1000, clientHeight: 800 }), false);
  assert.equal(overflows({ scrollWidth: 1001, scrollHeight: 800, clientWidth: 1000, clientHeight: 800 }), false);
  assert.equal(overflows({ scrollWidth: 1000, scrollHeight: 1600, clientWidth: 1000, clientHeight: 800 }), true);
});
