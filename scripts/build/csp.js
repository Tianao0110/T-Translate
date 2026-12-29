// The content security policy of the window pages. As a Vite plugin it goes
// into every page Vite serves or builds; screenshot.html and child-pane.html
// are copied as they are and carry their own. Why it is this strict:
// docs/design/renderer.md §1.

const crypto = require('crypto');

const INLINE_SCRIPT = /<script>([\s\S]*?)<\/script>/g;

// The HTML parser turns CRLF into LF before the browser hashes a script.
function hashOf(code) {
  return `'sha256-${crypto.createHash('sha256').update(code.replace(/\r\n/g, '\n')).digest('base64')}'`;
}

function policy({ script, connect = "'self'" }) {
  return [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' ${script}`.trim(),
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

// Built page: only our own files and the inline scripts written in the page.
function builtPolicy(html) {
  return policy({ script: [...html.matchAll(INLINE_SCRIPT)].map((m) => hashOf(m[1])).join(' ') });
}

// Dev server: Vite injects inline scripts and talks over a local socket.
const DEV_POLICY = policy({
  script: "'unsafe-inline'",
  connect: "'self' ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:*",
});

function cspPlugin() {
  let building = false;
  return {
    name: 'page-csp',
    configResolved(config) {
      building = config.command === 'build';
    },
    transformIndexHtml: {
      order: 'post',
      handler: (html) => ({
        html,
        tags: [{
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: building ? builtPolicy(html) : DEV_POLICY },
          injectTo: 'head-prepend',
        }],
      }),
    },
  };
}

module.exports = { cspPlugin, builtPolicy, DEV_POLICY };
