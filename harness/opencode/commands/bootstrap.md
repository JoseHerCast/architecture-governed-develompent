---
description: "Diseño inicial del proyecto (baseline) con BMAD: producto, requisitos, reglas, arquitectura e historias"
agent: agd-analyst
---
Haz el bootstrap del baseline de ingeniería de este proyecto siguiendo la skill `engineering-bootstrap`.
Contexto que da el usuario: $ARGUMENTS

- Abre (o reutiliza) el change request del baseline inicial y trabaja dentro de él.
- Usa BMAD para el descubrimiento y los documentos (brief, PRD, UX, historias) en `docs/design/`, y las reglas de negocio en `docs/product/business-rules.md`.
- Pregunta de una en una antes de escribir, cada pregunta con la respuesta que recomiendas cuando la haya, y espera la contestación antes de la siguiente; separa hechos, decisiones y supuestos.
- Cuando toque arquitectura, indícale al usuario que continúe con `/arquitectura`.
- Al terminar, ejecuta `node .engineering/agd/agd.mjs verify` y dile al usuario qué revisar y que apruebe con `!agd change approve CR-XXXX`.
Responde al usuario en español.
