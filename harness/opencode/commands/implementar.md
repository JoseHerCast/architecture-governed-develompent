---
description: "Implementar con Gentle AI (ODD) respetando el diseño aprobado: un change request aprobado o un patch"
agent: gentle-orchestrator
---
Tarea de implementación: $ARGUMENTS

Este comando se dirige al orquestador de Gentle AI porque es quien lleva el contrato de delegación: reparte el trabajo entre subagentes y entrega a cada uno sus superficies de edición y sus verificaciones. Con un change request aprobado, el trabajo parte siempre de su orden de trabajo, `node .engineering/agd/agd.mjs plan CR-XXXX` (paso 3): no implementes ni delegues nada antes de leerla.

Reglas de este repositorio (política de ingeniería):
1. Primero la revisión previa obligatoria (skill `engineering-preflight`): `node .engineering/agd/agd.mjs preflight "<la tarea>" --paths <archivos que tocarás>` y `agd context` de los IDs que gobiernan la tarea. Sin esto no se pueden editar archivos.
2. Si se indica un change request, confirma que está aprobado (`node .engineering/agd/agd.mjs change show CR-XXXX`); si no lo está, detente.
3. Con un change request aprobado, ejecuta `node .engineering/agd/agd.mjs plan CR-XXXX`: es la orden de trabajo (alcance, cada criterio de aceptación `CR-XXXX/AC-n` con los IDs que lo gobiernan, componentes, reglas y verificaciones). En el CR los criterios tienen el formato `- AC-1 [FR-3, BR-2]: <enunciado verificable>`.
4. Implementa solo lo que el diseño aprobado autoriza, respetando ADRs y reglas de `docs/architecture/rules.json`. Pasa a tus subagentes el bloque de `agd plan` sin resumirlo, con `## Allowed edit surfaces` (el alcance del CR) y `## Verification` (los comandos exactos). Cualquier documento de tareas copia los criterios literalmente con su ID; si contradice al CR o a la línea base, mandan el CR y la línea base.
5. Si la tarea exige otro diseño o choca con la arquitectura: no busques atajos; abre un change request con el análisis de impacto (skill `engineering-change`), explica en 2-4 líneas qué debe cambiar en el diseño y por qué, y pide al usuario que abra la ventana de diseño escribiendo `!agd change design CR-XXXX` (o que siga explorando la idea); luego detente y espera. Nunca abras la ventana tú. `/disenar` o `/arquitectura` son una alternativa que solo elige el usuario: nunca las ofrezcas como forma de evitar la ventana.
6. Verifica con tests y `node .engineering/agd/agd.mjs verify`. En los commits: `Change-Request: CR-XXXX`. Termina informando el resultado por criterio. Si cada criterio está cumplido y tiene su propio `--replay` que ejecutaste y salió con 0 (ninguno dispensado), cierra tú con el comando de cierre del agente que da `agd plan` (`node .engineering/agd/agd.mjs change close CR-XXXX --by agent --met all --replay "AC-1=<argumentos>" …`, uno por criterio) y haz el commit del cierre: `git add changes && git commit -m "docs: close CR-XXXX" -m "Change-Request: CR-XXXX"`. Si no, da el comando exacto que debe escribir el usuario: `!agd change close CR-XXXX --met AC-1,AC-2 --waived AC-3`.
Responde al usuario en español.
