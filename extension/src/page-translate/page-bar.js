// The page translation's one line in the corner: what it is doing, a button
// when it needs the user, a dismiss. In a shadow root so the page's styles
// stay out.

const HOST_STYLE = {
  all: 'initial',
  position: 'fixed',
  right: '16px',
  bottom: '16px',
  'z-index': '2147483002',
};

const CSS = `
.tc-pg-bar {
  display: flex; align-items: center; gap: 10px; box-sizing: border-box; max-width: min(420px, calc(100vw - 32px));
  padding: 8px 8px 8px 14px; border-radius: 8px;
  font: 14px/1.4 system-ui, "Segoe UI", "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  color: #fff; background: rgba(20, 20, 20, 0.92); box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
}
.tc-pg-bar[hidden], .tc-pg-btn[hidden] { display: none; }
.tc-pg-text { min-width: 0; overflow-wrap: anywhere; }
button { all: unset; cursor: pointer; white-space: nowrap; }
.tc-pg-btn { padding: 4px 12px; border-radius: 6px; background: #2b7de9; }
.tc-pg-btn:hover { filter: brightness(1.1); }
.tc-pg-x { padding: 2px 6px; opacity: 0.7; }
.tc-pg-x:hover { opacity: 1; }
button:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
`;

export function createPageBar({ doc = document, dismissTitle = '' } = {}) {
  let host = null;
  let parts = null;
  let onButton = null;
  let timer = null;

  function build() {
    host = doc.createElement('div');
    host.className = 'tc-pg-host';
    for (const [k, v] of Object.entries(HOST_STYLE)) host.style.setProperty(k, v, 'important');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    const make = (tag, name) => Object.assign(doc.createElement(tag), { className: `tc-pg-${name}` });
    parts = { bar: make('div', 'bar'), text: make('span', 'text'), btn: make('button', 'btn'), x: make('button', 'x') };
    parts.bar.setAttribute('role', 'status');
    parts.x.textContent = '×';
    parts.x.title = dismissTitle;
    parts.x.setAttribute('aria-label', dismissTitle);
    parts.btn.addEventListener('click', () => onButton?.());
    parts.x.addEventListener('click', hide);
    parts.bar.append(parts.text, parts.btn, parts.x);
    shadow.append(style, parts.bar);
  }

  function hide() {
    clearTimeout(timer);
    host?.remove();
  }

  return {
    // forMs: goes away by itself after that long.
    show(text, { button = '', onClick = null, forMs = 0 } = {}) {
      if (!host) build();
      clearTimeout(timer);
      parts.text.textContent = text;
      parts.btn.textContent = button;
      parts.btn.hidden = !button;
      onButton = onClick;
      if (!host.isConnected) doc.documentElement.append(host);
      if (forMs) timer = setTimeout(hide, forMs);
    },
    hide,
  };
}
