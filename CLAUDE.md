# Jarvis — notas para Claude

Lo general está en el [README](README.md) y en `docs/`. Aquí, lo que conviene tener delante al
trabajar en este repositorio.

## LEY: por WhatsApp no se envía nada

Es un contrato con el dueño de la cuenta ([ADR-011](docs/adr/0011-whatsapp-solo-lectura.md)) y obliga a cualquier
agente que trabaje aquí:

- **Prohibido enviar**: mensajes, reacciones, «leído», presencia, llamadas, cambios en grupos o perfil. Sólo leer y
  bajar un fichero cuando alguien lo pide.
- **No tocar la lista de `apps/core/src/whatsapp/law.ts`** ni hablar con el motor por fuera de la puerta —tampoco con
  `docker exec` o `curl` para probar— sin permiso expreso del usuario, pedido para eso.
- Ni un mensaje, nombre, número o código real en código, pruebas, capturas ni commits.

## Alertas

Jarvis tiene una bandeja de alertas que llegan como notificación al teléfono del usuario
([docs/alerts.md](docs/alerts.md)). Dos formas de usarla:

- **Desde el código del core**: `services.alerts.notify({ title, body, importance, link, origin:
  { kind: 'jarvis', host, app } })`. No espera al envío push ni lanza: es para avisar de algo que
  pasa dentro de Jarvis sin estorbarlo. Ejemplos en `apps/core/src/alerts/watch.ts`.
- **Desde fuera** (scripts, crons, otros Claude): `POST /api/alerts` con `Authorization: Bearer
  <clave>`, o `bin/jarvis-alert "título" "cuerpo"`.

**La clave no está en este fichero porque el repositorio es público.** Está en `CLAUDE.local.md`
(ignorado por git), en `~/.claude/CLAUDE.md` y en `~/.config/jarvis/alerts.env` de esta máquina, y
en `deploy/.env` de zeus. Nunca escribirla en un fichero versionado, en un commit ni en un test.

## Ver un vídeo o escuchar un audio

Contrato `MEDIA-01` ([docs/media.md](docs/media.md)): se le pasa a GPT-6.3 Astra, que lo hace mejor, y devuelve una
carpeta con informe, transcripción y fotogramas. Dentro de un trabajo de Jarvis, la herramienta `ver_medio`; en una
terminal, `skills/jarvis-media/jarvis-media fichero "qué hace falta"`.

## Desplegar

Producción vive en zeus como usuario `zeus`; el modo es `JARVIS_MODE=host-tls` y sin él se cae el
sitio. Copia con `bin/jarvis backup` antes de tocar nada. Desde la migración 20, volver al código
anterior exige restaurar esa copia.
