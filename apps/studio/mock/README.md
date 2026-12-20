# Studio mock-ups (M7a)

Static, clickable mock-ups of the Facet Studio for review before M7b. Plain HTML, CSS and JS: no build, no
server, no network. Open `index.html` in a browser (double-click works).

Design notes, personas and every screen's states: [`docs/studio-ux.md`](../../../docs/studio-ux.md).

- `index.html` loads `styles.css`, `data.js` (capabilities, exposure, rules, mapping review, audit), `seed.js`
  (hosts, alerts and users from the Halvard seed) and `app.js` (screens, hash routing, keyboard).
- Screens: `#connect`, `#capabilities`, `#mapping`, `#exposure`, `#preview`, `#audit`.
- Keyboard: `⌘K` or `/` for the command palette, `?` for all shortcuts, `g` then a letter to jump, `n` for the
  next demo step. In the exposure map: arrows, `1`–`4`, `0`, `Enter`.
- State is in memory; "Start the demo over" in the palette resets it.

Usage numbers (embeds, uses in 30 days) are sample values: the gateway does not count them yet.
These files are reference for M7b and are not part of the Studio build.
