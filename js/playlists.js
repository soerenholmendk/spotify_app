// "Playlists" tab: list, inspect, de-duplicate, sort, copy/move, merge.
// Spotify data is kept in memory only while the page is open (no caching).
import { api, getAll } from './api.js';
import { playContext, setContextNames } from './player.js';
import { $, el, toast, fmtMs, fmtLong, fmtDate, pickImage, errorMessage, dialog, confirmDialog, withBusy, chunk } from './ui.js';

const MAX_URIS_PER_REQUEST = 100; // POST/DELETE /playlists/{id}/items limit

let me = null;
let playlists = [];
let loaded = false;
const selectedPlaylists = new Set(); // playlist ids (for merge)

let current = null;          // { pl, rows }
const selectedRows = new Set(); // row.pos
let sortKey = 'pos';
let sortDir = 1;
let dupesOnly = false;

// ================================================================ init

export function initPlaylists(user) {
  me = user;
  $('#pl-filter').addEventListener('input', renderList);
  $('#pl-mine').addEventListener('change', renderList);
  $('#pl-reload').addEventListener('click', () => loadPlaylists());
  $('#pl-new').addEventListener('click', newPlaylist);
  $('#pl-merge').addEventListener('click', mergeSelected);

  $('#pd-back').addEventListener('click', closeDetail);
  $('#pd-reload').addEventListener('click', () => current && openPlaylist(current.pl));
  $('#pd-play').addEventListener('click', () => current && playContext(current.pl.uri));
  $('#pd-filter').addEventListener('input', renderRows);
  $('#pd-dupes').addEventListener('click', toggleDupes);
  $('#pd-sort').addEventListener('change', (e) => { sortKey = e.target.value; renderRows(); });
  $('#pd-sortdir').addEventListener('click', () => {
    sortDir = -sortDir;
    $('#pd-sortdir').textContent = sortDir === 1 ? '↑' : '↓';
    renderRows();
  });
  $('#pd-apply-order').addEventListener('click', applyOrder);
  $('#pd-save-copy').addEventListener('click', saveAsNew);
  $('#pd-selall').addEventListener('change', (e) => {
    for (const r of visibleRows()) {
      if (!selectable(r)) continue;
      if (e.target.checked) selectedRows.add(r.pos); else selectedRows.delete(r.pos);
    }
    renderRows();
  });
  $('#pd-remove').addEventListener('click', removeSelected);
  $('#pd-copy').addEventListener('click', () => copySelected(false));
  $('#pd-move').addEventListener('click', () => copySelected(true));
  $('#pd-clear').addEventListener('click', () => { selectedRows.clear(); renderRows(); });
}

/** Called when the tab is shown. Loads the list the first time. */
export function showPlaylistsTab() {
  if (!loaded) loadPlaylists();
}

const canEdit = (pl) => pl.owner?.id === me?.id || pl.collaborative;
const trackCount = (pl) => pl.items?.total ?? 0;

// ================================================================ playlist list

let loadingPromise = null;

export function loadPlaylists() {
  if (!loadingPromise) loadingPromise = fetchPlaylists().finally(() => { loadingPromise = null; });
  return loadingPromise;
}

async function fetchPlaylists() {
  $('#pl-summary').textContent = 'Loading playlists…';
  try {
    playlists = (await getAll('/me/playlists', { limit: 50 }, (n, total) => {
      $('#pl-summary').textContent = `Loading playlists… ${n} / ${total}`;
    })).filter(Boolean);
    loaded = true;
    for (const id of [...selectedPlaylists]) if (!playlists.some((p) => p.id === id)) selectedPlaylists.delete(id);
    setContextNames(new Map(playlists.map((p) => [p.uri, p.name])));
    renderList();
  } catch (e) {
    $('#pl-summary').textContent = '';
    toast(errorMessage(e), 'error');
  }
}

function renderList() {
  const q = $('#pl-filter').value.trim().toLowerCase();
  const mineOnly = $('#pl-mine').checked;
  const shown = playlists.filter((p) => (!mineOnly || canEdit(p)) && (!q || p.name.toLowerCase().includes(q)));
  const editable = playlists.filter(canEdit).length;
  $('#pl-summary').textContent = `${playlists.length} playlists · ${editable} you can edit` +
    (selectedPlaylists.size ? ` · ${selectedPlaylists.size} selected for merge` : '');
  $('#pl-merge').disabled = selectedPlaylists.size < 2;

  if (!shown.length) {
    $('#pl-list').replaceChildren(el('p', { class: 'muted' }, playlists.length ? 'No playlists match the filter.' : 'You have no playlists yet.'));
    return;
  }

  $('#pl-list').replaceChildren(...shown.map((pl) => {
    const editableHere = canEdit(pl);
    const img = pickImage(pl.images, 120);
    const check = el('input', {
      type: 'checkbox',
      'aria-label': `Select ${pl.name} for merge`,
      checked: selectedPlaylists.has(pl.id),
      onchange: (e) => {
        if (e.target.checked) selectedPlaylists.add(pl.id); else selectedPlaylists.delete(pl.id);
        renderList();
      },
    });
    return el('div', { class: `pl-row${editableHere ? '' : ' readonly'}` },
      el('div', { class: 'pl-check' }, editableHere ? check : null),
      img ? el('img', { class: 'pl-img', src: img, alt: '', loading: 'lazy' }) : el('div', { class: 'pl-img placeholder' }, '♪'),
      el('div', { class: 'pl-text' },
        editableHere
          ? el('button', { class: 'link-btn pl-name', onclick: () => openPlaylist(pl) }, pl.name)
          : el('span', { class: 'pl-name', title: 'Spotify only lets apps read the tracks of playlists you own or collaborate on.' }, pl.name),
        el('div', { class: 'muted small' },
          `${trackCount(pl)} items · by ${pl.owner?.display_name || pl.owner?.id || 'unknown'}`,
          pl.collaborative ? ' · collaborative' : pl.public ? ' · public' : ' · private',
          editableHere ? '' : ' · followed (read-only)')),
      el('div', { class: 'pl-actions' },
        el('button', { class: 'btn btn-small', title: 'Play', onclick: () => playContext(pl.uri) }, '▶'),
        pl.external_urls?.spotify
          ? el('a', { class: 'btn btn-small', href: pl.external_urls.spotify, target: '_blank', rel: 'noopener', title: 'Open in Spotify' }, '↗')
          : null),
    );
  }));
}

async function newPlaylist() {
  const values = await dialog({
    title: 'New playlist',
    fields: [
      { name: 'name', label: 'Name', required: true },
      { name: 'description', label: 'Description (optional)', type: 'textarea' },
      { name: 'public', label: 'Public playlist', type: 'checkbox', value: false },
    ],
    okLabel: 'Create',
  });
  if (!values) return;
  try {
    const pl = await createPlaylist(values.name, values.description, values.public);
    toast(`Created “${pl.name}”`, 'success');
    await loadPlaylists();
  } catch (e) {
    toast(errorMessage(e), 'error');
  }
}

function createPlaylist(name, description = '', isPublic = false) {
  const body = { name, public: !!isPublic };
  if (description) body.description = description;
  return api('/me/playlists', { method: 'POST', body });
}

async function addUris(playlistId, uris, update, signal) {
  const parts = chunk(uris, MAX_URIS_PER_REQUEST);
  let done = 0;
  for (const part of parts) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    await api(`/playlists/${playlistId}/items`, { method: 'POST', body: { uris: part }, signal });
    done += part.length;
    update?.(`Adding tracks… ${done} / ${uris.length}`, done, uris.length);
  }
}

async function mergeSelected() {
  const chosen = playlists.filter((p) => selectedPlaylists.has(p.id));
  if (chosen.length < 2) return;
  const values = await dialog({
    title: `Merge ${chosen.length} playlists`,
    message: [`A new playlist is created with the tracks of: ${chosen.map((p) => p.name).join(', ')}. The original playlists are not changed.`],
    fields: [
      { name: 'name', label: 'Name of the new playlist', value: chosen.map((p) => p.name).join(' + ').slice(0, 100), required: true },
      { name: 'dedupe', label: 'Skip tracks that are already added (no duplicates)', type: 'checkbox', value: true },
      { name: 'public', label: 'Public playlist', type: 'checkbox', value: false },
    ],
    okLabel: 'Merge',
  });
  if (!values) return;

  try {
    const result = await withBusy('Merging playlists', async (update, signal) => {
      let uris = [];
      let skippedLocal = 0;
      for (const [i, pl] of chosen.entries()) {
        update(`Reading “${pl.name}” (${i + 1}/${chosen.length})…`);
        const items = await getAll(`/playlists/${pl.id}/items`, { limit: 50, additional_types: 'track,episode' }, null, signal);
        for (const it of items) {
          const uri = it?.item?.uri;
          if (!uri) continue;
          if (it.is_local || it.item.is_local) { skippedLocal++; continue; }
          uris.push(uri);
        }
      }
      const before = uris.length;
      if (values.dedupe) uris = [...new Set(uris)];
      update('Creating playlist…');
      const created = await createPlaylist(values.name, `Merged from: ${chosen.map((p) => p.name).join(', ')}`.slice(0, 300), values.public);
      await addUris(created.id, uris, update, signal);
      return { created, count: uris.length, removed: before - uris.length, skippedLocal };
    });
    toast(`Created “${result.created.name}” with ${result.count} items` +
      (result.removed ? ` (${result.removed} duplicates skipped)` : '') +
      (result.skippedLocal ? ` – ${result.skippedLocal} local files can't be added via the API` : ''), 'success', 9000);
    selectedPlaylists.clear();
    await loadPlaylists();
  } catch (e) {
    if (e.name === 'AbortError') toast('Merge cancelled. A partially filled playlist may have been created.', 'info');
    else toast(errorMessage(e), 'error');
    loadPlaylists();
  }
}

// ================================================================ playlist detail

async function openPlaylist(pl) {
  $('#pl-list-view').hidden = true;
  $('#pl-detail-view').hidden = false;
  if (current?.pl.id !== pl.id) {
    selectedRows.clear();
    dupesOnly = false;
    sortKey = 'pos';
    sortDir = 1;
    $('#pd-sort').value = 'pos';
    $('#pd-sortdir').textContent = '↑';
    $('#pd-filter').value = '';
  }
  current = { pl, rows: [] };
  renderHeader();
  $('#pd-rows').replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'muted' }, 'Loading tracks…')));

  try {
    // Fresh playlist data (count, snapshot) + all items.
    const fresh = await api(`/playlists/${pl.id}`, {
      query: { fields: 'id,name,uri,images,snapshot_id,collaborative,public,owner(id,display_name),external_urls' },
    }).catch(() => null);
    if (fresh) {
      current.pl = { ...pl, ...fresh };
      const idx = playlists.findIndex((p) => p.id === pl.id);
      if (idx >= 0) playlists[idx] = { ...playlists[idx], name: fresh.name, images: fresh.images };
    }
    const items = await getAll(`/playlists/${pl.id}/items`, { limit: 50, additional_types: 'track,episode' }, (n, total) => {
      $('#pd-meta').textContent = `Loading… ${n} / ${total}`;
    });
    if (current?.pl.id !== pl.id) return; // user navigated away
    current.rows = items.map(toRow);
    markDuplicates(current.rows);
    for (const pos of [...selectedRows]) if (!current.rows[pos] || !selectable(current.rows[pos])) selectedRows.delete(pos);
    renderHeader();
    renderRows();
  } catch (e) {
    toast(errorMessage(e), 'error');
    $('#pd-rows').replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'error-text' }, errorMessage(e))));
  }
}

function closeDetail() {
  current = null;
  selectedRows.clear();
  $('#pl-detail-view').hidden = true;
  $('#pl-list-view').hidden = false;
  renderList();
}

function toRow(it, pos) {
  const t = it?.item || null; // PlaylistTrackObject.item (".track" is deprecated)
  const episode = t?.type === 'episode';
  return {
    pos,
    uri: t?.uri || null,
    type: t?.type || null,
    name: t?.name || '(unavailable)',
    artists: episode ? t.show?.name || '' : (t?.artists || []).map((a) => a.name).join(', '),
    firstArtist: episode ? t.show?.name || '' : t?.artists?.[0]?.name || '',
    album: episode ? 'Podcast episode' : t?.album?.name || '',
    image: pickImage(episode ? (t.images?.length ? t.images : t.show?.images) : t?.album?.images, 40),
    added: it?.added_at || null,
    duration: t?.duration_ms || 0,
    local: !!(it?.is_local || t?.is_local),
    url: t?.external_urls?.spotify || null,
    dup: null,
    dupOf: null,
  };
}

const selectable = (r) => !!r.uri && !r.local;

function normalizeTitle(s) {
  return s.toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')    // (Remastered 2011), [Live]
    .replace(/\s-\s.*$/, ' ')            // " - Radio Edit"
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Marks later occurrences as duplicates: "exact" = same URI, "similar" = same title + first artist. */
function markDuplicates(rows) {
  const byUri = new Map();
  const byKey = new Map();
  for (const r of rows) {
    r.dup = null;
    r.dupOf = null;
    if (!r.uri) continue;
    if (byUri.has(r.uri)) {
      r.dup = 'exact';
      r.dupOf = byUri.get(r.uri).pos;
      continue;
    }
    byUri.set(r.uri, r);
    if (r.type !== 'track' || r.local) continue;
    const key = `${normalizeTitle(r.name)}|${r.firstArtist.toLowerCase()}`;
    if (byKey.has(key)) {
      r.dup = 'similar';
      r.dupOf = byKey.get(key).pos;
    } else {
      byKey.set(key, r);
    }
  }
}

function renderHeader() {
  const pl = current.pl;
  const img = pickImage(pl.images, 300);
  const pdImg = $('#pd-img');
  if (img) { pdImg.src = img; pdImg.hidden = false; } else pdImg.hidden = true;
  $('#pd-name').textContent = pl.name;
  const rows = current.rows;
  const total = rows.reduce((s, r) => s + r.duration, 0);
  $('#pd-meta').textContent = rows.length
    ? `${rows.length} items · ${fmtLong(total)} · by ${pl.owner?.display_name || pl.owner?.id || ''}`
    : `by ${pl.owner?.display_name || pl.owner?.id || ''}`;
  const open = $('#pd-open');
  if (pl.external_urls?.spotify) open.href = pl.external_urls.spotify; else open.removeAttribute('href');
}

function visibleRows() {
  if (!current) return [];
  const q = $('#pd-filter').value.trim().toLowerCase();
  let rows = current.rows;
  if (dupesOnly) {
    const involved = new Set();
    for (const r of rows) if (r.dup) { involved.add(r.pos); involved.add(r.dupOf); }
    rows = rows.filter((r) => involved.has(r.pos));
  }
  if (q) rows = rows.filter((r) => `${r.name} ${r.artists} ${r.album}`.toLowerCase().includes(q));
  return sortRows(rows);
}

function sortRows(rows) {
  if (sortKey === 'pos') return sortDir === 1 ? [...rows] : [...rows].reverse();
  const val = {
    name: (r) => r.name.toLowerCase(),
    artists: (r) => r.artists.toLowerCase(),
    album: (r) => r.album.toLowerCase(),
    added: (r) => r.added || '',
    duration: (r) => r.duration,
  }[sortKey];
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    const c = typeof x === 'number' ? x - y : x.localeCompare(y);
    return (c || a.pos - b.pos) * sortDir;
  });
}

function renderRows() {
  if (!current) return;
  const rows = visibleRows();
  const exact = current.rows.filter((r) => r.dup === 'exact').length;
  const similar = current.rows.filter((r) => r.dup === 'similar').length;

  const info = $('#pd-dupe-info');
  info.hidden = !dupesOnly;
  if (dupesOnly) {
    info.textContent = exact + similar
      ? `${exact} exact duplicates (same track) and ${similar} similar (same title and artist, e.g. another release). Later copies are selected; the first occurrence is kept.`
      : 'No duplicates found in this playlist. 🎉';
  }
  $('#pd-dupes').classList.toggle('on', dupesOnly);
  $('#pd-apply-order').disabled = sortKey === 'pos' && sortDir === 1;

  const selVisible = rows.filter(selectable);
  const all = $('#pd-selall');
  all.checked = selVisible.length > 0 && selVisible.every((r) => selectedRows.has(r.pos));
  all.indeterminate = !all.checked && selVisible.some((r) => selectedRows.has(r.pos));

  $('#pd-selbar').hidden = selectedRows.size === 0;
  $('#pd-selcount').textContent = `${selectedRows.size} selected`;

  if (!rows.length) {
    $('#pd-rows').replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'muted' },
      current.rows.length ? 'Nothing matches.' : 'This playlist is empty.')));
    return;
  }

  $('#pd-rows').replaceChildren(...rows.map((r) => {
    const canSelect = selectable(r);
    const check = el('input', {
      type: 'checkbox',
      checked: selectedRows.has(r.pos),
      disabled: !canSelect,
      title: canSelect ? '' : r.local ? 'Local files cannot be changed via the Web API' : 'Unavailable item',
      'aria-label': `Select ${r.name}`,
      onchange: (e) => {
        if (e.target.checked) selectedRows.add(r.pos); else selectedRows.delete(r.pos);
        renderRows();
      },
    });
    const badge = r.dup
      ? el('span', { class: `badge badge-${r.dup}`, title: `Same as #${r.dupOf + 1}` }, r.dup === 'exact' ? 'Duplicate' : 'Similar')
      : null;
    const title = r.url
      ? el('a', { href: r.url, target: '_blank', rel: 'noopener', class: 't-name' }, r.name)
      : el('span', { class: 't-name' }, r.name);
    return el('tr', { class: selectedRows.has(r.pos) ? 'sel' : '' },
      el('td', { class: 'c-check' }, check),
      el('td', { class: 'c-num muted' },
        r.uri && !r.local
          ? el('button', { class: 'play-row', title: 'Play from here', 'aria-label': `Play ${r.name}`, onclick: () => playContext(current.pl.uri, r.uri) }, el('span', { class: 'n' }, String(r.pos + 1)), el('span', { class: 'p' }, '▶'))
          : String(r.pos + 1)),
      el('td', {},
        el('div', { class: 't-cell' },
          r.image ? el('img', { src: r.image, alt: '', loading: 'lazy', class: 't-img' }) : el('div', { class: 't-img placeholder' }),
          el('div', {}, el('div', {}, title, ' ', badge, r.local ? el('span', { class: 'badge' }, 'Local') : null),
            el('div', { class: 'muted small' }, r.artists)))),
      el('td', { class: 'c-album muted small' }, r.album),
      el('td', { class: 'c-added muted small' }, fmtDate(r.added)),
      el('td', { class: 'c-dur muted small' }, fmtMs(r.duration)),
    );
  }));
}

function toggleDupes() {
  dupesOnly = !dupesOnly;
  if (dupesOnly && current) {
    selectedRows.clear();
    for (const r of current.rows) if (r.dup && selectable(r)) selectedRows.add(r.pos);
    if (sortKey !== 'pos') { sortKey = 'pos'; sortDir = 1; $('#pd-sort').value = 'pos'; $('#pd-sortdir').textContent = '↑'; }
  }
  renderRows();
}

// ================================================================ modifying a playlist

/**
 * Removes the selected rows.
 * DELETE /playlists/{id}/items removes *every* occurrence of a URI, so copies
 * that should stay are added back afterwards at their original position.
 */
export function planRemoval(rows, selected) {
  const affected = new Set(rows.filter((r) => selected.has(r.pos) && r.uri).map((r) => r.uri));
  const kept = rows.filter((r) => !selected.has(r.pos));
  const readd = [];
  kept.forEach((r, index) => {
    if (r.uri && affected.has(r.uri)) readd.push({ uri: r.uri, position: index });
  });
  // Group consecutive positions into one request.
  const groups = [];
  for (const x of readd) {
    const last = groups[groups.length - 1];
    if (last && last.position + last.uris.length === x.position && last.uris.length < MAX_URIS_PER_REQUEST) last.uris.push(x.uri);
    else groups.push({ position: x.position, uris: [x.uri] });
  }
  return { deleteUris: [...affected], readdGroups: groups, readdCount: readd.length };
}

async function removeSelected() {
  if (!current || !selectedRows.size) return;
  const { pl, rows } = current;
  const plan = planRemoval(rows, selectedRows);
  const message = [`Remove ${selectedRows.size} item(s) from “${pl.name}”?`];
  if (plan.readdCount) {
    message.push(`${plan.readdCount} other copy/copies of the same track(s) are kept. Spotify can only remove a track by removing every copy, so those are added back at their place – their “date added” will show today.`);
  }
  if (!(await confirmDialog('Remove tracks', message, 'Remove', true))) return;

  try {
    await withBusy('Removing tracks', async (update) => {
      const parts = chunk(plan.deleteUris, MAX_URIS_PER_REQUEST);
      let done = 0;
      for (const part of parts) {
        await api(`/playlists/${pl.id}/items`, { method: 'DELETE', body: { items: part.map((uri) => ({ uri })) } });
        done += part.length;
        update(`Removing… ${done} / ${plan.deleteUris.length}`, done, plan.deleteUris.length);
      }
      // Re-adding is not cancellable: stopping half-way would lose tracks.
      let added = 0;
      for (const g of plan.readdGroups) {
        await api(`/playlists/${pl.id}/items`, { method: 'POST', body: { uris: g.uris, position: g.position } });
        added += g.uris.length;
        update(`Restoring kept copies… ${added} / ${plan.readdCount}`, added, plan.readdCount);
      }
    });
    toast(`Removed ${selectedRows.size} item(s).`, 'success');
  } catch (e) {
    toast(`${errorMessage(e)} The playlist is reloaded so you can see its current state.`, 'error', 10000);
  }
  selectedRows.clear();
  dupesOnly = false;
  await openPlaylist(pl);
  loadPlaylists();
}

async function pickTargetPlaylist(title, okLabel) {
  const targets = playlists.filter((p) => canEdit(p) && p.id !== current.pl.id);
  const values = await dialog({
    title,
    fields: [
      {
        name: 'target', label: 'Playlist', type: 'select', value: targets[0]?.id || '__new__',
        options: [{ value: '__new__', label: '➕ New playlist…' }, ...targets.map((p) => ({ value: p.id, label: p.name }))],
      },
      { name: 'newName', label: 'Name (only for a new playlist)', value: `${current.pl.name} – selection` },
    ],
    okLabel,
  });
  if (!values) return null;
  if (values.target === '__new__') {
    if (!values.newName) { toast('Please enter a name for the new playlist.', 'error'); return null; }
    const created = await createPlaylist(values.newName);
    return created;
  }
  return targets.find((p) => p.id === values.target) || null;
}

async function copySelected(move) {
  if (!current || !selectedRows.size) return;
  const { pl, rows } = current;
  let target;
  try {
    target = await pickTargetPlaylist(move ? 'Move tracks to…' : 'Copy tracks to…', move ? 'Move' : 'Copy');
  } catch (e) {
    toast(errorMessage(e), 'error');
    return;
  }
  if (!target) return;
  const chosen = rows.filter((r) => selectedRows.has(r.pos) && selectable(r));
  try {
    await withBusy(move ? 'Moving tracks' : 'Copying tracks', (update, signal) =>
      addUris(target.id, chosen.map((r) => r.uri), update, signal));
  } catch (e) {
    toast(e.name === 'AbortError' ? 'Cancelled – some tracks may already have been added.' : errorMessage(e), 'error');
    loadPlaylists();
    return;
  }

  if (!move) {
    toast(`Copied ${chosen.length} item(s) to “${target.name}”.`, 'success');
    selectedRows.clear();
    renderRows();
    loadPlaylists();
    return;
  }

  // Move = copy, then remove from this playlist.
  const plan = planRemoval(rows, selectedRows);
  try {
    await withBusy('Removing from this playlist', async (update) => {
      for (const part of chunk(plan.deleteUris, MAX_URIS_PER_REQUEST)) {
        await api(`/playlists/${pl.id}/items`, { method: 'DELETE', body: { items: part.map((uri) => ({ uri })) } });
      }
      for (const g of plan.readdGroups) {
        await api(`/playlists/${pl.id}/items`, { method: 'POST', body: { uris: g.uris, position: g.position } });
      }
      update('Done');
    });
    toast(`Moved ${chosen.length} item(s) to “${target.name}”.`, 'success');
  } catch (e) {
    toast(`Tracks were copied, but removing them here failed: ${errorMessage(e)}`, 'error', 10000);
  }
  selectedRows.clear();
  await openPlaylist(pl);
  loadPlaylists();
}

/** Computes the single-item moves that turn `currentOrder` into `targetOrder`. */
export function planMoves(currentOrder, targetOrder) {
  const order = [...currentOrder];
  const moves = [];
  for (let i = 0; i < targetOrder.length; i++) {
    const j = order.indexOf(targetOrder[i], i);
    if (j !== i) {
      moves.push({ range_start: j, insert_before: i });
      order.splice(j, 1);
      order.splice(i, 0, targetOrder[i]);
    }
  }
  return moves;
}

async function applyOrder() {
  if (!current) return;
  const { pl, rows } = current;
  const target = sortRows(rows).map((r) => r.pos);
  const moves = planMoves(rows.map((r) => r.pos), target);
  if (!moves.length) { toast('The playlist is already in this order.', 'info'); return; }

  const label = $('#pd-sort').selectedOptions[0].textContent + (sortDir === 1 ? ' (ascending)' : ' (descending)');
  const ok = await confirmDialog('Reorder playlist', [
    `Reorder “${pl.name}” by ${label}?`,
    `This needs ${moves.length} request(s) to Spotify${moves.length > 100 ? ' and can take a while' : ''}. ` +
    'Tip: “Save as new…” creates a sorted copy instead and leaves this playlist untouched.',
  ], 'Reorder');
  if (!ok) return;

  try {
    await withBusy('Reordering playlist', async (update, signal) => {
      let snapshot = current.pl.snapshot_id;
      for (const [i, m] of moves.entries()) {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const body = { range_start: m.range_start, insert_before: m.insert_before, range_length: 1 };
        if (snapshot) body.snapshot_id = snapshot;
        const res = await api(`/playlists/${pl.id}/items`, { method: 'PUT', body, signal });
        snapshot = res?.snapshot_id || snapshot;
        update(`Moving tracks… ${i + 1} / ${moves.length}`, i + 1, moves.length);
      }
    });
    toast('Playlist reordered.', 'success');
  } catch (e) {
    toast(e.name === 'AbortError' ? 'Reordering stopped. The playlist is partly reordered.' : errorMessage(e), e.name === 'AbortError' ? 'info' : 'error', 9000);
  }
  sortKey = 'pos'; sortDir = 1;
  $('#pd-sort').value = 'pos'; $('#pd-sortdir').textContent = '↑';
  await openPlaylist(pl);
}

async function saveAsNew() {
  if (!current) return;
  const { pl, rows } = current;
  const ordered = sortRows(rows);
  const uris = ordered.filter(selectable).map((r) => r.uri);
  const skipped = ordered.length - uris.length;
  const values = await dialog({
    title: 'Save as new playlist',
    message: [`Creates a new playlist with the ${uris.length} items of “${pl.name}” in the order shown${dupesOnly || $('#pd-filter').value ? ' (all items, not only the filtered ones)' : ''}.` +
      (skipped ? ` ${skipped} local/unavailable item(s) are skipped.` : '')],
    fields: [
      { name: 'name', label: 'Name', value: sortKey === 'pos' && sortDir === 1 ? `${pl.name} (copy)` : `${pl.name} (sorted)`, required: true },
      { name: 'dedupe', label: 'Leave out exact duplicates', type: 'checkbox', value: false },
      { name: 'public', label: 'Public playlist', type: 'checkbox', value: false },
    ],
    okLabel: 'Create',
  });
  if (!values) return;
  const finalUris = values.dedupe ? [...new Set(uris)] : uris;
  try {
    const created = await withBusy('Creating playlist', async (update, signal) => {
      update('Creating playlist…');
      const c = await createPlaylist(values.name, `Copy of ${pl.name}`, values.public);
      await addUris(c.id, finalUris, update, signal);
      return c;
    });
    toast(`Created “${created.name}” with ${finalUris.length} items.`, 'success');
  } catch (e) {
    toast(e.name === 'AbortError' ? 'Cancelled – the new playlist may be incomplete.' : errorMessage(e), 'error');
  }
  loadPlaylists();
}
