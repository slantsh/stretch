const BASE = 'https://api.hevyapp.com';

/** `uncertain` means Hevy may have processed the request even though we got no answer. */
export class HevyError extends Error {
  constructor(message, { status = 502, uncertain = false } = {}) {
    super(message);
    this.status = status;
    this.uncertain = uncertain;
  }
}

export function sender(base = BASE) {
  return async (accessToken, method, path, body) => {
    let res, text;
    try {
      res = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${accessToken}`, ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      text = await res.text();
    } catch {
      throw new HevyError("Couldn't reach Hevy. Check your connection and try again.", { uncertain: true });
    }
    let data = text;
    try { data = JSON.parse(text); } catch { /* some replies are plain text or empty */ }
    if (res.ok) return data;
    if (res.status === 401) throw new HevyError('Your Hevy connection ended. Log in with Hevy again.', { status: 401 });
    if (res.status === 429) throw new HevyError('Hevy is rate limiting us. Wait about 5 minutes and try again.', { status: 429 });
    const detail = data?.message || data?.error || (typeof data === 'string' && data.slice(0, 200)) || 'no details';
    throw new HevyError(`Hevy returned an error (${res.status}): ${detail}`, { uncertain: res.status >= 500 });
  };
}

const first = x => (Array.isArray(x) ? x[0] : x);

export class Hevy {
  constructor(request) { this.request = request; }

  /** Loads the first page, then the rest together. */
  async all(path, key, pageSize, maxPages = Infinity) {
    const get = page => this.request('GET', `${path}?page=${page}&pageSize=${pageSize}`);
    const first = await get(1), pages = Math.min(first.page_count ?? 1, maxPages);
    const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => get(i + 2)));
    return [first, ...rest].flatMap(r => r[key] ?? []);
  }

  async user() { return (await this.request('GET', '/v1/user/info'))?.data ?? {}; }

  async unit() { return (await this.user()).weight_unit === 'kg' ? 'kg' : 'lb'; }

  templates() { return this.all('/v1/exercise_templates', 'exercise_templates', 100); }
  routines() { return this.all('/v1/routines', 'routines', 10); }

  /** The latest workouts, newest first, 10 per page. */
  recentWorkouts(pages = 3) { return this.all('/v1/workouts', 'workouts', 10, pages); }

  async workout(id) {
    const r = await this.request('GET', `/v1/workouts/${encodeURIComponent(id)}`);
    return first(r?.workout ?? r);
  }

  async updateWorkout(id, workout) {
    const r = await this.request('PUT', `/v1/workouts/${encodeURIComponent(id)}`, { workout });
    return first(r?.workout ?? r);
  }

  async createExercise(x) {
    const r = await this.request('POST', '/v1/exercise_templates', {
      exercise: {
        title: x.title, exercise_type: x.type, equipment_category: 'resistance_band',
        muscle_group: x.muscle, other_muscles: x.others,
      },
    });
    const id = r?.id ?? (typeof r === 'string' && r.trim());
    if (!id) throw new HevyError(`Hevy didn't return an id for ${x.title}.`, { uncertain: true });
    return String(id);
  }

  async routine(id) {
    const r = await this.request('GET', `/v1/routines/${encodeURIComponent(id)}`);
    return first(r?.routine ?? r);
  }

  updateRoutine(id, routine) {
    return this.request('PUT', `/v1/routines/${encodeURIComponent(id)}`, { routine });
  }
}
