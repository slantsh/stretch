// Shared by the page and the server: turns a band's resistance range into one weight.
export const DEFAULT_FORMULA = '(max-min)/2 + min';

/** Reads a formula like "(max-min)/2 + min" and returns (min, max) => weight, or throws. */
export function compile(text) {
  const source = String(text ?? '').toLowerCase().replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  const tokens = source.match(/\d*[.,]?\d+|[a-z]+|\S/g) ?? [];
  let i = 0;
  const fail = () => { throw new Error('The formula can use min, max, numbers, + - * / and brackets.'); };
  if (source.length > 100 || !tokens.length) fail();
  const binary = (next, ops) => () => {
    let f = next();
    while (ops[tokens[i]]) { const op = ops[tokens[i++]], a = f, b = next(); f = v => op(a(v), b(v)); }
    return f;
  };
  const sum = binary(() => product(), { '+': (a, b) => a + b, '-': (a, b) => a - b });
  const product = binary(() => value(), { '*': (a, b) => a * b, '/': (a, b) => a / b });
  function value() {
    const t = tokens[i++];
    if (t === '-') { const f = value(); return v => -f(v); }
    if (t === '(') { const f = sum(); if (tokens[i++] !== ')') fail(); return f; }
    if (t === 'min' || t === 'max') return v => v[t];
    if (/^\d*[.,]?\d+$/.test(t ?? '')) { const n = Number(t.replace(',', '.')); return () => n; }
    return fail();
  }
  const f = sum();
  if (i < tokens.length) fail();
  return (min, max) => f({ min, max });
}
