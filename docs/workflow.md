# Flujo de trabajo diario

Ejemplo: una plataforma SOC con LangGraph y arquitectura hexagonal. Todo se hace desde OpenCode: los comandos `/`
lanzan cada flujo y lo que es solo tuyo (aprobar, cerrar) lo escribes en modo shell con `!agd …`
(ver [opencode.md](opencode.md)).

## 0. Mapa mental

| Fase | Agente (Tab en OpenCode) | Modelo (rol) | Escribe | Autoriza |
|---|---|---|---|---|
| Todo el flujo en un chat (por defecto) | `agd` + BMAD + Gentle AI | rol `orchestration`; rol `architecture` mientras hay una ventana de diseño abierta (`design_window_role`) | `docs/` solo con la ventana de diseño abierta; código tras la aprobación | humano: `agd change design` y `agd change approve` |
| Producto, requisitos, UX, historias | `agd-analyst` + BMAD | Sol high (`requirements`) | `docs/design/` (brief, PRD, UX, épicas), `docs/product/business-rules.md` | humano: `agd change approve` |
| Arquitectura, ADR, contratos | `agd-architect` + BMAD | Opus high (`architecture`) | `docs/design/architecture/`, `docs/architecture/`, `docs/contracts/` | humano |
| Revisión independiente | `agd-reviewer` | Sol high (`design-review`) | `review.md` del CR | — |
| Implementación | `gentle-orchestrator` (Gentle AI ODD) | Sol medium → delega | código y tests | CR aprobado o *patch* |
| Exploración / worker / verify | subagentes de Gentle AI | GLM Flash / GLM / Sol medium | código | — |

Diseño escribe `docs/`. Implementación lo lee y lo respeta. Tú abres la ventana de diseño y apruebas. Con `agd` no
hace falta cambiar de agente.

**Cuándo usar los agentes de diseño separados** (`agd-analyst`, `agd-architect`): solo cuando quieres un modelo
concreto para cada fase (por ejemplo, requisitos con un modelo y arquitectura con otro). Nunca como forma de evitar
la ventana de diseño: la ventana es tu autorización, y el camino por defecto es `agd`.

## La rama de un change request

Todo cambio se hace en **una rama corta por change request**, que termina en un PR. Dentro de la rama, el orden es
siempre el mismo:

| # | Paso | Quién | Commit |
|---|---|---|---|
| 1 | Crear la rama desde la rama por defecto: `git checkout -b cr/CR-0007-titulo` | tú | — |
| 2 | Diseño: `!agd change design CR-0007` y edición de `docs/` dentro de la ventana | tú abres; `agd` diseña | — |
| 3 | Aprobación: `!agd change approve CR-0007` | tú | **Commit de aprobación** (`docs/`, el CR, `baseline.json`): lo hace `agd` como primer paso de la implementación, antes de tocar código |
| 4 | Implementación dentro del alcance del CR | `agd` con Gentle AI | Commits con `Change-Request: CR-0007` |
| 5 | Cierre: `!agd change close CR-0007 --met all` | tú, o `agd` si cada criterio tiene un `--replay` ([cierre por el agente](#cierre-por-el-agente)) | **Último commit de la rama**, antes del merge |
| 6 | PR, CI (`governance`), revisión de CODEOWNERS, merge; se borra la rama | tú | — |

- El nombre `cr/CR-0007-…` ya cita el CR ante el gate. El número lo da `agd` al crear el CR; crea la rama en ese
  momento (la carpeta del CR aún no tiene commit y viaja contigo).
- El gate exige el orden 3 → 4: un commit de implementación anterior al de aprobación falla con
  `IMPLEMENTATION_BEFORE_APPROVAL`.
- El commit de aprobación también lo puedes hacer tú, con el mismo comando que usa el agente:
  `git add docs changes .engineering/baseline.json && git commit -m "docs: approve CR-0007" -m "Change-Request: CR-0007"`.
- El commit del cierre contiene el traslado del CR a `changes/archived/`, con su `metrics.json` (coste, errores y
  tiempos del CR, [detalle](governance.md#métricas-del-cr-metricsjson)):
  `git add changes && git commit -m "docs: close CR-0007" -m "Change-Request: CR-0007"`. Si el cierre importó las
  ejecuciones del CI del CR, añade `.engineering/ci-results.json` al `git add`: `close` imprime la línea exacta. Hazlo
  tú o pídeselo a `agd` (puede hacer `git add` y `git commit` de esos archivos; no editarlos).
- Si un CR se implementa en más de un PR, el cierre va en la rama que termina la implementación. Un CR ya archivado
  en la rama por defecto no autoriza código nuevo (`CR_CLOSED`).
- Un *patch* por debajo del umbral trivial no tiene CR, pero también va en una rama corta y un PR.

Con `change_control.require_prior_approval: true`, los pasos 1 a 3 van en un PR de diseño que se integra antes, y los
pasos 4 y 5 en otra rama.

### Cierre por el agente

Cuando **cada** criterio está cumplido y demostrado por un `--replay` que sale con 0, `agd` cierra el CR él mismo y
hace el commit del cierre. Tu decisión final es el merge del PR; el CI repite los replays con la CLI de control de la
rama base.

| Tipo de cambio | Tus pasos cuando los replays lo cubren todo | Si falta algo |
|---|---|---|
| *Feature* o estructural | 3: abrir la ventana de diseño, aprobar, hacer merge | 4: además, el cierre |
| *Patch* con criterios | 2: aprobar, hacer merge | 3: además, el cierre |
| *Patch* sin criterios | — | 3: no hay nada que repetir, así que el cierre es tuyo |

Los comandos que ejecuta `agd`, en este orden (los da `agd plan`): primero el commit de la implementación, después el
cierre y por último el commit del cierre.

```text
git add <archivos> && git commit -m "feat: <resumen>" -m "Change-Request: CR-0007"
node .engineering/agd/agd.mjs change close CR-0007 --by agent --met all --replay "AC-1=<args>" --replay "AC-2=<args>"
git add changes && git commit -m "docs: close CR-0007" -m "Change-Request: CR-0007"
```

(con `.engineering/ci-results.json` en el `git add` cuando el cierre importó ejecuciones del CI; `close` imprime la
línea exacta).

El guard de OpenCode solo lo permite si se cumplen **todas** estas condiciones; si no, lo niega con
`AGD_HUMAN_COMMAND`, dice qué falta y `agd` te da el comando para que cierres tú:

- `change_control.agent_close` no es `false` (por defecto es `true`).
- `--by agent`, estado `implemented` (sin `--status`), sin `--cwd` y en forma directa (no envuelto en otro comando).
- `--met all` o la lista de todos los criterios; ninguno con `--waived`.
- Un `--replay` por criterio. Una evidencia `--evidence` sola no basta: solo tú aceptas una evidencia que no se
  puede repetir.

La CLI repite la comprobación para `--by agent` (`CR_AGENT_CLOSE_REFUSED`) y además rechaza el cierre mientras haya
archivos sin commit fuera de `changes/` (modificados o nuevos; los ignorados por Git y `.engineering/local/` no
cuentan): los replays se ejecutan sobre el árbol de trabajo y el CI los repite sobre el commit, así que el código que
prueban tiene que estar en el commit. Después ejecuta los replays y registra `closed_by: agent` en el CR archivado. Tu
cierre (sin `--by agent`) no se rechaza por esto, pero `close` avisa con `⚠ uncommitted files outside changes/` y
la lista. En Claude Code el cierre sigue siendo solo tuyo
([governance.md](governance.md#cierre-por-el-agente)).

## 1. Bootstrap del baseline (una vez por proyecto)

Los pasos para un repositorio nuevo y para uno existente están en [getting-started.md](getting-started.md). Con el
ejemplo SOC:

1. `agd init <dir>` (instala BMAD) y commit en la rama por defecto: es el único commit que va directo ahí.
   Rama del CR: `git checkout -b cr/CR-0001-initial-baseline`.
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
   !agd change diff CR-0001
   !agd change approve CR-0001
   ```

   `digest` muestra qué se va a aceptar y `diff` su texto. `approve` valida que el baseline sea consistente (si no,
   no aprueba), lo fija en `1.0.0 accepted`, registra los archivos con su huella y los IDs nuevos, y cierra la
   ventana.
6. Dile a `agd` que continúe: hace el commit de aprobación y, si el primer código va en este mismo PR, lo implementa.
   Después, el resto de [la rama](#la-rama-de-un-change-request): cierre, PR, revisión de CODEOWNERS, merge. Si
   prefieres integrar primero solo el diseño, abre el PR tras el commit de aprobación y cierra `CR-0001` en la rama
   que lo implemente.

Con agentes separados (solo si quieres un modelo por fase): `/bootstrap` (o Tab → `agd-analyst`) para producto e
historias y `/arquitectura CR-0001` (`agd-architect`) para la arquitectura; luego el mismo `approve`.

## 2. Un *feature* nuevo

*"Enriquecer las alertas con threat intel antes del triage."* Es diseño nuevo, así que empieza por diseño.

**Con `agd`, en un chat y una rama:**

1. Pídeselo a `agd`: hace el preflight, abre `CR-0002`, explica qué cambia y te pide abrir la ventana. Crea la rama:
   `!git checkout -b cr/CR-0002-enrichment`. El CR nace con su alcance y sus criterios:

   ```text
   agd change new "Enrich alerts with threat intel" --type feature --introduces FR-7 \
     --scope "src/enrichment/**,tests/enrichment/**" \
     --criteria "FR-7: An alert is enriched with threat intel before triage." \
     --criteria "FR-7,BR-1: An alert that cannot be enriched is still validated."
   ```

   `--criteria` escribe estas líneas en `change.md`:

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
   !agd change diff CR-0002
   !agd change approve CR-0002
   ```

   `digest` lista lo que se acepta; `diff` muestra su texto. Baseline `1.1.0`; la ventana se cierra. Si el digest
   lista puntos de atención (un ítem aceptado reescrito o con otro título, una regla eliminada o modificada, un
   `except` nuevo, una revisión que pide cambios), `approve` falla con `APPROVAL_NEEDS_ACK` y no escribe nada. Si es
   lo que quieres aceptar: `!agd change approve CR-0002 --ack`. Si el CR tiene preguntas abiertas
   (`open_questions`), falla con `CR_OPEN_QUESTIONS` hasta que se respondan.
4. `agd` hace primero el commit de aprobación (docs + CR + `baseline.json`). Después ejecuta `agd plan CR-0002` (la
   orden de trabajo: alcance, cada criterio `CR-0002/AC-n` con los IDs que lo gobiernan, reglas y verificaciones) e
   implementa con Gentle AI en la misma rama; commits con `Change-Request: CR-0002`. El guard añade esa orden de
   trabajo a cada delegación a un subagente. El gate exige que el commit de aprobación preceda a los de
   implementación (`IMPLEMENTATION_BEFORE_APPROVAL`) y que el código quede dentro del alcance del CR
   (`IMPLEMENTATION_OUT_OF_SCOPE`).
5. Si el proyecto tiene CLI de control (`verification.control_cli`), `agd` verifica además cada criterio contra la
   aplicación en ejecución: ejecuta su `doctor` y la receta `Driving it` que la orden de trabajo trae para el
   criterio, comprueba los efectos y dice qué no pudo verificar ([verification.md](verification.md)). Al final te
   da el resultado por criterio y el comando de cierre con su evidencia. Antes de cerrar puedes ejecutar lo mismo que
   ejecutará el CI:

   ```text
   !agd verify --strict --diff origin/main
   !agd verify --checks
   ```

   `verify --checks` ejecuta el comando de verificación del proyecto (`ci.verification_command`, por ejemplo tus
   tests); si no has definido ninguno, lo dice y no ejecuta nada.
6. Si cada criterio tiene un `--replay`, `agd` cierra el CR y hace el commit del cierre
   ([cierre por el agente](#cierre-por-el-agente)); tú revisas el PR y haces merge. Si no, declaras los criterios, con
   la evidencia que te dio `agd`; es el último commit de la rama:

   ```text
   !agd change close CR-0002 --met all --replay "AC-1=check-enrichment --alert 42" --evidence "AC-2=tests/enrichment/fallback.test.mjs: 3 passed"
   ```

   `--replay` ejecuta ahí mismo `<verification.control_cli> check-enrichment --alert 42`, sin shell: si no sale con
   0, el cierre falla (`CR_REPLAY_FAILED`) y no se archiva nada; el gate del PR lo repite con la CLI de control de la
   rama base ([verification.md](verification.md#evidencia-reproducible---replay)). Si alguno no se entregó a
   sabiendas: `--met AC-1 --waived AC-2 --reason "AC-2=<por qué>"`. La evidencia es opcional salvo con
   `verification.require_evidence: true` (`CR_EVIDENCE_MISSING`). Después, PR y merge. Si el CR
   cambió un journey, `/verificar` pone al día su entrada del mapa de funcionalidades.

**Con agentes de diseño separados (solo si quieres un modelo por fase):**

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
4. `!agd change close CR-0004` (con `--met all` si el CR tiene criterios). Si cada criterio tiene un `--replay`, lo
   cierra `agd` ([cierre por el agente](#cierre-por-el-agente)) y tus pasos se quedan en dos: aprobar y hacer merge.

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

## 6. Convertir errores repetidos en reglas

```text
!agd garden --since 30d
```

Por componente: negaciones del guard, archivos restaurados, aprobaciones con `--ack`, criterios dispensados,
`except`, reverts y supresiones de lint, con una puntuación. Cada hallazgo sugiere un peldaño (regla de
arquitectura, lint, contrato, skill o revisión humana) y el comando siguiente, normalmente
`agd change new "…" --type structural --scope …`. La regla entra solo cuando apruebas ese CR:
[governance.md](governance.md#del-error-a-la-regla).

## 7. Rendir las cuotas

- Pasa contratos, no conversaciones: el *Preflight report* y la orden de trabajo del CR (`agd plan CR-XXXX`) son el
  contexto de los subagentes.
- `agd context` con IDs o `--paths`; evita que los agentes lean `docs/` completo.
- Opus solo en sesiones de arquitectura; los títulos de sesión corren en GLM.
- Escala de modelo por evidencia (tests que fallan dos veces, revisión con defectos), no por defecto.
