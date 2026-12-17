/**
 * Renders the placeholder page with DOM APIs only. Text goes through textContent,
 * never innerHTML (principle 5: API data is data).
 */
export function renderPlaceholder(container: Element, title: string): void {
  const doc = container.ownerDocument;
  const h1 = doc.createElement('h1');
  h1.textContent = title;
  const p = doc.createElement('p');
  p.textContent = 'Facet elements will be embedded here in M5.';
  container.replaceChildren(h1, p);
}
