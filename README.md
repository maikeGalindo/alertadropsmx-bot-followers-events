# AlertaDropsMX Bot

Bot de **Twitch + Discord** para el canal AlertaDropsMX.

- Anuncia automáticamente insignias **activas** y las que **terminan pronto**
- Responde a comandos con información en vivo de la base de datos (Google Sheet)

---

## Comandos disponibles

| Comando | Descripción |
|---------|-------------|
| `!activas` / `!insignias` | Lista de insignias activas |
| `!expiran` / `!pronto` | Insignias que terminan en los próximos días |
| `!badge <nombre>` | Info detallada de una insignia |
| `!categoria <juego>` | Insignias activas de esa categoría |
| `!ayuda` | Muestra esta ayuda |

---

## Requisitos

- Node.js 18 o superior
- Cuenta de bot en Twitch (o usar la del canal)
- Bot de Discord creado en el [Developer Portal](https://discord.com/developers/applications)

---

## 1. Configurar Twitch

1. Entra a [twitchtokengenerator.com](https://twitchtokengenerator.com/) o usa el flujo de OAuth de Twitch.
2. Genera un token con scopes: `chat:read` + `chat:edit`.
3. Copia el token (empieza por `oauth:`).

En el `.env`:

```env
TWITCH_USERNAME=nombre_de_tu_bot
TWITCH_OAUTH=oauth:xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWITCH_CHANNEL=alertadropsmx
```

> El bot debe estar unido al canal (o ser moderador) para poder hablar.

---

## 2. Configurar Discord

1. Ve a [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.
2. En **Bot** → Create Bot → copia el **Token**.
3. Activa **Message Content Intent** (importante).
4. En **OAuth2 → URL Generator**:
   - Scopes: `bot`
   - Permissions: `Send Messages`, `Embed Links`, `Read Message History`
5. Abre el link generado e invita el bot a tu servidor.
6. Activa el modo desarrollador en Discord (Ajustes → Avanzado) y copia el **ID del canal** donde quieres los anuncios automáticos (clic derecho → Copiar ID).

En el `.env`:

```env
DISCORD_TOKEN=tu_token_aqui
DISCORD_CLIENT_ID=123456789012345678
DISCORD_ANNOUNCE_CHANNEL_ID=1234567890123456789
DISCORD_PREFIX=!
```

---

## 3. Instalación

```bash
cd alertadropsmx-bot
cp .env.example .env
# Edita .env con tus tokens

npm install
npm start
```

Para desarrollo (reinicia al cambiar código):

```bash
npm run dev
```

---

## 4. Variables de entorno (resumen)

| Variable | Descripción | Default |
|----------|-------------|---------|
| `TWITCH_USERNAME` | Usuario del bot de Twitch | — |
| `TWITCH_OAUTH` | Token OAuth (`oauth:...`) | — |
| `TWITCH_CHANNEL` | Canal donde habla el bot | `alertadropsmx` |
| `DISCORD_TOKEN` | Token del bot de Discord | — |
| `DISCORD_ANNOUNCE_CHANNEL_ID` | Canal de anuncios automáticos | — |
| `DISCORD_PREFIX` | Prefijo de comandos | `!` |
| `SHEET_CSV_URL` | URL del CSV del Google Sheet | (la del proyecto) |
| `REFRESH_MINUTES` | Cada cuántos minutos se refresca la base | `5` |
| `ANNOUNCE_HOURS` | Cada cuántas horas se hace anuncio automático | `2` |
| `EXPIRE_SOON_HOURS` | Horas para considerar “termina pronto” | `72` |
| `TWITCH_CLIENT_ID` | Client ID de la app Twitch | — |
| `TWITCH_CLIENT_SECRET` | Client Secret de la app Twitch | — |
| `TWITCH_USER_TOKEN` | User token inicial (opcional si usas refresh) | — |
| `TWITCH_REFRESH_TOKEN` | Refresh token (recomendado, no caduca cada 4h) | — |
| `EVENTS_PORT` | Puerto del servidor de eventos | `3001` o `PORT` |

---

## 6. Últimos followers, subs y nuevas insignias para el overlay

El bot expone un endpoint JSON con eventos recientes para el panel del monitor (typewriter) en el overlay.

Incluye:

- Nuevos **followers**
- Nuevos **subs** (normales y gift)
- **Nuevas insignias** detectadas automáticamente en el Google Sheet (las mismas que se publican en Discord)

### Token Helix que no caduca cada 4 horas

Los User Access Tokens duran ~4 horas. Para que el bot renueve automáticamente el token:

1. Crea una aplicación en [Twitch Developer Console](https://dev.twitch.tv/console/apps).
2. Genera un **User Access Token + Refresh Token** con los scopes:
   - `moderator:read:followers`
   - `channel:read:subscriptions`

   Puedes usar [twitchtokengenerator.com](https://twitchtokengenerator.com/) (selecciona Authorization Code flow) o la CLI de Twitch (`twitch token -u -s "moderator:read:followers channel:read:subscriptions"`).

3. Agrega a tu `.env` / variables de Railway:

```env
TWITCH_CLIENT_ID=tu_client_id
TWITCH_CLIENT_SECRET=tu_client_secret
TWITCH_REFRESH_TOKEN=tu_refresh_token_aqui
# TWITCH_USER_TOKEN=   ← opcional, el bot obtiene uno fresco al arrancar
EVENTS_PORT=3001
```

El bot renueva el access token automáticamente ~5 minutos antes de que expire. El refresh token no caduca (mientras no lo revoques).

4. Reinicia el bot. Verás en consola algo como:
   ```
   [Helix] Token inicial obtenido vía refresh token
   [Helix] Token renovado. Expira en ~4h
   [Events] :3001
   ```

5. En el overlay (OBS Browser Source) puedes pasar la URL:
   ```
   overlay.html?events=https://tu-servidor.com/api/events
   ```
   O si el bot corre en la misma máquina: `http://localhost:3001/api/events`

> **Nota:** El endpoint `/channels/followers` y `/subscriptions` requieren un **user token** del broadcaster (o moderador con los scopes correctos). Un App Access Token solo funciona para endpoints públicos. Las nuevas insignias se detectan desde el Sheet aunque no tengas token de Helix.

Cuando se agrega o activa una insignia nueva en el Google Sheet, el bot la detecta en el siguiente ciclo y la muestra en el monitor del overlay (además de poder anunciarla en Discord con los anuncios automáticos).

## Desplegar en Railway

1. Sube este repositorio a GitHub.
2. En [Railway](https://railway.app) → **New Project** → **Deploy from GitHub repo**.
3. Selecciona el repositorio.
4. En **Variables** agrega todas las de tu `.env` (incluyendo `TWITCH_REFRESH_TOKEN`).
5. Railway asigna automáticamente la variable `PORT`. El bot la usa para el servidor de eventos.
6. Una vez desplegado, Railway te da una URL pública (ej. `https://alertadropsmx-bot-production.up.railway.app`).

En el overlay usa:

```
overlay.html?events=https://TU-URL-DE-RAILWAY/api/events
```

> El endpoint `/api/events` debe ser accesible públicamente. Si Railway te pide generar un dominio, hazlo en Settings → Networking → Generate Domain.

---

## Estructura del proyecto

```
alertadropsmx-bot/
├── src/
│   ├── index.js      ← punto de entrada
│   ├── sheet.js      ← lectura del Google Sheet
│   ├── commands.js   ← lógica de comandos + anuncios
│   ├── twitch.js     ← cliente Twitch (tmi.js)
│   ├── discord.js    ← cliente Discord (discord.js)
│   └── events.js     ← servidor Helix + detección de insignias
├── .env.example
├── package.json
└── README.md
```

---

## Notas

- La base de datos es el **mismo Google Sheet** que usa el sitio y el overlay.
- El bot no necesita Google API Key: usa el CSV público.
- Si el Sheet no está actualizado, el bot tampoco lo estará (refresca cada 5 min por defecto).
- En Twitch los mensajes tienen límite de ~500 caracteres; el bot los recorta automáticamente.
- Con `TWITCH_REFRESH_TOKEN` el token Helix se renueva solo y no necesitas regenerarlo cada 4 horas.
