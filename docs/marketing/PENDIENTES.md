# Tareas pendientes de `@marketing`

> **Estado actual:** **JGR Tech Lab (`DEV`)** tiene publicados ambos artículos (ES y EN) de **Proyecto Aegis — Parte 1**. **LinkedIn (`PRD`) está pausado y sin publicar** tras el incidente `INC-001` (ver [APRENDIZAJES.md](./APRENDIZAJES.md)).

## 1. Entorno `DEV` (GitHub Pages · JGR Tech Lab) — En directo para validación
- **Artículo ES:** https://th3b1gbr0th3r.github.io/jgr-tech-lab/articulos/aegis-parte-1-trivy-ia.html
- **Artículo EN:** https://th3b1gbr0th3r.github.io/jgr-tech-lab/articulos/aegis-parte-1-trivy-ia-en.html
- **Vídeo actual en la web:** 100 % en inglés (`aegis-part1-cluster-en.mp4`, 1:51, H.264/AAC).

## 2. Borrador en `DEV` (NO publicado en LinkedIn) · `LI-4A49`
- **Estado:** `published: false` — pendiente de decisión de Jordi sobre el idioma único de la publicación en LinkedIn:
  - **Opción EN (100 % inglés):** texto 100 % en inglés + vídeo 100 % en inglés + enlace al artículo EN (`aegis-parte-1-trivy-ia-en.html`).
  - **Opción ES (100 % español):** texto 100 % en español + vídeo en español + enlace al artículo ES (`aegis-parte-1-trivy-ia.html`).
- **Regla obligatoria:** no tocar `PRD` (LinkedIn) hasta validación explícita del borrador monolingüe definitivo.

## 3. Próximos pasos en serie Proyecto Aegis
- **Parte 2:** conectar `VulnerabilityReports` de Trivy Operator con GitHub Actions sin abrir puertos entrantes, deduplicación diaria y primeras ejecuciones de triaje.
- **Parte 3:** primeras Pull Requests generadas y probadas con IA sobre la aplicación piloto y evolución del MTTR en Grafana.
