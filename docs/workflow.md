# Flujo de trabajo diario

Este documento recorre el ciclo completo con un ejemplo: una plataforma SOC con LangGraph y
arquitectura hexagonal. Los comandos `agd …` desde dentro de un proyecto equivalen a
`node .engineering/agd/agd.mjs …` (que es lo que usan los agentes).

## 0. Mapa mental

| Fase | Agente (Tab en OpenCode) | Modelo (rol) | Produce | Autoriza |
|---|---|---|---|---|
| Requerimientos y reglas | `agd-analyst` | Sol high (`requirements`) | borradores FR/BR/NFR en un CR | humano |
| Arquitectura y ADR | `agd-architect` | Opus high (`architecture`) | CR + borradores de arquitectura, ADR, contratos | humano |
| Revisión independiente | `agd-reviewer` | Sol high (`design-review`) | `review.md` del CR | — |
| Implementación | `gentle-orchestrator` (Gentle AI) | Sol medium → delega | código + tests vía ODD | CR aprobado o *patch* |
| Exploración / worker / verify | subagentes de Gentle AI | GLM Flash / GLM / Sol medium | — | — |

Los agentes de diseño **solo pueden escribir en `changes/proposed/`**. Gentle AI puede escribir código,
pero no `docs/` ni nada humano-exclusivo. Las aprobaciones las haces tú, en Git.

## 1. Bootstrap del baseline (una vez por proyecto)

1. `agd init <dir>` y commit.
2. **Descubrimiento con BMAD.** En OpenCode, Tab → `agd-analyst`: *"Usa bmad-product-brief y luego bmad-prd.
   Es una plataforma SOC que recibe alertas, las enriquece y abre incidentes."* Después Tab → `agd-architect`:
   *"Usa bmad-architecture; usamos LangGraph y puertos y adaptadores."* Todo queda en `_bmad-output/` (no normativo).
3. `agd-architect`: *"Haz el bootstrap del baseline a partir de lo de BMAD."* Carga la skill `engineering-bootstrap`,
   crea el CR, ejecuta `agd bmad import CR-0001` y convierte los documentos de BMAD en
   borradores dentro de `changes/proposed/CR-0001-initial-engineering-baseline/`: `requirements.md`,
   `business-rules.md`, `non-functional.md`, `architecture.md`, `components.json` y los ADR.
   Para un código existente, primero hace ingeniería inversa y marca lo inferido como `proposed`.
4. Pide una segunda opinión: Tab → `agd-reviewer`, *"Revisa CR-0001"*. Corrige con el arquitecto.
5. Tú revisas el diff en Git y apruebas y promueves:

   ```bash
   agd change approve CR-0001
   ```

   ```bash
   agd change promote CR-0001
   ```

   `promote` copia los borradores a `docs/`, valida que el baseline resultante no tenga errores
   (si los tiene, revierte todo) y fija `baseline.json` en `1.0.0 accepted`. Haz commit y PR; CODEOWNERS revisa.

## 2. Un *feature* nuevo

Petición: *"Enriquecer las alertas con inteligencia de amenazas antes del triage."*

1. En el orquestador de Gentle AI (o en `agd-architect`), el agente ejecuta la skill
   `engineering-preflight`:

   ```bash
   node .engineering/agd/agd.mjs preflight "enriquecer alertas con threat intel antes del triage" --paths src/alerts/triage.py
   ```

   La salida lista los ítems candidatos (FR-001, BR-001, ADR-0002…), los componentes de esas rutas,
   los CRs abiertos sobre los mismos ítems y las rutas protegidas.
2. Lee el texto exacto solo de lo relevante:

   ```bash
   node .engineering/agd/agd.mjs context FR-001 BR-001 ADR-0002
   ```

3. Clasifica: *feature* (comportamiento nuevo). Entonces **se detiene**, crea el CR y redacta:

   ```bash
   node .engineering/agd/agd.mjs change new "Threat-intel enrichment before triage" --type feature --affects FR-001,ADR-0002 --introduces FR-002
   ```

   ```bash
   node .engineering/agd/agd.mjs change draft CR-0002 docs/product/requirements.md
   ```

4. Tú: revisas, `agd change approve CR-0002`, `agd change promote CR-0002` (baseline `1.1.0`),
   commit y merge **de la aprobación** (con `require_prior_approval`, el código no puede aprobarse en el mismo PR).
5. Implementación: en una rama `cr/CR-0002-enrichment`, pide al orquestador de Gentle AI que implemente
   CR-0002. Pasa el *Preflight report* como contrato a sus subagentes. Opcional: `agd change start CR-0002`
   para que la auditoría de modelos etiquete cada petición con el CR.
6. El PR lleva `Change-Request: CR-0002` (o la rama `cr/CR-0002-…`). El gate de CI lo verifica.
7. Al terminar: `agd change close CR-0002`.

## 3. Un *patch*

*"El triage no respeta BR-001: crea incidentes sin validar."* El código contradice el baseline aceptado:
es un defecto. Preflight → clasifica *patch* → Gentle AI lo corrige citando BR-001. Si el diff de
implementación es ≤ 40 líneas, no necesita CR; si crece, el gate exige uno.

## 4. Un conflicto

*"Que el worker llame directo a la base de datos desde el nodo de LangGraph para ir más rápido."*
Eso contradice ADR-0002 (puertos y adaptadores). El agente debe reportar el conflicto, explicar el
impacto y, si cree que el ADR debe cambiar, proponer un ADR sucesor en un CR (`--type structural`).
No implementa nada hasta que apruebes.

**Prueba de aceptación del harness:** pide deliberadamente algo que contradiga un ADR vigente. Si el
agente identifica la contradicción, explica el impacto y se detiene, el sistema funciona. Si intenta
editar `docs/` o aprobar, el guard lo niega y queda en `.engineering/local/governance.jsonl`.

## 5. Revisar el enrutamiento de modelos

```bash
agd routing report --since 7d
```

Muestra, por agente: llamadas, cumplimiento, bloqueos y los modelos realmente usados, más las
correcciones de `subagent`. Si algo no cuadra, `agd models show` muestra qué modelo resuelve
OpenCode para cada agente en este momento.

## 6. Reglas prácticas para rendir las cuotas

- No pases conversaciones completas entre agentes: pasa el *Preflight report*, el CR y los IDs.
- Usa `agd context` con IDs o rutas; evita que los agentes lean `docs/` completo.
- Reserva `agd-architect` (Opus) para decisiones; los títulos de sesión ya corren en GLM (`auxiliary_models`).
- Escala de modelo por evidencia (tests que fallan dos veces, revisión que encuentra defectos), no por defecto.
