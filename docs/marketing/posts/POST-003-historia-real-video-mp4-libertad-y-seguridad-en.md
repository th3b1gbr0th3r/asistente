---
id: "POST-003"
number: 3
date: "2026-12-10"
published_at: "2026-12-10T17:47:26.410Z"
channel: "linkedin"
visibility: "PUBLIC"
draft_id: "LI-2D20"
format: "vídeo MP4"
title: "Historia real + vídeo MP4: Libertad y seguridad en el CRM de DBM Real Invest con Claude"
post_urn: "urn:li:ugcPost:7536849069235818496"
post_url: "https://www.linkedin.com/feed/update/urn:li:ugcPost:7536849069235818496/"
text_length: 2876
---

# POST-003 · Historia real + vídeo MP4: Libertad y seguridad en el CRM de DBM Real Invest con Claude

- **Fecha:** 2026-12-10
- **Canal / Visibilidad:** linkedin (PUBLIC)
- **Formato:** vídeo MP4
- **Draft ID:** `LI-2D20`
- **Enlace publicado:** https://www.linkedin.com/feed/update/urn:li:ugcPost:7536849069235818496/
- **Piezas adjuntas:** LI-2D20-video.mp4 (vídeo vertical H.264 1080x1350, 27 s, 30 fps, 5 escenas animadas)

## Estrategia y ángulo

Storytelling auténtico en primera persona (ayudando a un amigo CTO de DBM Real Invest con Claude) unido a arquitectura DevOps profunda (5 ficheros `.claude/agents/*.md`, repo GitHub privado por cliente, `docker-build.yml`, Hard Backup Gate y VPS dedicado) y beneficio humano (libertad y seguridad en su CRM).

## Cómo se creó este post (receta reutilizable)

1. Redacción 100% en primera persona eliminando cualquier presentación corporativa: arranque con frase real («Ahora, con Claude, te lo puedo solucionar»).
2. Implementación de subida nativa de vídeo MP4 en `src/linkedin-client.js` (`/rest/videos` init → PUT chunked → finalize → poll AVAILABLE → `/rest/posts`).
3. Renderizado de vídeo vertical 1080x1350 a 30 fps en 5 escenas (Python Pillow + `ffmpeg` H.264 `yuv420p` + `faststart`), con inspección visual de los 5 fotogramas clave.
4. Publicación nativa con vídeo MP4 y envío automático del enlace directo por WhatsApp.

## Texto publicado

```text
𝗔𝗵𝗼𝗿𝗮, 𝗰𝗼𝗻 𝗖𝗹𝗮𝘂𝗱𝗲, 𝘁𝗲 𝗹𝗼 𝗽𝘂𝗲𝗱𝗼 𝘀𝗼𝗹𝘂𝗰𝗶𝗼𝗻𝗮𝗿.

Eso le dije a un buen amigo cuando me contó su problema.

Es el CTO de DBM Real Invest, una inmobiliaria con web pública y CRM propio. Tenían un cuello de botella real: el negocio pedía mejoras cada semana, no tenían un equipo de desarrollo detrás y tocar producción siempre daba respeto por el riesgo de romper algo.

Le propuse ayudarle. No con un chat con permisos de root, sino diseñándole un equipo IT virtual operando su repositorio privado de GitHub y su propio VPS.

Hoy está feliz: gestiona su CRM como quiere, pide las mejoras que necesita su negocio con total libertad y con la tranquilidad y seguridad de saber que cada cambio pasa pruebas, copia previa y vuelta atrás garantizada.

En el vídeo puedes ver la automatización completa en producción, operada por cinco agentes especializados (.claude/agents/) con mínimo privilegio:

→ 1. Entorno aislado: repositorio privado en GitHub, clon local independiente, memoria propia por agente (MEMORY.md) y su VPS dedicado.
→ 2. pmo.md (Orquestación): escucha solo correos autorizados del CTO (sonda IMAP solo lectura con lista blanca), registra el cambio en hoja-de-cambios.md y coordina al resto. No escribe código ni toca servidores; ante cualquier riesgo en datos, permisos o alcance, para y pide validación humana.
→ 3. devops.md (Código y Shift-Left): desarrolla en git worktree aislado sobre main, sin env, SSH ni git push. Pasa tsc --noEmit, jest y un stack Docker efímero local que se destruye al cerrar.
→ 4. sysops.md + GitHub Actions (CI/CD Zero-Trust): único agente con credenciales opacas (GIT_ASKPASS y SSH_ASKPASS, nunca leídas ni logueadas). Push limpio a main → docker-build.yml: test-api y typecheck, check-migrations en BD vacía contra SQL destructivo, Buildx con smoke test y push a GHCR.
→ 5. VPS en producción (Hard Gate): backup obligatorio previo y foto de imágenes para rollback. Después, rollout selectivo solo sobre api, web y admin —PostgreSQL 16, Redis y MinIO intactos—, docker logs y validación solo lectura (GET).
→ 6. adm.md y mkt.md (Documentación y UX): trazabilidad, privacidad y revisión visual antes de enviarle el informe final para su OK.

Un agente programa sin secretos. Otro despliega sin decidir negocio. Ninguno puede saltarse el backup ni el CI.

Lo que empezó echando una mano a un amigo me dejó una lección clara: la autonomía real de la IA en producción no nace de darle más permisos, sino de diseñar mejores límites.

Esto es 100 % real —ahora mismo le paso el vídeo para que se pase por aquí a contar qué locura es trabajar así—.

¿Qué puerta de control no dejarías pasar jamás sin bloqueo automático en tu flujo?

---

Método y arquitectura documentados aquí (sin cookies ni rastreadores):
https://th3b1gbr0th3rit.github.io/

#DevOps #GitOps #AIAgents #ClaudeCode #CICD #SoftwareArchitecture
```

## Aprendizajes y notas reutilizables

- El vídeo vertical MP4 de 5 escenas tuvo una acogida excelente, pero 27 s resultó algo rápido para leer todos los detalles técnicos.
- Mejora directa aplicada para la siguiente iteración (`LI-4CEB`): ritmo más pausado (~90 s) con narración natural en español (Gemini 2.5 Flash TTS, voz `Charon`) sincronizada escena por escena.
