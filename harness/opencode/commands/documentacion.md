---
description: "¿Qué documentación necesita este proyecto ahora? Evalúa tamaño y riesgo, explica qué basta y crea lo que falta"
agent: agd-architect
---
Evalúa la documentación del proyecto con la skill `engineering-docs`. Contexto del usuario: $ARGUMENTS

1. Ejecuta `node .engineering/agd/agd.mjs docs` (si el proyecto aún no tiene código, usa `--expect` con lo que tendrá según el usuario o el PRD).
2. Explica en palabras simples el nivel y por qué, qué documentos aplican y por qué importan aquí, y qué falta. Si no falta nada, dilo claro: "con esto basta por ahora", y qué haría falta al crecer.
3. Si el usuario quiere completarla: abre un change request y crea lo que falta de arquitectura (BMAD o `node .engineering/agd/agd.mjs docs new <clave>`), con contenido real del proyecto. Los documentos de producto (visión, reglas de negocio, historias, glosario, privacidad) no los redactes: enuméralos en tu respuesta e indica al usuario que los pida con `/disenar CR-XXXX`, que los lleva al agente de producto dentro del mismo change request.
4. Termina con `node .engineering/agd/agd.mjs verify` y el comando para aprobar: `!agd change approve CR-XXXX`.
Responde al usuario en español.
