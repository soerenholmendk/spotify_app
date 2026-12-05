// Small Spotify Web API client: auth header, token refresh on 401,
// exponential backoff that respects Retry-After on 429, readable errors.
import { getAccessToken, refreshAccessToken, AuthError } from './auth.js';

const BASE = 'https://api.spotify.com/v1';
const MAX_RETRIES = 4;
const MAX_WAIT_MS = 60_000; // give up instead of waiting longer than this

export class ApiError extends Error {
  constructor(status, message, spotifyMessage = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.spotifyMessage = spotifyMessage;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt) => Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 500;

/**
 * Calls the Web API.
 * @param {string} path  e.g. '/me/player' or a full "next" URL from a paging object
 * @param {{method?:string, query?:object, body?:any, signal?:AbortSignal}} options
 * @returns parsed JSON, or null for empty responses (e.g. 204)
 */
export async function api(path, { method = 'GET', query, body, signal } = {}) {
  let url = path.startsWith('https://') ? path : BASE + path;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }

  const idempotent = method === 'GET';
  let attempt = 0;
  let refreshed = false;

  for (;;) {
    const token = await getAccessToken();
    if (!token) throw new ApiError(401, 'You are not logged in.');

    let res;
    try {
      res = await fetch(url, {
        method,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (idempotent && attempt < MAX_RETRIES) {
        await sleep(backoff(attempt++));
        continue;
      }
      throw new ApiError(0, 'Could not reach Spotify – check your internet connection.');
    }

    // Expired/revoked access token: refresh once and retry.
    if (res.status === 401 && !refreshed) {
      refreshed = true;
      try {
        await refreshAccessToken();
      } catch (e) {
        throw e instanceof AuthError ? new ApiError(401, e.message) : e;
      }
      continue;
    }

    // Rate limited: wait Retry-After (seconds) or back off exponentially.
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('Retry-After'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt);
      if (attempt < MAX_RETRIES && wait <= MAX_WAIT_MS) {
        attempt++;
        window.dispatchEvent(new CustomEvent('api:ratelimited', { detail: { waitMs: wait } }));
        await sleep(wait + Math.random() * 250);
        continue;
      }
      const data = await readBody(res);
      const seconds = Math.ceil(wait / 1000);
      throw new ApiError(429, `Spotify is rate-limiting this app. Try again in about ${seconds} s.`, spotifyMessage(data));
    }

    // Temporary server problems: retry reads only (a retried write could apply twice).
    if (idempotent && [500, 502, 503, 504].includes(res.status) && attempt < MAX_RETRIES) {
      await sleep(backoff(attempt++));
      continue;
    }

    const data = await readBody(res);
    if (!res.ok) {
      const msg = spotifyMessage(data);
      throw new ApiError(res.status, friendlyMessage(res.status, msg, path), msg);
    }
    return data;
  }
}

/** Follows "next" links of a paging object and returns all items. */
export async function getAll(path, query, onProgress, signal) {
  const items = [];
  let page = await api(path, { query, signal });
  while (page) {
    items.push(...(page.items || []));
    onProgress?.(items.length, page.total);
    if (!page.next) break;
    page = await api(page.next, { signal });
  }
  return items;
}

async function readBody(res) {
  if (res.status === 204) return null;
  const text = await res.text().catch(() => '');
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function spotifyMessage(data) {
  if (!data) return '';
  if (typeof data === 'string') return data.slice(0, 200);
  return data.error?.message || data.error_description || (typeof data.error === 'string' ? data.error : '') || '';
}

// Error responses documented in the OpenAPI schema: 400, 401, 403, 404, 429 (+ 5xx).
function friendlyMessage(status, msg, path) {
  const detail = msg ? ` (Spotify: ${msg})` : '';
  const isPlayer = path.includes('/me/player');
  switch (status) {
    case 400:
      return `Spotify did not accept the request${detail}.`;
    case 401:
      return 'Your Spotify session has expired. Please log in again.';
    case 403:
      if (isPlayer) return `Spotify refused this playback command${detail}. Player control requires Spotify Premium.`;
      if (path.includes('/playlists/')) return `You don't have access to change or read this playlist${detail}.`;
      return `Spotify refused the request${detail}. Your account may not have access (Development Mode apps need the user to be added in the Dashboard).`;
    case 404:
      if (isPlayer) return `No active Spotify device found${detail}. Open Spotify on a phone or computer and start something, then try again.`;
      return `Not found${detail}.`;
    case 500:
    case 502:
    case 503:
    case 504:
      return `Spotify has a temporary problem (HTTP ${status})${detail}. Try again in a moment.`;
    default:
      return `Request failed (HTTP ${status})${detail}.`;
  }
}
