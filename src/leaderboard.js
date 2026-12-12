/**
 * Leaderboard local (días consecutivos + actividad de chat)
 * + badge counts de peepebot.xyz solo para followers del canal
 * GQL de Twitch DESACTIVADO
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = process.env.LEADERBOARD_PATH || path.join(__dirname, "..", "leaderboard.json");

let users = {};
let dirty = false;

const PEEPE_BASE = "https://peepebot.xyz/api/v1/users";
const CHECK_INTERVAL_MS = 25_000; // un usuario cada ~25s para no abusar
const MIN_RECHECK_MS = 3.5 * 60 * 60 * 1000; // re-checkear cada 3.5h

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

setInterval(() => {
  if (dirty) {
    save();
    dirty = false;
  }
}, 30_000);
process.on("SIGINT", save);
process.on("SIGTERM", save);

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function yesterdayKey() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

function ensureUser(key, displayName) {
  if (!users[key]) {
    users[key] = {
      displayName: displayName || key,
      badgeCount: 0,
      badges: [],
      lastSeen: null,
      lastChecked: null,
      lastBadgeCheck: null,
      messages: 0,
      consecutiveDays: 0,
      lastActiveDay: null,
      totalMinutes: 0,
      lastMessageAt: null,
      isFollower: false,
      avatar: null,
      rarest: null,
      peepeRank: null,
    };
  }
  return users[key];
}

/**
 * Registra un follower del canal (desde Helix).
 * Solo estos aparecen en el leaderboard de insignias.
 */
export function registerFollower(login, displayName) {
  if (!login) return;
  const key = login.toLowerCase();
  const u = ensureUser(key, displayName);
  u.displayName = displayName || u.displayName;
  u.isFollower = true;
  u.lastSeen = u.lastSeen || new Date().toISOString();
  dirty = true;
}

/**
 * Registra actividad de chat local.
 */
export function recordChatActivity(username, displayName) {
  if (!username) return;
  const key = username.toLowerCase();
  const today = todayKey();
  const yday = yesterdayKey();

  const u = ensureUser(key, displayName);

  u.displayName = displayName || u.displayName;
  u.messages = (u.messages || 0) + 1;
  u.lastSeen = new Date().toISOString();

  if (u.lastActiveDay !== today) {
    if (u.lastActiveDay === yday) {
      u.consecutiveDays = (u.consecutiveDays || 0) + 1;
    } else {
      u.consecutiveDays = 1;
    }
    u.lastActiveDay = today;
  }

  const now = Date.now();
  if (u.lastMessageAt) {
    const diffMin = (now - u.lastMessageAt) / 60000;
    if (diffMin > 1 && diffMin < 30) {
      u.totalMinutes = (u.totalMinutes || 0) + Math.min(Math.floor(diffMin), 10);
    }
  }
  u.lastMessageAt = now;

  dirty = true;
}

/** No-op. GQL desactivado. */
export function queueUser() {}

/** No-op. */
export async function seedFromFollowers() {
  console.log("[Leaderboard] Seed vía registerFollower desde Helix");
}

async function fetchPeepeUser(login) {
  try {
    const res = await fetch(`${PEEPE_BASE}/${encodeURIComponent(login)}?lang=es`, {
      headers: { "User-Agent": "AlertaDropsMX-Bot/1.0 (personal)" },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) return null;
    return {
      total: data.total || 0,
      rank: data.rank || null,
      avatar: data.avatar || null,
      display: data.display || login,
      rarest: data.rarest ? {
        title: data.rarest.title,
        image: data.rarest.image_url,
        slug: data.rarest.slug,
      } : null,
    };
  } catch (err) {
    console.warn(`[Peepe] Error ${login}:`, err.message);
    return null;
  }
}

async function checkNextUser() {
  const now = Date.now();
  // Priorizar followers que no se han chequeado o hace mucho
  const candidates = Object.entries(users)
    .filter(([, u]) => u.isFollower)
    .map(([key, u]) => ({
      key,
      last: u.lastBadgeCheck ? new Date(u.lastBadgeCheck).getTime() : 0,
    }))
    .filter((c) => now - c.last > MIN_RECHECK_MS)
    .sort((a, b) => a.last - b.last);

  if (candidates.length === 0) return;

  const { key } = candidates[0];
  const info = await fetchPeepeUser(key);
  const u = users[key];
  if (!u) return;

  u.lastBadgeCheck = new Date().toISOString();
  if (info) {
    u.badgeCount = info.total;
    u.avatar = info.avatar;
    u.rarest = info.rarest;
    u.peepeRank = info.rank;
    if (info.display) u.displayName = info.display;
  }
  dirty = true;
}

// Arrancar el ciclo de actualización de badges
setInterval(() => {
  checkNextUser().catch((err) => console.warn("[Leaderboard] checkNext:", err.message));
}, CHECK_INTERVAL_MS);

function formatMinutes(mins) {
  if (!mins) return "0m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function getLeaderboard(type = "badges", limit = 25) {
  // Solo top de insignias (followers). Días y actividad desactivados por ahora.
  const list = Object.values(users);

  const max = Math.min(limit || 25, 25);

  return list
    .filter((u) => u.isFollower && (u.badgeCount || 0) > 0)
    .sort((a, b) => (b.badgeCount || 0) - (a.badgeCount || 0))
    .slice(0, max)
    .map((u, i) => ({
      rank: i + 1,
      username: u.displayName,
      value: u.badgeCount,
      badgeCount: u.badgeCount,
      label: `${u.badgeCount}`,
      avatar: u.avatar || null,
      rarest: u.rarest || null,
      peepeRank: u.peepeRank || null,
    }));
}

/**
 * Devuelve el puesto real de un usuario entre todos los followers con badges,
 * aunque no esté en el top 25.
 */
export function getUserRank(login) {
  if (!login) return null;
  const key = login.toLowerCase().replace(/^@/, "");

  const ranked = Object.entries(users)
    .filter(([, u]) => u.isFollower && (u.badgeCount || 0) > 0)
    .map(([k, u]) => ({ key: k, ...u }))
    .sort((a, b) => (b.badgeCount || 0) - (a.badgeCount || 0));

  const idx = ranked.findIndex((u) => u.key === key || (u.displayName || "").toLowerCase() === key);
  if (idx === -1) return null;

  const u = ranked[idx];
  return {
    rank: idx + 1,
    total: ranked.length,
    username: u.displayName,
    badgeCount: u.badgeCount,
    avatar: u.avatar || null,
    rarest: u.rarest || null,
  };
}

export function getStats() {
  const list = Object.values(users);
  const followers = list.filter((u) => u.isFollower);
  return {
    totalUsers: list.length,
    followersTracked: followers.length,
    usersWithBadges: followers.filter((u) => u.badgeCount > 0).length,
    usersWithDays: list.filter((u) => u.consecutiveDays > 0).length,
    queueLength: 0,
    gqlDisabled: true,
    source: "peepebot (followers only)",
  };
}

load();
console.log("[Leaderboard] GQL desactivado. Badges desde peepebot solo para followers.");
