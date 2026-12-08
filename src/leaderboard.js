/**
 * Leaderboard local (días consecutivos + actividad de chat)
 * GQL de earnedBadges DESACTIVADO: no se consulta gql.twitch.tv
 * (API interna no documentada — riesgo de suspensión)
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = process.env.LEADERBOARD_PATH || path.join(__dirname, "..", "leaderboard.json");

let users = {};
let dirty = false;

function load() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      users = JSON.parse(fs.readFileSync(DATA_FILE, "utf-8"));
      console.log(`[Leaderboard] Cargados ${Object.keys(users).length} usuarios (sin GQL)`);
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

/**
 * Registra actividad de chat local (días consecutivos + tiempo).
 * No hace ninguna llamada a Twitch.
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

  users[key] = u;
  dirty = true;
}

/** No-op. Consultas GQL desactivadas. */
export function queueUser() {}

/** No-op. Seed desactivado. */
export async function seedFromFollowers() {
  console.log("[Leaderboard] Seed desactivado (GQL deshabilitado)");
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

  // badges: solo datos viejos, no se actualiza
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
    queueLength: 0,
    gqlDisabled: true,
  };
}

load();
console.log("[Leaderboard] GQL desactivado. Solo actividad local de chat.");
