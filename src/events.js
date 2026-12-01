/**
 * Twitch Helix + detección de nuevas insignias
 * Expone JSON para el Mac Monitor del overlay
 *
 * Eventos:
 *  - Nuevos followers
 *  - Nuevos subs (normales y gift)
 *  - Nuevas insignias detectadas en el Sheet (activas o próximas)
 */

import { fetchBadges, getActive } from "./sheet.js";

let lastFollowers = [];
let lastSubs = [];
let lastUpdate = null;

// Historial rodante de eventos para el typewriter del overlay
let recentEvents = [];
const MAX_EVENTS = 12;

// Para no repetir
const seenFollowers = new Set();
const seenSubs = new Set();
const seenBadges = new Set();

function pushEvent(event) {
  const key = `${event.text}|${event.name}`;
  if (recentEvents.some((e) => `${e.text}|${e.name}` === key)) return;
  recentEvents.unshift(event);
  if (recentEvents.length > MAX_EVENTS) recentEvents.length = MAX_EVENTS;
}

async function getAppToken(clientId, clientSecret) {
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "client_credentials",
    }),
  });
  if (!res.ok) throw new Error("No se pudo obtener App Token");
  const data = await res.json();
  return data.access_token;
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
    const res = await fetch(`https://api.twitch.tv/helix/channels/followers?broadcaster_id=${broadcasterId}&first=15`, {
      headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) { console.warn("[Helix] Followers no disponibles"); return; }
    const data = await res.json();
    if (data.data) {
      lastFollowers = data.data.map((f) => ({ type: "follower", name: f.user_name || f.user_login, at: f.followed_at }));
      const isFirst = seenFollowers.size === 0;
      for (const f of lastFollowers) {
        const key = `f:${f.name.toLowerCase()}`;
        if (!seenFollowers.has(key)) {
          seenFollowers.add(key);
          if (isFirst || recentEvents.length < 5) {
            pushEvent({ text: "Nuevo follower: ", name: f.name, cls: "name-cyan" });
          }
        }
      }
    }
  } catch (err) { console.warn("[Helix] Error followers:", err.message); }
}

async function fetchSubs(clientId, token, broadcasterId) {
  try {
    const res = await fetch(`https://api.twitch.tv/helix/subscriptions?broadcaster_id=${broadcasterId}&first=15`, {
      headers: { "Client-ID": clientId, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.data) {
      lastSubs = data.data.map((s) => ({ type: "sub", name: s.user_name || s.user_login, at: s.created_at || new Date().toISOString(), gifted: !!s.is_gift }));
      for (const s of lastSubs) {
        const key = `s:${s.name.toLowerCase()}:${s.gifted ? "g" : "n"}`;
        if (!seenSubs.has(key)) {
          seenSubs.add(key);
          pushEvent({ text: s.gifted ? "Nuevo sub (gift): " : "Nuevo sub: ", name: s.name, cls: "name-wine" });
        }
      }
    }
  } catch (err) {}
}

let badgesBootstrapped = false;
async function checkNewBadges() {
  try {
    const badges = await fetchBadges(true);
    const relevant = badges.filter((b) => b.status === "active" || b.status === "upcoming");
    if (!badgesBootstrapped) {
      relevant.forEach((b) => {
        const key = b.slug || b.name.toLowerCase().replace(/\s+/g, "-");
        seenBadges.add(key);
      });
      relevant.slice(-3).reverse().forEach((b) => {
        const isSub = (b.type || "").includes("sub");
        pushEvent({ text: isSub ? "Nueva insignia Sub: " : "Nueva insignia: ", name: b.name, cls: isSub ? "name-wine" : "name-cyan" });
      });
      badgesBootstrapped = true;
      return;
    }
    for (const b of relevant) {
      const key = b.slug || b.name.toLowerCase().replace(/\s+/g, "-");
      if (!seenBadges.has(key)) {
        seenBadges.add(key);
        const isSub = (b.type || "").includes("sub");
        pushEvent({ text: isSub ? "Nueva insignia Sub: " : "Nueva insignia: ", name: b.name, cls: isSub ? "name-wine" : "name-cyan" });
      }
    }
  } catch (err) { console.warn("[Events] Error badges:", err.message); }
}

export function getEvents() {
  const subs = recentEvents.filter(e => e.text && e.text.toLowerCase().includes("sub")).map(e => ({ name: e.name }));
  const followers = recentEvents.filter(e => e.text && e.text.toLowerCase().includes("follower")).map(e => ({ name: e.name }));
  const active = recentEvents.filter(e => e.text && e.text.toLowerCase().includes("insignia") && !e.text.toLowerCase().includes("próxima") && !e.text.toLowerCase().includes("proxima")).map(e => ({ name: e.name }));
  const upcoming = recentEvents.filter(e => e.text && (e.text.toLowerCase().includes("próxima") || e.text.toLowerCase().includes("proxima"))).map(e => ({ name: e.name }));
  return {
    events: recentEvents.slice(0, MAX_EVENTS),
    subs: subs.length ? subs : [{ name: "—" }],
    followers: followers.length ? followers : [{ name: "—" }],
    active: active.length ? active : [{ name: "—" }],
    upcoming: upcoming.length ? upcoming : [{ name: "—" }],
    status: getStatus()
  };
}

export function getStatus() {
  return { followers: lastFollowers.length, subs: lastSubs.length, badgesTracked: seenBadges.size, lastUpdate };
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
  app.get("/api/events", (req, res) => { res.json(getEvents()); });
  app.get("/health", (req, res) => res.json({ ok: true }));
  app.listen(port, "0.0.0.0", () => { console.log(`[Events] Servidor en :${port}/api/events`); });
  const badgePoll = async () => { await checkNewBadges(); lastUpdate = new Date().toISOString(); };
  await badgePoll();
  setInterval(badgePoll, 90_000);
  if (!clientId) { console.warn("[Events] Sin TWITCH_CLIENT_ID"); return; }
  let token = userToken;
  if (!token && clientSecret) {
    try { token = await getAppToken(clientId, clientSecret); } catch (err) { console.warn("[Events] No token Helix"); return; }
  }
  if (!token) return;
  const broadcasterId = await getUserId(clientId, token, channel);
  if (!broadcasterId) return;
  const helixPoll = async () => { await fetchFollowers(clientId, token, broadcasterId); await fetchSubs(clientId, token, broadcasterId); };
  await helixPoll();
  setInterval(helixPoll, 90_000);
}
