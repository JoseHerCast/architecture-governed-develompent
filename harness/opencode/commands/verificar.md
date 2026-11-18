---
description: "Verificar la aplicación en ejecución: CLI de control, mapa de funcionalidades y evidencia por criterio"
agent: agd
---
Verificación pedida por el usuario: $ARGUMENTS

Sigue la skill `engineering-verify`:
1. Lee `verification` en `.engineering/governance.json` (solo lectura). Si `control_cli` está vacío, crea la CLI de control de la aplicación (empieza por `doctor`, con `--json` y `--dry-run`) y pide al usuario que añada el JSON exacto a `.engineering/governance.json`; tú no lo editas.
2. Crea o actualiza las entradas del mapa de funcionalidades (`verification.feature_map_dir`), una por cada `UJ-n` aceptado, con las secciones `## Sub-features`, `## How to get to it`, `## Driving it` y `## Gotchas`. El mapa no es normativo: no necesita ventana de diseño. El resto de `docs/` sí.
3. Si se indica un change request (`CR-XXXX`), ejecuta `node .engineering/agd/agd.mjs plan CR-XXXX` y verifica cada criterio con la receta «Driving it» de sus journeys: recorre el camino del usuario y comprueba los efectos (datos, mensajes, registros), no solo la pantalla. Di qué no pudiste verificar y por qué.
4. Ejecuta `node .engineering/agd/agd.mjs verify` y corrige los avisos `FEATURE_MAP_*`.
5. Termina con el resultado por criterio y el comando exacto que debe escribir el usuario: `!agd change close CR-XXXX --met AC-1,AC-2 --replay "AC-1=<argumentos de la CLI de control>" --evidence "AC-2=<archivo>: <resultado>"`. Usa `--replay` cuando un comando de la CLI de control demuestra el criterio (sale con 0 si pasa y crea su propio estado; compruébalo antes), y `--evidence` para lo demás. Si cada criterio está cumplido y tiene un `--replay` que pasó (ninguno dispensado), haz el commit de la implementación (`Change-Request: CR-XXXX`; con archivos sin commit fuera de `changes/` el cierre se rechaza) y cierra tú: `node .engineering/agd/agd.mjs change close CR-XXXX --by agent --met all --replay "AC-1=<argumentos>" …` (uno por criterio) y `git add changes && git commit -m "docs: close CR-XXXX" -m "Change-Request: CR-XXXX"`. Si no, nunca lo ejecutes tú.
Responde al usuario en español.
