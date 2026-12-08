export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function injectStyle(id, css) {
  const sid = `agy-lite-style-${id}`;
  document.getElementById(sid)?.remove();
  const style = document.createElement('style');
  style.id = sid;
  style.textContent = css;
  (document.head ?? document.documentElement).append(style);
  return () => style.remove();
}
