---
id: "POST-007"
number: 7
date: "2026-12-11"
published_at: "2026-12-11T09:54:22.516Z"
channel: "linkedin"
visibility: "PUBLIC"
draft_id: "LI-4A49"
format: "vídeo MP4"
title: "Project Aegis (Part 1) / Proyecto Aegis (Parte 1): AI on defense against Kubernetes CVEs"
post_urn: "urn:li:ugcPost:7537096442428137472"
post_url: "https://www.linkedin.com/feed/update/urn:li:ugcPost:7537096442428137472/"
text_length: 2442
---

# POST-007 · Project Aegis (Part 1) / Proyecto Aegis (Parte 1): AI on defense against Kubernetes CVEs

- **Fecha:** 2026-12-11
- **Canal / Visibilidad:** linkedin (PUBLIC)
- **Formato:** vídeo MP4
- **Draft ID:** `LI-4A49`
- **Enlace publicado:** https://www.linkedin.com/feed/update/urn:li:ugcPost:7537096442428137472/
- **Piezas adjuntas:** LI-4A49-video.mp4

## Estrategia y ángulo

Publicación orientada a generar autoridad técnica y conversación orgánica con gancho inicial claro, estructura escaneable y llamada a la conversación.

## Cómo se creó este post (receta reutilizable)

1. Definición de ángulo, gancho y validación de límite (< 3.000 caracteres).
2. Preparación de pieza visual/media (vídeo MP4: LI-4A49-video.mp4).
3. Creación de borrador en `@linkedin` (`data/linkedin_drafts/`), revisión previa y confirmación escrita (`aprobar <ID>`).
4. Publicación vía API REST oficial de LinkedIn, entrega de enlace directo y archivado automático por `@marketing`.

## Texto publicado

```text
𝗣𝗿𝗼𝘆𝗲𝗰𝘁𝗼 𝗔𝗲𝗴𝗶𝘀 (𝗣𝗮𝗿𝘁𝗲 𝟭): la IA ha disparado el ritmo de nuevos CVEs; toca usar la IA en defensa.

Hoy la IA acelera la velocidad a la que escribimos código y también el ritmo al que aparecen vulnerabilidades. GitHub Code Security protege el repositorio antes del build, pero el reto real llega en producción: contenedores en Kubernetes donde nacen nuevos CVEs semanas después (deriva en runtime) a una escala imposible de gestionar a mano.

En el vídeo (en inglés) se ve la animación completa de cómo un pod queda expuesto y cómo Aegis cierra el ciclo con herramientas que ya tenemos:
→ Parte 1 (coste IA 0 €): Trivy Operator acotado al namespace dev, CVEs CRITICAL/HIGH cada 24 h, imágenes verificadas con cosign, red solo salida HTTPS 443 y línea base en Grafana.
→ Sin usar IA para todo: deduplicación diaria + Dependabot gratis para bumps mecánicos.
→ Seguridad Zero-Trust: OIDC sin claves estáticas y 2 jobs aislados (job analyze solo lectura; job open-pr jamás habla con la IA).
→ Control humano + GitOps: Aegis nunca despliega solo. Revisión humana, rolling update y verificación CVE = 0 en Grafana.

Artículo completo (ES): https://th3b1gbr0th3r.github.io/jgr-tech-lab/articulos/aegis-parte-1-trivy-ia.html

---

𝗣𝗿𝗼𝗷𝗲𝗰𝘁 𝗔𝗲𝗴𝗶𝘀 (𝗣𝗮𝗿𝘁 𝟭): AI has accelerated new CVEs — it is time to put AI on defense.

AI speeds up both code shipping and vulnerability discovery. GitHub Code Security protects your repo before build time, but once containers run in Kubernetes, runtime drift hits weeks later at a scale no team can patch manually.

Watch the animation to see how Project Aegis closes the loop end-to-end with tools we already run:
→ Part 1 ($0 AI spend): Trivy Operator scoped to dev, CRITICAL/HIGH CVEs every 24h, cosign-verified images, egress-only HTTPS 443, and a live Grafana baseline.
→ Never waste AI: daily deduplication + Dependabot handles mechanical bumps for free.
→ Zero-Trust CI: federated OIDC (no static keys) and 2 isolated jobs (read-only analyze; open-pr never talks to AI).
→ Human-in-the-loop + GitOps: zero auto-deploy. Engineer merges the tested PR, GitOps rolls out the patched pod, and Trivy confirms CVE = 0.

Full write-up (EN): https://th3b1gbr0th3r.github.io/jgr-tech-lab/articulos/aegis-parte-1-trivy-ia-en.html

How are you handling runtime CVEs in production? / ¿Cómo gestionáis los CVEs en producción?

#DevSecOps #Kubernetes #Trivy #GitOps #Cybersecurity #AIAgents
```

## Aprendizajes y notas reutilizables

- Pendiente de anotar métricas (impresiones, comentarios, contactos) y aprendizajes con `marketing_update_post_notes`.
