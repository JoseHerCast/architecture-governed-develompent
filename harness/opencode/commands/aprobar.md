---
description: "Preparar la decisión de aprobación de un change request (resumen, riesgos y el comando que ejecutas tú)"
agent: agd-reviewer
---
El usuario quiere decidir si aprueba: $ARGUMENTS

Prepara la decisión, sin aprobar (solo el usuario puede):
1. `node .engineering/agd/agd.mjs change show <CR>`, `node .engineering/agd/agd.mjs change digest <CR>` (qué aceptaría la aprobación: archivos, IDs y reglas) y `node .engineering/agd/agd.mjs change diff <CR>` (el texto de esos cambios frente a la rama por defecto del repositorio, que el comando localiza por sí mismo; no escribas el nombre de ninguna rama).
2. `node .engineering/agd/agd.mjs verify` y `node .engineering/agd/agd.mjs arch check`.
3. Resume: qué cambia en el baseline, IDs afectados o reemplazados, riesgos y si hay revisión (`review.md`).
4. Termina con el comando exacto para el usuario: `!agd change approve <CR>` (o `!agd change reject <CR> --reason "…"`).
Responde al usuario en español.
