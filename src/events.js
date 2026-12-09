/**
 * Twitch Helix + detección de nuevas insignias
 * Followers limitados a los últimos 25 únicos
 * Leaderboard GQL desactivado (solo actividad local)
 * Token Helix con renovación automática vía refresh token
 */

import { fetchBadges } from "./sheet.js";
import { getLeaderboard, getStats } from "./leaderboard.js";

let lastFollowers = [];
let lastSubs = [];
let lastUpdate = null;
let recentEvents = [];
let lastError = null;
let helixDebug = {};

let currentWatch = [];
let currentSubTicket = [];
let currentUpcoming = [];
let recentNewBadges = []; // últimas insignias nuevas con icon

const MAX_EVENTS = 40;
const MAX_FOLLOWERS_DISPLAY = 25;
const MAX_NEW_BADGES = 5;
const seenFollowers = new Set();
const seenSubs = new Set();
const seenBadges = new Set();

// Token management (refresh automático)
let currentToken = null;
let refreshToken = null;
let tokenExpiresAt = 0; // ms timestamp

function pushEvent(event) {
  const key = `${event.type}|${event.name}`;
  if (recentEvents.some((e) => `${e.type}|${e.name}` === key)) return;
  recentEvents.unshift(event);
  if (recentEvents.length > MAX_EVENTS) recentEvents.length = MAX_EVENTS;
}

function cleanToken(t) {
  if (!t) return t;
  return t.replace(/^oauth:/i, "").trim();
}

function isWatch(b) {
  const t = (b.type || "").toLowerCase();
  return t.includes("watch");
}
function isSubOrTicket(b) {
  const t = (b.type || "").toLowerCase();
  return t.includes("sub") || t.includes("ticket");
}

async function getAppToken(clientId, clientSecret) {
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error("No se pudo obtener App Token");
  return (await res.json()).access_token;
}

/**
 * Renueva el user access token usando el refresh token.
 * Twitch puede devolver un nuevo refresh_token; lo actualizamos.
 */
async function refreshUserToken(clientId, clientSecret, rt) {
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: rt,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Refresh falló (${res.status}): ${body.slice(0, 180)}`);
  }
  const data = await res.json();
  currentToken = data.access_token;
  if (data.refresh_token) refreshToken = data.refresh_token;
  // Renovar 5 minutos antes de que expire
  tokenExpiresAt = Date.now() + Math.max((data.expires_in || 14400) - 300, 60) * 1000;
  console.log(`[Helix] Token renovado. Expira en ~${Math.round((data.expires_in || 0) / 3600)}h`);
  helixDebug.lastRefresh = new Date().toISOString();
  return currentToken;
}

/**
 * Devuelve un token válido. Si está por expirar y hay refresh token, lo renueva.
 */
async function ensureValidToken(clientId, clientSecret) {
  if (refreshToken && Date.now() >= tokenExpiresAt) {
    try {
      return await refreshUserToken(clientId, clientSecret, refreshToken);
    } catch (err) {
      lastError = "Token refresh: " + err.message;
      console.warn("[Helix]", lastError);
      return currentToken; // fallback al anterior aunque esté por vencer
    }
  }
  return currentToken;
}

async function getUserId(clientId, token, login) {
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${login}`, {
    headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) { helixDebug.userIdStatus = res.status; return null; }
  const data = await res.json();
  return data.data?.[0]?.id || null;
}

async function fetchFollowers(clientId, token, broadcasterId) {
  try {
    const res = await fetch(`https://api.twitch.tv/helix/channels/followers?broadcaster_id=${broadcasterId}&first=30`, {
      headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
    });
    helixDebug.followersStatus = res.status;
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      lastError = `Followers ${res.status}: ${body.slice(0, 200)}`;
      return;
    }
    const data = await res.json();
    if (data.data) {
      lastFollowers = data.data.map((f) => ({ name: f.user_name || f.user_login }));

      let added = 0;
      for (const f of lastFollowers) {
        const key = f.name.toLowerCase();
        if (!seenFollowers.has(key)) {
          seenFollowers.add(key);
          pushEvent({ type: "follower", name: f.name });
          added++;
          if (added >= MAX_FOLLOWERS_DISPLAY) break;
        }
      }

      if (seenFollowers.size > 120) {
        const arr = Array.from(seenFollowers);
        seenFollowers.clear();
        arr.slice(-80).forEach(k => seenFollowers.add(k));
      }
    }
  } catch (err) { lastError = err.message; }
}

async function fetchSubs(clientId, token, broadcasterId) {
  try {
    const res = await fetch(`https://api.twitch.tv/helix/subscriptions?broadcaster_id=${broadcasterId}&first=15`, {
      headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
    });
    helixDebug.subsStatus = res.status;
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      lastError = `Subs ${res.status}: ${body.slice(0, 200)}`;
      return;
    }
    const data = await res.json();
    if (data.data) {
      lastSubs = data.data.map((s) => ({ name: s.user_name || s.user_login, gifted: !!s.is_gift }));
      for (const s of lastSubs) {
        const key = s.name.toLowerCase() + (s.gifted ? "-g" : "");
        if (!seenSubs.has(key)) {
          seenSubs.add(key);
          pushEvent({ type: "sub", name: s.name });
        }
      }
    }
  } catch (err) { lastError = err.message; }
}

async function refreshBadges() {
  try {
    const badges = await fetchBadges(true);
    const active = badges.filter(b => b.status === "active");
    const upcoming = badges.filter(b => b.status === "upcoming");

    const watch = active.filter(isWatch);
    const subTicket = active.filter(isSubOrTicket);

    currentWatch = watch.slice(-8).reverse().map(b => ({ name: b.name }));
    currentSubTicket = subTicket.slice(-8).reverse().map(b => ({ name: b.name }));
    currentUpcoming = upcoming.slice(-6).reverse().map(b => ({ name: b.name }));

    for (const b of [...active, ...upcoming]) {
      const key = b.slug || b.name.toLowerCase();
      if (!seenBadges.has(key)) {
        seenBadges.add(key);
        const isNew = b.status === "active";
        pushEvent({
          type: isNew ? "active" : "upcoming",
          name: b.name,
          icon: b.image || ""
        });
        if (isNew) {
          recentNewBadges.unshift({
            name: b.name,
            icon: b.image || "",
            slug: key,
            at: new Date().toISOString()
          });
          if (recentNewBadges.length > MAX_NEW_BADGES) recentNewBadges.length = MAX_NEW_BADGES;
        }
      }
    }
  } catch (err) {
    lastError = err.message;
  }
}

export function getEvents() {
  const followers = recentEvents
    .filter(e => e.type === "follower")
    .slice(0, MAX_FOLLOWERS_DISPLAY)
    .map(e => ({ name: e.name }));

  const subs = recentEvents
    .filter(e => e.type === "sub")
    .slice(0, 10)
    .map(e => ({ name: e.name }));

  const watch = currentWatch.length ? currentWatch : [{ name: "—" }];
  const subTicket = currentSubTicket.length ? currentSubTicket : [{ name: "—" }];
  const upcoming = currentUpcoming.length ? currentUpcoming : [{ name: "—" }];

  const newBadges = recentNewBadges.slice(0, 3).map(b => ({
    name: b.name,
    icon: b.icon || "",
    slug: b.slug
  }));

  return {
    events: [],
    subs: subs.length ? subs : [{ name: "—" }],
    followers: followers.length ? followers : [{ name: "—" }],
    watch,
    subTicket,
    upcoming,
    active: watch,
    newBadges,
    status: {
      followers: lastFollowers.length,
      subs: lastSubs.length,
      followersShown: followers.length,
      watchCount: currentWatch.length,
      subTicketCount: currentSubTicket.length,
      upcomingCount: currentUpcoming.length,
      newBadgesCount: newBadges.length,
      lastUpdate,
      error: lastError
    }
  };
}

export async function startEventsServer() {
  const clientId = process.env.TWITCH_CLIENT_ID;
  const clientSecret = process.env.TWITCH_CLIENT_SECRET;
  const refreshTokenEnv = process.env.TWITCH_REFRESH_TOKEN;
  let userToken = cleanToken(process.env.TWITCH_USER_TOKEN);
  const channel = (process.env.TWITCH_CHANNEL || "alertadropsmx").toLowerCase();
  const port = Number(process.env.PORT) || Number(process.env.EVENTS_PORT) || 3001;

  const express = (await import("express")).default;
  const app = express();
  app.use((req, res, next) => { res.setHeader("Access-Control-Allow-Origin", "*"); next(); });
  app.get("/api/events", (req, res) => res.json(getEvents()));

  app.get("/api/leaderboard", (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 15, 50);
    const type = req.query.type || "badges";
    res.json({
      type,
      leaderboard: getLeaderboard(type, limit),
      stats: getStats(),
      updatedAt: new Date().toISOString(),
    });
  });

  app.get("/health", (req, res) => res.json({ ok: true }));
  app.get("/debug", async (req, res) => {
    const badges = await fetchBadges(true).catch(() => []);
    res.json({
      env: { hasClientId: !!clientId, hasClientSecret: !!clientSecret, hasUserToken: !!userToken, hasRefreshToken: !!refreshToken, channel, port },
      helix: helixDebug,
      tokenExpiresInMin: tokenExpiresAt ? Math.round((tokenExpiresAt - Date.now()) / 60000) : null,
      badgesLoaded: badges.length,
      watchNow: currentWatch.length,
      subTicketNow: currentSubTicket.length,
      upcomingNow: currentUpcoming.length,
      newBadgesNow: recentNewBadges.length,
      followersTracked: seenFollowers.size,
      lastError,
      lastUpdate
    });
  });

  const server = app.listen(port, "0.0.0.0", () => console.log(`[Events] :${port}`));
  server.on("error", (err) => {
    console.error("[Events] Error al escuchar en el puerto:", err.message);
  });

  const badgePoll = async () => {
    await refreshBadges();
    lastUpdate = new Date().toISOString();
  };
  await badgePoll().catch(err => console.error("[badgePoll]", err.message));
  setInterval(() => {
    badgePoll().catch(err => console.error("[badgePoll]", err.message));
  }, 40_000);

  if (!clientId) {
    console.warn("[Events] Falta TWITCH_CLIENT_ID. Solo nuevas insignias.");
    return;
  }

  // Preferir refresh token si existe (nunca caduca cada 4h)
  if (refreshTokenEnv && clientSecret) {
    refreshToken = refreshTokenEnv;
    try {
      currentToken = await refreshUserToken(clientId, clientSecret, refreshToken);
      console.log("[Helix] Token inicial obtenido vía refresh token");
    } catch (err) {
      console.warn("[Helix] No se pudo usar refresh token inicial:", err.message);
      currentToken = userToken || null;
    }
  } else {
    currentToken = userToken || null;
  }

  // Fallback a App Token solo si no hay user token (no sirve para followers/subs)
  if (!currentToken && clientSecret) {
    try {
      currentToken = await getAppToken(clientId, clientSecret);
      console.log("[Helix] Usando App Access Token (solo endpoints públicos)");
    } catch (err) {
      lastError = err.message;
      console.warn("[Helix]", lastError);
      return;
    }
  }

  if (!currentToken) {
    console.warn("[Events] Sin token Helix. Solo nuevas insignias.");
    return;
  }

  const broadcasterId = await getUserId(clientId, currentToken, channel);
  helixDebug.broadcasterId = broadcasterId;
  if (!broadcasterId) {
    lastError = "No se resolvió broadcaster_id";
    console.warn("[Events]", lastError);
    return;
  }

  const helixPoll = async () => {
    const token = await ensureValidToken(clientId, clientSecret);
    if (!token) return;
    await fetchFollowers(clientId, token, broadcasterId);
    await fetchSubs(clientId, token, broadcasterId);
  };
  await helixPoll().catch(err => console.error("[helixPoll]", err.message));
  setInterval(() => {
    helixPoll().catch(err => console.error("[helixPoll]", err.message));
  }, 40_000);
}
