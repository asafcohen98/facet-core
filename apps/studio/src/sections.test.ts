import { describe, expect, it } from 'vitest';
import { studioSections } from './sections';

describe('studio sections', () => {
  it('have unique ids', () => {
    const ids = studioSections.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('speak business language, not endpoints (principle 8)', () => {
    for (const s of studioSections) {
      expect(`${s.title} ${s.summary}`).not.toMatch(/\b(GET|POST|PUT|PATCH|DELETE)\b|\/\{|yaml|json/i);
    }
  });
});
