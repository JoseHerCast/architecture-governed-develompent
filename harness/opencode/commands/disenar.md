---
description: "Diseñar o cambiar requisitos, reglas de negocio, UX o historias (agente de diseño + BMAD, dentro de un change request)"
agent: agd-analyst
---
Petición de diseño del usuario: $ARGUMENTS

1. Ejecuta la revisión previa: `node .engineering/agd/agd.mjs preflight "<la petición en una frase>"` y lee lo relevante con `agd context`.
2. Abre un change request (`agd change new … --type feature`) o continúa el que indique el usuario, con el análisis de impacto en su `change.md`.
3. Actualiza el baseline con BMAD (`bmad-prd` en modo update, `bmad-ux`, `bmad-create-epics-and-stories`) y `docs/product/business-rules.md`. IDs estables: nunca renumeres; marca `superseded` lo que cambie de significado.
4. Si afecta la arquitectura, dilo y sugiere continuar con `/arquitectura CR-XXXX`.
5. `node .engineering/agd/agd.mjs verify` y resume para el usuario qué cambió; la aprobación es suya: `!agd change approve CR-XXXX`.
Responde al usuario en español.
