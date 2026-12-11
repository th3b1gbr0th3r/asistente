---
id: "POST-006"
number: 6
date: "2026-12-10"
published_at: "2026-12-10T18:30:47.808Z"
channel: "linkedin"
visibility: "PUBLIC"
draft_id: "LI-9566"
format: "vídeo MP4"
title: "Historia real + vídeo MP4 narrado (cierre humano IA): DBM Real Invest + Claude"
post_urn: "urn:li:ugcPost:7536859980205895681"
post_url: "https://www.linkedin.com/feed/update/urn:li:ugcPost:7536859980205895681/"
text_length: 2901
---

# POST-006 · Historia real + vídeo MP4 narrado (cierre humano IA): DBM Real Invest + Claude

- **Fecha:** 2026-12-10
- **Canal / Visibilidad:** linkedin (PUBLIC)
- **Formato:** vídeo MP4
- **Draft ID:** `LI-9566`
- **Enlace publicado:** https://www.linkedin.com/feed/update/urn:li:ugcPost:7536859980205895681/
- **Piezas adjuntas:** LI-9566-video.mp4

## Estrategia y ángulo

Iteración final del vídeo MP4 narrado (91 s, voz en español `Charon`) con cierre positivo, humano y pro-ingeniería pensado para LinkedIn: *«para esto sirve de verdad la inteligencia artificial, para ayudarnos a resolver problemas reales y mejorar cómo trabajamos cada día»* (evitando cierres abstractos o mensajes que puedan sonar contra los programadores). Sustituye a `POST-004` (`LI-4CEB`, eliminado con `204`).

## Cómo se creó este post (receta reutilizable)

1. Regrabación selectiva solo de la Escena 5 con Gemini 2.5 Flash TTS (`gemini-2.5-flash-preview-tts`, voz `Charon`), manteniendo intactas las Escenas 1–4.
2. Actualización del texto de cierre en pantalla (`render_voiced_video.py`) y renderizado completo 1080×1350 (24 fps, H.264 + AAC 48kHz estéreo, 90,9 s, 4,77 MB) con verificación auditiva y visual del fotograma final.
3. Publicación nativa vía LinkedIn `/rest/videos` + `/rest/posts`, eliminación limpia de la versión anterior (`POST-004`, `204`) y envío del enlace directo por WhatsApp.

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

Lo que empezó echando una mano a un amigo me dejó una idea muy sencilla: para esto sirve de verdad la inteligencia artificial, para ayudarnos a resolver problemas reales y mejorar cómo trabajamos cada día.

Esto es 100 % real —ahora mismo le paso el vídeo para que se pase por aquí a contar qué locura es trabajar así—.

¿En qué problema real de tu día a día te está ayudando más la IA a mejorar?

---

Método y arquitectura documentados aquí (sin cookies ni rastreadores):
https://th3b1gbr0th3rit.github.io/

#DevOps #GitOps #AIAgents #ClaudeCode #CICD #SoftwareArchitecture
```

## Aprendizajes y notas reutilizables

- En LinkedIn el cierre final debe ser positivo, comprensible a la primera y constructivo con la comunidad técnica (nunca sonar a «no hacen falta programadores» ni quedarse en frases crípticas).
- El pipeline modular por escenas (`scene_1_clean.wav` .. `scene_5_clean.wav` + `render_voiced_video.py`) permite rehacer una sola escena en menos de 1 minuto sin repetir el resto del vídeo.
