/**
 * Leaderboard de insignias reales + días consecutivos + actividad
 * (basado en chat)
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = process.env.LEADERBOARD_PATH || path.join(__dirname, "..", "leaderboard.json");

const GQL_URL = "https://gql.twitch.tv/gql";
const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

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

function todayKey() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function yesterdayKey() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Registra actividad de chat (para días consecutivos y tiempo aproximado)
 */
export function recordChatActivity(username, displayName) {
  if (!username) return;
  const key = username.toLowerCase();
  const today = todayKey();
  const yday = yesterdayKey();

  const u = users[key] || {
    displayName: displayName || username,
    badgeCount: 0,
    badges: [],
    lastSeen: null,
    lastChecked: null,
    messages: 0,
    consecutiveDays: 0,
    lastActiveDay: null,
    totalMinutes: 0,
    lastMessageAt: null,
  };

  u.displayName = displayName || u.displayName;
  u.messages = (u.messages || 0) + 1;
  u.lastSeen = new Date().toISOString();

  // Días consecutivos
  if (u.lastActiveDay !== today) {
    if (u.lastActiveDay === yday) {
      u.consecutiveDays = (u.consecutiveDays || 0) + 1;
    } else {
      u.consecutiveDays = 1;
    }
    u.lastActiveDay = today;
  }

  // Tiempo aproximado (si habla cada cierto tiempo, sumamos minutos)
  const now = Date.now();
  if (u.lastMessageAt) {
    const diffMin = (now - u.lastMessageAt) / 60000;
    if (diffMin > 1 && diffMin < 30) {
      u.totalMinutes = (u.totalMinutes || 0) + Math.min(Math.floor(diffMin), 10);
    }
  }
  u.lastMessageAt = now;

  users[key] = u;
  dirty = true;
}

async function fetchEarnedBadges(channelLogin, userLogin) {
  const query = {
    operationName: "ViewerCard",
    variables: { channelLogin, userLogin },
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
  return json?.data?.channelViewer?.earnedBadges || [];
}

function shouldCheck(username) {
  const u = users[username.toLowerCase()];
  if (!u || !u.lastChecked) return true;
  const hours = (Date.now() - new Date(u.lastChecked).getTime()) / 36e5;
  return hours > 6;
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
        consecutiveDays: 0,
        lastActiveDay: null,
        totalMinutes: 0,
        lastMessageAt: null,
      };

      existing.displayName = displayName || existing.displayName;
      existing.badges = badges.map((b) => `${b.setID}/${b.version}`);
      existing.badgeCount = count;
      existing.lastChecked = new Date().toISOString();
      existing.lastSeen = new Date().toISOString();

      users[key] = existing;
      dirty = true;
      console.log(`[Leaderboard] ${existing.displayName} → ${count} badges`);
    } catch (err) {
      console.warn(`[Leaderboard] Error GQL ${username}:`, err.message);
    }

    await new Promise((r) => setTimeout(r, 2500));
  }

  processing = false;
}

export function queueUser(username, displayName, channel = process.env.TWITCH_CHANNEL || "alertadropsmx") {
  if (!username) return;
  const key = username.toLowerCase();
  if (queue.some((q) => q.username.toLowerCase() === key)) return;
  queue.push({ username, displayName, channel });
  processQueue();
}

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

    if (!res.ok) break;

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

function formatMinutes(mins) {
  if (!mins) return "0m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function getLeaderboard(type = "badges", limit = 15) {
  const list = Object.values(users);

  if (type === "days") {
    return list
      .filter((u) => u.consecutiveDays > 0)
      .sort((a, b) => b.consecutiveDays - a.consecutiveDays)
      .slice(0, limit)
      .map((u, i) => ({
        rank: i + 1,
        username: u.displayName,
        value: u.consecutiveDays,
        label: `${u.consecutiveDays} días`,
      }));
  }

  if (type === "activity") {
    return list
      .filter((u) => u.totalMinutes > 0)
      .sort((a, b) => b.totalMinutes - a.totalMinutes)
      .slice(0, limit)
      .map((u, i) => ({
        rank: i + 1,
        username: u.displayName,
        value: u.totalMinutes,
        label: formatMinutes(u.totalMinutes),
      }));
  }

  // default: badges
  return list
    .filter((u) => u.badgeCount > 0)
    .sort((a, b) => b.badgeCount - a.badgeCount)
    .slice(0, limit)
    .map((u, i) => ({
      rank: i + 1,
      username: u.displayName,
      value: u.badgeCount,
      label: `${u.badgeCount}`,
      badges: u.badges || [],
    }));
}

export function getStats() {
  const list = Object.values(users);
  return {
    totalUsers: list.length,
    usersWithBadges: list.filter((u) => u.badgeCount > 0).length,
    usersWithDays: list.filter((u) => u.consecutiveDays > 0).length,
    queueLength: queue.length,
  };
}

load();
