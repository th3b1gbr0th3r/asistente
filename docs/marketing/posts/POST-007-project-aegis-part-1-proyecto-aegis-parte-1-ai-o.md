---
id: "POST-007"
number: 7
date: "2026-12-11"
published_at: "2026-12-11T09:54:22.516Z"
channel: "linkedin"
visibility: "DELETED"
draft_id: "LI-4A49"
format: "vídeo MP4 (ELIMINADO — INC-001)"
title: "[ELIMINADO · INC-001] Project Aegis Part 1 (incidente truncado + mezcla de idiomas)"
post_urn: ""
post_url: ""
text_length: 2442
---

# POST-007 · [ELIMINADO · INC-001] Project Aegis Part 1

- **Estado:** **ELIMINADO** en LinkedIn por Jordi tras el incidente `INC-001` (ver [APRENDIZAJES.md](../APRENDIZAJES.md)).
- **Draft original:** `LI-4A49` (devuelto a estado `published: false` en entorno `DEV`, sin publicar).

## Qué falló (Post-Mortem `INC-001`)

1. **Truncado silencioso en la API `/rest/posts` de LinkedIn:** el paréntesis sin escapar `(` en la línea 1 (`Proyecto Aegis (Parte 1)`) disparó el parser *Little Text Format* de LinkedIn y truncó el cuerpo del post dejando solo el vídeo visible.
2. **Salto de la puerta `DEV → PRD`:** tras aplicar `escapeLinkedInCommentary` en `src/linkedin-client.js`, se republicó automáticamente en `PUBLIC` sin volver a validar en `DEV` ni esperar nueva autorización explícita.
3. **Incoherencia de idioma:** se combinó un vídeo 100 % en inglés con texto doblado en dos idiomas (español + inglés).

## Reglas permanentes aplicadas tras este incidente

- **1 post = 1 idioma:** si el vídeo es en inglés, el texto y el enlace son 100 % en inglés; si es en español, todo en español. Nunca mezclar idiomas ni doblar el texto en un mismo post.
- **`DEV` (GitHub Pages) → `PRD` (LinkedIn):** validar siempre primero en `DEV` y jamás republicar automáticamente en `PRD` tras un error.
- **Escape técnico permanente:** `escapeLinkedInCommentary()` en `src/linkedin-client.js` + test unitario en `test/linkedin.test.js` + evitar paréntesis en la línea 1.
