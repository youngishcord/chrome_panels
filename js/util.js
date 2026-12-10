/** Мелкие помощники, без зависимостей. */

/** Лог отладки; включается флагом window.__SM_DEBUG на странице newtab.html. */
export const dbg = (...args) => {
  if (globalThis.__SM_DEBUG) console.log('[start-menu]', ...args);
};

export function normalizeUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/^(https?|file|chrome|chrome-extension|edge|about|data|mailto|javascript):/i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+/.test(value) || /^localhost(:\d+)?/.test(value)) return 'https://' + value;
  return value;
}

export function isValidUrl(raw) {
  try { new URL(normalizeUrl(raw)); return true; } catch { return false; }
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== null && value !== undefined && value !== false) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const uid = () => crypto.randomUUID();

export function titleFromUrl(url) {
  try {
    const host = new URL(normalizeUrl(url)).hostname.replace(/^www\./, '');
    const parts = host.split('.');
    const base = parts.length > 2 && ['co', 'com', 'org', 'net', 'me'].includes(parts[parts.length - 2])
      ? parts.slice(-3, -1)
      : parts.slice(-2, -1);
    return base[0].charAt(0).toUpperCase() + base[0].slice(1);
  } catch {
    return url;
  }
}

export async function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
