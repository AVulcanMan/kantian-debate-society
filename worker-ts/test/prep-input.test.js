import { describe, it, expect } from 'vitest';
import { prepInput } from '../public/prep-input.js';

describe('library motion to prep contract', () => {
  it('passes an exact resolution to LD and PF instead of losing it as a theme', () => {
    for (const kind of ['ld_framework', 'pf_brief']) {
      expect(prepInput(kind, '  Resolved: protect liberty.  ', '3', 'parli'))
        .toEqual({ n: 3, resolution: 'Resolved: protect liberty.' });
    }
  });
  it('preserves the parliamentary format when building related practice motions', () => {
    expect(prepInput('round_set', 'A policy motion', 2, 'parli'))
      .toEqual({ n: 2, theme: 'A policy motion', format: 'parli' });
  });
});
