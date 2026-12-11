# Playbook de Marketing y Contenidos (@marketing)

Guía viva y base de conocimiento reutilizable mantenida por `@marketing` para diseñar, producir, publicar y archivar contenido técnico y de negocio en LinkedIn (y futuras campañas).

Todas las publicaciones finalizadas se archivan automáticamente con numeración correlativa en [posts/INDEX.md](./posts/INDEX.md) (`POST-001`, `POST-002`, `POST-003`, ...).

Todos los incidentes y lecciones aprendidas se documentan de forma permanente en [APRENDIZAJES.md](./APRENDIZAJES.md).

---

## 1. Principios editoriales (qué funciona de verdad)

1. **Autenticidad en primera persona:** cuenta historias reales tal como ocurrieron (por ejemplo, ayudar a un amigo CTO con un problema concreto usando Claude y DevOps real). Nunca finjas ser una gran consultora ni uses tono corporativo vacío.
2. **Valor real > humo:** combina el **problema humano/de negocio** (libertad, tranquilidad, velocidad sin miedo a romper producción) con **ingeniería verificable** (separación de privilegios, CI/CD, backups previos, rollback).
3. **Cero emojis innecesarios y cero muros de texto:** la legibilidad móvil se consigue con aire entre párrafos, negrita Unicode solo en el gancho/cierre y flechas `→` para las fases.
4. **Privacidad y seguridad obligatorias:**
   - Nunca exponer secretos, tokens, IPs, puertos internos, precios internos, nombres privados sin permiso ni nada de `/home/jgonzalezr/molins`.
   - En ejemplos de buzones operativos, usar un patrón ilustrativo (`claude@tuempresa.es`) en lugar de un buzón productivo real expuesto a spam.
5. **Límite técnico de LinkedIn:** mantener el texto siempre por debajo de **2.900 caracteres** (margen seguro bajo el tope de 3.000 de la API).
6. **Enlace directo obligatorio:** tras cada publicación, entregar siempre `postUrl` al usuario (en CLI y WhatsApp) y archivar la ficha numerada `POST-NNN`.
7. **Tono positivo, humano y pro-ingeniería (regla clave de LinkedIn):** nunca sonar contra los programadores ni a «sustituir equipos técnicos». El cierre debe ser cercano, constructivo y fácil de entender: **la IA está para ayudarnos a resolver problemas reales y mejorar cómo trabajamos cada día**. Evitar aforismos abstractos o excesivamente técnicos en el cierre final.
8. **Voz personal directa (sin anunciar «asistente» gestionando el perfil):** en LinkedIn publica siempre directamente Jordi en primera persona; no incluir avisos de que un asistente o bot gestiona el perfil para preservar la cercanía y la confianza con la audiencia.
9. **Coherencia estricta de idioma (`1 post = 1 idioma`):**
   - Si el vídeo es en inglés, el texto y el enlace son 100 % en inglés.
   - Si el vídeo es en español, el texto y el enlace son 100 % en español.
   - **Nunca** mezclar vídeo en inglés con texto en español ni doblar el texto en dos idiomas dentro del mismo post de LinkedIn.
10. **Separación estricta `DEV` (GitHub Pages) → `PRD` (LinkedIn):**
    - GitHub Pages (`JGR Tech Lab`) y la vista previa del borrador funcionan como entorno `DEV / staging` para validar artículo, OG, vídeo y texto antes de promocionar a `PRD` (LinkedIn).
    - **Prohibido republicar automáticamente en `PRD`** tras detectar un fallo: primero se corrige y valida en `DEV` y se espera una nueva confirmación explícita de Jordi.
11. **Lenguaje 100 % DevOps y prevención de truncado en LinkedIn:**
    - Usar lenguaje real de ingeniería (*parcheo automático / auto-patching / CVE patching*), evitando jerga corporativa (*remediación / remediation*).
    - Mantener el escape *Little Text Format* activo en `src/linkedin-client.js` (`escapeLinkedInCommentary`) y evitar paréntesis en la línea 1 del gancho.
12. **Memoria obligatoria de aprendizajes:** cada fallo, ajuste o mejora de proceso se documenta siempre en [APRENDIZAJES.md](./APRENDIZAJES.md).

---

## 2. Estructura ganadora de copy para LinkedIn

```text
[Gancho en negrita Unicode: frase real, diálogo o contraste que frena el scroll]

[1-2 líneas de contexto humano real: quién tenía el problema y por qué dolía]

[Transición al enfoque o solución + mención a la pieza visual / vídeo]

→ 1. [Paso o componente 1]: qué hace y qué riesgo controla.
→ 2. [Paso o componente 2]: ...
→ 3. [Paso o componente 3]: ...
→ 4. [Paso o componente 4]: ...
→ 5. [Paso o componente 5]: ...

[Frase corta con aire — idea clave #1]

[Frase corta con aire — idea clave #2]

[Pregunta abierta concreta para activar comentarios técnicos o de negocio]

---

[Referencia limpia al proyecto / documentación + URL]

#Hashtag1 #Hashtag2 #Hashtag3 #Hashtag4 #Hashtag5
```

---

## 3. Recetas de producción visual y vídeo (reutilizables)

### Formato A · Una sola imagen animada (GIF vertical 4:5 · 800×1000)
- **Cuándo usarla:** flujos de negocio o topologías de arquitectura paso a paso. Una sola pieza vertical bien diseñada supera a varios carruseles dispersos.
- **Cómo se produce:**
  1. Plantilla HTML/CSS `800×1000` (cuadrícula sutil, leyenda de 4 colores, fases numeradas con 3 píldoras por fase y pie limpio).
  2. Render de frames secuenciales con `google-chrome --headless=new --window-size=800,1000 --screenshot=...` (cada fase iluminada 0.5–1.6 s + pausa final de 3.5–4.2 s en la vista completa).
  3. Empaquetado optimizado con ImageMagick (`convert -loop 0 -dispose None ... -layers OptimizePlus -layers OptimizeTransparency`, objetivo < 3,5 MB).
  4. Inspección visual obligatoria del primer frame activo y del frame final antes de aprobar.

### Formato B · Vídeo vertical MP4 narrado (4:5 · 1080×1350 · H.264 + AAC)
- **Cuándo usarlo:** storytelling + demostración completa de automatización (mayor retención, ideal para campaña y compartir por WhatsApp).
- **Cómo se produce:**
  1. **Guion de 5 escenas** (1 frase titular de 7–8 palabras por escena + locución natural en español de España de ~12–18 s por escena; ritmo calmado, ~75–95 s totales).
  2. **Locución natural con Gemini TTS (`gemini-2.5-flash-preview-tts`, voz `Charon`):** generar 1 pista PCM 24 kHz por escena, recortar silencios, normalizar volumen (`loudnorm=I=-16`) y medir duración exacta con `ffprobe`.
  3. **Renderizado 24–30 fps sincronizado al audio:** Python + Pillow (`DejaVuSerif`, `DejaVuSans`, `DejaVuSansMono`) calculando cada animación de forma proporcional (`u = lt / dur_escena`) y enviando frames raw RGB directamente por pipe a `ffmpeg` (`libx264`, `yuv420p`, `aac 192k`, `-movflags +faststart`).
  4. **Inspección visual obligatoria** de los 5 fotogramas clave (1 por escena) y verificación de streams con `ffprobe`.
  5. **Publicación nativa en LinkedIn:** `@linkedin` sube el `.mp4` mediante `/rest/videos` (`initializeUpload` → `PUT` por partes con `ETag` → `finalizeUpload` → polling hasta `AVAILABLE` → `POST /rest/posts`).

### Formato C · Diagrama técnico rápido PNG (1200×675)
- **Cuándo usarlo:** posts rápidos de arquitectura directamente desde WhatsApp o CLI usando el parámetro `diagram` de `linkedin_create_draft` (`src/diagram-renderer.js`).

---

## 4. Flujo estándar de `@marketing` → `@linkedin`

1. **Consultar conocimiento previo:** `@marketing` lee `PLAYBOOK.md` (`marketing_get_playbook`) y las fichas anteriores (`marketing_list_posts` / `marketing_read_post`) para reutilizar estructuras ganadoras y evitar repetir el mismo ángulo.
2. **Diseñar historia + pieza:** definir el gancho, redactar el copy (< 2.900 caracteres) y producir la pieza visual (GIF vertical o MP4 narrado).
3. **Crear borrador en `@linkedin`:** guardar en `data/linkedin_drafts/` y enviar vista previa a WhatsApp.
4. **Confirmación escrita:** publicar únicamente tras confirmación explícita del usuario (`aprobar <ID>`).
5. **Cierre automático y aprendizaje:** al finalizar la publicación, `@linkedin` devuelve el enlace directo (`postUrl`) y dispara automáticamente el archivado en `docs/marketing/posts/POST-NNN-<slug>.md` + actualización de `INDEX.md`. Después `@marketing` añade métricas/feedback con `marketing_update_post_notes`.

---

## 5. Pipeline de ejemplos de arquitectura propios (`@sysadmin` → `@marketing` → `@linkedin`)

Para promocionar arquitecturas reales creadas durante el año a partir de repositorios técnicos:

1. **Entrega del repositorio:** el usuario pasa la ruta local o URL del repositorio técnico a promocionar.
2. **Análisis técnico con `@sysadmin`:** inspecciona el repo en solo lectura (stack, topología, seguridad, CI/CD, automatización, decisiones de diseño y valor real) y aplica saneado estricto (sin secretos, IPs privadas, puertos internos, nombres confidenciales ni rutas restringidas).
3. **Narrativa y pieza con `@marketing`:** traduce el análisis de `@sysadmin` en una historia auténtica en primera persona (problema real → arquitectura → resultado práctico), manteniendo tono positivo y pro-ingeniería, y produce la pieza visual adecuada (GIF vertical 800×1000 o vídeo MP4 narrado 1080×1350).
4. **Borrador, aprobación y archivo con `@linkedin`:** crea el borrador, envía vista previa, publica solo tras confirmación escrita, devuelve el enlace directo permanente y archiva automáticamente el nuevo `POST-NNN` en `docs/marketing/posts/`.
