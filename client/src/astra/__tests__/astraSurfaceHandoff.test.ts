import { describe, expect, it } from 'vitest';
import { isAstraChatSurface } from '../astraSurfaceHandoff';

describe('isAstraChatSurface', () => {
  it('is true on the Astra chat page', () => {
    expect(isAstraChatSurface({ name: 'astra', path: '/astra', query: {} })).toBe(true);
  });

  it('is false on Astra canvas', () => {
    expect(isAstraChatSurface({
      name: 'astra',
      path: '/astra',
      query: { view: 'canvas' },
    })).toBe(false);
  });

  it('is false on other pages', () => {
    expect(isAstraChatSurface({ name: 'home', path: '/home', query: {} })).toBe(false);
  });
});
