// "Artists" tab: search an artist and show the discography, oldest first, with big covers.
// Endpoints: GET /search (type=artist), GET /artists/{id}/albums. No extra scopes needed.
import { api } from './api.js';
import { playContext } from './player.js';
import { $, el, toast, pickImage, errorMessage } from './ui.js';

const GROUPS = [
  { value: 'album', label: 'Albums', on: true },
  { value: 'single', label: 'Singles & EPs', on: false },
  { value: 'compilation', label: 'Compilations', on: false },
  { value: 'appears_on', label: 'Appears on', on: false },
];
const GROUP_LABEL = Object.fromEntries(GROUPS.map((g) => [g.value, g.label.replace(/s$/, '').replace('Singles & EP', 'Single / EP')]));

let artist = null;   // selected ArtistObject
let albums = [];     // [{album, group}]
let loadToken = 0;   // cancels outdated loads

export function initArtists() {
  const groups = $('#ar-groups');
  for (const g of GROUPS) {
    const box = el('input', { type: 'checkbox', checked: g.on, dataset: { group: g.value }, onchange: () => artist && loadAlbums() });
    groups.append(el('label', { class: 'check' }, box, ' ', g.label));
  }
  $('#ar-search').addEventListener('click', search);
  $('#ar-query').addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  $('#ar-dedupe').addEventListener('change', renderAlbums);
}

export function showArtistsTab() {
  if (!artist) $('#ar-query').focus();
}

// ---------------------------------------------------------------- search

async function search() {
  const q = $('#ar-query').value.trim();
  if (!q) { $('#ar-query').focus(); return; }
  const results = $('#ar-results');
  results.replaceChildren(el('span', { class: 'muted' }, 'Searching…'));
  try {
    const data = await api('/search', { query: { q, type: 'artist', limit: 10 } });
    const found = (data?.artists?.items || []).filter(Boolean);
    if (!found.length) {
      results.replaceChildren(el('span', { class: 'muted' }, `No artist found for “${q}”.`));
      return;
    }
    // Prefer an exact name match, otherwise Spotify's best match (first result).
    const exact = found.find((a) => a.name.toLowerCase() === q.toLowerCase());
    renderArtistChoices(found);
    selectArtist(exact || found[0]);
  } catch (e) {
    results.replaceChildren();
    toast(errorMessage(e), 'error');
  }
}

function renderArtistChoices(found) {
  $('#ar-results').replaceChildren(
    found.length > 1 ? el('span', { class: 'muted small' }, 'Did you mean:') : null,
    ...found.map((a) => {
      const img = pickImage(a.images, 64);
      return el('button', {
        class: 'artist-chip',
        dataset: { id: a.id },
        title: a.name,
        onclick: () => selectArtist(a),
      },
      img ? el('img', { src: img, alt: '' }) : el('span', { class: 'chip-ph' }, '♪'),
      el('span', {}, a.name));
    }),
  );
}

function selectArtist(a) {
  artist = a;
  for (const chip of document.querySelectorAll('.artist-chip')) chip.classList.toggle('active', chip.dataset.id === a.id);
  loadAlbums();
}

// ---------------------------------------------------------------- albums

async function loadAlbums() {
  const token = ++loadToken;
  const groups = [...document.querySelectorAll('#ar-groups input:checked')].map((i) => i.dataset.group);
  renderHeader();
  const grid = $('#ar-grid');
  if (!groups.length) {
    albums = [];
    grid.replaceChildren(el('p', { class: 'muted' }, 'Tick at least one type (Albums, Singles …).'));
    return;
  }
  grid.replaceChildren(el('p', { class: 'muted' }, 'Loading albums…'));

  try {
    const collected = [];
    // One request series per group, so each album is labelled without using the deprecated album_group field.
    for (const group of groups) {
      let page = await api(`/artists/${artist.id}/albums`, { query: { include_groups: group, limit: 10 } });
      while (page) {
        if (token !== loadToken) return;
        for (const album of page.items || []) if (album) collected.push({ album, group });
        $('#ar-count').textContent = `Loading… ${collected.length}`;
        page = page.next ? await api(page.next) : null;
      }
    }
    if (token !== loadToken) return;
    albums = collected;
    renderAlbums();
  } catch (e) {
    if (token !== loadToken) return;
    grid.replaceChildren(el('p', { class: 'error-text' }, errorMessage(e)));
    toast(errorMessage(e), 'error');
  }
}

/** "1994" / "1994-06" / "1994-06-21" → sortable "1994-06-21" (missing parts sort first). */
const sortableDate = (d) => (d || '0000').padEnd(10, '-00').slice(0, 10);
const year = (d) => (d || '').slice(0, 4);

function visibleAlbums() {
  let list = [...albums].sort((a, b) =>
    sortableDate(a.album.release_date).localeCompare(sortableDate(b.album.release_date)) ||
    a.album.name.localeCompare(b.album.name));
  if ($('#ar-dedupe').checked) {
    // Spotify often lists the same release several times (editions/markets): keep the first per name + year.
    const seen = new Set();
    list = list.filter(({ album }) => {
      const key = `${album.name.toLowerCase().trim()}|${year(album.release_date)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return list;
}

function renderHeader() {
  const img = pickImage(artist.images, 160);
  $('#ar-header').hidden = false;
  const aImg = $('#ar-img');
  if (img) { aImg.src = img; aImg.hidden = false; } else aImg.hidden = true;
  $('#ar-name').textContent = artist.name;
  const open = $('#ar-open');
  if (artist.external_urls?.spotify) { open.href = artist.external_urls.spotify; open.hidden = false; } else open.hidden = true;
  $('#ar-count').textContent = '';
}

function renderAlbums() {
  if (!artist) return;
  const list = visibleAlbums();
  const first = year(list[0]?.album.release_date);
  const last = year(list[list.length - 1]?.album.release_date);
  $('#ar-count').textContent = list.length
    ? `${list.length} release${list.length === 1 ? '' : 's'}${first ? ` · ${first}${last && last !== first ? `–${last}` : ''}` : ''}`
    : '';

  const grid = $('#ar-grid');
  if (!list.length) {
    grid.replaceChildren(el('p', { class: 'muted' }, 'No releases of the selected types.'));
    return;
  }
  grid.replaceChildren(...list.map(({ album, group }) => {
    const img = pickImage(album.images, 640);
    const url = album.external_urls?.spotify;
    const play = () => playContext(album.uri);
    return el('article', { class: 'album' },
      el('div', { class: 'album-art' },
        img ? el('img', { src: img, alt: `Cover of ${album.name}`, loading: 'lazy' }) : el('div', { class: 'album-ph' }, '♪'),
        el('button', { class: 'album-play', title: `Play ${album.name}`, 'aria-label': `Play ${album.name}`, onclick: play },
          el('span', { class: 'album-play-icon' }, '▶'))),
      el('div', { class: 'album-info' },
        el('div', { class: 'album-year' }, year(album.release_date) || '—'),
        url
          ? el('a', { class: 'album-name', href: url, target: '_blank', rel: 'noopener', title: 'Open in Spotify' }, album.name)
          : el('div', { class: 'album-name' }, album.name),
        el('div', { class: 'muted small' },
          GROUP_LABEL[group] || album.album_type,
          album.total_tracks ? ` · ${album.total_tracks} track${album.total_tracks === 1 ? '' : 's'}` : '',
          group === 'appears_on' ? ` · ${(album.artists || []).map((a) => a.name).join(', ')}` : '')),
    );
  }));
}
