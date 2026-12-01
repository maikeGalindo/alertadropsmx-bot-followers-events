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
  // Evitar duplicados muy cercanos
  const key = `${event.text}|${event.name}`;
  if (recentEvents.some((e) => `${e.text}|${e.name}` === key)) return;

  recentEvents.unshift(event);
  if (recentEvents.length > MAX_EVENTS) {
    recentEvents.length = MAX_EVENTS;
  }
}

/**
 * Obtiene un App Access Token (Client Credentials)
 */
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

/**
 * Obtiene el user_id del canal
 */
async function getUserId(clientId, token, login) {
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${login}`, {
    headers: {
      "Client-ID": clientId,
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.data?.[0]?.id || null;
}

/**
 * Poll de followers recientes
 */
async function fetchFollowers(clientId, token, broadcasterId) {
  try {
    const res = await fetch(
      `https://api.twitch.tv/helix/channels/followers?broadcaster_id=${broadcasterId}&first=15`,
      {
        headers: {
          "Client-ID": clientId,
          Authorization: `Bearer ${token}`,
        },
      }
    );
    if (!res.ok) {
      console.warn("[Helix] Followers no disponibles (token sin scope o permisos)");
      return;
    }
    const data = await res.json();
    if (data.data) {
      lastFollowers = data.data.map((f) => ({
        type: "follower",
        name: f.user_name || f.user_login,
        at: f.followed_at,
      }));

      // En la primera carga o si aún no hay eventos, mostrar los más recientes
      const isFirst = seenFollowers.size === 0;
      for (const f of lastFollowers) {
        const key = `f:${f.name.toLowerCase()}`;
        if (!seenFollowers.has(key)) {
          seenFollowers.add(key);
          if (isFirst || recentEvents.length < 5) {
            pushEvent({
              text: "Nuevo follower: ",
              name: f.name,
              cls: "name-cyan",
            });
          }
        }
      }
      // Si es la primera vez, aseguramos que al menos los 5 más recientes estén
      if (isFirst && recentEvents.length === 0) {
        lastFollowers.slice(0, 5).forEach((f) => {
          pushEvent({
            text: "Nuevo follower: ",
            name: f.name,
            cls: "name-cyan",
          });
        });
      }
    }
  } catch (err) {
    console.warn("[Helix] Error followers:", err.message);
  }
}

/**
 * Poll de subs recientes
 */
async function fetchSubs(clientId, token, broadcasterId) {
  try {
    const res = await fetch(
      `https://api.twitch.tv/helix/subscriptions?broadcaster_id=${broadcasterId}&first=15`,
      {
        headers: {
          "Client-ID": clientId,
          Authorization: `Bearer ${token}`,
        },
      }
    );
    if (!res.ok) return;
    const data = await res.json();
    if (data.data) {
      lastSubs = data.data.map((s) => ({
        type: "sub",
        name: s.user_name || s.user_login,
        at: s.created_at || new Date().toISOString(),
        gifted: !!s.is_gift,
      }));

      for (const s of lastSubs) {
        const key = `s:${s.name.toLowerCase()}:${s.gifted ? "g" : "n"}`;
        if (!seenSubs.has(key)) {
          seenSubs.add(key);
          pushEvent({
            text: s.gifted ? "Nuevo sub (gift): " : "Nuevo sub: ",
            name: s.name,
            cls: "name-wine",
          });
        }
      }
    }
  } catch (err) {
    // silencioso si no hay permisos
  }
}

/**
 * Detecta nuevas insignias en el Sheet
 */
let badgesBootstrapped = false;

async function checkNewBadges() {
  try {
    const badges = await fetchBadges(true); // forzar refresh
    const relevant = badges.filter(
      (b) => b.status === "active" || b.status === "upcoming"
    );

    if (!badgesBootstrapped) {
      // Primera carga: registrar todas y mostrar las 3 más recientes
      relevant.forEach((b) => {
        const key = b.slug || b.name.toLowerCase().replace(/\s+/g, "-");
        seenBadges.add(key);
      });
      // Mostrar las últimas 3 como "recientes"
      relevant.slice(-3).reverse().forEach((b) => {
        const isSub = (b.type || "").includes("sub");
        pushEvent({
          text: isSub ? "Nueva insignia Sub: " : "Nueva insignia: ",
          name: b.name,
          cls: isSub ? "name-wine" : "name-cyan",
        });
      });
      badgesBootstrapped = true;
      console.log(`[Events] Bootstrap: ${seenBadges.size} insignias, mostrando últimas`);
      return;
    }

    for (const b of relevant) {
      const key = b.slug || b.name.toLowerCase().replace(/\s+/g, "-");
      if (!seenBadges.has(key)) {
        seenBadges.add(key);
        const isSub = (b.type || "").includes("sub");
        pushEvent({
          text: isSub ? "Nueva insignia Sub: " : "Nueva insignia: ",
          name: b.name,
          cls: isSub ? "name-wine" : "name-cyan",
        });
        console.log(`[Events] Nueva insignia detectada: ${b.name}`);
      }
    }
  } catch (err) {
    console.warn("[Events] Error al revisar nuevas insignias:", err.message);
  }
}

export function getEvents() {
  // Si aún no hay eventos reales, devolver un placeholder amigable
  if (recentEvents.length === 0) {
    return [
      { text: "Monitoreando ", name: "followers y subs...", cls: "name-cyan" },
    ];
  }
  return recentEvents.slice(0, MAX_EVENTS);
}

export function getStatus() {
  return {
    followers: lastFollowers.length,
    subs: lastSubs.length,
    badgesTracked: seenBadges.size,
    lastUpdate,
  };
}

/**
 * Inicia el polling y el servidor Express
 */
export async function startEventsServer() {
  const clientId = process.env.TWITCH_CLIENT_ID;
  const clientSecret = process.env.TWITCH_CLIENT_SECRET;
  const userToken = process.env.TWITCH_USER_TOKEN; // opcional, mejor para followers/subs
  const channel = (process.env.TWITCH_CHANNEL || "alertadropsmx").toLowerCase();
  const port = Number(process.env.PORT) || Number(process.env.EVENTS_PORT) || 3001;

  // Siempre arrancar el servidor y el chequeo de nuevas insignias
  // (aunque no haya token de Helix)
  const express = (await import("express")).default;
  const app = express();
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    next();
  });
  app.get("/api/events", (req, res) => {
    res.json({ events: getEvents(), status: getStatus() });
  });
  app.get("/health", (req, res) => res.json({ ok: true }));

  app.listen(port, "0.0.0.0", () => {
    console.log(`[Events] Servidor de eventos en http://0.0.0.0:${port}/api/events`);
  });

  // Chequeo de nuevas insignias siempre activo (cada 90s)
  const badgePoll = async () => {
    await checkNewBadges();
    lastUpdate = new Date().toISOString();
  };
  await badgePoll();
  setInterval(badgePoll, 90_000);

  // Helix (followers / subs) solo si hay credenciales
  if (!clientId) {
    console.warn("[Events] Falta TWITCH_CLIENT_ID. Solo se detectarán nuevas insignias.");
    return;
  }

  let token = userToken;
  if (!token && clientSecret) {
    try {
      token = await getAppToken(clientId, clientSecret);
      console.log("[Events] App Access Token obtenido");
    } catch (err) {
      console.warn("[Events] No se pudo obtener token Helix:", err.message);
      return;
    }
  }

  if (!token) {
    console.warn("[Events] Sin token Helix. Solo nuevas insignias.");
    return;
  }

  const broadcasterId = await getUserId(clientId, token, channel);
  if (!broadcasterId) {
    console.warn("[Events] No se pudo resolver el user_id del canal");
    return;
  }

  // Polling de followers y subs cada 90s
  const helixPoll = async () => {
    await fetchFollowers(clientId, token, broadcasterId);
    await fetchSubs(clientId, token, broadcasterId);
  };
  await helixPoll();
  setInterval(helixPoll, 90_000);
}
