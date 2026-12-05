// App start-up, login screen and tab switching.
import {
  handleCallback, isLoggedIn, login, logout, getClientId, setClientId, clientIdFromConfig,
  redirectUri, redirectUriProblem,
} from './auth.js';
import { api } from './api.js';
import { $, $$, toast, pickImage, errorMessage } from './ui.js';
import { initPlayer, setPlayerTabActive, stopPlayer } from './player.js';
import { initPlaylists, showPlaylistsTab } from './playlists.js';
import { initArtists, showArtistsTab } from './artists.js';

let appStarted = false;

async function main() {
  wireSetup();
  window.addEventListener('auth:expired', () => {
    stopPlayer();
    showSetup('Your Spotify session has expired. Please log in again.');
  });
  window.addEventListener('api:ratelimited', (e) => {
    toast(`Spotify asked the app to slow down – waiting ${Math.ceil(e.detail.waitMs / 1000)} s…`, 'info', 4000);
  });

  try {
    await handleCallback();
  } catch (e) {
    showSetup(errorMessage(e));
    return;
  }

  if (!getClientId() || !isLoggedIn()) {
    showSetup();
    return;
  }
  await startApp();
}

// ---------------------------------------------------------------- setup / login

function wireSetup() {
  $('#client-id-save').addEventListener('click', () => {
    const id = $('#client-id-input').value.trim();
    if (!/^[0-9a-zA-Z]{16,64}$/.test(id)) {
      showError('That does not look like a Client ID (letters and digits only).');
      return;
    }
    setClientId(id);
    showSetup();
  });
  $('#client-id-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#client-id-save').click(); });
  $('#change-client').addEventListener('click', () => {
    setClientId('');
    logout();
    showSetup();
  });
  $('#copy-redirect').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(redirectUri());
      toast('Redirect URI copied.', 'success', 2500);
    } catch {
      toast('Could not copy – select the text and copy it manually.', 'error');
    }
  });
  $('#login-btn').addEventListener('click', async () => {
    try {
      await login();
    } catch (e) {
      showError(errorMessage(e));
    }
  });
  $('#logout-btn').addEventListener('click', () => {
    logout();
    stopPlayer();
    location.reload();
  });
}

function showError(message) {
  const err = $('#setup-error');
  err.textContent = message || '';
  err.hidden = !message;
}

function showSetup(message) {
  $('#view-app').hidden = true;
  $('#view-setup').hidden = false;
  const hasClient = !!getClientId();
  $('#setup-client').hidden = hasClient;
  $('#setup-login').hidden = !hasClient;
  $('#change-client').hidden = clientIdFromConfig();
  $('#redirect-uri').textContent = redirectUri();
  const problem = redirectUriProblem();
  $('#redirect-problem').textContent = problem || '';
  $('#redirect-problem').hidden = !problem;
  $('#login-btn').disabled = !!problem;
  showError(message);
}

// ---------------------------------------------------------------- app

async function startApp() {
  let me;
  try {
    me = await api('/me');
  } catch (e) {
    showSetup(e.status === 403
      ? `${errorMessage(e)} If the app is in Development Mode, add your Spotify account under “User Management” in the Developer Dashboard.`
      : errorMessage(e));
    return;
  }

  $('#view-setup').hidden = true;
  $('#view-app').hidden = false;
  $('#user-name').textContent = me.display_name || me.id;
  const avatar = pickImage(me.images, 32);
  if (avatar) { $('#user-img').src = avatar; $('#user-img').hidden = false; }

  if (!appStarted) {
    appStarted = true;
    initPlayer();
    initPlaylists(me);
    initArtists();
    $$('.tab').forEach((btn) => btn.addEventListener('click', () => { location.hash = btn.dataset.tab; }));
    window.addEventListener('hashchange', showTab);
  }
  showTab();
  // Load playlist names in the background so Now Playing can show the playlist name.
  if (location.hash !== '#playlists') showPlaylistsTab();
}

function showTab() {
  const tab = ['#playlists', '#artists'].includes(location.hash) ? location.hash.slice(1) : 'player';
  for (const btn of $$('.tab')) {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  $('#tab-player').hidden = tab !== 'player';
  $('#tab-playlists').hidden = tab !== 'playlists';
  $('#tab-artists').hidden = tab !== 'artists';
  document.body.classList.toggle('wide', tab === 'artists');
  setPlayerTabActive(tab === 'player');
  if (tab === 'playlists') showPlaylistsTab();
  if (tab === 'artists') showArtistsTab();
}

main();
