/**
 * Cliente de Twitch (tmi.js)
 * Solo responde a comandos. Sin anuncios automáticos en chat.
 * Sin consultas GQL de insignias de usuarios.
 */

import tmi from "tmi.js";
import { handleCommand } from "./commands.js";
import { recordChatActivity } from "./leaderboard.js";

let client = null;

export function startTwitch() {
  const username = process.env.TWITCH_USERNAME;
  const password = process.env.TWITCH_OAUTH;
  const channel = (process.env.TWITCH_CHANNEL || "alertadropsmx").toLowerCase();

  if (!username || !password) {
    console.warn("[Twitch] Faltan TWITCH_USERNAME o TWITCH_OAUTH. Twitch desactivado.");
    return null;
  }

  client = new tmi.Client({
    options: { debug: false },
    identity: {
      username,
      password,
    },
    channels: [channel],
  });

  client.on("connected", (addr, port) => {
    console.log(`[Twitch] Conectado a ${addr}:${port} → #${channel}`);
  });

  client.on("error", (err) => {
    console.error("[Twitch] Client error:", err.message || err);
  });

  client.on("message", async (chan, tags, message, self) => {
    if (self) return;

    const username = tags.username || tags["display-name"];
    const displayName = tags["display-name"] || username;

    // Actividad de chat desactivada por ahora (días/actividad off)
    // recordChatActivity(username, displayName);

    if (!message.startsWith("!")) return;

    const parts = message.trim().slice(1).split(/\s+/);
    const cmd = parts[0];
    const args = parts.slice(1);

    try {
      const result = await handleCommand(cmd, args, username);
      if (!result) return;

      let text = result.text;
      if (text.length > 480) {
        text = text.slice(0, 477) + "...";
      }
      await client.say(chan, text);
    } catch (err) {
      console.error("[Twitch] Error en comando:", err.message);
    }
  });

  client.on("disconnected", (reason) => {
    console.warn("[Twitch] Desconectado:", reason);
  });

  client.connect().catch((err) => {
    console.error("[Twitch] Error al conectar:", err.message);
  });

  console.log("[Twitch] Solo comandos. Anuncios automáticos desactivados.");

  return client;
}

export function stopTwitch() {
  if (client) {
    client.disconnect();
    client = null;
  }
}

export async function sendTwitchMessage(text) {
  if (!client) return;
  const channel = (process.env.TWITCH_CHANNEL || "alertadropsmx").toLowerCase();
  await client.say(`#${channel}`, text.slice(0, 480));
}
