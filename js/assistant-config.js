/*
 * Chat assistant endpoint (the Cloudflare Worker that answers with the MCP tools). null = not deployed yet: the panel
 * says "Assistant not connected yet". turnstileSiteKey: Cloudflare Turnstile site key (public), or null.
 * avatar: which fish (1 porthole salmon · 2 bull trout on a ripple · 3 salmon at the spillway gate).
 */
(function (root) {
  var H = root.HYDRO = root.HYDRO || {};
  H.ASSIST = { endpoint: null, turnstileSiteKey: null, avatar: 1 };
})(typeof self !== 'undefined' ? self : this);
