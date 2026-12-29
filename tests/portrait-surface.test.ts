import { test, expect } from 'vitest';
import { portraitSurface } from '../src/lib/portrait-surface';
test('phone rotation preserves portrait dimensions in both landscape directions', () => {
  for (const angle of [90, 270, -90]) {
    const s = portraitSurface(844, 390, 0, 0, angle);
    expect([s.width, s.height, s.scale]).toEqual([390, 844, 1]);
    expect(Math.abs(s.angle)).toBe(90);
  }
  expect(portraitSurface(390, 844, 0, 0, 0)).toMatchObject({
    width: 390,
    height: 844,
    angle: 0,
    scale: 1,
  });
});
test('keyboard fits rotated portrait content and upright composer stays above keyboard', () => {
  const s = portraitSurface(844, 190, 0, 40, 90, 844, 390);
  expect([s.width, s.height]).toEqual([390, 844]);
  expect(s.width * s.scale).toBeLessThanOrEqual(190);
  expect(s.height * s.scale).toBeLessThanOrEqual(844);
  expect(portraitSurface(390, 350, 0, 180, 0, 390, 844)).toMatchObject({
    width: 390,
    height: 350,
    transform: 'translate(0px,180px)',
  });
});
