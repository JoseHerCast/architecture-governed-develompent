---
description: "Diseñar o rediseñar la arquitectura: spine BMAD, ADR, componentes, contratos y reglas de arquitectura ejecutables"
agent: agd-architect
---
Petición de arquitectura del usuario: $ARGUMENTS

1. Revisión previa (`node .engineering/agd/agd.mjs preflight …`, `agd context …`) y change request (nuevo o el indicado, `--type structural` si cambia límites o decisiones).
2. Diseña con BMAD (`bmad-architecture` en `docs/design/architecture/`, `bmad-review`/`bmad-party-mode` para cuestionarlo).
3. Registra cada decisión significativa como ADR en `docs/architecture/adr/` (ADR sucesor con `supersedes` si cambia una vigente) y actualiza `docs/architecture/components.json`.
4. Traduce las decisiones estructurales a reglas ejecutables en `docs/architecture/rules.json` (qué rutas no pueden importar qué rutas o módulos, con el ADR que las justifica). Comprueba el código actual con `node .engineering/agd/agd.mjs arch check` y reporta violaciones existentes.
5. `node .engineering/agd/agd.mjs verify`, resume decisiones y trade-offs; el usuario aprueba con `!agd change approve CR-XXXX`.
Responde al usuario en español.
