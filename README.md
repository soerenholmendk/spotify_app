# Spotify Remote & Playlist Manager

A small personal web app for your Spotify account, built on the
[Spotify Web API](https://developer.spotify.com/documentation/web-api). It is
plain HTML, CSS and JavaScript, with no build step, no server and no
third-party libraries.

**Now Playing tab**
- Large cover art, title, artist and album, plus a link back to Spotify
- Play/pause, previous, next, shuffle, repeat (off → playlist → track), seek bar and volume
- Pick or switch the device that plays (phone, computer, speaker …)
- Full-screen mode for a tablet or wall display. Keyboard shortcuts: Space, ← and →
- A mini player appears at the bottom while you are on the Playlists tab

**Playlists tab**
- Lists all your playlists, with a filter and an "only playlists I can edit" option
- Open a playlist to see every track, with filter and sorting
- **Find duplicates**: exact copies (same track) and similar ones (same title and
  artist, e.g. a remastered version). The later copies are selected automatically
- **Remove**, **Copy to…** and **Move to…** for the selected tracks
- **Apply order**: reorders the playlist itself by the chosen sort
- **Save as new…**: saves a sorted, filtered or de-duplicated copy as a new playlist
- **Merge**: tick two or more playlists to combine them into a new one, optionally without duplicates
- Play a playlist, or start it at a given track

**Artists tab**
- Search for an artist by name. If several artists match, pick the right one
- Shows the discography as large covers, sorted by release date from oldest to newest
- Choose which types to show: Albums (default), Singles & EPs, Compilations, Appears on
- "Hide duplicate editions" hides re-listings of the same album and year
- Click a cover to play the album, or click its title to open it in Spotify

## Setup (one time)

### 1. Create a Spotify app
1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and click **Create app**.
2. Under **Which API/SDKs are you planning to use?**, tick **Web API**.
3. Under **Redirect URIs**, add the address the app runs on. It must match exactly, including the trailing `/`:
   - GitHub Pages: `https://soerenholmendk.github.io/spotify_app/`
   - Local testing: `http://127.0.0.1:8000/`
     (Spotify does not accept `localhost`. Use `127.0.0.1`.)
4. Save, then copy the **Client ID**. The app never needs the Client Secret, so don't use it anywhere.
5. Under **User Management**, add the Spotify account(s) that will use the app.
   An app in Development Mode only works for users listed there.

Note: Spotify requires a **Premium** account for player control. It also requires Premium for Development Mode apps in general.

### 2. Put in the Client ID
Do one of the following:
- Enter it in `js/config.js` (`clientId: '…'`). A Client ID is public, so it is safe to commit.
- Leave it empty. The app then asks for it the first time and keeps it in that browser only.

### 3. Run it
**GitHub Pages:** in the repository, go to *Settings → Pages → Build and deployment*,
choose *Deploy from a branch*, then select `main` and `/ (root)`. After a minute
the app is live at `https://soerenholmendk.github.io/spotify_app/`.

**Locally:**
```bash
cd spotify_app
python3 -m http.server 8000 --bind 127.0.0.1
# open http://127.0.0.1:8000/
```
The page uses ES modules, so open it through a web server and not as a `file://` path.

## How it works

| File | Purpose |
|---|---|
| `index.html` | Layout of the login screen and both tabs |
| `css/app.css` | Styling |
| `js/config.js` | Client ID and poll interval |
| `js/auth.js` | Login with **Authorization Code + PKCE**, token refresh, logout |
| `js/api.js` | Web API calls: auth header, refresh on 401, backoff on 429 (respects `Retry-After`), readable error messages |
| `js/player.js` | Now Playing tab |
| `js/playlists.js` | Playlists tab |
| `js/artists.js` | Artists tab |
| `js/ui.js` | Helpers (DOM building, dialogs, toasts, progress overlay) |
| `js/app.js` | Start-up, login screen, tab switching |

**Scopes requested** (only what the features need):
`user-read-private`, `user-read-playback-state`, `user-modify-playback-state`,
`playlist-read-private`, `playlist-modify-public`, `playlist-modify-private`.

**Endpoints used:** `GET /me`, `GET|PUT /me/player`, `/me/player/devices`, `/play`,
`/pause`, `/next`, `/previous`, `/seek`, `/volume`, `/shuffle`, `/repeat`,
`GET|POST /me/playlists`, `GET /playlists/{id}`, `GET /search`, `GET /artists/{id}/albums`, `GET|POST|PUT|DELETE /playlists/{id}/items`.
The app uses none of the deprecated endpoints or fields: it calls `/items`, not `/tracks`,
and reads a playlist row's `item`, not `track`.

### Security and Spotify rules
- PKCE flow, so there is no Client Secret anywhere. The `state` parameter protects against CSRF.
- Tokens are kept in this browser's `localStorage` so you stay logged in. **Log out** deletes them.
  Access tokens are refreshed automatically. When the refresh token expires (6 months)
  or is revoked, you are sent to log in again.
- A strict Content-Security-Policy allows scripts only from this site, and only Spotify as an API host.
  All Spotify text is inserted as plain text (never as HTML).
- Rate limits: a 429 response waits for `Retry-After` (or backs off exponentially) and gives up
  after a few tries. Only reads are retried after server errors, so a write is never sent twice.
- Spotify content is held in memory only while the page is open. Nothing is cached or stored.
  Every track, playlist and cover links back to Spotify.

### Good to know (Spotify API limits)
- Spotify only lets apps read the tracks of playlists **you own or collaborate on**.
  Playlists you only follow are shown, but are read-only. You can still play them.
- The API can only remove a track by removing **every copy** of it. When you remove a
  duplicate, the app removes the track and then adds back the copy you keep, at the
  same position. That copy's "date added" then shows today.
- Local files can't be added, moved or removed via the API, so they can't be selected.
- "Apply order" moves one track per request. Large playlists take a while. Use "Save as new…" for a quick sorted copy.

Not affiliated with or endorsed by Spotify.
