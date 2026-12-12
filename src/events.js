/**
 * Twitch Helix + detección de nuevas insignias
 * Followers limitados a los últimos 25 únicos
 * Leaderboard GQL desactivado (solo actividad local)
 * Token Helix con renovación automática vía refresh token
 *
 * Detección de insignias nuevas:
 * - Cuando el status pasa a "active"
 * - En el arranque: las que tienen isNew=TRUE o empezaron en las últimas 12h
 */

import { fetchBadges, fetchBadgesMerged, formatMexicoTime } from "./sheet.js";
import { getLeaderboard, getStats, registerFollower, getUserRank } from "./leaderboard.js";

let lastFollowers = [];
let lastSubs = [];
let lastUpdate = null;
let recentEvents = [];
let lastError = null;
let helixDebug = {};

let currentWatch = [];
let currentSubTicket = [];
let currentUpcoming = [];
let recentNewBadges = []; // últimas insignias que pasaron a active

const MAX_EVENTS = 40;
const MAX_FOLLOWERS_DISPLAY = 25;
const MAX_NEW_BADGES = 5;
const RECENT_HOURS = 12; // horas hacia atrás para considerar "nueva" en el bootstrap
const seenFollowers = new Set();
const seenSubs = new Set();

// Mapa slug → último status conocido (para detectar cambios a active)
const badgeStatus = new Map();
let badgesBootstrapped = false;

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

function badgeKey(b) {
  return (b.slug || b.name || "").toLowerCase().trim();
}

function startedRecently(b, hours = RECENT_HOURS) {
  if (!b.startsAt || !(b.startsAt instanceof Date) || Number.isNaN(b.startsAt.getTime())) return false;
  const diffH = (Date.now() - b.startsAt.getTime()) / (1000 * 60 * 60);
  return diffH >= 0 && diffH <= hours;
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
  tokenExpiresAt = Date.now() + Math.max((data.expires_in || 14400) - 300, 60) * 1000;
  console.log(`[Helix] Token renovado. Expira en ~${Math.round((data.expires_in || 0) / 3600)}h`);
  helixDebug.lastRefresh = new Date().toISOString();
  return currentToken;
}

async function ensureValidToken(clientId, clientSecret) {
  if (refreshToken && Date.now() >= tokenExpiresAt) {
    try {
      return await refreshUserToken(clientId, clientSecret, refreshToken);
    } catch (err) {
      lastError = "Token refresh: " + err.message;
      console.warn("[Helix]", lastError);
      return currentToken;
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

      // Registrar followers para el leaderboard de badges
      for (const f of data.data) {
        const login = f.user_login || f.user_name;
        const display = f.user_name || f.user_login;
        if (login) registerFollower(login, display);
      }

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

async function scanAllFollowers(clientId, token, broadcasterId) {
  let cursor = null;
  let total = 0;
  const maxPages = 10; // hasta ~1000 followers
  for (let page = 0; page < maxPages; page++) {
    try {
      let url = `https://api.twitch.tv/helix/channels/followers?broadcaster_id=${broadcasterId}&first=100`;
      if (cursor) url += `&after=${cursor}`;
      const res = await fetch(url, {
        headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
      });
      if (!res.ok) break;
      const data = await res.json();
      if (!data.data || data.data.length === 0) break;
      for (const f of data.data) {
        const login = f.user_login || f.user_name;
        const display = f.user_name || login;
        if (login) registerFollower(login, display);
        total++;
      }
      cursor = data.pagination?.cursor;
      if (!cursor) break;
    } catch (err) {
      console.warn("[Followers scan]", err.message);
      break;
    }
  }
  if (total > 0) console.log(`[Followers] Escaneados ${total} followers para leaderboard`);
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

function addNewBadge(b) {
  const key = badgeKey(b);
  recentNewBadges = recentNewBadges.filter(x => x.slug !== key);
  recentNewBadges.unshift({
    name: b.name,
    icon: b.image || "",
    slug: key,
    at: new Date().toISOString()
  });
  if (recentNewBadges.length > MAX_NEW_BADGES) recentNewBadges.length = MAX_NEW_BADGES;

  pushEvent({
    type: "active",
    name: b.name,
    icon: b.image || ""
  });

  console.log(`[Events] Nueva insignia activa: ${b.name} (${key})`);
}

async function refreshBadges() {
  try {
    const badges = await fetchBadgesMerged(true);
    const active = badges.filter(b => b.status === "active");
    const upcoming = badges.filter(b => b.status === "upcoming");

    const watch = active.filter(isWatch);
    const subTicket = active.filter(isSubOrTicket);

    currentWatch = watch.slice(-8).reverse().map(b => ({ name: b.name }));
    currentSubTicket = subTicket.slice(-8).reverse().map(b => ({ name: b.name }));
    currentUpcoming = upcoming.slice(-6).reverse().map(b => ({ name: b.name }));

    const relevant = [...active, ...upcoming];

    if (!badgesBootstrapped) {
      // Registrar todo
      for (const b of relevant) {
        const key = badgeKey(b);
        if (key) badgeStatus.set(key, b.status);
      }

      // En el arranque: mostrar las activas marcadas isNew o que empezaron en las últimas RECENT_HOURS
      const recent = active
        .filter(b => b.isNew || startedRecently(b))
        .sort((a, b) => (b.startsAt?.getTime() || 0) - (a.startsAt?.getTime() || 0))
        .slice(0, MAX_NEW_BADGES);

      // Las más nuevas primero
      recent.reverse().forEach(addNewBadge);

      badgesBootstrapped = true;
      console.log(`[Events] Bootstrap: ${badgeStatus.size} registradas, ${recentNewBadges.length} nuevas mostradas`);
      return;
    }

    for (const b of relevant) {
      const key = badgeKey(b);
      if (!key) continue;

      const prev = badgeStatus.get(key);
      const nowActive = b.status === "active";

      // Disparar cuando pasa a active (desde upcoming, inactive o nuevo)
      if (nowActive && prev !== "active") {
        addNewBadge(b);
      }

      badgeStatus.set(key, b.status);
    }
  } catch (err) {
    lastError = err.message;
    console.warn("[Events] Error refreshBadges:", err.message);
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
      badgesTracked: badgeStatus.size,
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
    const limit = Math.min(Number(req.query.limit) || 25, 25);
    // Solo badges (followers). Días y actividad desactivados.
    res.json({
      type: "badges",
      leaderboard: getLeaderboard("badges", limit),
      stats: getStats(),
      updatedAt: new Date().toISOString(),
    });
  });

  app.get("/api/rank", (req, res) => {
    const user = (req.query.user || "").toString().trim();
    if (!user) return res.status(400).json({ error: "missing user" });
    const rank = getUserRank(user);
    res.json({
      user,
      rank,
      updatedAt: new Date().toISOString(),
    });
  });

  app.get("/health", (req, res) => res.json({ ok: true }));
  app.get("/debug", async (req, res) => {
    const badges = await fetchBadgesMerged(true).catch(() => []);
    res.json({
      env: { hasClientId: !!clientId, hasClientSecret: !!clientSecret, hasUserToken: !!userToken, hasRefreshToken: !!refreshToken, channel, port },
      helix: helixDebug,
      tokenExpiresInMin: tokenExpiresAt ? Math.round((tokenExpiresAt - Date.now()) / 60000) : null,
      badgesLoaded: badges.length,
      badgesTracked: badgeStatus.size,
      badgesBootstrapped,
      watchNow: currentWatch.length,
      subTicketNow: currentSubTicket.length,
      upcomingNow: currentUpcoming.length,
      newBadgesNow: recentNewBadges.length,
      recentNew: recentNewBadges.slice(0, 3),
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

  // Escaneo completo de followers cada 45 min para alimentar el leaderboard
  const fullScan = async () => {
    const token = await ensureValidToken(clientId, clientSecret);
    if (!token) return;
    await scanAllFollowers(clientId, token, broadcasterId);
  };
  setTimeout(() => fullScan().catch(e => console.warn("[fullScan]", e.message)), 15_000);
  setInterval(() => fullScan().catch(e => console.warn("[fullScan]", e.message)), 45 * 60 * 1000);
}
