// Authorization Code with PKCE flow.
// https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow
// https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens
import { CONFIG } from './config.js';

const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';

const TOKEN_KEY = 'spotify_app.tokens';
const CLIENT_KEY = 'spotify_app.client_id';
const VERIFIER_KEY = 'spotify_app.pkce_verifier';
const STATE_KEY = 'spotify_app.pkce_state';

// Minimum scopes for the features in this app:
//   user-read-private           GET /me (to know which playlists you own)
//   user-read-playback-state    GET /me/player, GET /me/player/devices
//   user-modify-playback-state  play/pause/skip/seek/volume/shuffle/repeat/transfer
//   playlist-read-private       GET /me/playlists, GET /playlists/{id}/items
//   playlist-modify-public      create playlists / add, remove, reorder items
//   playlist-modify-private       (same, for private playlists)
export const SCOPES = [
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'playlist-read-private',
  'playlist-modify-public',
  'playlist-modify-private',
];

export class AuthError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

/** The redirect URI is this page itself, e.g. https://you.github.io/spotify_app/ */
export function redirectUri() {
  return location.origin + location.pathname.replace(/index\.html$/, '');
}

export function getClientId() {
  return (CONFIG.clientId || safeGet(localStorage, CLIENT_KEY) || '').trim();
}

export function setClientId(id) {
  safeSet(localStorage, CLIENT_KEY, id.trim());
}

export function clientIdFromConfig() {
  return !!CONFIG.clientId;
}

/** Redirect URI rules: HTTPS, or http://127.0.0.1 for local development. */
export function redirectUriProblem() {
  const uri = redirectUri();
  if (location.protocol === 'https:') return null;
  if (location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === '[::1]')) return null;
  if (location.hostname === 'localhost') {
    return `Spotify does not accept "localhost" redirect URIs. Open the app via http://127.0.0.1:${location.port || '80'}${location.pathname} instead.`;
  }
  return `The redirect URI ${uri} is not allowed. Use an HTTPS address, or http://127.0.0.1 for local development.`;
}

// ---------------------------------------------------------------- login

function randomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const values = crypto.getRandomValues(new Uint8Array(length));
  // 256 % 62 bias is negligible for this purpose, but avoid it anyway.
  let out = '';
  for (const v of values) {
    if (v < 248) out += chars[v % 62];
  }
  return out.length >= length ? out.slice(0, length) : out + randomString(length - out.length);
}

async function codeChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export async function login() {
  const clientId = getClientId();
  if (!clientId) throw new AuthError('No Client ID configured.');
  const verifier = randomString(64);
  const state = randomString(16);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: SCOPES.join(' '),
    code_challenge_method: 'S256',
    code_challenge: await codeChallenge(verifier),
    redirect_uri: redirectUri(),
    state,
  });
  location.assign(`${AUTH_URL}?${params}`);
}

/**
 * Handles the redirect back from Spotify.
 * Returns true if a callback was processed, false if the URL was not a callback.
 */
export async function handleCallback() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return false;

  // Remove ?code=… from the address bar right away.
  history.replaceState(null, '', redirectUri() + location.hash);

  const expectedState = sessionStorage.getItem(STATE_KEY);
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);

  const error = params.get('error');
  if (error) {
    throw new AuthError(
      error === 'access_denied'
        ? 'You declined the permissions, so the app cannot connect to your Spotify account.'
        : `Spotify login failed: ${error}`,
      error,
    );
  }
  if (!expectedState || params.get('state') !== expectedState || !verifier) {
    throw new AuthError('Login could not be verified (state mismatch). Please try again.', 'state_mismatch');
  }

  const data = await tokenRequest({
    grant_type: 'authorization_code',
    code: params.get('code'),
    redirect_uri: redirectUri(),
    client_id: getClientId(),
    code_verifier: verifier,
  });
  saveTokens(data);
  return true;
}

// ---------------------------------------------------------------- tokens

async function tokenRequest(body) {
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
  } catch {
    throw new AuthError('Could not reach Spotify – check your internet connection.', 'network');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = data.error || `http_${res.status}`;
    const detail = data.error_description || data.error || `HTTP ${res.status}`;
    let message = `Spotify login error: ${detail}`;
    if (code === 'invalid_client') message = `The Client ID was rejected by Spotify (${detail}). Check the Client ID.`;
    if (code === 'invalid_grant') message = 'Your Spotify session has expired. Please log in again.';
    throw new AuthError(message, code);
  }
  return data;
}

function loadTokens() {
  try {
    return JSON.parse(safeGet(localStorage, TOKEN_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveTokens(data) {
  const previous = loadTokens();
  const tokens = {
    access_token: data.access_token,
    // A refresh response may omit refresh_token – keep the existing one then.
    refresh_token: data.refresh_token || previous?.refresh_token || null,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    scope: data.scope || previous?.scope || '',
  };
  safeSet(localStorage, TOKEN_KEY, JSON.stringify(tokens));
}

export function logout() {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}

/** Logged in with a token that carries every scope the app needs. */
export function isLoggedIn() {
  const t = loadTokens();
  if (!t?.access_token) return false;
  const granted = new Set((t.scope || '').split(' '));
  return SCOPES.every((s) => granted.has(s));
}

let refreshing = null;

/** Returns a valid access token, refreshing it if it is (nearly) expired. */
export async function getAccessToken() {
  const t = loadTokens();
  if (!t?.access_token) return null;
  if (Date.now() < t.expires_at - 60_000) return t.access_token;
  return refreshAccessToken();
}

export function refreshAccessToken() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const t = loadTokens();
    if (!t?.refresh_token) {
      sessionExpired();
      throw new AuthError('Please log in again.', 'no_refresh_token');
    }
    try {
      const data = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: t.refresh_token,
        client_id: getClientId(),
      });
      saveTokens(data);
      return data.access_token;
    } catch (e) {
      // Expired/revoked refresh token: discard it and send the user through login again.
      if (e.code === 'invalid_grant' || e.code === 'invalid_client') sessionExpired();
      throw e;
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

function sessionExpired() {
  logout();
  window.dispatchEvent(new CustomEvent('auth:expired'));
}

function safeGet(storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}
function safeSet(storage, key, value) {
  try { storage.setItem(key, value); } catch { /* storage unavailable */ }
}
