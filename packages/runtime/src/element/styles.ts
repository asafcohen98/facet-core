// The element core's own few styles (notice, dialog, states). They live in the element's shadow root,
// so they never touch the host page, and the host page's CSS never touches the element.
export const BASE_CSS = `
:host { display: block; contain: content; }
.facet-element { position: relative; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
.facet-loading, .facet-error, .facet-not-available { padding: 16px; border: 1px solid #d0d4da; border-radius: 6px; font-size: 14px; }
.facet-error { border-color: #e0a3a3; color: #8a1c1c; }
.facet-not-available strong { display: block; margin-bottom: 4px; }
.facet-not-available p { margin: 0; color: #4a5059; }
.facet-notice { margin-bottom: 8px; padding: 8px 12px; border-radius: 6px; font-size: 14px; }
.facet-notice-ok { background: #e6f4ea; color: #1e5631; }
.facet-notice-warn { background: #fff4d6; color: #6b4e00; }
.facet-notice-error { background: #fde7e7; color: #8a1c1c; }
.facet-dialog-backdrop { position: absolute; inset: 0; min-height: 280px; background: rgba(20, 24, 31, 0.35); display: flex; align-items: flex-start; justify-content: center; padding-top: 32px; z-index: 10; }
.facet-dialog { background: #fff; color: #161a1f; border-radius: 8px; padding: 20px; width: min(460px, 92%); box-shadow: 0 8px 28px rgba(0,0,0,.2); font-size: 14px; }
.facet-dialog h2 { margin: 0 0 8px; font-size: 18px; }
.facet-dialog ul { margin: 4px 0 8px 18px; padding: 0; }
.facet-muted { color: #4a5059; }
.facet-field { display: block; margin: 12px 0; }
.facet-field span { display: block; margin-bottom: 4px; font-weight: 600; }
.facet-field textarea { width: 100%; box-sizing: border-box; min-height: 56px; font: inherit; }
.facet-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.facet-dialog button { font: inherit; padding: 6px 14px; border-radius: 4px; border: 1px solid #8d96a1; background: #fff; cursor: pointer; }
.facet-dialog .facet-primary { background: #1f5fd1; border-color: #1f5fd1; color: #fff; }
.facet-dialog .facet-danger { background: #c62828; border-color: #c62828; color: #fff; }
`;

/**
 * Makes page-level CSS work inside a shadow root: `:root`, `html` and `body` selectors become `:host`,
 * so a vendor library's global theme variables and base styles apply to the element only.
 */
export function scopeCss(css: string): string {
  return css
    .replace(/(^|[\s,{}>+~(])(?::root|html|body)(?=[\s,{.:[>+~)])/g, '$1:host')
    .replace(/:host\s+:host/g, ':host');
}
