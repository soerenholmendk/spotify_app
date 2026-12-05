// App configuration.
//
// clientId: the Client ID of your app from https://developer.spotify.com/dashboard
// A Client ID is public and safe to commit. NEVER put the Client Secret in this
// file (or anywhere in this app) – the PKCE flow does not need it.
//
// If clientId is left empty, the app asks for it on first start and keeps it
// in this browser only.
export const CONFIG = {
  clientId: '',

  // How often the player state is refreshed while the Now Playing tab is open.
  // (Polling is slower on other tabs and stops while the browser tab is hidden.)
  pollIntervalMs: 4000,
};
