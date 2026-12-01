/**
 * Twitch Helix + detección de nuevas insignias
 * Expone JSON categorizado para el monitor de 4 líneas
 */

import { fetchBadges } from "./sheet.js";

let lastFollowers = [];
let lastSubs = [];
let lastUpdate = null;
let recentEvents = [];
const MAX_EVENTS = 20;

const seenFollowers = new Set();
const seenSubs = new Set();
const seenBadges = new Set();

function pushEvent(event) {
  const key = `${event.type}|${event.name}`;
  if (recentEvents.some((e) => `${e.type}|${e.name}` === key)) return;
  recentEvents.unshift(event);
  if (recentEvents.length > MAX_EVENTS) recentEvents.length = MAX_EVENTS;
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

async function getUserId(clientId, token, login) {
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${login}`, {
    headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.data?.[0]?.id || null;
}

async function fetchFollowers(clientId, token, broadcasterId) {
  try {
    const res = await fetch(`https://api.twitch.tv/helix/channels/followers?broadcaster_id=${broadcasterId}&first=10`, {
      headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) { console.warn("[Helix] Followers no disponibles (falta user token con scope)"); return; }
    const data = await res.json();
    if (data.data) {
      lastFollowers = data.data.map((f) => ({ name: f.user_name || f.user_login }));
      const isFirst = seenFollowers.size === 0;
      for (const f of lastFollowers) {
        const key = f.name.toLowerCase();
        if (!seenFollowers.has(key)) {
          seenFollowers.add(key);
          if (isFirst || recentEvents.filter(e => e.type === "follower").length < 4) {
            pushEvent({ type: "follower", name: f.name });
          }
        }
      }
    }
  } catch (err) { console.warn("[Helix] Error followers:", err.message); }
}

async function fetchSubs(clientId, token, broadcasterId) {
  try {
    const res = await fetch(`https://api.twitch.tv/helix/subscriptions?broadcaster_id=${broadcasterId}&first=10`, {
      headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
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
  } catch (_) {}
}

let badgesBootstrapped = false;
async function checkNewBadges() {
  try {
    const badges = await fetchBadges(true);
    const active = badges.filter(b => b.status === "active");
    const upcoming = badges.filter(b => b.status === "upcoming");

    if (!badgesBootstrapped) {
      // Mostrar las últimas activas y próximas al arrancar
      active.slice(-4).reverse().forEach(b => pushEvent({ type: "active", name: b.name }));
      upcoming.slice(-3).reverse().forEach(b => pushEvent({ type: "upcoming", name: b.name }));
      active.forEach(b => seenBadges.add(b.slug || b.name.toLowerCase()));
      upcoming.forEach(b => seenBadges.add(b.slug || b.name.toLowerCase()));
      badgesBootstrapped = true;
      console.log(`[Events] Bootstrap: ${active.length} activas, ${upcoming.length} próximas`);
      return;
    }

    for (const b of [...active, ...upcoming]) {
      const key = b.slug || b.name.toLowerCase();
      if (!seenBadges.has(key)) {
        seenBadges.add(key);
        pushEvent({ type: b.status === "upcoming" ? "upcoming" : "active", name: b.name });
        console.log(`[Events] Nueva insignia (${b.status}): ${b.name}`);
      }
    }
  } catch (err) { console.warn("[Events] Error badges:", err.message); }
}

export function getEvents() {
  const byType = (type) => recentEvents.filter(e => e.type === type).map(e => ({ name: e.name }));
  return {
    subs: byType("sub").length ? byType("sub") : [{ name: "—" }],
    followers: byType("follower").length ? byType("follower") : [{ name: "—" }],
    active: byType("active").length ? byType("active") : [{ name: "—" }],
    upcoming: byType("upcoming").length ? byType("upcoming") : [{ name: "—" }],
    status: { followers: lastFollowers.length, subs: lastSubs.length, lastUpdate }
  };
}

export async function startEventsServer() {
  const clientId = process.env.TWITCH_CLIENT_ID;
  const clientSecret = process.env.TWITCH_CLIENT_SECRET;
  const userToken = process.env.TWITCH_USER_TOKEN;
  const channel = (process.env.TWITCH_CHANNEL || "alertadropsmx").toLowerCase();
  const port = Number(process.env.PORT) || Number(process.env.EVENTS_PORT) || 3001;

  const express = (await import("express")).default;
  const app = express();
  app.use((req, res, next) => { res.setHeader("Access-Control-Allow-Origin", "*"); next(); });
  app.get("/api/events", (req, res) => res.json(getEvents()));
  app.get("/health", (req, res) => res.json({ ok: true }));
  app.listen(port, "0.0.0.0", () => console.log(`[Events] :${port}/api/events`));

  const badgePoll = async () => { await checkNewBadges(); lastUpdate = new Date().toISOString(); };
  await badgePoll();
  setInterval(badgePoll, 60_000);

  if (!clientId) { console.warn("[Events] Sin TWITCH_CLIENT_ID — solo insignias"); return; }
  let token = userToken;
  if (!token && clientSecret) {
    try { token = await getAppToken(clientId, clientSecret); console.log("[Events] App token OK"); }
    catch (err) { console.warn("[Events] No token Helix"); return; }
  }
  if (!token) return;
  const broadcasterId = await getUserId(clientId, token, channel);
  if (!broadcasterId) { console.warn("[Events] No se resolvió user_id"); return; }

  const helixPoll = async () => {
    await fetchFollowers(clientId, token, broadcasterId);
    await fetchSubs(clientId, token, broadcasterId);
  };
  await helixPoll();
  setInterval(helixPoll, 60_000);
}
