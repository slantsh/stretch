import { HevyError } from './hevy.js';

const AUTHORIZE = 'https://hevy.com/oauth/authorize';
const TOKEN = 'https://hevy.com/api/token';
const reconnect = () => new HevyError('Your Hevy connection ended. Log in with Hevy again.', { status: 401 });

export function createOAuth({ clientId, clientSecret, redirectUri, tokenUrl = TOKEN }) {
  async function token(params) {
    let res, data;
    try {
      res = await fetch(tokenUrl, {
        method: 'POST',
        body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }),
        signal: AbortSignal.timeout(20_000),
      });
      data = await res.json().catch(() => null);
    } catch {
      throw new HevyError("Couldn't reach Hevy to log in. Try again.");
    }
    if (res.status === 429 || res.status >= 500) throw new HevyError(`Hevy's login is unavailable (${res.status}). Try again in a few minutes.`);
    if (data?.error === 'invalid_client') throw new HevyError("Hevy didn't accept Stretch's client ID and secret. Check .env.");
    if (!res.ok || !data?.access_token || !data.refresh_token) throw reconnect();
    return {
      user: { id: data.user_id, username: data.username },
      tokens: { access: data.access_token, refresh: data.refresh_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 },
    };
  }

  return {
    authorizeUrl: state => `${AUTHORIZE}?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state })}`,
    exchange: code => token({ grant_type: 'authorization_code', code }),
    refresh: refresh => token({ grant_type: 'refresh_token', refresh_token: refresh }),
  };
}

/** Wraps a user's requests with a valid access token, refreshing when needed. */
export function oauthTransport({ oauth, store, send }) {
  let refreshing = null;

  // Refresh tokens work once, so simultaneous requests must share a single refresh.
  function refresh() {
    refreshing ??= (async () => {
      const old = store.tokens();
      if (!old) throw reconnect();
      try {
        const { tokens } = await oauth.refresh(old.refresh);
        store.saveTokens(tokens); // saved before use: the old one is already dead
        return tokens;
      } catch (err) {
        if (err.status === 401) {
          store.saveTokens(null);
          store.set('disconnected', Date.now()); // their data is deleted if they don't log in again soon
        }
        throw err;
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  return async (method, path, body) => {
    let tokens = refreshing ? await refreshing : store.tokens();
    if (!tokens) throw reconnect();
    if (tokens.expires < Date.now() + 60_000) tokens = await refresh();
    try {
      return await send(tokens.access, method, path, body);
    } catch (err) {
      if (err.status !== 401) throw err;
      // Another request may have refreshed already while this one was in flight.
      const now = store.tokens();
      const next = now && now.access !== tokens.access ? now : await refresh();
      return send(next.access, method, path, body);
    }
  };
}
