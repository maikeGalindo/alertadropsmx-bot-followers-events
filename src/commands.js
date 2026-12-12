/**
 * Lógica de comandos compartida entre Twitch y Discord
 */

import {
  fetchBadges,
  getActive,
  getExpiringSoon,
  findBadge,
  getByCategory,
  formatTimeLeft,
} from "./sheet.js";

const MAX_LIST = 12;
const LEADERBOARD_API = "https://alertadropsmx-bot-followers-events-production.up.railway.app/api/leaderboard";

/**
 * Construye el texto de respuesta para un comando
 * @returns {{ text: string, embed?: object }}
 */
export async function handleCommand(cmd, args = [], username = null) {
  const badges = await fetchBadges();
  const command = cmd.toLowerCase().replace(/^!/, "");

  switch (command) {
    case "insignias":
    case "activas":
    case "badges":
      return listActive(badges);

    case "expiran":
    case "pronto":
    case "terminan":
    case "expiring":
      return listExpiring(badges);

    case "badge":
    case "insignia":
    case "info": {
      const query = args.join(" ");
      if (!query) {
        return {
          text: "Uso: !badge <nombre o slug>  |  Ejemplo: !badge pearl",
        };
      }
      return badgeInfo(badges, query);
    }

    case "categoria":
    case "category":
    case "juego": {
      const query = args.join(" ");
      if (!query) {
        return {
          text: "Uso: !categoria <nombre del juego>  |  Ejemplo: !categoria payday",
        };
      }
      return listByCategory(badges, query);
    }

    case "posicion":
    case "posición":
    case "ranking":
    case "top":
    case "tabla":
    case "lugar":
      return getPosition(username, args);

    case "ayuda":
    case "help":
    case "comandos":
      return helpText();

    default:
      return null;
  }
}

async function getPosition(username, args) {
  try {
    const target = (args[0] || username || "").toLowerCase().replace(/^@/, "");

    // Si no hay target, mostrar top 5
    if (!target) {
      const res = await fetch(LEADERBOARD_API + "?limit=25");
      if (!res.ok) throw new Error("API error");
      const data = await res.json();
      const board = data.leaderboard || [];
      if (board.length === 0) {
        return { text: "Aún no hay datos en el top. Los followers se van actualizando poco a poco." };
      }
      const top = board.slice(0, 5).map((u, i) => `${i + 1}. ${u.username} — ${u.badgeCount}`).join(" | ");
      return { text: `🏆 Top followers: ${top}` };
    }

    // Buscar puesto real (aunque no esté en top 25)
    const rankUrl = LEADERBOARD_API.replace("/api/leaderboard", "/api/rank") + "?user=" + encodeURIComponent(target);
    const res = await fetch(rankUrl);
    if (!res.ok) throw new Error("rank API error");
    const data = await res.json();
    const info = data.rank;

    if (!info) {
      return {
        text: `@${target} aún no tiene datos de insignias (o no es follower / no se ha actualizado).`,
      };
    }

    const pos = info.rank;
    const medal = pos === 1 ? "👑" : pos === 2 ? "🥈" : pos === 3 ? "🥉" : `#${pos}`;
    const total = info.total ? ` de ${info.total}` : "";

    return {
      text: `${medal} @${info.username} está en el puesto ${pos}${total} del canal con ${info.badgeCount} insignias.`,
    };
  } catch (err) {
    return { text: "No pude consultar la tabla en este momento. Intenta de nuevo en un rato." };
  }
}

function listActive(badges) {
  const active = getActive(badges);
  if (active.length === 0) {
    return { text: "No hay insignias activas en este momento." };
  }

  const list = active
    .slice(0, MAX_LIST)
    .map((b) => {
      const left = formatTimeLeft(b.endsAt);
      const type = b.type === "sub" ? "Sub" : "Watch";
      return `• ${b.name} (${type}) – ${left}`;
    })
    .join("\n");

  const extra =
    active.length > MAX_LIST
      ? `\n… y ${active.length - MAX_LIST} más. Usa !badge <nombre> para detalles.`
      : "";

  return {
    text: `🎖️ Insignias activas (${active.length}):\n${list}${extra}`,
    embed: {
      title: `🎖️ Insignias activas (${active.length})`,
      description: list + extra,
      color: 0x00f0ff,
    },
  };
}

function listExpiring(badges) {
  const soon = getExpiringSoon(badges);
  if (soon.length === 0) {
    return {
      text: "Ninguna insignia activa termina en los próximos días. ¡Todo tranquilo!",
    };
  }

  soon.sort((a, b) => (a.endsAt?.getTime() || 0) - (b.endsAt?.getTime() || 0));

  const list = soon
    .slice(0, MAX_LIST)
    .map((b) => {
      const left = formatTimeLeft(b.endsAt);
      return `⚠️ ${b.name} – queda ${left}`;
    })
    .join("\n");

  return {
    text: `⏰ Terminan pronto (${soon.length}):\n${list}`,
    embed: {
      title: `⏰ Terminan pronto (${soon.length})`,
      description: list,
      color: 0xff6b00,
    },
  };
}

function badgeInfo(badges, query) {
  const b = findBadge(badges, query);
  if (!b) {
    return {
      text: `No encontré ninguna insignia que coincida con "${query}". Prueba con el nombre o el slug.`,
    };
  }

  const statusEmoji = b.status === "active" ? "🟢" : "🔴";
  const typeLabel = b.type === "sub" ? "Suscripción / Regalo" : "Tiempo visto";
  const left = formatTimeLeft(b.endsAt);
  const starts = b.startsAt
    ? b.startsAt.toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Mexico_City" })
    : "—";
  const ends = b.endsAt
    ? b.endsAt.toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Mexico_City" })
    : "—";

  const text = [
    `${statusEmoji} **${b.name}**`,
    `Estado: ${b.status} | Tipo: ${typeLabel}`,
    `Categoría: ${b.category || "—"}`,
    `Cómo: ${b.claimMethod || "—"}`,
    `Inicio: ${starts} | Fin: ${ends} (${left})`,
  ].join("\n");

  return {
    text,
    embed: {
      title: b.name,
      description: b.notes || b.claimMethod || "",
      color: b.status === "active" ? 0x00f0ff : 0x666666,
      thumbnail: b.image ? { url: b.image } : undefined,
      fields: [
        { name: "Estado", value: `${statusEmoji} ${b.status}`, inline: true },
        { name: "Tipo", value: typeLabel, inline: true },
        { name: "Categoría", value: b.category || "—", inline: true },
        { name: "Cómo conseguirla", value: b.claimMethod || "—", inline: false },
        { name: "Inicio", value: starts, inline: true },
        { name: "Fin", value: `${ends}\n(${left})`, inline: true },
      ],
      footer: { text: `slug: ${b.slug}` },
    },
  };
}

function listByCategory(badges, category) {
  const list = getByCategory(badges, category);
  if (list.length === 0) {
    return {
      text: `No hay insignias activas en la categoría "${category}".`,
    };
  }

  const text = list
    .map((b) => `• ${b.name} – ${formatTimeLeft(b.endsAt)}`)
    .join("\n");

  return {
    text: `🎮 ${category} – ${list.length} activa(s):\n${text}`,
    embed: {
      title: `🎮 ${category}`,
      description: text,
      color: 0x3b82f6,
    },
  };
}

function helpText() {
  const text = [
    "📋 Comandos de AlertaDropsMX:",
    "!activas / !insignias  → Lista de insignias activas",
    "!expiran / !pronto     → Las que terminan pronto",
    "!badge <nombre>        → Info detallada de una insignia",
    "!categoria <juego>     → Insignias de una categoría",
    "!top / !posicion     → Tu puesto en el top de followers del canal",
    "!ayuda                 → Este mensaje",
  ].join("\n");

  return {
    text,
    embed: {
      title: "📋 Comandos de AlertaDropsMX",
      description: text.replace(/📋 Comandos de AlertaDropsMX:\n/, ""),
      color: 0x00f0ff,
    },
  };
}

/**
 * Texto de anuncio automático (para cron)
 */
export async function buildAnnouncement() {
  const badges = await fetchBadges(true);
  const active = getActive(badges);
  const soon = getExpiringSoon(badges);

  let text = `🎖️ **AlertaDropsMX** – Resumen de insignias\n`;
  text += `Activas: **${active.length}**`;

  if (soon.length > 0) {
    text += ` | Terminan pronto: **${soon.length}**\n\n`;
    soon
      .sort((a, b) => (a.endsAt?.getTime() || 0) - (b.endsAt?.getTime() || 0))
      .slice(0, 6)
      .forEach((b) => {
        text += `⚠️ ${b.name} – queda ${formatTimeLeft(b.endsAt)}\n`;
      });
  } else {
    text += `\nNinguna termina en los próximos días.`;
  }

  text += `\nUsa !activas o !badge <nombre> para más info.`;

  return {
    text,
    embed: {
      title: "🎖️ Resumen de insignias",
      description: text,
      color: soon.length > 0 ? 0xff6b00 : 0x00f0ff,
      footer: { text: "AlertaDropsMX Bot" },
      timestamp: new Date().toISOString(),
    },
  };
}
