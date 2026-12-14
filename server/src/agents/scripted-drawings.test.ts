// The scripted design stage's drawings (scripted-drawings.ts): all three first, then only those a send-back names.
import { describe, expect, it } from 'vitest';
import { drawingPng, drawingsAsked } from './scripted-drawings.ts';

describe('the scripted drawings', () => {
  it('draws all three first, then only those named beside a note', () => {
    expect(drawingsAsked('Draw them. /drawings', true)).toEqual(['North Beach', 'Marina Pier', 'Station index']);
    expect(drawingsAsked('- “Marina Pier”: Keep the labels.\nApproved, and must not change: “North Beach”, “Station index”.', false)).toEqual(['Marina Pier']);
  });

  it('makes a PNG', () => {
    expect(drawingPng(0, true, 1).subarray(1, 4).toString('ascii')).toBe('PNG');
  });
});
