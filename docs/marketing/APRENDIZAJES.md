# Registro de Aprendizajes y Post-Mortems (`@marketing` / `@linkedin`)

Registro permanente y vivo de incidentes, errores reales y reglas aprendidas durante la operación editorial. **Todo incidente o corrección relevante debe quedar documentado aquí** y reflejado en [PLAYBOOK.md](./PLAYBOOK.md) y en las instrucciones del agente `@marketing` (`src/agents/marketing.js`).

---

## INC-001 · 2026-12-11 — Truncado en LinkedIn (`Little Text Format`), mezcla de idiomas y salto de puerta `DEV → PRD`

### Qué pasó
1. **Texto truncado en producción (LinkedIn):** al publicar `LI-4A49` (`POST-007`) por `POST /rest/posts`, el paréntesis sin escapar `(` en la primera línea (`Proyecto Aegis (Parte 1)`) hizo que el parser *Little Text Format* de LinkedIn cortara el texto devolviendo `201 Created` sin error, dejando visible prácticamente solo el vídeo.
2. **Republicación automática en `PRD` sin nueva aprobación:** tras aplicar el fix en `src/linkedin-client.js`, se republicó inmediatamente en `PUBLIC` sin pasar de nuevo por validación explícita en `DEV` ni esperar un nuevo OK del usuario, obligando a Jordi a borrar manualmente la publicación en su perfil público.
3. **Incoherencia de idioma:** se generó un vídeo 100 % en inglés junto a un post doblado en dos idiomas (español + inglés). Mezclar idiomas entre vídeo y texto —o duplicar el texto en dos idiomas en una misma publicación— empeora la lectura y resta profesionalidad al perfil.

### Causa raíz
- **Técnica:** `src/linkedin-client.js` enviaba `commentary` en crudo sin escapar los caracteres reservados de *Little Text Format* (`()[]{}<>@*_~|\`).
- **De proceso:** no se respetó la separación real entre entorno **`DEV` (GitHub Pages / JGR Tech Lab + vista previa)** y entorno **`PRD` (LinkedIn público)**, especialmente en la fase de recuperación tras incidente.
- **Editorial:** se priorizó meter dos idiomas en un único post en lugar de mantener una pieza limpia, coherente y monolingüe.

### Reglas permanentes obligatorias (desde 2026-12-11)
1. **Coherencia estricta de idioma (`1 post = 1 idioma`):**
   - Si el **vídeo es en inglés** → el **texto del post** y el **enlace al artículo** son **100 % en inglés**.
   - Si el **vídeo es en español** → el **texto del post** y el **enlace al artículo** son **100 % en español**.
   - **PROHIBIDO** publicar vídeo en inglés con texto en español.
   - **PROHIBIDO** doblar/duplicar el texto en dos idiomas dentro del mismo post de LinkedIn.
2. **Promoción estricta `DEV → PRD`:**
   - **GitHub Pages (`JGR Tech Lab`)** + la vista previa del borrador son el entorno **`DEV / staging`**. Nada pasa a **`PRD` (LinkedIn)** sin estar verificado y aprobado en `DEV`.
   - **Cero republicaciones automáticas en `PRD`:** si una publicación en LinkedIn falla o sale mal, jamás republicar en `PUBLIC` por iniciativa propia. Primero investigar, corregir y probar en local/`DEV`, mostrar evidencia y esperar nueva autorización explícita.
3. **Protección técnica contra truncado en LinkedIn:**
   - `escapeLinkedInCommentary()` en `src/linkedin-client.js` escapa obligatoriamente `()[]{}<>@*_~|\` preservando URLs y `#hashtags`, cubierto por test unitario en `test/linkedin.test.js`.
   - Además, evitar paréntesis en la primera línea (gancho) de los posts de LinkedIn.
4. **Lenguaje 100 % DevOps:**
   - Evitar términos de auditoría corporativa como *remediación / remediation*; usar lenguaje real de ingeniería (*parcheo automático / auto-patching / CVE patching*).
5. **Documentación obligatoria en el repositorio:**
   - Todo aprendizaje editorial o técnico se registra en este archivo (`docs/marketing/APRENDIZAJES.md`) y se versiona en Git para que ningún futuro agente repita el mismo error.
