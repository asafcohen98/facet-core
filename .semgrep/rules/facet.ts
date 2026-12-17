// Fixtures for `semgrep --test .semgrep/rules`. Not part of any workspace.
declare const el: HTMLElement;
declare const win: Window;

// ruleid: facet-no-html-sink
el.innerHTML = 'x';
// ok: facet-no-html-sink
el.textContent = 'x';

// ruleid: facet-no-dynamic-code
eval('1');

// ruleid: facet-postmessage-wildcard-origin
win.postMessage({}, '*');
// ok: facet-postmessage-wildcard-origin
win.postMessage({}, 'https://elements.example.test');

// ruleid: facet-message-listener-needs-origin-check
window.addEventListener('message', (e) => console.log(e.data));
// ok: facet-message-listener-needs-origin-check
window.addEventListener('message', (e) => { if (e.origin !== 'https://a.test') return; console.log(e.data); });
