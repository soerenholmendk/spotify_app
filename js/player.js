// "Now Playing" tab: remote control for the user's active Spotify device.
import { api } from './api.js';
import { CONFIG } from './config.js';
import { $, el, toast, fmtMs, pickImage, errorMessage } from './ui.js';

let pb = null;          // last CurrentlyPlayingContextObject (null = nothing playing)
let fetchedAt = 0;      // when pb was fetched, to interpolate progress
let pollTimer = null;
let tabActive = false;
let seeking = false;
let volumeBusy = false;
let started = false;
let contextNames = new Map(); // playlist uri -> name (from the Playlists tab, memory only)

export function setContextNames(map) {
  contextNames = map;
}

export function initPlayer() {
  $('#np-play').addEventListener('click', playPause);
  $('#mini-play').addEventListener('click', playPause);
  $('#np-next').addEventListener('click', next);
  $('#mini-next').addEventListener('click', next);
  $('#np-prev').addEventListener('click', previous);
  $('#np-shuffle').addEventListener('click', toggleShuffle);
  $('#np-repeat').addEventListener('click', cycleRepeat);
  $('#np-fullscreen').addEventListener('click', toggleFullscreen);
  $('#np-devices-refresh').addEventListener('click', loadDevices);

  const seek = $('#np-seek');
  seek.addEventListener('input', () => {
    seeking = true;
    const dur = pb?.item?.duration_ms || 0;
    $('#np-pos').textContent = fmtMs((seek.value / 1000) * dur);
  });
  seek.addEventListener('change', async () => {
    const dur = pb?.item?.duration_ms || 0;
    const position = Math.round((seek.value / 1000) * dur);
    await command(
      () => api('/me/player/seek', { method: 'PUT', query: { position_ms: position } }),
      () => { pb.progress_ms = position; fetchedAt = Date.now(); },
    );
    seeking = false;
  });

  const vol = $('#np-volume');
  vol.addEventListener('input', () => { volumeBusy = true; $('#np-volume-val').textContent = `${vol.value}%`; });
  vol.addEventListener('change', async () => {
    const value = Number(vol.value);
    await command(
      () => api('/me/player/volume', { method: 'PUT', query: { volume_percent: value } }),
      () => { if (pb?.device) pb.device.volume_percent = value; },
    );
    volumeBusy = false;
  });

  const deviceSelect = $('#np-device');
  deviceSelect.addEventListener('focus', loadDevices);
  deviceSelect.addEventListener('change', () => transferTo(deviceSelect.value, !!pb?.is_playing));

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(pollTimer);
    else poll();
  });

  document.addEventListener('keydown', (e) => {
    if (!tabActive || e.target.closest('input, select, textarea, button, dialog')) return;
    if (e.code === 'Space') { e.preventDefault(); playPause(); }
    else if (e.code === 'ArrowRight') next();
    else if (e.code === 'ArrowLeft') previous();
  });

  setInterval(tickProgress, 500);
}

/** Called by app.js when the user switches tabs. */
export function setPlayerTabActive(active) {
  tabActive = active;
  started = true;
  poll();
  renderMini();
}

export function stopPlayer() {
  started = false;
  clearTimeout(pollTimer);
}

// ---------------------------------------------------------------- polling

async function poll() {
  clearTimeout(pollTimer);
  if (!started || document.hidden) return;
  try {
    pb = await api('/me/player', { query: { additional_types: 'episode' } });
    fetchedAt = Date.now();
    render();
  } catch (e) {
    if (e.status !== 401) toast(errorMessage(e), 'error');
  } finally {
    if (started && !document.hidden) {
      pollTimer = setTimeout(poll, tabActive ? CONFIG.pollIntervalMs : CONFIG.pollIntervalMs * 3);
    }
  }
}

/** Runs a player command with an optimistic UI update, then re-syncs state. */
async function command(fn, optimistic) {
  try {
    if (pb && optimistic) { optimistic(); render(); }
    await fn();
  } catch (e) {
    toast(errorMessage(e), 'error');
    if (e.status === 404) { pb = null; render(); }
  } finally {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 600);
  }
}

// ---------------------------------------------------------------- commands

function disallows() {
  // The `actions` object carries the disallow flags (some responses nest them under `disallows`).
  const a = pb?.actions || {};
  return a.disallows || a;
}

function playPause() {
  if (!pb) { loadDevices(); return; }
  const d = disallows();
  if (pb.is_playing) {
    if (d.pausing) return;
    command(() => api('/me/player/pause', { method: 'PUT' }), () => { pb.progress_ms = currentProgress(); pb.is_playing = false; fetchedAt = Date.now(); });
  } else {
    if (d.resuming) return;
    command(() => api('/me/player/play', { method: 'PUT' }), () => { pb.is_playing = true; fetchedAt = Date.now(); });
  }
}

function next() {
  if (!pb || disallows().skipping_next) return;
  command(() => api('/me/player/next', { method: 'POST' }));
}

function previous() {
  if (!pb || disallows().skipping_prev) return;
  command(() => api('/me/player/previous', { method: 'POST' }));
}

function toggleShuffle() {
  if (!pb || disallows().toggling_shuffle) return;
  const state = !pb.shuffle_state;
  command(() => api('/me/player/shuffle', { method: 'PUT', query: { state } }), () => { pb.shuffle_state = state; });
}

function cycleRepeat() {
  if (!pb) return;
  const order = ['off', 'context', 'track'];
  const state = order[(order.indexOf(pb.repeat_state) + 1) % order.length];
  command(() => api('/me/player/repeat', { method: 'PUT', query: { state } }), () => { pb.repeat_state = state; });
}

async function transferTo(deviceId, play) {
  if (!deviceId) return;
  await command(() => api('/me/player', { method: 'PUT', body: { device_ids: [deviceId], play } }));
}

/** Start a playlist/album (optionally at a given track) – used by the Playlists tab. */
export async function playContext(contextUri, offsetUri) {
  const body = { context_uri: contextUri };
  if (offsetUri) body.offset = { uri: offsetUri };
  try {
    await api('/me/player/play', { method: 'PUT', body });
    toast('Playing…', 'info', 2500);
  } catch (e) {
    if (e.status === 404) {
      // No active device: try the first available one.
      const devices = (await api('/me/player/devices').catch(() => null))?.devices || [];
      const device = devices.find((d) => !d.is_restricted);
      if (device) {
        try {
          await api('/me/player/play', { method: 'PUT', query: { device_id: device.id }, body });
          toast(`Playing on ${device.name}`, 'info', 3000);
          return;
        } catch (e2) {
          toast(errorMessage(e2), 'error');
          return;
        }
      }
    }
    toast(errorMessage(e), 'error');
  } finally {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 800);
  }
}

function toggleFullscreen() {
  const on = !document.body.classList.contains('kiosk');
  document.body.classList.toggle('kiosk', on);
  try {
    if (on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* fullscreen not available */ }
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) document.body.classList.remove('kiosk');
});

// ---------------------------------------------------------------- devices

async function loadDevices() {
  let devices = [];
  try {
    devices = (await api('/me/player/devices'))?.devices || [];
  } catch (e) {
    toast(errorMessage(e), 'error');
    return;
  }

  // Dropdown in the player
  const select = $('#np-device');
  const current = pb?.device?.id;
  select.replaceChildren(
    ...devices.map((d) => el('option', { value: d.id || '', disabled: !d.id || d.is_restricted }, `${d.name} (${d.type})`)),
  );
  if (current) select.value = current;

  // List in the empty state
  const list = $('#np-device-list');
  if (!devices.length) {
    list.replaceChildren(el('li', { class: 'muted' }, 'No devices found. Open Spotify on your phone, computer or speaker and press "Refresh devices".'));
    return;
  }
  list.replaceChildren(...devices.map((d) => el('li', {},
    el('span', {}, d.name, ' ', el('span', { class: 'muted small' }, d.type, d.is_active ? ' · active' : '')),
    el('button', {
      class: 'btn btn-small btn-primary',
      disabled: !d.id || d.is_restricted,
      title: d.is_restricted ? 'This device cannot be controlled from the Web API' : '',
      onclick: () => transferTo(d.id, true),
    }, 'Play here'),
  )));
}

// ---------------------------------------------------------------- rendering

function currentProgress() {
  if (!pb) return 0;
  const dur = pb.item?.duration_ms || 0;
  const elapsed = pb.is_playing ? Date.now() - fetchedAt : 0;
  return Math.min(dur, (pb.progress_ms || 0) + elapsed);
}

function tickProgress() {
  if (!pb || seeking) return;
  const dur = pb.item?.duration_ms || 0;
  const pos = currentProgress();
  $('#np-pos').textContent = fmtMs(pos);
  $('#np-seek').value = dur ? Math.round((pos / dur) * 1000) : 0;
  // Track probably ended – fetch the next one soon.
  if (pb.is_playing && dur && pos >= dur) {
    pb.is_playing = false;
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 1000);
  }
}

function describe(item, type) {
  if (!item) {
    return { title: type === 'ad' ? 'Advertisement' : 'Unknown item', artist: '', album: '', images: [], url: null };
  }
  if (item.type === 'episode') {
    return {
      title: item.name,
      artist: item.show?.name || '',
      album: 'Podcast episode',
      images: item.images?.length ? item.images : item.show?.images || [],
      url: item.external_urls?.spotify,
    };
  }
  return {
    title: item.name,
    artist: (item.artists || []).map((a) => a.name).join(', '),
    album: item.album?.name || '',
    images: item.album?.images || [],
    url: item.external_urls?.spotify,
  };
}

function contextLabel() {
  const c = pb?.context;
  if (!c) return '';
  if (c.type === 'playlist') {
    const name = contextNames.get(c.uri);
    return name ? `Playing from playlist “${name}”` : 'Playing from a playlist';
  }
  if (c.type === 'album') return `Playing from album “${pb.item?.album?.name || ''}”`;
  if (c.type === 'artist') return 'Playing from an artist';
  if (c.type === 'show') return 'Playing from a podcast';
  return `Playing from ${c.type}`;
}

let lastDeviceId = null;

function render() {
  $('#np-empty').hidden = !!pb;
  $('#np-main').hidden = !pb;
  renderMini();

  if (!pb) {
    if (tabActive) loadDevices();
    return;
  }

  const info = describe(pb.item, pb.currently_playing_type);
  const art = pickImage(info.images, 600);
  const img = $('#np-art');
  if (art) { if (img.src !== art) img.src = art; img.hidden = false; } else img.hidden = true;
  setLink($('#np-art-link'), info.url);
  setLink($('#np-open'), info.url);
  $('#np-title').textContent = info.title;
  $('#np-artist').textContent = info.artist;
  $('#np-album').textContent = info.album;
  $('#np-context').textContent = contextLabel();
  $('#np-dur').textContent = fmtMs(pb.item?.duration_ms || 0);
  tickProgress();

  const d = disallows();
  $('#np-main').classList.toggle('playing', !!pb.is_playing);
  $('#np-play').disabled = pb.is_playing ? !!d.pausing : !!d.resuming;
  $('#np-next').disabled = !!d.skipping_next;
  $('#np-prev').disabled = !!d.skipping_prev;
  $('#np-seek').disabled = !!d.seeking || !pb.item;
  const shuffle = $('#np-shuffle');
  shuffle.disabled = !!d.toggling_shuffle;
  shuffle.classList.toggle('on', !!pb.shuffle_state);
  const repeat = $('#np-repeat');
  repeat.disabled = !!d.toggling_repeat_context && !!d.toggling_repeat_track;
  repeat.classList.toggle('on', pb.repeat_state !== 'off');
  repeat.title = `Repeat: ${pb.repeat_state}`;
  $('#np-repeat-one').hidden = pb.repeat_state !== 'track';

  const device = pb.device || {};
  const vol = $('#np-volume');
  const canVolume = device.supports_volume !== false && device.volume_percent !== null && device.volume_percent !== undefined;
  vol.disabled = !canVolume;
  if (!volumeBusy && canVolume) {
    vol.value = device.volume_percent;
    $('#np-volume-val').textContent = `${device.volume_percent}%`;
  }
  if (!canVolume) $('#np-volume-val').textContent = 'n/a';

  const select = $('#np-device');
  if (device.id !== lastDeviceId) {
    lastDeviceId = device.id;
    if (![...select.options].some((o) => o.value === device.id)) {
      select.replaceChildren(el('option', { value: device.id || '' }, `${device.name || 'Unknown device'} (${device.type || ''})`));
    }
    select.value = device.id || '';
  }
}

function renderMini() {
  const mini = $('#mini');
  mini.hidden = tabActive || !pb?.item;
  document.body.classList.toggle('has-mini', !mini.hidden);
  if (mini.hidden) return;
  const info = describe(pb.item, pb.currently_playing_type);
  const art = pickImage(info.images, 64);
  const img = $('#mini-art');
  if (art) { if (img.src !== art) img.src = art; img.hidden = false; } else img.hidden = true;
  $('#mini-title').textContent = info.title;
  $('#mini-artist').textContent = info.artist;
  mini.classList.toggle('playing', !!pb.is_playing);
}

function setLink(a, url) {
  if (url) a.href = url;
  else a.removeAttribute('href');
}
