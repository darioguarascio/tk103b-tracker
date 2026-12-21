import { describe, expect, it } from 'vitest';
import { scrollDeltaToKeepVisible } from './listScroll';

describe('scrollDeltaToKeepVisible', () => {
  it('leaves a fully visible row where it is', () => {
    expect(scrollDeltaToKeepVisible(120, 180, 100, 400)).toBe(0);
  });

  it('scrolls down when the focused row sits below the visible area', () => {
    expect(scrollDeltaToKeepVisible(380, 450, 100, 400)).toBe(50);
  });

  it('scrolls up when the focused row sits above the visible area', () => {
    expect(scrollDeltaToKeepVisible(40, 90, 100, 400)).toBe(-60);
  });

  it('aligns a row taller than the list to the top of the visible area', () => {
    expect(scrollDeltaToKeepVisible(140, 520, 100, 400)).toBe(40);
  });
});
