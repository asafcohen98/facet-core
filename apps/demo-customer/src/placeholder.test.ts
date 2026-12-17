import { describe, expect, it } from 'vitest';
import { renderPlaceholder } from './placeholder';

describe('renderPlaceholder', () => {
  it('renders hostile text as text, not markup', () => {
    const root = document.createElement('div');
    renderPlaceholder(root, '<img src=x onerror=alert(1)>');
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('h1')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });
});
