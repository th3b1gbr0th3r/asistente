---
id: "POST-004"
number: 4
date: "2026-12-10"
published_at: "2026-12-10T18:07:51.517Z"
channel: "linkedin"
visibility: "PUBLIC"
draft_id: "LI-4CEB"
format: "vídeo MP4"
title: "Historia real + vídeo MP4 NARRADO (90s con voz en español): DBM Real Invest + Claude"
post_urn: "urn:li:ugcPost:7536854207249887232"
post_url: "https://www.linkedin.com/feed/update/urn:li:ugcPost:7536854207249887232/"
text_length: 2876
---

# POST-004 · Historia real + vídeo MP4 NARRADO (90s con voz en español): DBM Real Invest + Claude

- **Fecha:** 2026-12-10
- **Canal / Visibilidad:** linkedin (PUBLIC)
- **Formato:** vídeo MP4
- **Draft ID:** `LI-4CEB`
- **Enlace publicado:** https://www.linkedin.com/feed/update/urn:li:ugcPost:7536854207249887232/
- **Piezas adjuntas:** LI-4CEB-video.mp4

## Estrategia y ángulo

Versión mejorada con narración en español de la historia real en primera persona ayudando a un amigo CTO (DBM Real Invest) con Claude, destacando libertad, tranquilidad y seguridad en producción.

## Cómo se creó este post (receta reutilizable)

1. Guion natural en español de España dividido en 5 escenas (historia → 5 agentes → GitHub Actions CI → VPS dedicado + backup → cierre de libertad y seguridad).
2. Síntesis de voz natural con Gemini 2.5 Flash TTS (`gemini-2.5-flash-preview-tts`, voz `Charon`), limpieza de silencios, `atempo=1.12` y normalización `loudnorm=I=-16`.
3. Renderizado Python Pillow + `ffmpeg` a 1080x1350 (24 fps, H.264 + AAC 48kHz estéreo, 90 s, 4,5 MB) con animaciones escaladas dinámicamente a la duración exacta de cada locución.
4. Publicación nativa vía LinkedIn `/rest/videos` + `/rest/posts`, reemplazo de la versión muda anterior (`LI-2D20`) y archivado automático en `docs/marketing/posts/`.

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

- Sincronizar dinámicamente la duración de cada escena con la pista de audio (`ffprobe`) elimina cualquier sensación de prisa y deja un acabado profesional de campaña.
- Plantilla 100% reutilizable para futuras piezas de vídeo vertical narrado en LinkedIn y WhatsApp.
- **Sustituido (`204`):** el cierre final original (*«diseñar mejores límites»*) resultó poco claro; reemplazado por `POST-006` (`LI-9566`) con cierre humano y directo sobre cómo la IA ayuda a resolver problemas reales y mejorar cada día.
