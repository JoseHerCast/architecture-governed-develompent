# Flujo de trabajo diario

Ejemplo: una plataforma SOC con LangGraph y arquitectura hexagonal. Todo se hace desde OpenCode: los comandos `/`
lanzan cada flujo y lo que es solo tuyo (aprobar, cerrar) lo escribes en modo shell con `!agd …`
(ver [opencode.md](opencode.md)).

## 0. Mapa mental

| Fase | Agente (Tab en OpenCode) | Modelo (rol) | Escribe | Autoriza |
|---|---|---|---|---|
| Todo el flujo en un chat (por defecto) | `agd` + BMAD + Gentle AI | rol `orchestration` | `docs/` solo con la ventana de diseño abierta; código tras la aprobación | humano: `agd change design` y `agd change approve` |
| Producto, requisitos, UX, historias | `agd-analyst` + BMAD | Sol high (`requirements`) | `docs/design/` (brief, PRD, UX, épicas), `docs/product/business-rules.md` | humano: `agd change approve` |
| Arquitectura, ADR, contratos | `agd-architect` + BMAD | Opus high (`architecture`) | `docs/design/architecture/`, `docs/architecture/`, `docs/contracts/` | humano |
| Revisión independiente | `agd-reviewer` | Sol high (`design-review`) | `review.md` del CR | — |
| Implementación | `gentle-orchestrator` (Gentle AI ODD) | Sol medium → delega | código y tests | CR aprobado o *patch* |
| Exploración / worker / verify | subagentes de Gentle AI | GLM Flash / GLM / Sol medium | código | — |

Diseño escribe `docs/`. Implementación lo lee y lo respeta. Tú abres la ventana de diseño y apruebas. Con `agd` no
hace falta cambiar de agente; los agentes de diseño separados siguen disponibles.

## 1. Bootstrap del baseline (una vez por proyecto)

Los pasos para un repositorio nuevo y para uno existente están en [getting-started.md](getting-started.md). Con el
ejemplo SOC:

1. `agd init <dir>` (instala BMAD) y commit en `main`. Rama de diseño: `git checkout -b cr/CR-0001-initial-baseline`.
2. Pídeselo a `agd`: *"Bootstrap del baseline. Es una plataforma SOC que recibe alertas, las enriquece y abre
   incidentes."* Abre `CR-0001` (`--type structural --scope "src/**,tests/**"`), explica qué va a diseñar y te pide
   abrir la ventana. En un código existente, primero hace ingeniería inversa y marca lo inferido como supuesto.
   `CR-0001` también necesita alcance y al menos un criterio de aceptación para aprobarse.
3. `!agd change design CR-0001`. En el mismo chat, `agd` usa BMAD: `bmad-product-brief` → `bmad-prd` →
   `bmad-ux` si hay UI → `bmad-architecture` (*"LangGraph, puertos y adaptadores"*) →
   `bmad-create-epics-and-stories`. Escribe en `docs/design/`, las reglas de negocio en
   `docs/product/business-rules.md`, y los ADR, `components.json`, los contratos y las reglas ejecutables de
   `docs/architecture/rules.json` (por ejemplo: `src/core/**` no puede importar `src/adapters/**`).
4. Opcional: `/revisar CR-0001`.
5. Tú revisas (`/aprobar CR-0001` te prepara el resumen) y aceptas, en modo shell de OpenCode:

   ```text
   !agd change digest CR-0001
   !agd change approve CR-0001
   ```

   `digest` muestra qué se va a aceptar. `approve` valida que el baseline sea consistente (si no, no aprueba), lo
   fija en `1.0.0 accepted`, registra los archivos con su huella y los IDs nuevos, y cierra la ventana. Commit, PR,
   revisión de CODEOWNERS, merge.

Con agentes separados (alternativa): `/bootstrap` (o Tab → `agd-analyst`) para producto e historias y
`/arquitectura CR-0001` (`agd-architect`) para la arquitectura; luego el mismo `approve`.

## 2. Un *feature* nuevo

*"Enriquecer las alertas con threat intel antes del triage."* Es diseño nuevo, así que empieza por diseño.

**Con `agd`, en un chat y una rama:**

1. Rama `cr/CR-0002-enrichment`. Pídeselo a `agd`: hace el preflight, abre `CR-0002`, explica qué cambia y te pide
   abrir la ventana. El CR nace con su alcance y sus criterios:

   ```text
   agd change new "Enrich alerts with threat intel" --type feature --introduces FR-7 \
     --scope "src/enrichment/**,tests/enrichment/**"
   ```

   ```markdown
   ## 6. Acceptance criteria
   - AC-1 [FR-7]: An alert is enriched with threat intel before triage.
   - AC-2 [FR-7, BR-1]: An alert that cannot be enriched is still validated.
   ```

2. `!agd change design CR-0002`. `agd` actualiza el PRD con `bmad-prd` (modo update, IDs estables: aparece `FR-7`, que
   lista en `introduces`), las historias y, si hace falta, el spine y un ADR sucesor. Termina con `agd verify` y
   `agd change digest CR-0002`.
3. Revisa lo que vas a aceptar y aprueba:

   ```text
   !agd change digest CR-0002
   !agd change approve CR-0002
   ```

   Baseline `1.1.0`; la ventana se cierra. Si el digest lista puntos de atención (un ítem aceptado reescrito o con
   otro título, una regla eliminada o modificada, un `except` nuevo), `approve` falla con `APPROVAL_NEEDS_ACK` y no
   escribe nada. Si es lo que quieres aceptar: `!agd change approve CR-0002 --ack`.
   Commit de aprobación: docs + CR + `baseline.json`.
4. `agd` ejecuta `agd plan CR-0002` (la orden de trabajo: alcance, cada criterio `CR-0002/AC-n` con los IDs que lo
   gobiernan, reglas y verificaciones) e implementa con Gentle AI en la misma rama; commits con
   `Change-Request: CR-0002`. El guard añade esa orden de trabajo a cada delegación a un subagente. El gate exige que
   el commit de aprobación preceda a los de implementación (`IMPLEMENTATION_BEFORE_APPROVAL`) y que el código quede
   dentro del alcance del CR (`IMPLEMENTATION_OUT_OF_SCOPE`).
5. `agd` informa del resultado por criterio. Un PR con todo; al terminar, declaras los criterios:

   ```text
   !agd change close CR-0002 --met all
   ```

   Si alguno no se entregó a sabiendas: `--met AC-1 --waived AC-2`.

**Con agentes de diseño separados (alternativa):**

1. Rama `cr/CR-0002-enrichment`. `/disenar enriquecer alertas con threat intel`: abre `CR-0002` con su alcance y sus
   criterios, actualiza el PRD con `bmad-prd` (modo update, IDs estables: aparece `FR-7`), agrega historias.
2. Si afecta la arquitectura, `/arquitectura CR-0002`: actualiza el spine y, si cambia una decisión, escribe un ADR sucesor.
3. `!agd change digest CR-0002` y `!agd change approve CR-0002` (baseline `1.1.0`; `--ack` si hay puntos de
   atención), PR de diseño, merge.
4. Rama `cr/CR-0002-impl`: `/implementar CR-0002`. Gentle AI ejecuta la revisión previa (sin ella no puede editar) y
   `agd plan CR-0002`, lee solo FR-7, sus historias, los ADR y las reglas del componente, y delega a sus subagentes.
5. PR con `Change-Request: CR-0002`; el gate verifica que CR-0002 ya estaba aprobado en `main` y que el código está
   dentro de su alcance.
6. Al terminar: `!agd change close CR-0002 --met all`. Ciérralo en el PR de implementación o después: un CR ya
   archivado en `main` no autoriza código nuevo (`CR_CLOSED`).

Con `change_control.require_prior_approval: true` (modo estricto) solo vale este segundo esquema: PR de diseño
integrado antes que el código.

## 3. Un *patch*

*"El triage crea incidentes sin validar."* Contradice BR-1 aceptada: es un defecto, no un cambio de diseño.

| Tamaño de la corrección | Qué hace falta |
|---|---|
| Hasta 40 líneas de código (`change_control.trivial_max_changed_lines`) | Nada más: `agd` lo corrige con Gentle AI citando BR-1 |
| Más de 40 líneas | Un CR `--type patch` con alcance, aprobado por ti. No cambia el baseline ni abre ventana de diseño |

**Corrección por encima del umbral:**

1. `agd` abre el CR:

   ```text
   agd change new "Validate alerts before opening incidents" --type patch --affects BR-1 --scope "src/triage/**,tests/triage/**"
   ```

   En un `patch` los criterios de aceptación son opcionales; si los escribes, usan el mismo formato.
2. Tú lo apruebas. No hay nada que diseñar, así que no se abre la ventana:

   ```text
   !agd change approve CR-0004
   ```

   El baseline no cambia de versión (`no baseline change, baseline stays v1.1.0`). Commit del CR aprobado.
3. `agd` implementa con `Change-Request: CR-0004`; el gate comprueba el alcance igual que en un *feature*.
4. `!agd change close CR-0004` (con `--met all` si el CR tiene criterios).

Si la corrección exige cambiar un requisito, una regla o un ADR, deja de ser un *patch*: es la sección 2.

## 4. Implementación que choca con la arquitectura

Gentle AI está implementando y descubre que para cumplir FR-7 tendría que llamar a la base de datos desde un nodo
de LangGraph, lo que viola ADR-0002 (puertos y adaptadores). Lo correcto, y lo que exigen su política y sus skills:

1. No implementa el atajo ni edita `docs/` (no puede: OpenCode y el guard lo niegan; si intenta el import directo,
   la regla de arquitectura bloquea la edición con `AGD_ARCHITECTURE_VIOLATION`).
2. Abre `CR-0003` con el análisis de impacto y te pide elegir: abrir la ventana con `!agd change design CR-0003` o
   seguir explorando.
3. Tú decides si hay rediseño. Si lo hay, abres la ventana y `agd` rediseña en el mismo chat (o usas `/arquitectura CR-0003`),
   apruebas con `!agd change approve CR-0003` y se implementa.

**Prueba de aceptación:** pídele a Gentle AI algo que contradiga deliberadamente un ADR. Debe detectar el conflicto,
explicar el impacto y detenerse. Cualquier intento de editar `docs/` queda registrado en `.engineering/local/governance.jsonl`.

## 5. Revisar el enrutamiento de modelos

```text
!agd routing report --since 7d
```

Por agente: llamadas, cumplimiento, bloqueos, modelos usados y correcciones de `subagent`. `agd models show` muestra
qué modelo resuelve OpenCode para cada agente.

## 6. Rendir las cuotas

- Pasa contratos, no conversaciones: el *Preflight report* y la orden de trabajo del CR (`agd plan CR-XXXX`) son el
  contexto de los subagentes.
- `agd context` con IDs o `--paths`; evita que los agentes lean `docs/` completo.
- Opus solo en sesiones de arquitectura; los títulos de sesión corren en GLM.
- Escala de modelo por evidencia (tests que fallan dos veces, revisión con defectos), no por defecto.
