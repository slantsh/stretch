/** Allows `max` tries per key in each window. Remembers at most `keys` keys, dropping the oldest. */
export function createLimit(max, windowMs, { keys = 5000, now = Date.now } = {}) {
  const seen = new Map();
  return key => {
    const t = now();
    let entry = seen.get(key);
    if (!entry || t - entry.start >= windowMs) {
      entry = { start: t, count: 0 };
      seen.delete(key);
      seen.set(key, entry);
      if (seen.size > keys) seen.delete(seen.keys().next().value);
    }
    return ++entry.count <= max;
  };
}

/** Who a request is from. One home or phone can use a whole IPv6 /64, so that counts as one address. */
export function clientAddress(req, onFly) {
  // Fly sets this header itself. Anywhere else a visitor could make it up.
  const ip = ((onFly && req.headers['fly-client-ip']) || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::'), left = head.split(':').filter(Boolean), right = tail.split(':').filter(Boolean);
  const full = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return full.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':');
}
