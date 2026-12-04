/**
 * Leaderboard de insignias reales (earnedBadges via GQL Viewer Card)
 * + cola lenta para no rate-limitear
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = process.env.LEADERBOARD_PATH || path.join(__dirname, "..", "leaderboard.json");

const GQL_URL = "https://gql.twitch.tv/gql";
const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko"; // public web client id

// Estructura: { username: { displayName, badgeCount, badges, lastSeen, lastChecked, messages } }
let users = {};
const queue = [];
let processing = false;

function load() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      users = JSON.parse(fs.readFileSync(DATA_FILE, "utf-8"));
      console.log(`[Leaderboard] Cargados ${Object.keys(users).length} usuarios`);
    }
  } catch (err) {
    console.warn("[Leaderboard] Error al cargar:", err.message);
    users = {};
  }
}

function save() {
  try {
    const dir = path.dirname(DATA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(users, null, 2));
  } catch (err) {
    console.error("[Leaderboard] Error al guardar:", err.message);
  }
}

let dirty = false;
setInterval(() => {
  if (dirty) {
    save();
    dirty = false;
  }
}, 30_000);
process.on("SIGINT", save);
process.on("SIGTERM", save);

/**
 * Consulta GQL ViewerCard para obtener earnedBadges
 */
async function fetchEarnedBadges(channelLogin, userLogin) {
  const query = {
    operationName: "ViewerCard",
    variables: {
      channelLogin,
      userLogin,
    },
    query: `query ViewerCard($channelLogin: String!, $userLogin: String!) {
      channelViewer(channelLogin: $channelLogin, userLogin: $userLogin) {
        earnedBadges { setID version }
      }
    }`,
  };

  const res = await fetch(GQL_URL, {
    method: "POST",
    headers: {
      "Client-ID": CLIENT_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(query),
  });

  if (!res.ok) throw new Error(`GQL ${res.status}`);
  const json = await res.json();
  const badges = json?.data?.channelViewer?.earnedBadges || [];
  return badges;
}

function shouldCheck(username) {
  const u = users[username.toLowerCase()];
  if (!u || !u.lastChecked) return true;
  const hours = (Date.now() - new Date(u.lastChecked).getTime()) / 36e5;
  return hours > 6; // no reconsultar antes de 6 horas
}

async function processQueue() {
  if (processing || queue.length === 0) return;
  processing = true;

  while (queue.length > 0) {
    const { username, displayName, channel } = queue.shift();
    if (!shouldCheck(username)) continue;

    try {
      const badges = await fetchEarnedBadges(channel, username);
      const count = badges.length;

      const key = username.toLowerCase();
      const existing = users[key] || {
        displayName: displayName || username,
        badgeCount: 0,
        badges: [],
        lastSeen: null,
        lastChecked: null,
        messages: 0,
      };

      existing.displayName = displayName || existing.displayName;
      existing.badges = badges.map((b) => `${b.setID}/${b.version}`);
      existing.badgeCount = count;
      existing.lastChecked = new Date().toISOString();
      existing.lastSeen = new Date().toISOString();

      users[key] = existing;
      dirty = true;

      console.log(`[Leaderboard] ${existing.displayName} → ${count} badges earned`);
    } catch (err) {
      console.warn(`[Leaderboard] Error GQL ${username}:`, err.message);
    }

    // Pausa anti-rate-limit
    await new Promise((r) => setTimeout(r, 2500));
  }

  processing = false;
}

/**
 * Encola un usuario para consulta real de badges
 */
export function queueUser(username, displayName, channel = process.env.TWITCH_CHANNEL || "alertadropsmx") {
  if (!username) return;
  const key = username.toLowerCase();
  if (queue.some((q) => q.username.toLowerCase() === key)) return;
  queue.push({ username, displayName, channel });
  processQueue();
}

/**
 * Seed con lista de followers (Helix)
 */
export async function seedFromFollowers(clientId, token, broadcasterId, max = 200) {
  console.log("[Leaderboard] Iniciando seed de followers...");
  let cursor = null;
  let total = 0;

  while (total < max) {
    const url = new URL("https://api.twitch.tv/helix/channels/followers");
    url.searchParams.set("broadcaster_id", broadcasterId);
    url.searchParams.set("first", "100");
    if (cursor) url.searchParams.set("after", cursor);

    const res = await fetch(url, {
      headers: {
        "Client-ID": clientId,
        Authorization: `Bearer ${token}`,
      },
    });

    if (!res.ok) {
      console.warn("[Leaderboard] No se pudieron obtener followers");
      break;
    }

    const data = await res.json();
    const list = data.data || [];
    for (const f of list) {
      if (total >= max) break;
      queueUser(f.user_login, f.user_name);
      total++;
    }

    cursor = data.pagination?.cursor;
    if (!cursor || list.length === 0) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  console.log(`[Leaderboard] Seed encolado: ${total} followers`);
}

export function getLeaderboard(limit = 15) {
  return Object.values(users)
    .filter((u) => u.badgeCount > 0)
    .sort((a, b) => b.badgeCount - a.badgeCount)
    .slice(0, limit)
    .map((u, i) => ({
      rank: i + 1,
      username: u.displayName,
      badgeCount: u.badgeCount,
      badges: u.badges || [],
      lastChecked: u.lastChecked,
    }));
}

export function getStats() {
  const list = Object.values(users);
  return {
    totalUsers: list.length,
    usersWithBadges: list.filter((u) => u.badgeCount > 0).length,
    queueLength: queue.length,
  };
}

load();
