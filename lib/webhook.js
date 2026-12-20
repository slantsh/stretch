import { createHmac, timingSafeEqual } from 'node:crypto';

/** Checks Hevy's signature over the raw body. Returns the parsed event, or null if it isn't from Hevy. */
export function readWebhook(raw, signature, secret) {
  const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(raw).digest('hex'));
  const received = Buffer.from(String(signature ?? ''));
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const event = JSON.parse(raw);
    return typeof event?.userId === 'string' ? event : null;
  } catch { return null; }
}
