---
description: "Implementar con Gentle AI (ODD) respetando el diseño aprobado: un change request aprobado o un patch"
agent: gentle-orchestrator
---
Tarea de implementación: $ARGUMENTS

Reglas de este repositorio (política de ingeniería):
1. Primero la revisión previa obligatoria (skill `engineering-preflight`): `node .engineering/agd/agd.mjs preflight "<la tarea>" --paths <archivos que tocarás>` y `agd context` de los IDs que gobiernan la tarea. Sin esto no se pueden editar archivos.
2. Si se indica un change request, confirma que está aprobado (`node .engineering/agd/agd.mjs change show CR-XXXX`); si no lo está, detente.
3. Implementa solo lo que el diseño aprobado autoriza, respetando ADRs y reglas de `docs/architecture/rules.json`. Pasa el reporte de preflight a tus subagentes como contrato.
4. Si la tarea exige otro diseño o choca con la arquitectura: no busques atajos; abre un change request con el análisis de impacto (skill `engineering-change`), explica en 2-4 líneas qué debe cambiar en el diseño y por qué, y pide al usuario que abra la ventana de diseño escribiendo `!agd change design CR-XXXX` (o que siga explorando la idea); luego detente y espera. Nunca abras la ventana tú. `/disenar` o `/arquitectura` son una alternativa que solo elige el usuario: nunca las ofrezcas como forma de evitar la ventana.
5. Verifica con tests y `node .engineering/agd/agd.mjs verify`. En los commits: `Change-Request: CR-XXXX`.
Responde al usuario en español.
