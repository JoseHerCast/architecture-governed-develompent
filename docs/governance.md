# Gobierno de arquitectura

## La regla central

| Trabajo | Quién | ¿Puede cambiar el baseline (`docs/`)? |
|---|---|---|
| **Diseño / rediseño** | El agente `agd` mientras un humano mantiene abierta la ventana de diseño de un CR; el propio humano, editando `docs/` dentro de esa ventana; `agd-analyst`, `agd-architect` (opcionales) y las skills de BMAD que ejecutan (también Claude Code, si lo usas para arquitectura) | **Sí**, dentro de un change request que aprueba un humano |
| **Implementación** | El agente `agd` fuera de la ventana, Gentle AI ODD (`gentle-orchestrator`, `gentle-ai-*`, revisores, jueces) y cualquier otro agente | **No.** Lo respeta; si el trabajo exige otro diseño, abre un CR y se detiene |

La decisión explícita de diseñar o rediseñar la toma un humano: abre la ventana de diseño del CR con
`agd change design CR-XXXX` (en OpenCode, `!agd change design CR-XXXX`). Los agentes de diseño separados (Tab en
OpenCode) son una alternativa solo para quien quiere un modelo concreto por fase; nunca una forma de evitar la
ventana. Términos: [glossary.md](glossary.md). La implementación nunca ajusta el diseño por su cuenta, ni "un poquito", ni porque
así sea más fácil.

## Jerarquía de autoridad

1. **Baseline** — `docs/`, versionado en `.engineering/baseline.json` (`version`, `status`, `history`):
   - `docs/design/` (BMAD): brief, PRD (`FR-N`, `NFR-N`, `UJ-N`), UX, spine de arquitectura, épicas e historias.
   - `docs/product/business-rules.md` (`BR-N`).
   - `docs/architecture/adr/` (ADR), `docs/architecture/components.json` (código → IDs).
   - `docs/contracts/` (`CT-N`).
2. **Change requests aprobados** — `changes/approved/`. Autorizan implementación.
3. **Código y tests** — cómo se implementa hoy; si contradice al baseline, es un defecto o un CR pendiente.
4. **Sin autoridad** — `changes/proposed/` (hasta aprobarse), `changes/archived/`, `odd/`, `.atl/`, `_bmad-output/`,
   notas de trabajo de BMAD (`review-*.md`, `*.memlog.md`), memorias de Engram, sesiones anteriores, y el mapa de
   funcionalidades (`docs/verification/features/`, ver [Verificación contra la aplicación](#verificación-contra-la-aplicación)).

## Formato del baseline

agd indexa todo Markdown bajo `docs/` (salvo notas de trabajo). Reconoce los IDs como los escribe BMAD y como los escribirías a mano:

```markdown
#### FR-1: Analyst triages an incoming alert          ← PRD de BMAD
- **NFR-2**: p95 enrichment under 2 s.                 ← NFR en viñeta (BMAD)
## BR-4: An alert is validated before it becomes an incident
- Status: accepted
- Superseded-by: BR-9                                  ← cuando cambia de significado
```

- Los IDs (`FR`, `NFR`, `BR`, `CT`, `UJ`, `AD`, `ADR`) son estables: nunca se renumeran ni se reutilizan. Para cambiar
  el significado de un ítem se marca `superseded` y se crea uno nuevo; `agd context` redirige al sucesor.
- `UJ-N` (*user journeys* del PRD) y `AD-N` (decisiones del spine de arquitectura de BMAD) se indexan igual que los
  demás, en un título (`## UJ-1: …`) o en una viñeta en negrita (`- **AD-2**: …`). Son tipos opcionales: si el proyecto
  no define ninguno (los lleva en una tabla o un diagrama), una referencia a `UJ-3` no es un error; en cuanto define
  uno, las referencias a los que no existen fallan con `UNKNOWN_REF`.
- `agd verify` falla si un ítem vigente referencia algo inexistente u obsoleto, si hay IDs duplicados o un *superseded* sin sucesor.
- `components.json` mapea rutas de código → IDs: `agd context --paths src/x.py` entrega solo lo que gobierna ese archivo.

## Ciclo de un cambio de diseño

```
(agd o la implementación detecta que necesita otro diseño) ─┐
                                                            ▼
agd change new "…" --type feature|structural --scope "src/x/**,tests/x/**" --criteria "FR-3: …"
                                               → changes/proposed/CR-0007-*/change.md (análisis de impacto,
                                                 alcance y criterios de aceptación)
agd change design CR-0007          (humano)    → abre la ventana de diseño
agd + BMAD en el mismo chat                    → edita docs/; cada archivo queda registrado para CR-0007
  (alternativa: agd-analyst / agd-architect)
agd verify                                     → baseline consistente
agd change digest CR-0007 · agd change diff CR-0007 → qué aceptaría la aprobación y su texto (solo lectura)
agd change approve CR-0007 [--ack] (humano)    → valida, sube versión, registra archivos, huellas e IDs; cierra la ventana
commit de aprobación (docs + CR + baseline.json) → lo hace el agente agd como primer paso de la implementación
agd plan CR-0007                               → orden de trabajo: alcance, criterios, IDs, reglas, verificaciones
commits de implementación con "Change-Request: CR-0007" → agd con Gentle AI ODD (misma rama o PR posterior)
agd change close CR-0007 --met all (humano)    → archivado, con cada criterio declarado cumplido o dispensado
```

Todo esto ocurre en una rama corta por CR, en ese orden, y termina en un PR: el relato completo está en
[workflow.md](workflow.md#la-rama-de-un-change-request).

Versión del baseline al aprobar: `patch` → x.y.**z**, `feature` → x.**y**.0, `structural` → **x**.0.0 (el bootstrap queda en 1.0.0).
Un CR `--type patch` que no cambia el baseline se aprueba sin subir la versión
([detalle](#aprobación-digest-y---ack)).

## Un solo camino de diseño por CR

**Por defecto: ventana de diseño y `agd change approve`.** El agente edita `docs/` directamente dentro de la ventana y
la aprobación acepta los archivos registrados. Es el camino que siguen el agente `agd`, las skills y esta documentación.

**Alternativa: borradores y `agd change promote`.** Solo cuando no se abre una ventana para ese CR; por ejemplo, el
texto se prepara fuera de OpenCode o lo propone un agente que no puede editar `docs/`. `agd change draft CR-0007 <archivo>`
y `agd change adr CR-0007 "<título>"` copian el texto propuesto a `drafts/` del CR; el humano ejecuta
`agd change approve` y después `agd change promote`, que aplica los borradores y sube la versión. Si el original cambió
desde que se hizo el borrador, exige `agd change rebase`.

Un CR usa un camino o el otro, nunca los dos:

| Código | Cuándo | Qué hacer |
|---|---|---|
| `DESIGN_WINDOW_OPEN_USE_DOCS` | `agd change draft` o `agd change adr` con una ventana abierta (de cualquier CR) | Editar `docs/` directamente dentro de la ventana |
| `CR_MIXED_DRAFTS_AND_WINDOW` | `agd change approve` de un CR que tiene borradores y, además, archivos editados en su ventana | Quitar los borradores (y sus entradas en `drafts.lock.json`) y aprobar la ventana; o cerrar la ventana, revertir sus ediciones y promover los borradores |

Los dos caminos comparten las mismas comprobaciones: alcance, criterios, registro de IDs, digest y `--ack`. Con
borradores, el digest de `approve` solo informa; el registro de IDs y el `--ack` se aplican en `promote`.

## Alcance y criterios de aceptación del CR

El CR declara, antes de que un humano lo apruebe, qué código autoriza y qué significa "terminado".

**Alcance (`scope`).** Lista de globs en el *front matter* de `change.md`. Se crea con
`agd change new … --scope "src/billing/**,tests/billing/**"` o se edita a mano:

```yaml
scope: ["src/billing/**", "tests/billing/**"]
```

Lo exige todo CR, incluido `--type patch`. El gate de CI lo usa para comprobar el código
([detalle](#qué-revisa-el-gate-de-un-pr-agd-verify---diff-originmain)).

**Criterios de aceptación.** Una línea por criterio, y nada más, en la sección "Acceptance criteria" de `change.md`:

```markdown
## 6. Acceptance criteria
- AC-1 [FR-3, BR-2]: A duplicate alert is never escalated.
- AC-2 [FR-7]: An alert older than 24 h is not triaged.
```

- `AC-N` es un ID estable y único dentro del CR; fuera del CR se cita como `CR-0007/AC-1`.
- Entre corchetes van los IDs del baseline que gobiernan el criterio (`FR`, `BR`, `NFR`, `CT`, `UJ`, `AD`, `ADR`), al
  menos uno. Deben estar vigentes una vez aceptado el cambio; pueden ser IDs que el propio CR introduce.
- Los comentarios HTML se ignoran. Cualquier otra línea no vacía de la sección es un error.
- Los CR `feature` y `structural` necesitan al menos un criterio. En un `patch` son opcionales, pero si existen deben
  estar bien formados.
- Se pueden escribir al crear el CR, con `--criteria` (se repite la opción, o se separan con `;`). La forma corta
  `"FR-3,BR-2: texto"` se numera sola:

  ```text
  agd change new "Enrich alerts" --type feature --introduces FR-7 --scope "src/enrichment/**,tests/enrichment/**" \
    --criteria "FR-7: An alert is enriched before triage." --criteria "FR-7,BR-1: An alert that cannot be enriched is still validated."
  ```

**Preguntas abiertas (`open_questions`).** Lo que solo el humano puede responder va en esa lista del *front matter*,
una pregunta por elemento. Mientras tenga alguna, el CR no se aprueba:

```yaml
open_questions: ["Which feed is the source of truth?"]
```

| Código | Cuándo (al aprobar o promover) | Qué hacer |
|---|---|---|
| `CR_SCOPE_MISSING` | El CR no tiene `scope` | Añadir `scope` al *front matter* de `change.md` |
| `CR_ACCEPTANCE_MISSING` | Un CR `feature` o `structural` no tiene ningún criterio | Añadir una línea por criterio con el formato anterior |
| `CR_ACCEPTANCE_MALFORMED` | Una línea de la sección no es un criterio válido, no cita IDs o repite un `AC-N` | Corregir la línea que indica el mensaje |
| `CR_ACCEPTANCE_UNKNOWN_ID` | Un criterio cita un ID que no existe en el baseline o no está vigente | Citar un ID vigente, o definirlo en el mismo CR |
| `CR_OPEN_QUESTIONS` | `open_questions` no está vacío | Responder cada pregunta en el diseño y vaciar la lista |

Mientras el CR sigue `proposed`, `agd verify` muestra estos problemas como avisos (salvo `CR_ACCEPTANCE_UNKNOWN_ID`,
que solo se comprueba al aprobar), para verlos antes de pedir la aprobación.

Los requisitos de alcance y de criterios se pueden desactivar en `.engineering/governance.json` con
`change_control.require_scope: false` y `change_control.require_acceptance: false`.

## Ventana de diseño

Un humano decide cuándo se puede tocar el baseline y para qué CR. Es un comando solo humano: el guard lo niega a
cualquier agente, igual que `approve`.

| Comando | Efecto |
|---|---|
| `agd change design CR-0007` | Abre la ventana para un CR en estado `proposed`. Solo puede haber una abierta (`DESIGN_WINDOW_OPEN`). |
| `agd change design --close` | La cierra sin aprobar; los archivos ya editados quedan como están ([qué hacer con ellos](#recuperación)). |
| `agd change digest CR-0007` | Muestra qué aceptaría la aprobación. Solo lectura; también lo ejecutan los agentes. |
| `agd change diff CR-0007` | Muestra el texto detrás del digest: el diff de esos archivos contra el punto donde la rama salió de la rama por defecto (`main` o `master`; agd la encuentra). Solo lectura. |
| `agd change approve CR-0007 [--ack]` | Acepta todo archivo del baseline que cambió desde que se abrió la ventana de ese CR, y la cierra. |
| `agd change reject CR-0007` | Rechaza un CR `proposed` y cierra su ventana. Sobre un CR ya aprobado falla con `CR_NOT_PROPOSED`. |
| `agd status` | Muestra la ventana abierta y los archivos registrados. |

- El estado vive en `.engineering/local/design-window.json` (ruta solo humana): el CR, quién la abrió, una huella de
  cada archivo normativo en el momento de abrirla (`snapshot`) y los archivos que el guard vio editar (`files`).
- Mientras está abierta, el guard permite editar las rutas normativas a los agentes que tienen el *allow* nativo de
  `docs/**`: `agd` y los agentes de diseño. Cada archivo editado se registra para ese CR, también los que cambia un
  comando de shell.
- **Las ediciones humanas cuentan.** Lo que tú edites en `docs/` con tu editor mientras la ventana está abierta entra
  en la aprobación igual que lo del agente. El digest lo lista aparte, como `Edited outside the agent`, para que
  compruebes que pertenece a ese CR.
- Al aprobar otro CR, los archivos registrados en la ventana nunca entran en su aprobación.
- Sin ventana abierta, el guard niega a `agd` editar el baseline. `agd-analyst` y `agd-architect` conservan su permiso
  por nombre (compatibilidad).
- **Modelo de diseño.** Con `design_window_role` en `models.json`, el agente `agd` usa el rol de diseño mientras la
  ventana está abierta ([model-routing.md](model-routing.md#modelo-de-diseño-mientras-hay-una-ventana-abierta)).

Límites conocidos:

- Los subagentes de Gentle AI no pueden editar `docs/` ni con la ventana abierta: el *deny* nativo de OpenCode es
  final y el guard no puede levantarlo.
- El registro de IDs compara todo el índice: si se aprueba otro CR mientras hay una ventana abierta, sus IDs nuevos
  pueden atribuirse a ese otro CR. Además, ese otro CR puede aceptar una edición humana hecha durante la ventana que
  el guard no registró. Aprueba o cierra la ventana antes de aprobar otro CR.
- La ventana compara con el momento en que se abrió por primera vez. Si la cierras con `agd change design --close`
  y la vuelves a abrir para el mismo CR, continúa desde esa primera huella: lo editado antes sigue entrando en su
  aprobación ([Recuperación](#recuperación)).

## Registro de IDs

`baseline.json` guarda en `ids` cada ID del baseline (`title`, `status`, CR y versión que lo definió, y
`body_sha256`, la huella del texto del ítem), y cada entrada de `history` guarda en `ids` el diff de esa aprobación
(`added`, `changed`, `removed`, `rewritten`). `agd change approve` (y `promote`) lo calcula comparando `docs/` con el
registro y rechaza la aprobación, sin escribir nada, si:

| Código | Cuándo | Qué hacer |
|---|---|---|
| `CR_EMPTY` | Un CR `feature` o `structural` no cambia ningún archivo del baseline ni ningún ID | Hacer el cambio de diseño; si es una corrección sin cambio de diseño, usar `--type patch` |
| `INTRODUCED_MISSING` | Un ID de `introduces` no existe en el baseline | Definirlo en `docs/` o quitarlo de `introduces` |
| `ID_REUSED` | Un ID de `introduces` ya estaba definido | Usar un ID nuevo |
| `ID_REMOVED` | Se borró un ID | Restaurarlo y marcarlo `superseded` o `deprecated` |
| `ID_CHANGED_WITHOUT_AFFECTS` | Cambió el título de un ID que el CR no lista en `affects` | Listarlo en `affects` |
| `ID_REWRITTEN_WITHOUT_AFFECTS` | Cambió el texto de un ítem aceptado que el CR no lista en `affects` | Listarlo en `affects`; o restaurar el texto aceptado y sustituir el ítem por uno nuevo (`superseded`) |

Aviso (no bloquea): `ID_NOT_INTRODUCED`, un ID nuevo que el CR no lista en `introduces`.

La huella del texto solo se compara, y solo se actualiza, para los ítems de los archivos que esa aprobación acepta.
Un ítem reescrito y listado en `affects` no falla, pero exige `--ack` (sección siguiente).

Baselines anteriores, sembrado en la siguiente aprobación:

| Falta en `baseline.json` | Qué ocurre | Marca en `history` |
|---|---|---|
| `ids` | Se registra todo el índice. Solo los IDs de `introduces` se atribuyen a ese CR; los demás quedan con `cr: null`. Las comprobaciones de IDs borrados o cambiados empiezan con la aprobación siguiente. | `ids.seeded: true` |
| `body_sha256` de algún ID | Se registra la huella actual. La comprobación de texto reescrito empieza, para ese ID, con la aprobación siguiente. | `ids.hashes_seeded: true` |
| `rules` (registro de reglas) | Si el CR no toca `rules.json`, las reglas actuales se toman como aceptadas. Si lo toca, no se sabe qué cambió: esa aprobación exige `--ack` una vez. | `rules.seeded: true` |

## Aprobación: digest y `--ack`

`agd change digest CR-0007` muestra, sin escribir nada, lo que `approve` (o `promote`, si el CR lleva borradores)
aceptaría. `approve` y `promote` imprimen el mismo digest. Mismo estado, mismo texto.

```text
Digest of CR-0002 (feature): baseline v1.0.0 -> v1.1.0
IDs
  added: none
  changed: none
  rewritten: FR-1
Architecture rules (docs/architecture/rules.json)
  rules added: AR-1
  rules removed: none
  rules changed: none
  except added: none
Normative files accepted (2)
  ~ docs/architecture/rules.json
  ~ docs/product/requirements.md
Edited outside the agent (1): accepted, but not recorded by the guard; check they belong to CR-0002
  ? docs/product/requirements.md
Review
  review: ready for human approval (changes/proposed/CR-0002-enrichment/review.md)
  stamp: a review of exactly these files carries the line "Reviewed: 0bcb8bbd017c"
Attention (1): review these; accepting them needs --ack on approve/promote
  ! FR-1: the body of an accepted item was rewritten
```

Cómo leerlo, de arriba abajo:

| Bloque | Qué mirar |
|---|---|
| Primera línea | El tipo del CR y a qué versión pasa el baseline (`(unchanged)` en un `patch` sin cambio de diseño) |
| `IDs` | `added`: ítems nuevos. `changed`: cambió el título o el estado. `rewritten`: cambió el texto de un ítem ya aceptado |
| `Architecture rules` | Reglas nuevas, eliminadas o modificadas, y cada `except` añadido (la regla deja de aplicar ahí) |
| `Normative files accepted` | Los archivos que quedarán aceptados, con su huella. Si falta uno que esperabas, no se editó dentro de la ventana |
| `Edited outside the agent` | Archivos de esa lista que el guard no vio editar: los cambiaste tú, o un comando. Se aceptan igual |
| `Review` | El veredicto de `agd-reviewer`, si hay revisión, y el sello que la ata a estos archivos |
| `Attention` | Lo que exige `--ack`. Si no aparece, la aprobación no lo pide |

Para leer el texto y no solo la lista: `agd change diff CR-0002`.

**Revisión independiente.** `agd-reviewer` (`/revisar CR-0002`) escribe `review.md` en la carpeta del CR y lo termina
con dos líneas que agd lee:

```text
Reviewed: 0bcb8bbd017c
Verdict: ready for human approval
```

- `Verdict:` admite `ready for human approval` o `changes required`. Con `changes required`, la aprobación exige
  `--ack`. Sin una línea de veredicto legible, el digest lo dice (`unreadable verdict`).
- `Reviewed:` copia el sello de 12 caracteres que imprime el digest. Si los archivos cambian después de la revisión,
  el sello ya no coincide y el digest marca la revisión como `stale`. Una revisión `stale` no bloquea: decide tú si
  pedir otra.

Los **puntos de atención** son cambios que debilitan o reescriben diseño ya aceptado. `approve` no puede preguntar
(se ejecuta desde el modo shell), así que con puntos de atención falla con `APPROVAL_NEEDS_ACK`, sin escribir nada,
hasta que el humano repite el comando con `--ack`:

```text
!agd change approve CR-0002 --ack
```

| Exige `--ack` | No lo exige |
|---|---|
| Texto reescrito de un ítem aceptado (`rewritten`) | IDs nuevos |
| Título cambiado de un ítem aceptado | Cambios de estado (`accepted` → `superseded`…) |
| Regla de arquitectura eliminada o modificada | Reglas de arquitectura nuevas |
| `except` añadido a una regla (la regla deja de aplicar ahí) | |
| `rules.json` modificado en un baseline sin registro de reglas | |
| Revisión con `Verdict: changes required` | Revisión `ready for human approval`, `stale` o ausente |

**Registro de reglas.** `baseline.json` guarda en `rules` cada regla aceptada (`sha256` de la regla sin sus excepciones
y la lista `except`), y cada entrada de `history` guarda en `rules` el diff (`added`, `removed`, `changed`,
`except_added`). El registro solo se mueve cuando `rules.json` es uno de los archivos aceptados.

**CR `patch` sin cambio de baseline.** Una corrección por encima del umbral trivial que no cambia el diseño se
autoriza con un CR `--type patch` con `scope`. No necesita ventana: `baseline.json` no cambia (ni versión ni
`history`) y el CR registra `baseline_after` con la versión vigente y `accepted_files: []`.

```text
✓ CR-0004 approved by Ana Perez: no baseline change, baseline stays v1.1.1
```

## Orden de trabajo (`agd plan`)

`agd plan CR-0007` genera la orden de trabajo de un CR aprobado a partir del CR y del baseline aceptado, sin ningún
modelo de por medio: misma entrada, mismo texto. Es de solo lectura y los agentes pueden ejecutarlo. Para un CR aún
`proposed` falla con `CR_NOT_APPROVED`.

```text
# Work order CR-0001: Initial baseline
Type: structural · State: approved (approved) · Baseline: v1.0.0 (accepted) · accepted by this change request: v1.0.0
Source: changes/approved/CR-0001-initial-baseline/change.md and the accepted baseline (docs/). They outrank any summary, task document or memory; on a conflict, they win.

## Scope (the only paths this change request authorizes)
- src/**
- tests/**

## Acceptance criteria (1)

### CR-0001/AC-1
Text: A duplicate alert is never escalated.
Governed by:
- FR-1 [accepted] Triage an incoming alert — docs/product/requirements.md:23
- BR-1 [accepted] A duplicate alert is never escalated — docs/product/business-rules.md:17
Components and code paths:
- none mapped to these IDs in components.json

## Architecture rules on the scope (enforced on every edit and in CI)
- none

## Closing
Allowed edit surfaces: src/**, tests/**. Nothing else; a needed file outside them means stop and report.
Required checks:
- node .engineering/agd/agd.mjs arch check
- node .engineering/agd/agd.mjs verify
- tests: at least one per criterion, named or commented with its ID (CR-0001/AC-1)
Report: one line per criterion ID, met or not met, with the test or evidence.
Close command for the user (one --evidence per met criterion; --reason for a waived one): agd change close CR-0001 --met AC-1 --evidence "AC-n=<command or file>: <result>"
Commit trailer: Change-Request: CR-0001
```

**Receta de verificación.** En un proyecto que usa la verificación (existe `verification.feature_map_dir` o hay
`verification.control_cli`), cada criterio añade la sección `## Driving it` de las entradas del mapa de
funcionalidades de sus *user journeys*, literal: los `UJ-n` que cita el criterio y los que citan sus IDs (un `FR`
que menciona `UJ-1`). Si no hay entrada, lo dice: `no feature map entry: verify with tests`. Con `control_cli`, el
cierre añade su `doctor`. Ejemplo y formato: [verification.md](verification.md#cómo-lo-usa-agd-plan).

**Inyección en las delegaciones.** El guard añade un bloque al `prompt` de cada llamada a la herramienta `subagent`,
para que el subagente reciba el contrato y no un resumen del agente que delega:

| Situación | Qué se añade |
|---|---|
| Hay exactamente un CR aprobado | Su orden de trabajo completa, cortada a `runtime.work_order_max_chars` (8000) con la indicación de cómo leer el resto |
| Hay varios CR aprobados y uno está iniciado (`agd change start <CR>`, humano) | La orden de trabajo completa del CR iniciado |
| Hay varios CR aprobados y ninguno iniciado | La lista de CR aprobados y el comando `agd plan <CR>` |
| No hay ningún CR aprobado | Aviso de que solo cabe un *patch* acorde con el baseline |

- El bloque se añade una sola vez por delegación y cada inyección queda en `.engineering/local/governance.jsonl`
  (`work_order.injected`). Si falla, la delegación continúa y el error queda registrado.
- Se desactiva con `"runtime": { "inject_work_order": false }` en `.engineering/governance.json`.
- Verificado en la prueba de host con un modelo simulado; no ejercitado con un modelo real
  ([compatibility.md](compatibility.md)).

## Cierre del CR

`agd change close CR-0007` (humano) archiva el CR. Para cerrarlo como `implemented` (por defecto), el humano declara
cada criterio de aceptación exactamente una vez, como cumplido o dispensado:

```text
!agd change close CR-0007 --met all
!agd change close CR-0007 --met AC-1,AC-2 --waived AC-3
```

`--met all` equivale a todos los criterios que no están en `--waived`. El resultado queda en el *front matter* del CR
(`criteria_met`, `criteria_waived`). Un CR sin criterios (un `patch`, o uno aprobado antes de que existieran) se
cierra sin `--met` ni `--waived`: usarlos ahí es un error. Un cierre con `--status withdrawn` no pide nada.

| Código | Cuándo | Qué hacer |
|---|---|---|
| `CR_CRITERIA_UNSTATED` | Falta declarar algún criterio | Añadirlo a `--met` o a `--waived` (o usar `--met all`) |
| `CR_CRITERIA_INVALID` | Se declara un ID que no es un criterio del CR, o el mismo criterio dos veces; o se usa `--met` / `--waived` / `--evidence` / `--replay` en un CR sin criterios; o una evidencia, reproducción o razón no empieza por un criterio que corresponda | Declarar cada criterio una sola vez; sin criterios, `agd change close CR-0007` a secas |
| `CR_EVIDENCE_MISSING` | Con `verification.require_evidence: true`, falta la evidencia (o la reproducción) de un criterio cumplido o la razón de uno dispensado | Añadir la opción que da el mensaje |
| `CR_REPLAY_FAILED` | Un `--replay` terminó con salida distinta de 0, superó el tiempo o no arrancó; o no hay `verification.control_cli`. No se archiva nada | Corregir el comportamiento o los argumentos y cerrar de nuevo |
| `CR_AGENT_CLOSE_REFUSED` | Un cierre con `--by agent` sin la prueba completa: algún criterio sin `--replay`, no declarado como cumplido o dispensado; un estado distinto de `implemented`; un CR sin criterios; o `change_control.agent_close: false`. También, archivos sin commit fuera de `changes/` (la implementación no está en el commit). No se archiva nada | Que cierre el humano, con su nombre; o, si solo falta el commit, hacer el commit de la implementación y cerrar de nuevo ([cierre por el agente](#cierre-por-el-agente)) |

**Evidencia.** `--evidence "AC-1=<comando o archivo>: <resultado>"` (se repite, una por criterio cumplido) y
`--reason "AC-3=<por qué>"` (una por criterio dispensado; sin `AC-n=`, vale para todos los dispensados) quedan en el
*front matter* del CR archivado como `criteria_evidence` y `criteria_waived_reasons`. Son opcionales salvo con
`"verification": { "require_evidence": true }`: entonces falta una y el cierre falla con `CR_EVIDENCE_MISSING`.
Detalle: [verification.md](verification.md#evidencia-al-cerrar).

**Evidencia reproducible.** `--replay "AC-1=<argumentos>"` (se repite, solo criterios cumplidos) guarda los
argumentos de la CLI de control en `criteria_replay`. `close` ejecuta `<verification.control_cli> <argumentos>` desde
la raíz, sin shell, con un entorno reducido y con el tiempo máximo `verification.replay_timeout_seconds` (120 s), antes
de archivar: si sale con un código distinto de 0, falla con `CR_REPLAY_FAILED` y no archiva nada. Si pasa, cuenta como
evidencia (`AC-1=replay: <argumentos> (exit 0)`, salvo que ese criterio tenga su propio `--evidence`). El gate del PR
la vuelve a ejecutar con la `control_cli` de la rama base ([gate de un PR](#qué-revisa-el-gate-de-un-pr-agd-verify---diff-originmain)). Contrato y
seguridad: [verification.md](verification.md#evidencia-reproducible---replay).

```text
!agd change close CR-0007 --met AC-1,AC-2 --waived AC-3   --replay "AC-1=check-triage --alert 42"   --evidence "AC-2=tests/triage/duplicates.test.mjs: 6 passed" --reason "AC-3=needs the production feed"
```

`close` es una declaración humana (o del agente, solo con un replay por criterio: ver abajo): no ejecuta tests ni
`ci.verification_command`, solo los `--replay` que se le dan.
La evidencia de los tests la da el gate
([`verify --checks`](#comando-de-verificación-del-proyecto-verify---checks)), que bloquea el merge.

**Cuándo cerrar.** Como último commit de la rama del CR, antes del merge: así el PR contiene el diseño, la aprobación,
el código y el cierre. El gate lo admite (un CR archivado como `implemented` en el mismo PR sigue autorizando su
código). Cerrar después del merge también funciona, pero deja el CR `approved` en la rama por defecto hasta otro PR.

### Cierre por el agente

Si cada criterio está cumplido y tiene un `--replay` que pasa, el agente cierra el CR él mismo; tu decisión final es el
merge. El interruptor es `change_control.agent_close` (por defecto `true`; `false` deja el cierre solo para humanos).

```text
git add src tests && git commit -m "feat: triage enrichment" -m "Change-Request: CR-0007"
node .engineering/agd/agd.mjs change close CR-0007 --by agent --met all --replay "AC-1=check-triage --alert 42" --replay "AC-2=check-duplicates"
```

Primero el commit de la implementación y después el cierre: los replays se ejecutan sobre el árbol de trabajo y el CI
los repite sobre el commit.

| Condición | Quién la comprueba |
|---|---|
| `change_control.agent_close` no es `false` | guard y CLI |
| `--by agent`, estado `implemented`, sin `--cwd`, forma directa (no envuelta en otro comando) | guard (la CLI comprueba el estado) |
| `--met all` (o todos los criterios), ningún `--waived` ni `--reason` | guard y CLI |
| Un `--replay` por criterio; un CR sin criterios no se puede cerrar así (no hay nada que repetir) | guard y CLI |
| Ningún archivo sin commit fuera de `changes/` (modificado o nuevo, también los del alcance del CR; no cuentan los ignorados por Git ni `.engineering/local/`) | CLI |
| Cada replay sale con 0 al cerrar (`CR_REPLAY_FAILED`) y otra vez en el CI con la CLI de control de la rama base | CLI y gate |

Si falta algo, el guard lo niega con `AGD_HUMAN_COMMAND`, dice qué falta y el agente te da el comando para que
cierres tú. El CR archivado registra `closed_by: agent`. La instantánea de rutas protegidas conserva solo los archivos
de ese CR (`changes/approved/CR-0007-…` y `changes/archived/CR-0007-…`, con su `metrics.json`) y
`.engineering/ci-results.json` si la importación del cierre solo lo hizo crecer (ninguna ejecución quitada, ningún
fallo reescrito ni desligado de su CR). Cualquier otro archivo protegido que cambie el mismo comando se restaura
(`kept_agent_close` en el registro de gobierno).

**Cómo sabe la CLI quién cierra.** Por `--by agent`. El guard de OpenCode obliga a un agente a declararlo: un cierre
de agente sin `--by agent` (o con otro nombre) se niega. La CLI no puede distinguir por sí misma a una persona de un
agente que usa la misma máquina y el mismo `git user.name`, así que su comprobación es una segunda barrera, no la
primera: un agente sin guard que firma con un nombre humano no se detecta ahí, como cualquier otro comando humano. Por
eso la garantía dura sigue siendo el PR: el CI repite los replays y CODEOWNERS revisa `changes/archived/`.

**Claude Code.** Sus permisos son patrones sobre el texto del comando y no pueden expresar "un replay por criterio".
Por eso `.claude/settings.json` sigue negando `change close` entero: en Claude Code el cierre es siempre humano, y el
cierre por el agente solo existe en OpenCode, donde el guard comprueba la condición.

### Métricas del CR (`metrics.json`)

Cada cierre (humano o del agente) deja en la carpeta archivada del CR un `metrics.json`: cuánto costó, cuántos errores
hubo y cuánto tardó. Lo escribe `close` con los registros locales de **esta máquina**; al hacer commit del cierre, pasa
a ser dato del repositorio, igual en todos los clones. No hay comando extra.

| Campo | Qué es | De dónde sale |
|---|---|---|
| `timings` | `created`, `design_opened`, `approved`, `closed` y los días entre ellos (`days_to_approve`, `days_approve_to_close`, `days_total`, con dos decimales) | *Front matter* del CR: `created_at` (fecha y hora; `change new` lo escribe junto a `created`, que es solo la fecha; un CR anterior sin `created_at` usa `created`, medianoche UTC), `design_opened_at` (lo guarda la aprobación desde la ventana de diseño; una ventana reabierta conserva su primera apertura), `approved_at`, `closed_at` |
| `sessions`, `tokens`, `cost_usd`, `by_model` | Sesiones distintas, tokens (`input`, `output`, `reasoning`, `cache_read`, `cache_write`) y coste, en total y por modelo | Líneas de `.engineering/local/usage.jsonl` con `cr` igual al CR |
| `mistakes` | Una cifra por señal del jardinero ([señales](#señales-y-de-dónde-salen)), en su orden | Locales: líneas de `governance.jsonl` y `routing.jsonl` con ese `cr`. Repositorio: historia del baseline (`ack`, `except`), *front matter* (`waived`, `dropped`), reverts con su *trailer* (`revert`), `ci-results.json` (`ci_failed`). `suppression` siempre es `null`: no se puede atribuir a un CR al cerrarlo |
| `replays` | `criteria` (criterios del CR) y `run` (los que tienen `--replay`) | El CR |
| `ci` | `runs` y `failed` del CR | `.engineering/ci-results.json`, después de la [importación del cierre](#resultados-del-ci-agd-ci-import) |

**Cómo se atribuye una línea.** El guard añade a cada línea de `usage.jsonl`, `routing.jsonl` y `governance.jsonl` la
rama (`branch`) y el CR (`cr`): primero `change_control.branch_pattern` sobre la rama (`feat/CR-0007-x` → `CR-0007`);
si no nombra ninguno, el CR iniciado con `agd change start`; si no, `null`. Lee `.git/HEAD` directamente (sin lanzar
`git`) como mucho cada 5 s. Una línea que ya tiene su propio `cr` (una edición en la ventana de diseño, una negación
por confianza) lo conserva.

**Lo que no se midió es `null`, nunca 0.** Sin ninguna línea de uso con ese CR en esta máquina, `sessions`, `tokens`,
`cost_usd` y `by_model` son `null`; sin ninguna línea local con ese CR, las señales locales también. Las líneas
escritas antes de esta versión no tienen `cr` y no cuentan. `ci` es `null` si no se importó nada del CR. Si varias
personas trabajaron el CR, `metrics.json` solo cuenta las sesiones de quien lo cerró.

**Determinista.** Claves en orden fijo, mapas ordenados, LF: los mismos registros dan los mismos bytes.

**Quién lo lee.** `agd metrics` junta los `metrics.json` de los CR cerrados en un periodo y los convierte en
decisiones (coste y días por *feature*, espera al humano, tendencia): [metrics.md](metrics.md).

## Barreras y qué garantiza cada una

| Barrera | Dónde | Qué impide |
|---|---|---|
| Política + skills | instrucciones inyectadas a todos los agentes, `AGENTS.md`, skills `engineering-*`, overrides de BMAD | Implementar sin preflight; leer historial como verdad; renumerar IDs |
| Permisos nativos de OpenCode | `.opencode/opencode.jsonc` (deny `docs/**` global) + allow solo en los agentes de diseño | Que un agente de implementación edite `docs/`; que cualquiera toque aprobaciones o `.engineering/` |
| `agd-guard` | plugin | Escrituras por shell a `docs/` desde implementación; comandos humanos (`agd change approve`, `agd update`…) desde cualquier agente, incluso escondidos en otro comando (un solo clasificador para la forma directa y la envuelta); la única excepción es el [cierre por el agente](#cierre-por-el-agente) con un replay por criterio. Lo de solo lectura sí pasa: Git de consulta (`status`, `log`, `diff`, `branch`, `stash list`, `remote`, `rev-list`, `merge-base`…), `git add` y `git commit` (preparar y confirmar el baseline aprobado no es editarlo), lectores de PowerShell y copiar *desde* una ruta protegida hacia otra carpeta. |
| Instantánea de rutas protegidas | plugin, alrededor de cada comando de shell de un agente | Que un script, un `git apply` o un glob cambien `docs/` o rutas solo humanas sin que el texto del comando lo delate: lo cambiado se restaura y se informa al agente ([detalle](#instantánea-alrededor-de-cada-comando-de-shell)) |
| Huellas del baseline | `agd change approve`, `agd verify` | Que una aprobación pase por alto archivos aceptados borrados o editados: se comparan con las huellas SHA-256 de `baseline.json`, aunque el baseline no esté en Git. `verify` avisa `BASELINE_UNTRACKED` si el baseline aceptado no tiene commit. |
| Preflight obligatorio | plugin | Que un agente de implementación edite archivos sin haber consultado el baseline en su sesión |
| Reglas de arquitectura | plugin + CI (`docs/architecture/rules.json`) | Ediciones que introducen dependencias prohibidas por un ADR (bloqueo al editar, error en `agd verify`) |
| Aprobación informada | `agd change digest`, `agd change approve` / `promote` | Que se acepte sin verlo un ítem reescrito, una regla debilitada o un `except` nuevo (`--ack`); que se apruebe un CR sin alcance o sin criterios |
| Orden de trabajo | `agd plan`, plugin | Que el implementador reciba una paráfrasis del diseño en lugar del CR aprobado |
| Gate de CI | `engineering-gates.yml` | Cambios en `docs/` sin un CR aprobado en el mismo PR; ediciones posteriores a la aprobación (huella SHA-256); código no trivial sin un CR aprobado, fuera del alcance del CR citado, amparado en un CR ya cerrado o comprometido antes del commit de aprobación; que un PR relaje su propio gate editando `governance.json` o el CLI vendorizado (lo juzga el agd de la rama base, en modo estricto) |
| CODEOWNERS + branch protection | GitHub | Que alguien (o un agente con tus credenciales) integre cambios de diseño sin revisión humana |

La garantía dura está en Git. Configura en GitHub, para la rama por defecto: *Require a pull request before merging*,
*Require review from Code Owners* y el status check `governance`.

Las rutas solo humanas incluyen el gobierno de los propios agentes: sus prompts (`.opencode/agents/**`), skills,
comandos, el plugin, `.opencode/opencode.jsonc`, los workflows de CI y `CODEOWNERS`. Se añaden siempre, aunque tu
`governance.json` declare su propia lista `human_only_paths`.

### Instantánea alrededor de cada comando de shell

El filtro de comandos lee el **texto** del comando, y un texto se puede rodear (un script, una variable, un
intérprete). Por eso hay una segunda barrera que mira el **resultado**: antes de cada comando de shell de un agente,
el guard guarda en memoria el contenido de las rutas normativas y solo humanas; al terminar, compara.

| Lo que cambió | Qué hace el guard |
|---|---|
| Ruta solo humana, o `docs/` sin ventana de diseño | Restaura el contenido anterior, retira los archivos creados y añade al resultado del comando una nota `AGD_SHELL_PROTECTED` para el agente |
| `docs/` con la ventana abierta | Lo deja y lo registra para el CR de la ventana |
| El contenido nuevo es exactamente el que Git tiene en `HEAD` (tras un `pull`, un `merge` o un cambio de rama) | Lo deja: viene del historial, no de una edición. Queda registrado con `kept_committed: true` |
| Un humano ejecutó un comando `agd` solo humano mientras tanto (una aprobación desde otra terminal) | Lo deja: esos archivos son del humano. Queda registrado con `kept_human_command: true` |

- Nada se destruye: lo que el comando había escrito se mueve a `.engineering/local/reverted/<fecha-hora>/`, con la
  misma ruta relativa.
- Cada caso queda en `.engineering/local/governance.jsonl` como `shell.protected_change` (comando, archivos
  restaurados, retirados y no restaurables).
- El comando ya terminó cuando el guard compara: no puede hacerlo fallar, solo deshacer el cambio y avisar.
- Un archivo mayor que `runtime.protect_shell_max_file_bytes` (1 MiB) no se guarda en memoria: su cambio se detecta y
  se informa, pero no se puede restaurar.
- Se desactiva con `runtime.protect_shell_writes: false`.

## Qué revisa el gate de un PR (`agd verify --diff origin/main`)

- **Diseño:** todo archivo de `docs/` modificado debe pertenecer a una aprobación nueva registrada en `baseline.json`
  (CR aprobado en ese PR) y su contenido debe coincidir con la huella registrada al aprobar.
- **Implementación:** más de 40 líneas de código gobernado exigen `Change-Request: CR-XXXX` (commit o descripción
  del PR, o rama `cr/CR-XXXX-…`) de un CR aprobado, o archivado como `implemented` en ese mismo PR. Un CR rechazado o
  retirado no autoriza código (`CR_NOT_APPROVED`).
- **Alcance:** cada archivo de código gobernado del diff debe coincidir con el `scope` de al menos uno de los CR
  citados (`IMPLEMENTATION_OUT_OF_SCOPE`). Si el CR ya estaba aprobado en la rama base, se usa el `scope` de la base:
  el PR no puede ampliarlo.
- **Orden en la misma rama** (`change_control.require_prior_approval: false`, por defecto): diseño y código pueden ir en
  una sola rama y PR si el commit de aprobación es ancestro de cada commit de implementación de ese CR. Si no,
  `IMPLEMENTATION_BEFORE_APPROVAL`. Con un *squash* todo queda en un commit: pasa solo si el CR se aprueba en ese mismo commit.
- **Aprobación previa obligatoria** (`require_prior_approval: true`): el CR debe estar aprobado ya en la rama base, es
  decir, PR de diseño integrado antes que el código (`CR_APPROVED_IN_SAME_CHANGE`).
- **Gobierno de la rama base:** el diff se juzga con el `governance.json` de la rama base, no con el del PR. Si el PR
  lo modifica, el gate avisa `GOVERNANCE_CHANGED` y los valores nuevos aplican después del merge. Si la base no tiene
  `governance.json` (primera adopción), se usa el del PR.
- **Evidencia reproducible:** por cada CR que el PR cierra como `implemented`, vuelve a ejecutar sus
  `criteria_replay` con la `verification.control_cli` de la rama base, nunca la del PR, sin shell. Uno que falla es
  `REPLAY_FAILED` (error); si la base no tiene `control_cli`, `REPLAY_UNAVAILABLE` (aviso no tolerado). Los que
  pasan quedan en la nota `REPLAY_OK`. Se desactiva con `verification.replay_in_ci: false`
  ([verification.md](verification.md#evidencia-reproducible---replay)).
- Todo es configurable en `.engineering/governance.json` (`design_agents`, `normative_paths`, `implementation_paths`,
  `change_control.exempt_paths`, umbrales).

**Qué es código gobernado.** Un archivo cuenta como implementación si cumple una de estas dos condiciones:

- está bajo `implementation_paths`; o
- tiene extensión de código (`.py`, `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.go`, `.java`, `.kt`, `.kts`, `.cs`,
  `.rb`, `.php`, `.rs`, `.swift`, `.scala`, `.c`, `.cc`, `.cpp`, `.h`, `.hpp`, `.vue`, `.svelte`, `.ex`, `.exs`,
  `.dart`), en cualquier carpeta.

Quedan fuera `normative_paths`, `human_only_paths`, la carpeta de CR (`changes/**`) y `change_control.exempt_paths`
(por defecto `.opencode/**`, `.claude/**`, `.github/**`, `.agents/**`, `.atl/**`, `_bmad/**`, `_bmad-output/**`,
`node_modules/**`). Los tests son código gobernado: inclúyelos en el `scope`.

Esta definición aplica al gate de CI. El guard en ejecución (`implementation_edits`) y el aviso
`UNMAPPED_IMPLEMENTATION` siguen usando solo `implementation_paths`.

**Códigos del gate sobre el CR citado:**

| Código | Nivel | Cuándo | Qué hacer |
|---|---|---|---|
| `IMPLEMENTATION_WITHOUT_CR` | error | Código gobernado por encima del umbral sin ningún CR citado | Citar el CR en un commit, en el PR o en el nombre de la rama |
| `IMPLEMENTATION_OUT_OF_SCOPE` | error | Archivos de código fuera del `scope` de los CR citados | Citar el CR que los autoriza o abrir uno nuevo; el `scope` de un CR aprobado en la base no se amplía |
| `CR_CLOSED` | error | El CR citado ya estaba archivado en la rama base | Abrir un CR nuevo. Cerrar el CR en el mismo PR que lo implementa sí es válido |
| `CR_NOT_APPROVED` | error | El CR citado sigue `proposed`, o se archivó como rechazado o retirado | Aprobarlo antes de implementar, o citar otro |
| `CR_WITHOUT_SCOPE` | aviso | El CR citado no tiene `scope` (aprobado antes de que fuera obligatorio): autoriza cualquier ruta | Nada; los CR nuevos declaran su alcance |
| `GOVERNANCE_CHANGED` | aviso | El PR modifica `.engineering/governance.json` | Revisión humana del cambio de configuración |
| `HUMAN_ONLY_CHANGED` | aviso | El PR toca rutas solo humanas | Revisión de CODEOWNERS |

Estos tres avisos están en la lista tolerada: no hacen fallar el gate. El catálogo completo, con todos los códigos
del gate: [error-codes.md](error-codes.md#gate-de-un-pr-agd-verify---diff-base).

### Qué ejecuta el workflow

`engineering-gates.yml` (job `governance`) ejecuta, en cada PR:

| Paso | Comando | Con qué se juzga |
|---|---|---|
| CLI de la rama base | `git archive origin/<base> .engineering/agd`, copiado fuera del checkout | El PR no puede cambiar el programa que lo juzga |
| Control de cambios | `agd verify --strict --diff origin/<base>` | `governance.json` y lista tolerada de la rama base |
| Comando de verificación | `agd verify --checks --diff origin/<base>` | `ci.verification_command` de la rama base |

En cada push a `main` o `master` ejecuta `agd verify --strict` y publica `agd metrics --markdown` en el resumen del
job (paso `Metrics summary (default branch)`; si falla, solo avisa). Qué dice el informe: [metrics.md](metrics.md).

Si la rama base todavía no tiene agd, o tiene uno anterior al modo estricto, el workflow usa la copia del PR y lo
avisa en el log (`::warning::`). Es lo esperado solo en el PR que adopta o actualiza agd.

### Modo estricto y avisos tolerados

`agd verify --strict` convierte cada aviso en error, **excepto** los códigos de `ci.tolerated_warnings`: estados que
un proyecto sano tiene legítimamente. Con `--diff`, la lista que vale es la de la rama base.

| Tolerados por defecto | Por qué |
|---|---|
| `CR_ACCEPTANCE_MISSING`, `CR_ACCEPTANCE_MALFORMED`, `CR_SCOPE_MISSING`, `CR_OPEN_QUESTIONS`, `CR_UNKNOWN_AFFECTS`, `CR_DRAFT_STALE` | Un CR `proposed` a medio escribir es trabajo en curso |
| `CR_WITHOUT_SCOPE` | CR aprobados antes de que el alcance fuera obligatorio |
| `HUMAN_ONLY_CHANGED`, `GOVERNANCE_CHANGED` | Avisos para el revisor; todo commit de aprobación los produce |
| `BASELINE_NOT_ACCEPTED` | Proyecto entre `agd init` y su primera aprobación |
| `DOC_MISSING`, `DOC_LEVEL_UP`, `UNMAPPED_IMPLEMENTATION`, `COMPONENTS_EMPTY` | Tienen su propio ajuste de severidad (`documentation.enforce`, `traceability.unmapped_implementation`) |
| `COMPONENT_MATCHES_NOTHING`, `RULE_MATCHES_NOTHING` | El diseño precede al código: una regla puede aceptarse antes de que exista su primer archivo |
| `ADR_WITHOUT_RULE` | ADR aceptados antes de que existiera la marca `enforcement: review-only` |
| `SUPPRESSION_ADDED` | Una supresión de lint añadida queda a la vista del revisor, que decide; listarlo en `ci.strict_warnings` la hace bloqueante ([del error a la regla](#supresiones-de-lint-en-el-ci)) |
| `FEATURE_MAP_MISSING`, `FEATURE_MAP_UNKNOWN_JOURNEY`, `FEATURE_MAP_INCOMPLETE` | El mapa de funcionalidades es consejo para verificar, no parte del baseline ([verificación](#verificación-contra-la-aplicación)) |

Todo lo demás hace fallar el CI. Los primeros que suele encontrar un proyecto: `OWNERS_PLACEHOLDER` (no pusiste
revisores reales), `RULE_UNSUPPORTED_FILES` y `NO_MODEL_POLICY`.

La lista es **aditiva**: la que vale es la de por defecto más los códigos que liste tu `governance.json`. Un código
que agd empiece a tolerar en una versión nueva llega solo a tu proyecto, aunque tu archivo tenga la lista antigua.

| Quieres | Edición en `ci` de `governance.json` |
|---|---|
| Tolerar un código más | Añadirlo a `tolerated_warnings`: `{ "ci": { "tolerated_warnings": ["RULE_UNSUPPORTED_FILES"] } }` |
| Que un código tolerado por defecto haga fallar el CI | Añadirlo a `strict_warnings`: `{ "ci": { "strict_warnings": ["SUPPRESSION_ADDED"] } }` |

`strict_warnings` gana: un código que está en las dos listas no se tolera.

Es una edición solo humana y aplica a partir del PR siguiente a su merge.

### Comando de verificación del proyecto (`verify --checks`)

agd no sabe ejecutar tus tests. Para que el gate los exija, declara el comando:

```json
{ "ci": { "verification_command": "npm test" } }
```

- `agd verify --checks` lo ejecuta desde la raíz del proyecto. Salida distinta de 0: `VERIFICATION_FAILED`.
- Antes del comando comprueba los fixtures de las reglas de arquitectura (`.engineering/rule-fixtures/`): un fixture que
  su regla ya no marca falla con `RULE_FIXTURE_NOT_CAUGHT`, haya o no comando ([Fixtures de
  regresión](#fixtures-de-regresión)).
- Con `--diff <base>` ejecuta el comando declarado en la rama base: un PR no puede cambiarlo por otro más débil.
- Vacío (por defecto): no se ejecuta nada y el paso pasa. **Los tests solo son obligatorios si lo defines.**
- El entorno es el del runner (`ubuntu-latest`, Node 22). Si tu comando necesita otra cosa (Python, dependencias
  instaladas), el comando debe instalarla.

### Límites conocidos del gate

- **El archivo del workflow lo controla el PR.** GitHub ejecuta el `engineering-gates.yml` de la rama del PR, así
  que un PR puede vaciarlo. agd lo marca como ruta solo humana (`HUMAN_ONLY_CHANGED`, revisión de CODEOWNERS), pero
  cerrarlo del todo exige un *repository ruleset* de GitHub que haga obligatorio el workflow desde la rama por
  defecto. Eso se configura fuera de agd.
- No se ha ejercitado en una ejecución real de GitHub Actions; lo cubren pruebas unitarias sobre repositorios Git
  reales ([compatibility.md](compatibility.md)).

## Reglas de arquitectura ejecutables

```json
{
  "python_roots": ["src", "."],
  "rules": [
    {
      "id": "AR-1", "adr": "ADR-0002",
      "description": "El núcleo de detección no depende de adaptadores ni de infraestructura",
      "from": ["src/core/**"],
      "forbid_paths": ["src/adapters/**"],
      "forbid_modules": ["sqlalchemy*", "httpx*"],
      "except": ["src/core/legacy_loader.py"]
    }
  ]
}
```

- Lenguajes: Python (absolutos y relativos), TypeScript/JavaScript (`import`, `export … from`, `require`, `import()`),
  Go (resuelve el módulo de `go.mod`), Java/Kotlin y C# (por nombre de paquete o namespace, vía `forbid_modules`).
- `except` es deuda conocida y explícita para código existente; el código nuevo cumple la regla desde el primer día.
  Añadir un `except` exige `--ack` al aprobar. Un `except` que cubre todo el `from` deja la regla sin efecto:
  `agd verify` lo rechaza (`ARCH_RULES_INVALID`).
- Se escriben dentro de un CR (son parte del baseline). `agd verify` valida que cada regla apunte a un ADR vigente.
- `agd context --paths src/core/x.py` muestra a los agentes las reglas que aplican a ese archivo antes de editarlo.
- En TypeScript y JavaScript, los alias (`@/adapters/db`) se resuelven con `compilerOptions.paths` y `baseUrl` del
  `tsconfig.json` (o `jsconfig.json`) de la raíz; `extends` no se sigue.

**Reglas de lista permitida (`allow_only_*`).** Una regla `forbid_*` solo ve lo que alguien pensó prohibir. Una regla
`allow_only_*` niega por defecto: un módulo "puente" nuevo es una violación hasta que el diseño lo nombra.

```json
{
  "id": "AR-2", "adr": "ADR-0002",
  "description": "El núcleo solo habla con los puertos",
  "from": ["src/core/**"],
  "allow_only_paths": ["src/ports/**"],
  "allow_only_modules": ["typing", "zod"]
}
```

| Clave | Sobre qué imports | Efecto |
|---|---|---|
| `allow_only_paths` | Los del propio proyecto | Solo se permiten esos globs y el área `from` de la regla |
| `allow_only_modules` | Los de módulos externos | Solo se permiten esos módulos; si se omite, los externos quedan libres |

Una regla puede combinar `forbid_*` y `allow_only_*`. Una que no prohíbe ni permite nada es inválida
(`ARCH_RULES_INVALID`).

**Decisiones que ninguna regla puede comprobar.** Todo ADR aceptado tiene una regla que lo cita (`"adr": "ADR-0002"`)
o declara que solo lo comprueba una revisión humana, en su *front matter*:

```yaml
enforcement: review-only
```

También vale una línea `Enforcement: review-only` en el cuerpo del ADR.

**Avisos sobre lo que las reglas no cubren** (`agd verify`):

| Código | Qué significa |
|---|---|
| `ADR_WITHOUT_RULE` | Un ADR aceptado sin regla y sin la marca `review-only` |
| `RULE_MATCHES_NOTHING` | El `from` de una regla no coincide con ningún archivo: carpeta renombrada, o código que aún no existe |
| `RULE_UNSUPPORTED_FILES` | La regla cubre archivos de un lenguaje que agd no analiza: ahí no se aplica. Falla en modo estricto |
| `COMPONENTS_EMPTY` · `COMPONENT_MATCHES_NOTHING` | Lo mismo para `components.json`: ningún componente, o uno cuyas rutas no existen |

**Que una regla no se afloje sin que se note.** Un fixture de regresión guarda el error que motivó la regla; si un
cambio de `rules.json` deja de marcarlo, `agd verify --checks` falla ([Fixtures de regresión](#fixtures-de-regresión)).

## Preflight obligatorio

`runtime.require_preflight` (activado por defecto): ningún agente de implementación puede editar archivos hasta que se
ejecutó `agd preflight` en su sesión raíz; los subagentes lo heredan. Si lo intenta: `AGD_PREFLIGHT_REQUIRED`.

| Regla | Detalle |
|---|---|
| Qué cuenta como preflight | Una petición real: tres palabras o más. `agd preflight --help` y una petición vacía no cuentan |
| Vigencia | `runtime.preflight_ttl_hours`: 4 horas por defecto. Un proyecto creado cuando el valor por defecto era 12 lo tiene escrito en su `governance.json` y lo conserva hasta que lo cambies |
| Rutas declaradas (`--paths`) | Son una declaración de intención, no una valla: una edición fuera de ellas se permite y queda registrada en `governance.jsonl` (`preflight.outside_paths`) |
| Exentos | Los agentes de diseño (`design_agents`) y las rutas de `runtime.preflight_exempt_paths`: `changes/proposed/**`, `odd/**`, `.atl/**`, `_bmad-output/**` |

## Texto no aprobado: la etiqueta `UNAPPROVED`

`agd context` y `agd preflight` leen `docs/` del árbol de trabajo, que puede contener texto que nadie aprobó (una
ventana abierta, una edición manual). Con el baseline ya aceptado, lo distinguen:

```text
# Engineering baseline context
> ⚠ UNAPPROVED text below: docs/product/requirements.md differs from the accepted baseline v1.0.0. Items marked UNAPPROVED are not normative until a human approves them; do not implement against them.
Baseline v1.0.0 (accepted). Authority: this text is normative, except the items marked UNAPPROVED. ODD tasks, Engram memories and archived changes are NOT.

---
<!-- FR-1 · requirement · UNAPPROVED · docs/product/requirements.md:24 -->
```

- Un ítem se marca `UNAPPROVED` cuando su archivo ya no coincide con la huella aceptada, o cuando su ID no está en el
  registro de IDs. Con una ventana abierta: `UNAPPROVED (pending CR-0007)`.
- Antes de la primera aprobación no hay con qué comparar y no se marca nada.
- `agd context` también dice qué ítems dejó fuera por tamaño (`Omitted for size`), para pedirlos por ID.

## Runtime estricto (opcional)

`"runtime": { "implementation_edits": "require-active-change" }` hace que el guard niegue editar código salvo que un humano
haya marcado un CR aprobado como activo (`agd change start CR-XXXX`).

## Recuperación

Qué hacer cuando algo no sale como en el camino normal. Todo lo que agd automatiza tiene un equivalente manual: nada
depende de que un agente o una persona concreta esté disponible.

### Equivalente manual de cada paso automático

| Paso | Quién lo hace normalmente | A mano |
|---|---|---|
| Consultar el baseline antes de editar | El agente (`agd preflight`) | `agd preflight "<petición>" --paths <archivos>` y `agd context <IDs>` |
| Crear el CR | El agente | `agd change new "<título>" --type … --scope … --criteria …` |
| Editar `docs/` dentro de la ventana | El agente con BMAD | Edita los archivos con tu editor con la ventana abierta: la aprobación los acepta y los lista como `Edited outside the agent` |
| Commit de aprobación | El agente `agd`, antes de escribir código | `git add docs changes .engineering/baseline.json && git commit -m "docs: approve CR-0007" -m "Change-Request: CR-0007"` |
| Entregar la orden de trabajo a los subagentes | El guard | `agd plan CR-0007` y pegar el texto en la delegación |
| Asignar el modelo de cada agente | El guard | Elegir el modelo en OpenCode; comprobar con `agd models show` |
| Regenerar la configuración de OpenCode y Claude Code | `agd upgrade` | `agd configure` |
| Juzgar un PR | El workflow de CI | `agd verify --strict --diff origin/main` y `agd verify --checks --diff origin/main` |
| Indexar las skills del proyecto | `agd init`, `agd bmad install` | `gentle-ai skill-registry refresh` en el proyecto |
| Publicar las métricas del piloto | El workflow, en cada push a la rama por defecto | `agd metrics` en cualquier clon ([metrics.md](metrics.md)) |

### Deshacer una aprobación

`agd change reject` solo vale para un CR `proposed`. Sobre uno aprobado falla con `CR_NOT_PROPOSED`: una aprobación
ya movió el baseline, y eso se deshace en Git.

| Situación | Qué hacer |
|---|---|
| Aprobado, commit hecho, **sin merge** | `git revert <commit de aprobación>` en la rama del CR. Vuelven `docs/`, `baseline.json` y el CR a `changes/proposed/` (si el CR nunca tuvo un commit como `proposed`, el revert lo elimina: recupéralo de ese commit con `git show`). Revierte antes los commits de implementación que lo citan |
| Aprobado, **sin commit todavía** | `git restore .engineering/baseline.json docs changes` y borra la carpeta nueva `changes/approved/CR-0007-…` (Git la ve como no versionada). Atención: `git restore docs` también descarta el diseño; si quieres conservarlo, restaura solo `baseline.json` y `changes` |
| Ya integrado en la rama por defecto | No se revierte el historial: abre un CR nuevo que restaure el diseño anterior (los ítems vuelven con IDs nuevos, o se marcan `superseded`) |
| Aprobado, nada implementado, y solo quieres retirarlo | `agd change close CR-0007 --status withdrawn`. El diseño aceptado **se queda** en el baseline: retirar el CR no lo revierte |

### Cerrar una ventana sin aprobar

`agd change design --close` cierra la ventana y deja `docs/` como esté. Lo editado queda como texto sin aprobar:
`agd context` lo marca `UNAPPROVED` y el CI lo rechaza si llega a un PR (`NORMATIVE_WITHOUT_PROMOTION`).

| Qué quieres | Qué hacer |
|---|---|
| Descartar lo editado | `git status docs` para ver qué cambió; `git restore docs` y borra los archivos nuevos |
| Aprobarlo más tarde para el mismo CR | Con la ventana cerrada, `agd change digest CR-0007` y `agd change approve CR-0007`: sin ventana, la aprobación acepta todo archivo normativo cambiado |
| Seguir diseñando | Vuelve a abrir la ventana del mismo CR: continúa desde su primera huella, así que lo editado antes de cerrarla sigue entrando en su aprobación. Comprueba con `agd change digest` la lista `Normative files accepted` |

### Una ventana abierta por un agd anterior (`DESIGN_WINDOW_NO_SNAPSHOT`)

Una ventana abierta antes de actualizar agd no tiene la huella inicial de los archivos. La aprobación acepta
entonces solo los archivos que el guard registró. Si no registró ninguno y hay archivos normativos cambiados, se
niega a aceptar "nada" y falla con este código. Si esos archivos son del CR:

```text
!agd change design --close
!agd change approve CR-0007
```

Si no lo son, revierte esos archivos primero.

### `baseline.json` dañado o editado a mano

`baseline.json` solo lo escriben `agd change approve` y `promote`. Si se daña, restáuralo desde Git:

```bash
git log --oneline -- .engineering/baseline.json      # el último commit de aprobación
git restore --source=<commit> .engineering/baseline.json
```

| Estado del archivo | Qué reporta agd |
|---|---|
| No es JSON válido | Todo comando que lo lee falla con `agd: Invalid JSON in …baseline.json` y la posición del error |
| Falta | `agd verify`: `NO_BASELINE` |
| Editado a mano, sigue siendo JSON válido | `agd verify` por sí solo **no lo detecta**, salvo que se haya quitado texto de `docs/` que el registro aún lista (`ID_REMOVED`). En un PR aparece como `HUMAN_ONLY_CHANGED` (revisión de CODEOWNERS), y si las huellas ya no coinciden con `docs/`, como `NORMATIVE_CHANGED_AFTER_APPROVAL` |

Un archivo de `docs/` editado a mano fuera de un CR se comporta igual: `agd verify` no lo señala, `agd context` lo
marca `UNAPPROVED` y el gate del PR lo rechaza.

### El guard restauró archivos después de un comando

El agente recibe una nota `AGD_SHELL_PROTECTED` y el registro queda en `.engineering/local/governance.jsonl`
(`shell.protected_change`).

- **Dónde está lo descartado:** `.engineering/local/reverted/<fecha-hora>/<misma ruta>`. No se versiona.
- **Si el cambio era legítimo** (lo querías tú): cópialo desde ahí a mano, o repite la operación tú mismo con `!` en
  el modo shell, que no pasa por el guard.
- **Si aparece `unrestorable`:** el archivo supera `runtime.protect_shell_max_file_bytes` o estaba en uso. Revísalo
  con `git diff` y restáuralo con `git restore`.

### Cuando el guard se equivoca: interruptores

Todos están en `.engineering/governance.json`. Cambiarlos es una **edición solo humana**: el guard se la niega a los
agentes, y en un PR aparece como `GOVERNANCE_CHANGED`. El guard lee el archivo en cada llamada (no hace falta
reiniciar); el gate de un PR usa los valores de la rama base, así que un cambio de `change_control.*` o `ci.*` aplica
al PR siguiente a su merge. Relaja solo lo que falla, y vuelve a activarlo después.

| Clave | Por defecto | Efecto al cambiarla |
|---|---|---|
| `runtime.shell_guard` | `true` | `false`: el guard deja de buscar rutas protegidas en el texto de los comandos de shell. Los comandos solo humanos (`AGD_HUMAN_COMMAND`) se siguen negando siempre |
| `runtime.protect_shell_writes` | `true` | `false`: sin instantánea; lo que un comando cambie en rutas protegidas ya no se restaura |
| `runtime.protect_shell_max_file_bytes` | `1048576` | Tamaño máximo de archivo que la instantánea puede restaurar |
| `runtime.require_preflight` | `true` | `false`: los agentes editan sin preflight |
| `runtime.preflight_ttl_hours` | `4` | Horas de vigencia de un preflight |
| `runtime.preflight_exempt_paths` | `changes/proposed/**`, `odd/**`, `.atl/**`, `_bmad-output/**` | Rutas editables sin preflight |
| `runtime.enforce_architecture_rules` | `true` | `false`: el guard no bloquea ediciones que violan `rules.json` (el CI las sigue rechazando) |
| `runtime.inject_work_order` | `true` | `false`: las delegaciones no reciben la orden de trabajo |
| `runtime.work_order_max_chars` | `8000` | Tamaño máximo del bloque añadido |
| `runtime.trust_gate` | `true` | `false`: el guard deja de negar una segunda delegación simultánea en componentes por debajo de `parallel` ([confianza](#confianza-antes-que-paralelismo)) |
| `runtime.trust_gate_timeout_minutes` | `30` | Minutos tras los que una delegación sin final deja de contar como en curso |
| `runtime.implementation_edits` | `"allow"` | `"require-active-change"` es más estricto: editar código exige `agd change start <CR>` |
| `change_control.trivial_max_changed_lines` | `40` | Líneas de código que un PR puede cambiar sin CR |
| `change_control.require_prior_approval` | `false` | `true` es más estricto: el CR debe estar aprobado en la rama base |
| `change_control.require_scope` | `true` | `false`: los CR se aprueban sin `scope` y autorizan cualquier ruta |
| `change_control.require_acceptance` | `true` | `false`: los CR se aprueban sin criterios |
| `change_control.agent_close` | `true` | El agente puede cerrar un CR con un `--replay` por criterio y ninguno dispensado ([cierre por el agente](#cierre-por-el-agente)); `false`: el cierre es solo humano |
| `change_control.normative_changes_must_match_drafts` | `true` | `false`: el gate deja de comparar cada archivo de `docs/` con su aprobación (huella y borrador); solo exige que el PR contenga alguna aprobación |
| `change_control.exempt_paths` | `.opencode/**`, `.claude/**`, `.github/**`, `.agents/**`, `.atl/**`, `_bmad/**`, `_bmad-output/**`, `node_modules/**` | Rutas que nunca cuentan como código gobernado. La lista sustituye a la de por defecto |
| `change_control.cr_trailer` | `"Change-Request"` | Nombre de la línea que cita el CR en commits y PR |
| `change_control.branch_pattern` | `(?:^\|/)(CR-\d{4})(?:\b\|-)` | Cómo se lee el CR del nombre de la rama |
| `ci.verification_command` | `""` | El comando que ejecuta `agd verify --checks` |
| `ci.tolerated_warnings` | [lista](#modo-estricto-y-avisos-tolerados) | Avisos que el modo estricto no convierte en error. Se suman a los de por defecto |
| `ci.strict_warnings` | `[]` | Códigos que el modo estricto convierte en error aunque estén tolerados por defecto |

Fuera de esos tres grupos también relajan el control `traceability.unmapped_implementation` (`"off"`),
`documentation.enforce`, y las listas `normative_paths`, `human_only_paths`, `design_agents` e
`implementation_paths`. Después de cambiar una de esas listas, ejecuta `agd configure` para regenerar
`.opencode/opencode.jsonc` y `.claude/settings.json`.

### El guard no se carga

Síntoma: un agente edita `docs/` sin ventana, o `.engineering/local/routing.jsonl` no recibe líneas nuevas al
trabajar. Ejecuta `agd doctor` dentro del proyecto:

| Comprobación | Qué mira | Arreglo |
|---|---|---|
| `project` | `.engineering/agd.lock.json` existe y es de esta versión de agd | `agd upgrade` |
| `project-file` | Existen `.opencode/opencode.jsonc`, `.opencode/plugins/agd-guard.js`, la política y el CLI vendorizado | `agd upgrade` |
| `guard-plugin` | El plugin es la copia gestionada (por hash): uno editado puede no aplicar la política | `agd upgrade --force` |
| `opencode-config` | `.opencode/opencode.jsonc` es lo que genera `governance.json` | `agd configure` |
| `opencode-plugin-sdk` | `@opencode/plugin` está instalado en el directorio de configuración de OpenCode | `agd install` |
| `uv` | Con BMAD instalado, `uv` está en el `PATH` | Instalar `uv` |
| `agents` (solo `--deep`) | OpenCode carga los agentes que nombra la política | Revisar `agents` en `models.json` |

Después, reinicia OpenCode. El guard nunca rompe una sesión por un fallo propio: lo anota como `guard.error` en
`.engineering/local/governance.jsonl` o `routing.jsonl`. Si `governance.json` no se puede leer, usa las protecciones
por defecto.

### Una aprobación pide `--ack`

`APPROVAL_NEEDS_ACK` no es un fallo: la aprobación encontró puntos de atención y no escribió nada. Lee el bloque
`Attention` del digest ([cómo leerlo](#aprobación-digest-y---ack)) y, por cada línea, comprueba con
`agd change diff <CR>` que es lo que quieres aceptar. Solo entonces repite el comando con `--ack`. Si no lo es,
corrige el diseño dentro de la ventana.

### El CI falló

1. Busca el código (`✗ CODE: …`) en el log del job `governance`.
2. Lee su fila en [error-codes.md](error-codes.md).
3. Reproduce en local: `agd verify --strict --diff origin/main` (o `origin/master`).

### Límites conocidos, sin adornos

| Límite | Qué lo compensa |
|---|---|
| El filtro de comandos de shell lee texto: se puede rodear con indirección (un script, una variable, otro intérprete) | La instantánea alrededor de cada comando, que mira el resultado |
| Un comando que escribe un archivo protegido **y** lo confirma en Git en la misma llamada se conserva (su contenido coincide con `HEAD`) | Las huellas del gate de CI: un commit del baseline que nadie aprobó falla con `NORMATIVE_WITHOUT_PROMOTION` o `NORMATIVE_CHANGED_AFTER_APPROVAL` |
| Un texto que menciona un comando `agd` solo humano se niega aunque no lo ejecute (por ejemplo, en un mensaje de commit) | Reformular el texto |
| El archivo del workflow lo controla el PR | Revisión de CODEOWNERS; para cerrarlo, un *repository ruleset* de GitHub |
| Los tests solo se exigen si defines `ci.verification_command` | Definirlo |
| Todo lo del guard depende de que OpenCode lo cargue | `agd doctor`; y el CI, que no depende del guard |

## Del error a la regla

agd ya registra los errores de los agentes: negaciones del guard, archivos restaurados, aprobaciones con `--ack`,
criterios dispensados, excepciones a reglas de arquitectura, reverts y, si los importas, los fallos del CI. `agd garden` los junta **por componente**, los
ordena con una puntuación y, para cada componente que supera el umbral, sugiere qué corrección convertiría ese error
repetido en una regla determinista. Es el bucle del jardinero: medir dónde fallan los agentes en lugar de suponerlo.

`agd garden` solo lee y sugiere. Una regla existe cuando un humano aprueba el change request que la introduce.

### Ruta rápida

1. Mide: `agd garden --since 30d` (lo puede ejecutar el agente `agd` o tú).
2. Lee los hallazgos (`Findings`): cada uno nombra el peldaño de la escalera, la evidencia y el comando siguiente.
3. Abre el CR con ese comando (`agd change new "…" --type structural --scope …`), complétalo con sus criterios y
   apruébalo tú con `agd change approve`.
4. Si el hallazgo era una regla de arquitectura, guarda su fixture de regresión (`agd garden --fixture <componente>`,
   ver [Fixtures de regresión](#fixtures-de-regresión)).
5. Vuelve a medir después: la sección `Rules` dice si los errores de sus componentes bajaron
   ([¿Funcionó la regla?](#funcionó-la-regla)).

### Señales y de dónde salen

Cada señal se atribuye a un componente. Las del repositorio son iguales en todos los clones; las locales salen de
`.engineering/local/`, que no se versiona: solo cuentan lo que pasó **en esta máquina**.

| Señal | Qué cuenta | Fuente | Origen | Peso |
|---|---|---|---|---|
| `denied` | Negaciones del guard (`event: denied`), con su código | `.engineering/local/governance.jsonl` | local | 1 |
| `restored` | Archivos protegidos que el guard restauró o quitó tras un comando de shell (no cuenta lo conservado por estar en `HEAD` o por un comando humano) | `.engineering/local/governance.jsonl` (`shell.protected_change`) | local | 2 |
| `outside` | Ediciones fuera de las rutas declaradas en el preflight | `.engineering/local/governance.jsonl` (`preflight.outside_paths`) | local | 1 |
| `routing` | Peticiones de modelo fuera del rol del agente (`violation` o bloqueadas) | `.engineering/local/routing.jsonl` | local | 1 |
| `ack` | Aceptaciones que necesitaron `--ack` | `history[].acknowledged` de `.engineering/baseline.json` | repositorio | 2 |
| `waived` | Criterios dispensados al cerrar un CR | `criteria_waived` de los CR en `changes/archived/` | repositorio | 3 |
| `dropped` | CR cerrados como `rejected` o `withdrawn` | `status` de los CR en `changes/archived/` | repositorio | 1 |
| `except` | Entradas `except` de las reglas de arquitectura | `docs/architecture/rules.json`; la fecha, de `history[].rules.except_added` | repositorio | 3 |
| `revert` | Commits de revert (`Revert "…"` o `This reverts commit …`) que tocan código gobernado | Historia de Git; el CR, del *trailer* `Change-Request:` del revert o del commit revertido | repositorio | 3 |
| `suppression` | Supresiones de lint añadidas a código gobernado | Historia de Git (líneas añadidas) | repositorio | 2 |
| `ci_failed` | Ejecuciones del CI con `conclusion: failure` atribuidas a un CR (no cuentan `cancelled`, `skipped` ni las que siguen en curso) | `.engineering/ci-results.json`, escrito por `agd ci import` ([Resultados del CI](#resultados-del-ci-agd-ci-import)) | repositorio | 2 |

`design.edit` no es una señal: editar el baseline dentro de una ventana abierta es el trabajo esperado.

Las mismas señales, contadas solo para un CR, quedan en su `metrics.json` al cerrarlo: las locales dejan de vivir solo
en esta máquina ([métricas del CR](#métricas-del-cr-metricsjson)).

**Atribución.**

| Caso | Componente |
|---|---|
| Señal con archivo (negación, restauración, revert, supresión) | El primer componente de `docs/architecture/components.json` cuyo `paths` incluye el archivo |
| Señal ligada a un CR (`ack`, `waived`, `dropped`, `routing` con el CR de su rama o el activo, `ci_failed`) | Cada componente que el `scope` del CR alcanza (sus globs comparten prefijo literal) |
| `except` | El componente del patrón: por archivo si es literal, por prefijo si es un glob |
| Nada coincide (o el CR no tiene `scope`) | `(unmapped)`. Su hallazgo pide además mapear esas rutas en `components.json` |

**Periodo.** `--since` acepta una duración (`12h`, `30d`, `2w`) o una fecha (`2026-10-01`). Cada señal se filtra por
su propia fecha: `ts` de los registros, `at` de la historia del baseline, `closed_at` del CR, fecha del commit, `at` de la ejecución del CI. Una
entrada `except` sin fecha de aceptación conocida solo cuenta sin `--since`. Sin `--since`, todo lo registrado.

### Puntuación

```text
score = 1·denied + 2·restored + 1·outside + 1·routing + 2·ack + 3·waived + 1·dropped + 3·except + 3·revert + 2·suppression + 2·ci_failed
```

Pesan más los errores que ya costaron una decisión humana o un retrabajo (un criterio dispensado, un `except`, un
revert). La tabla se ordena por puntuación descendente y, a igual puntuación, por nombre. Hay hallazgo para cada
componente con puntuación mayor que 0 y al menos `garden.min_score` (5 por defecto). La misma entrada da siempre la
misma salida: los únicos datos de tiempo del informe son el periodo y, en la sección `Rules`, el momento en que se
ejecuta.

### La escalera de corrección

Cada hallazgo sugiere un peldaño: el que acumula más evidencia ponderada. A igualdad, gana el primero de la tabla, el
control determinista más estrecho.

| Peldaño | Cuándo | Dónde se corrige | Evidencia que lo elige |
|---|---|---|---|
| `architecture rule` | Los agentes chocan una y otra vez con una frontera, o la frontera ya tiene agujeros | `docs/architecture/rules.json`: `forbid_*`, `allow_only_paths`/`allow_only_modules`, menos `except` | `AGD_ARCHITECTURE_VIOLATION`, `except` |
| `lint/static check` | El código esquiva el linter o el verificador de tipos | La configuración del linter, ejecutada por `ci.verification_command` | `suppression` |
| `contract` | Lo entregado no era lo esperado: se dispensan criterios, se revierte o el CI lo rechaza | Un contrato `CT-n` en `docs/contracts/` y criterios que lo citen | `waived`, `revert`, `ci_failed` |
| `skill/prompt` | El agente no conoce la regla: se le niega, se le restaura o edita fuera de lo declarado | `.opencode/skills/**` o `.opencode/agents/**` (solo humano) | Otras negaciones, `restored`, `outside` |
| `human review` | La decisión es humana y se repite: aprobaciones con `--ack`, CR descartados, modelos fuera de rol | `.github/CODEOWNERS` (solo humano) | `ack`, `dropped`, `routing` |

### De hallazgo a regla aprobada

1. El hallazgo trae el comando siguiente. Para los tres primeros peldaños es un CR, por ejemplo
   `agd change new "Garden: architecture rule for billing" --type structural --scope "src/billing/**"`.
2. El agente (o tú) completa el CR: qué regla, contrato o comprobación, y sus criterios de aceptación con la evidencia
   del hallazgo (`agd garden --component billing --json`).
3. Tú abres la ventana (`agd change design CR-XXXX`), revisas el digest y apruebas. Desde ese momento la regla la
   aplican el guard y el CI.
4. Para `skill/prompt` y `human review` el siguiente paso es tuyo, sin CR: son rutas solo humanas
   (`.opencode/**`, `.github/CODEOWNERS`). El hallazgo lo dice con el prefijo `(human)`.
5. **La regla ya existe y funcionó.** Si toda la evidencia del peldaño `architecture rule` son negaciones
   `AGD_ARCHITECTURE_VIOLATION` y cada una nombra una regla que sigue en `rules.json`, no hace falta una regla nueva: el
   agente chocó con ella y la regla lo paró. El hallazgo lo dice (`AR-1 stopped every attempt: the rule works`, campo
   `rule_working` en `--json`) y su siguiente paso es `(human)`: guardar el error como
   [fixture de regresión](#fixtures-de-regresión), sin CR. Una negación sin regla, o con una regla que ya no está en
   `rules.json`, sigue proponiendo el CR.

**La nota sobre la evidencia.** Con `verification.require_evidence: false`, `agd garden` termina con la nota
`criteria are closed without recorded evidence (CR-0003/AC-1, …)` cuando algún criterio cumplido de un CR implementado
y cerrado en el periodo no tiene ni `criteria_evidence` ni `criteria_replay`: nombra hasta cinco. Si todos tienen una u
otra, no hay nota. Sin ningún CR implementado en el periodo, la nota aparece igual, sin lista, como aviso sobre la
configuración. La nota no cambia la puntuación.

### ¿Funcionó la regla?

La sección `Rules` de `agd garden` (y `rules` en `--json`) responde, para cada regla de arquitectura que una aceptación
añadió, si los errores bajaron después.

| Paso | Cómo |
|---|---|
| Qué reglas | Las de `history[].rules.added` en `.engineering/baseline.json`: el CR, la versión y la fecha (`at`) de la aceptación |
| Qué componentes | Los que alcanza el `from` de la regla; si la regla ya no está en `rules.json`, los del `scope` del CR que la añadió |
| Qué ventanas | Dos iguales: `[at − w, at)` y `[at, at + w)`, con `w` = el tiempo desde la regla, como mucho `garden.rule_window_days` |
| Qué se cuenta | La puntuación de esos componentes en cada ventana (todas las señales, mismos pesos). No cuentan los eventos del propio CR que añadió la regla |

| Veredicto | Cuándo |
|---|---|
| `too early` | Menos de `garden.rule_min_days` días desde la regla, o menos de `garden.rule_min_events` eventos en la ventana anterior: no hay con qué comparar |
| `effective` | Puntuación después ≤ la mitad de la de antes |
| `worse` | Puntuación después > la de antes |
| `no change` | El resto: bajó, pero menos de la mitad |

```text
Rules (score of their components in equal windows before and after the acceptance that added them; window ≤ 30 days):
- AR-2 (CR-0007, 2026-10-12, core): effective: score 4 → 1 in the 20 day(s) before and after: halved or better
```

`--since` no cambia las ventanas: solo deja las reglas añadidas dentro del periodo. `--component` deja las que lo
alcanzan. Un `worse` o un `no change` es una pregunta para el humano, no una orden: puede que la regla apunte a la
frontera equivocada, o que el error se haya movido a otro peldaño de la escalera.

### Fixtures de regresión

Un fixture guarda el error que motivó una regla de arquitectura como archivos virtuales. `agd verify --checks` evalúa
cada uno solo contra su regla, sin escribir nada en disco; si la regla ya no lo marca, falla. Así una regla no se puede
aflojar (un `except` nuevo, una lista `allow_only_*` más ancha, un `from` más estrecho) sin que el gate lo vea.

```json
{
  "rule": "AR-2",
  "files": { "src/core/service.ts": "import { db } from \"../adapters/db\";\n" },
  "expect": "violation",
  "note": "CR-0007: el núcleo importaba el adaptador de base de datos"
}
```

| Campo | Qué es |
|---|---|
| `rule` | El `id` de una regla de `rules.json` |
| `files` | Ruta relativa al repositorio → contenido. Las rutas virtuales cuentan como existentes al resolver imports; el resto se lee del árbol |
| `expect` | `"violation"` (por defecto, y el único valor que agd comprueba) |
| `note` | Opcional: de dónde salió el error. Aparece en el mensaje de fallo |

**Cómo se crea uno.** Cuando un hallazgo de `agd garden` sugiere `architecture rule`, trae el esqueleto (el `id` de la
regla si la evidencia lo nombra, y los archivos que fallaron con un marcador en lugar del import) y el comando.

| De dónde sale el `rule` del esqueleto | Regla |
|---|---|
| Las negaciones del guard | Cada `AGD_ARCHITECTURE_VIOLATION` de `.engineering/local/governance.jsonl` guarda `rules: ["AR-1"]`. El hallazgo las cuenta en `evidence.rules` (`rules the denials named: AR-1 ×3` en el texto) |
| Las entradas `except` | El `id` de la regla que tiene la excepción |
| Varias reglas | Un fixture comprueba una sola regla: gana la más nombrada (negaciones más `except`); a igualdad, el `id` menor. Para otra regla, copia el esqueleto y cambia `rule` |
| Ninguna regla de `rules.json` | El marcador `<AR-n: the rule the change request adds>`: la regla aún no existe |

```text
agd garden --fixture billing > .engineering/rule-fixtures/billing-ar-1.json
```

Si la regla ya existía y paró al agente (ver el paso 5 de [De hallazgo a regla aprobada](#de-hallazgo-a-regla-aprobada)),
ejecútalo sin esperar a ningún CR.

Después de aprobar la regla, el humano ejecuta ese comando, cambia los marcadores (`<AR-n…>`, `<the import that broke
the rule…>`) por la regla y el import reales, y hace commit. Un esqueleto sin completar falla a propósito
(`RULE_FIXTURE_UNKNOWN_RULE` o `RULE_FIXTURE_NOT_CAUGHT`). La salida es UTF-8; si PowerShell 5 la guarda en UTF-16, agd
la lee igual.

**Por qué solo humano.** `.engineering/rule-fixtures/**` está en la lista fija de rutas solo humanas, como
`ci-results.json`: el fixture es lo que mantiene honesta a la regla, y un agente no debe poder borrar el que falla. El
agente propone: `agd garden` le da el JSON exacto, y lo incluye en el CR de la regla como texto para el humano. Por la
misma razón los fixtures quedan fuera del baseline (`normative_paths`) y del código gobernado: cambiarlos no necesita
un CR ni cuenta como implementación.

| Código | Cuándo |
|---|---|
| `RULE_FIXTURE_NOT_CAUGHT` | La regla no marca ninguno de los archivos del fixture |
| `RULE_FIXTURE_UNKNOWN_RULE` | La regla no está en `rules.json` |
| `RULE_FIXTURE_INVALID` | JSON roto o forma incorrecta |
| `RULE_FIXTURES_OK` (nota) | Todos los fixtures siguen marcados |

Solo reglas de arquitectura: son las únicas que agd evalúa por sí mismo. Para un contrato o una comprobación de lint,
el caso de regresión es un test del proyecto que ejecuta `ci.verification_command`.

### Ejemplo

Proyecto de prueba con dos componentes (`billing`, `catalog`), un CR implementado, tres negaciones del guard por
arquitectura en `billing`, dos supresiones añadidas, un revert y un archivo del baseline restaurado. Salida real de
`agd garden`:

```text
agd garden: where agents fail, per component
Period: all recorded history
Repository (versioned, same on every clone): .engineering/baseline.json (history) · changes/archived/ (closed change requests) · docs/architecture/rules.json (except) · Git history (reverts, suppressions)
Local machine (not versioned, this clone only): .engineering/local/governance.jsonl · .engineering/local/routing.jsonl (absent)

component   score  denied  restored  outside  routing  ack  waived  dropped  except  revert  suppression
billing        10       3         0        0        0    0       0        0       0       1            2
(unmapped)      2       0         1        0        0    0       0        0       0       0            0
catalog         1       1         0        0        0    0       0        0       0       0            0

Score = 1·denied + 2·restored + 1·outside + 1·routing + 2·ack + 3·waived + 1·dropped + 3·except + 3·revert + 2·suppression

Findings (score ≥ 5):
- billing (score 10): lint/static check, in the project's linter or type checker, run by ci.verification_command
  why: 2 × lint suppressions added to code
  codes and patterns: @ts-ignore ×1, AGD_ARCHITECTURE_VIOLATION ×3, eslint-disable ×1
  change requests: CR-0001
  paths: src/billing/invoice.ts (4), src/billing/tax.ts (2)
  next: agd change new "Garden: lint/static check for billing" --type structural --scope "src/billing/**"

Advice only: agd garden writes nothing. A finding becomes a rule only through a change request a human approves.
```

Cómo leerlo: en `billing` pesan más las supresiones (2 × 2 = 4) que las tres negaciones de arquitectura (3 × 1) o el
revert (1 × 3), así que el peldaño es una comprobación de lint. `catalog` no llega al umbral. El archivo restaurado
(`docs/architecture/components.json`) no pertenece a ningún componente y queda en `(unmapped)`. Desde la confianza por
componente, la tabla trae además las columnas `trust` y `level` tras `score` (ver
[Confianza antes que paralelismo](#confianza-antes-que-paralelismo)), y desde los resultados del CI la columna
`ci_failed`; este ejemplo es anterior y no las muestra.

**Por qué `ci_failed` sugiere un contrato y no una comprobación de lint.** La comprobación ya existe: el CI la ejecutó
y falló. Lo que falta es que el agente conozca el comportamiento esperado antes de escribir, igual que con un revert:
un contrato `CT-n` y criterios que lo citen aparecen en `agd plan`, y el agente los lee antes de implementar.

### Supresiones de lint en el CI

`agd verify --diff` avisa `SUPPRESSION_ADDED` cuando el PR añade una supresión a código gobernado, con cada archivo y
sus patrones. Está en `ci.tolerated_warnings` por defecto: el revisor la ve, pero no bloquea. Para que bloquee, añade el código
a `ci.strict_warnings`. Patrones por defecto (texto literal, distingue mayúsculas): `eslint-disable`, `@ts-ignore`,
`@ts-expect-error`, `# noqa`, `# type: ignore`, `#[allow(`, `//nolint`, `@SuppressWarnings`, `// prettier-ignore`,
`rubocop:disable`.

### Configuración

| Clave | Por defecto | Efecto |
|---|---|---|
| `garden.suppression_patterns` | La lista de arriba | Qué texto cuenta como supresión, en `agd garden` y en `SUPPRESSION_ADDED`. La lista sustituye a la de por defecto |
| `garden.min_score` | `5` | Puntuación mínima para que un componente tenga hallazgo |
| `garden.rule_window_days` | `30` | Tope de cada ventana de [¿Funcionó la regla?](#funcionó-la-regla) |
| `garden.rule_min_days` | `14` | Días mínimos desde la regla para dar un veredicto |
| `garden.rule_min_events` | `3` | Eventos mínimos en la ventana anterior para dar un veredicto |

### Qué no mide

| Límite | Por qué |
|---|---|
| Los fallos del CI que nadie importó | agd no consulta al proveedor del CI: solo cuenta lo que `agd ci import` dejó en `.engineering/ci-results.json` |
| Las ejecuciones sin CR | Una ejecución sin rama `CR-XXXX` ni *trailer* en su commit queda con `cr: null` y no se atribuye a ningún componente |
| Lo local de otras máquinas | `.engineering/local/` no se versiona; cada clon ve solo lo suyo |
| `ack` de aprobaciones anteriores a esta versión | `history[].acknowledged` se registra desde esta versión |
| Reglas aceptadas antes del registro de reglas | Un baseline que tomó sus reglas como aceptadas al sembrar el registro no guarda cuándo se añadió cada una; no aparecen en `Rules` |
| La causa de una bajada | `effective` dice que los errores bajaron después de la regla, no que bajaran por ella: otro cambio en la misma ventana cuenta igual |
| La efectividad con pocos datos locales | Las señales locales (`denied`, `restored`…) solo existen en el clon que las registró; en otro clon el veredicto puede ser distinto |
| Lo que el guard no anotó | Con `AGD_GUARD_QUIET=1` el guard no escribe sus registros |

### Resultados del CI (`agd ci import`)

agd no tiene dependencias ni guarda credenciales. Los resultados del CI entran en el repositorio de dos formas, las
dos con la salida de `gh run list`. Desde ese momento son datos del repositorio: cada clon y el CI ven las mismas
ejecuciones, y `agd garden` (`ci_failed`) y la confianza las cuentan igual en todas partes.

**Al cerrar un CR (automático).** `agd change close` ejecuta, sin shell y con 20 s como máximo:

```text
gh run list --branch <rama del CR> --json databaseId,headBranch,headSha,conclusion,name,createdAt,event --limit 100
```

y lo importa como `agd ci import`. La rama del CR es la actual si su nombre lo cita; si no, la última rama que lo cita
en los registros locales. El cierre imprime la línea `git add` exacta del commit de cierre, con
`.engineering/ci-results.json` cuando importó algo. Nunca hace fallar el cierre: si `gh` no está instalado, no tiene
sesión, no hay red, tarda demasiado, el clon no tiene remoto o ninguna rama cita el CR, dice `CI_IMPORT_SKIPPED` con el
motivo y el comando manual equivalente. Sin remoto, `gh` no se ejecuta, pero el motivo dice también si falta en el
`PATH` ("no Git remote for gh to read and gh is not installed"). `"ci": { "import_at_close": false }` lo apaga.

**A mano.** El equivalente manual, que además importa todas las ramas a la vez, es esta ruta:

**Ruta rápida.**

1. Importa las últimas ejecuciones del workflow del gate. El mismo comando sirve en Bash y en PowerShell:

   ```text
   gh run list --workflow engineering-gates.yml --json databaseId,headBranch,headSha,conclusion,name,createdAt,event --limit 200 | node .engineering/agd/agd.mjs ci import
   ```

   Desde un archivo: `gh run list … > runs.json` y después `agd ci import --file runs.json`.
2. Revisa el resumen: `200 run(s) imported: 12 new, 1 updated, 3 unattributed (…)`.
3. Haz commit de `.engineering/ci-results.json` con un mensaje propio (por ejemplo `chore: import CI results`).

**Cada cuánto.** Una vez por semana, o antes de mirar `agd garden` o el nivel de un componente. `--limit 200` cubre
de sobra una semana normal; importar dos veces lo mismo no cambia el archivo.

| Pieza | Regla |
|---|---|
| Entrada | El arreglo JSON de `gh run list --json databaseId,headBranch,headSha,conclusion,name,createdAt,event`, por la entrada estándar (por defecto, o `--file -`) o con `--file <ruta>`. Cualquier otra forma se rechaza con `CI_IMPORT_INVALID` y no se escribe nada |
| Atribución | Primero `change_control.branch_pattern` sobre `headBranch` (`feat/CR-0007-x` → `CR-0007`). Si no coincide, el *trailer* `Change-Request:` del mensaje del commit `headSha`, cuando ese commit existe en este clon. Si nada coincide, `cr: null`: se guarda, pero no cuenta para ningún componente |
| Rama por defecto | Una ejecución `push` de la rama por defecto (`main`, `master` y la rama a la que apunta `origin/HEAD` en este clon) prueba esa rama, no un CR: nunca se atribuye por *trailer*, aunque su commit sea el de aprobación o el merge de un CR. Queda con `cr: null`, así que un fallo en `main` no hace que ese CR deje de ser limpio. El patrón de rama se aplica igual |
| Duplicados | Por `id` de la ejecución. Una ejecución que ya estaba se actualiza (por ejemplo, terminó después de la importación anterior). Si este clon no puede atribuirla y antes sí se atribuyó, conserva su CR. Las `push` de la rama por defecto se recalculan en cada importación: una que un agd anterior atribuyó por *trailer* pasa a `cr: null` (cuenta como actualizada) |
| Archivo | `{ "version": 1, "runs": [{ id, cr, branch, sha, conclusion, name, at, event }] }`, ordenado por `id`, con claves en orden fijo: la misma entrada da los mismos bytes en cualquier clon |
| Quién | Solo humano, como `change approve`: el archivo baja la confianza, así que un agente no puede escribirlo (`AGD_HUMAN_ONLY`) ni ejecutar `agd ci import` (`AGD_HUMAN_COMMAND`). `.engineering/ci-results.json` está en la lista fija de rutas humanas, también en proyectos con su propio `human_only_paths`. Única excepción: lo que escribe la importación de un [cierre por el agente](#cierre-por-el-agente), y solo si el archivo creció (el contenido viene de GitHub y se deduplica por `id`) |

**Programarlo (opcional, solo documentado).** Un workflow programado puede importar y hacer commit por ti. agd no lo
añade a las plantillas del harness:

```yaml
# .github/workflows/import-ci-results.yml (sketch, not generated by agd)
on:
  schedule: [{ cron: "0 6 * * 1" }]
  workflow_dispatch: {}
permissions:
  contents: write   # it pushes .engineering/ci-results.json
  actions: read
jobs:
  import:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }   # trailer attribution needs the head commits
      - run: gh run list --workflow engineering-gates.yml --json databaseId,headBranch,headSha,conclusion,name,createdAt,event --limit 200 | node .engineering/agd/agd.mjs ci import
        env: { GH_TOKEN: "${{ github.token }}" }
      - run: |
          git config user.name "ci-results-bot"
          git config user.email "ci-results-bot@users.noreply.github.com"
          git add .engineering/ci-results.json
          git diff --cached --quiet || (git commit -m "chore: import CI results" && git push)
```

Por qué el valor por defecto sigue siendo un comando humano: ese workflow necesita `contents: write`, es decir, un
token del CI que escribe en la rama por defecto un archivo que decide la confianza. Con la rama protegida tendría que
saltarse la protección o abrir un PR. Si lo adoptas, el workflow vive en `.github/workflows/` (ruta humana) y
CODEOWNERS revisa sus cambios.

## Verificación contra la aplicación

El baseline dice qué debe hacer la aplicación; la verificación demuestra que lo hace. agd no escribe la CLI de
control de cada aplicación: la exige, define su contrato y registra su uso. Guía completa: [verification.md](verification.md).

```jsonc
// .engineering/governance.json (edición solo humana)
"verification": {
  "control_cli": "node tools/control-app.mjs",          // vacío: el proyecto no tiene CLI de control
  "feature_map_dir": "docs/verification/features",      // una entrada por UJ-n
  "require_evidence": false,                            // true: close exige --evidence (o --replay) y --reason
  "replay_timeout_seconds": 120,                        // tiempo máximo de cada --replay
  "replay_in_ci": true                                  // verify --diff reproduce los --replay de los CR que cierra
}
```

| Pieza | Qué hace agd con ella |
|---|---|
| `control_cli` | `agd plan` añade `<control_cli> doctor` a las verificaciones del cierre; el agente la usa para recorrer cada criterio |
| `feature_map_dir` | `agd plan` copia la sección `## Driving it` de cada journey en su criterio; `agd verify` avisa con `FEATURE_MAP_*` |
| `require_evidence` | `agd change close` exige evidencia (un `--replay` cuenta) por criterio cumplido y razón por dispensado (`CR_EVIDENCE_MISSING`) |
| `replay_timeout_seconds` | Tiempo máximo de cada `--replay`, al cerrar y en el CI |
| `replay_in_ci` | `agd verify --diff` reproduce los `criteria_replay` de los CR que cierra el PR, con la `control_cli` de la rama base (`REPLAY_FAILED`, `REPLAY_UNAVAILABLE`); `false`: nota `REPLAY_SKIPPED` |

**Por qué el mapa no es normativo aunque viva en `docs/`.** El baseline cambia solo con un CR aprobado, y eso está
bien para lo que *debe* ser. El mapa dice *cómo llegar y cómo manejar* cada journey en la aplicación de hoy: cambia
con cada pantalla nueva, cada selector y cada trampa descubierta. Si cada actualización pidiera un CR y una ventana
de diseño, el mapa quedaría desfasado y dejaría de servir. Por eso agd lo trata así:

- Queda fuera de las rutas normativas aunque `normative_paths` cubra `docs/**`: no se indexa (sus títulos `UJ-n` no
  son una segunda definición), no entra en las huellas de una aprobación, el gate no lo trata como cambio del
  baseline y la instantánea de shell no lo restaura.
- Los agentes lo editan sin ventana de diseño ni preflight (el guard lo permite y la configuración generada de
  OpenCode añade una regla `allow` tras la de `docs/**`; regenera con `agd configure`).
- Si `feature_map_dir` cae bajo una ruta solo humana, sigue siendo solo humana.
- Nunca manda sobre el baseline: cita IDs, no copia requisitos. Si contradice al baseline, gana el baseline.

## Confianza antes que paralelismo

Donde los agentes se equivocan más es donde deben escribir menos código, y de uno en uno. agd mide la **confianza**
de cada componente con datos del repositorio y le asigna un **nivel**: `parallel`, `solo` o `restricted`. El nivel
decide si un agente puede delegar en varios subagentes a la vez sobre ese componente. Paralelizar viene después de
demostrar que el trabajo de los agentes se cierra limpio, no antes.

### Ruta rápida

1. Mira el nivel de cada componente: columna `level` de `agd garden`.
2. Antes de implementar, lee la sección `## Trust` de `agd plan CR-XXXX`: un nivel por componente y una línea
   `Parallel delegation: allowed | not allowed`.
3. Para subir de nivel: configura una palanca de verificación (`verification.control_cli` o
   `ci.verification_command`), convierte los errores repetidos en reglas (`agd garden`) y cierra los CR con todos sus
   criterios cumplidos.

### Fórmula

```text
trust = CR limpios / CR implementados que alcanzan el componente
```

| Pieza | Regla |
|---|---|
| CR que cuentan | Los archivados como `implemented` (`changes/archived/`) cuyo `scope` alcanza el componente (sus globs comparten prefijo literal con los `paths` del componente). Los `rejected` y `withdrawn` no cuentan, ni como limpios ni en el total: descartar una propuesta es una decisión de diseño, no un resultado de implementación. `agd garden` los sigue contando en su señal `dropped` |
| Ventana | Los implementados con `closed_at` en los últimos `trust.window_days` días. Si en la ventana hay menos de `trust.min_crs`, cuentan los últimos `trust.min_crs` implementados |
| Desconocida | Con menos de `trust.min_crs` CR implementados en total, la confianza es `unknown`: no baja |
| CR limpio | Sin criterios dispensados (`criteria_waived`), su aprobación no necesitó `--ack` (`history[].acknowledged` de `baseline.json`), ningún commit de revert lo cita (*trailer* `Change-Request:` del revert o del commit revertido) y ninguna ejecución del CI atribuida a él falló (`.engineering/ci-results.json`, ver [Resultados del CI](#resultados-del-ci-agd-ci-import)) |
| Con `verification.require_evidence: true` | Además, cada criterio cumplido tiene evidencia (`criteria_evidence` o `criteria_replay`). Con `false`, la evidencia no cuenta |

Cada CR que no es limpio lleva su motivo (`waived AC-2`, `its acceptance needed --ack`,
`reverted (commit abc1234)`, `CI failed (2 runs)`, `AC-1 met without evidence`). `agd garden --json` los da en
`components[].trust.evidence`. Las funciones de biblioteca son `trustReport` (todos los componentes) y `changeTrust`
(los de un CR), en `tools/agd/lib/trust.mjs`.

**Por qué solo datos del repositorio.** La confianza decide lo que el guard permite y lo que el CI avisa, así que
tiene que dar el mismo valor en cada clon y en el CI. Las señales locales de `agd garden` (negaciones del guard,
archivos restaurados, ediciones fuera de lo declarado, modelos fuera de rol) viven en `.engineering/local/`, que no
se versiona: cada máquina vería una confianza distinta. Siguen en la puntuación del jardinero, no en la confianza.
Los resultados del CI sí cuentan, porque `agd ci import` los convierte en un archivo versionado.

**Un CR que falló en el CI y luego pasó no es limpio.** Es deliberado: la confianza mide si el trabajo salió bien a
la primera, no si acabó saliendo. Un agente que empuja hasta que el CI pasa gasta revisiones y ciclos de CI; eso es
justo lo que debe pesar antes de dejarle delegar en paralelo.
`--since` de `agd garden` tampoco la cambia: la confianza usa su propia ventana.

### Niveles y umbrales

| Nivel | Condición | Qué implica |
|---|---|---|
| `parallel` | `trust ≥ trust.parallel_min` **y** una palanca de verificación (`verification.control_cli` o `ci.verification_command` no vacíos) | Los subagentes pueden trabajar a la vez sobre el componente |
| `solo` | `trust ≥ trust.solo_min`, o confianza `unknown`, o confianza alta sin palanca | Un subagente cada vez: el guard niega una segunda delegación simultánea |
| `restricted` | `trust < trust.solo_min` | Un subagente cada vez y, además, el código se escribe en pasos pequeños que el humano revisa uno a uno |

`unknown` nunca baja de `solo`: un proyecto nuevo funciona desde el primer día, de uno en uno.

### Qué hace cada nivel

| Dónde | Qué hace |
|---|---|
| `agd plan <CR>` y la orden de trabajo | Sección `## Trust`: cada componente que alcanza el `scope`, su nivel y su efecto, y una sola línea `Parallel delegation: allowed` o `Parallel delegation: not allowed (component X is solo)`. En `restricted`, la instrucción de pasos pequeños con revisión humana |
| El guard, al delegar | Si el CR que se implementa alcanza un componente por debajo de `parallel` y otra delegación de la misma sesión sigue en curso, niega la nueva con `AGD_PARALLEL_NOT_TRUSTED`. La delegación secuencial siempre se permite |
| `agd garden` | Columnas `trust` y `level`; para cada componente `restricted`, los pasos para estrecharlo (ver abajo) |
| `agd verify --diff` | Aviso `TRUST_RESTRICTED_COMPONENT` si el PR cambia código de un componente `restricted`. Tolerado: el revisor lo ve y el CI no falla |

**Qué CR mira el guard.** El mismo que recibe la orden de trabajo: el iniciado con `agd change start` si está
aprobado; si no, el único aprobado. Sin ninguno (varios aprobados sin iniciar, o un parche sin CR), no hay
comprobación.

**Cómo sabe el guard que una delegación sigue en curso.** Cuenta las llamadas a la herramienta `subagent` por sesión
padre: `tool.execute.before` la añade y `tool.execute.after` la quita. Si el host nunca avisa del final, la entrada
caduca a los `runtime.trust_gate_timeout_minutes` (30 por defecto) y se registra `delegation.expired`, para que una
llamada perdida no bloquee la sesión. Un fallo al calcular la confianza nunca bloquea: el guard deja pasar la
delegación y registra `guard.error`. Una negación se registra como `denied` con su componente, y `agd garden` la
cuenta en ese componente.

### Estrechar un componente

`agd garden` propone, para cada componente `restricted`, cuatro pasos en este orden. Cada uno es una decisión humana:

| Orden | Paso | Qué consigue |
|---|---|---|
| 1 | Regla `allow_only` en `docs/architecture/rules.json` (`allow_only_paths`, `allow_only_modules`) | El mal patrón deja de poder escribirse: el guard y el CI lo rechazan |
| 2 | CR con un `scope` más estrecho (un archivo o una carpeta, no todo el componente) | Menos código por cambio, cada uno revisable |
| 3 | Un contrato `CT-n` en la frontera del componente y criterios que lo citen | Lo esperado queda escrito y verificable |
| 4 | Último recurso: añadir el componente a `restricted_components` | Sus rutas pasan a ser solo humanas: los agentes proponen y el humano escribe |

Los tres primeros salen como un comando `agd change new …` listo para copiar. El cuarto es una edición solo humana de
`.engineering/governance.json`, y `agd garden` da el texto exacto:

```jsonc
// .engineering/governance.json (edición solo humana)
"restricted_components": ["billing"]
```

Después, ejecuta `agd configure` para que la configuración generada de OpenCode y Claude Code niegue también esas
rutas. agd nunca restringe un componente por su cuenta: el nivel `restricted` solo avisa y propone.

**Qué cambia con `restricted_components`.** Las rutas (`paths`) de cada componente listado se suman a
`human_only_paths` al cargar la gobernanza. El guard niega a los agentes editarlas (`AGD_HUMAN_ONLY`, con un mensaje
que nombra el componente), y la instantánea de los comandos de shell las protege como al resto de rutas solo humanas.
Un nombre que no está en `components.json` no protege nada y `agd verify` avisa `RESTRICTED_COMPONENT_UNKNOWN`. Si
`components.json` no se puede leer, no se añade ninguna ruta.

### Cómo subir la confianza

| Acción | Efecto |
|---|---|
| Configurar `verification.control_cli` o `ci.verification_command` | Sin palanca de verificación ningún componente llega a `parallel` |
| Cerrar los CR con todos sus criterios cumplidos, sin `--waived` | Cada CR limpio sube el numerador |
| Convertir los errores repetidos en reglas (`agd garden`, [Del error a la regla](#del-error-a-la-regla)) | Menos aprobaciones con `--ack` y menos reverts |
| Pedir CR más pequeños en el componente | Cada uno tiene menos riesgo de dispensar criterios o de revertirse |

Los CR antiguos salen de la ventana con el tiempo: una mala racha deja de contar a los `trust.window_days` días, si
desde entonces se han cerrado al menos `trust.min_crs` CR nuevos.

### Configuración

| Clave | Por defecto | Efecto |
|---|---|---|
| `trust.window_days` | `90` | Días de la ventana, contados desde hoy por `closed_at` |
| `trust.min_crs` | `3` | CR mínimos para que la confianza no sea `unknown`; también, cuántos cuentan si la ventana tiene menos |
| `trust.parallel_min` | `0.8` | Confianza mínima de `parallel` (además de la palanca de verificación) |
| `trust.solo_min` | `0.5` | Por debajo, `restricted` |
| `restricted_components` | `[]` | Componentes cuyas rutas son solo humanas para los agentes |
| `runtime.trust_gate` | `true` | `false`: el guard deja de negar delegaciones simultáneas. `agd plan` lo indica en su línea de delegación |
| `runtime.trust_gate_timeout_minutes` | `30` | Minutos tras los que una delegación sin final cuenta como terminada |

### Ejemplo

Proyecto de prueba con tres componentes y `ci.verification_command: "npm test"`. `billing` tiene tres CR
implementados: uno limpio y dos con un criterio dispensado. `catalog` tiene tres limpios y uno retirado, que no cuenta
en la confianza. `checkout` tiene uno. El CR aprobado `CR-0009` alcanza `billing` y `catalog`. Salida real de
`agd garden` (sin las líneas de fuentes ni las notas finales):

```text
component   score    trust  level       denied  restored  outside  routing  ack  waived  dropped  except  revert  suppression
billing         6     0.33  restricted       0         0        0        0    0       2        0       0       0            0
catalog         1     1.00  parallel         0         0        0        0    0       0        1       0       0            0
(unmapped)      0  unknown  solo             0         0        0        0    0       0        0       0       0            0
checkout        0  unknown  solo             0         0        0        0    0       0        0       0       0            0

Score = 1·denied + 2·restored + 1·outside + 1·routing + 2·ack + 3·waived + 1·dropped + 3·except + 3·revert + 2·suppression
Trust = clean / implemented change requests that reached the component (last 90 days, at least the last 3; fewer: unknown). Level: parallel ≥ 0.8 with a verification lever (present), restricted < 0.5, otherwise solo.

Findings (score ≥ 5):
- billing (score 6): contract, in a CT-n contract (docs/contracts/) and acceptance criteria that cite it
  why: 2 × acceptance criteria waived when the change request closed
  codes and patterns: CR-0002/AC-2 ×1, CR-0003/AC-3 ×1
  change requests: CR-0002, CR-0003
  next: agd change new "Garden: contract for billing" --type structural --scope "src/billing/**"

Narrow road (restricted: trust < 0.5; in this order, each one a human decision):
- billing: restricted (trust 0.33, 1 of 3 change requests clean)
  1. allow_only rule: in docs/architecture/rules.json, a rule from src/billing/** with allow_only_paths / allow_only_modules: what this code may depend on, so the wrong dependency cannot be written
     next: agd change new "Narrow: allow_only rule for billing" --type structural --scope "src/billing/**"
  2. narrower scope: change requests on billing with a --scope of one file or folder, not src/billing/**: less code per change, each one reviewable
     next: agd change new "<title>" --scope "<one file or folder under src/billing/**>"
  3. contract: a CT-n contract at the boundary of billing (docs/contracts/) and acceptance criteria that cite it
     next: agd change new "Narrow: contract at the boundary of billing" --type structural --scope "src/billing/**"
  4. restricted_components: last resort (human-only edit): agents may no longer write src/billing/**; they propose, the human writes
     next: (human) edit .engineering/governance.json, then run agd configure
     edit: "restricted_components": ["billing"]
```

Y la sección `## Trust` de `agd plan CR-0009`:

```text
## Trust (per component the scope reaches; repository data only, see agd garden)
- billing: restricted (trust 0.33, 1 of 3 change requests clean): one subagent at a time; write its code in small steps and have the human review each step before the next
- catalog: parallel (trust 1.00, 3 of 3 change requests clean): subagents may run in parallel on it
Parallel delegation: not allowed (component billing is restricted)
```

Cómo leerlo: `catalog` sola permitiría delegar en paralelo, pero el CR también toca `billing`, y manda el componente
de nivel más bajo. El CR retirado de `catalog` suma a su puntuación (`dropped`) pero no a su confianza. `checkout`
tiene un solo CR, por debajo de `trust.min_crs`: confianza `unknown`, nivel `solo`. En `billing` coinciden las dos
medidas: el hallazgo del jardinero (dos criterios dispensados: un contrato) y el camino estrecho por su confianza.

### Límites conocidos

| Límite | Por qué |
|---|---|
| La simultaneidad se detecta por llamadas a `subagent` en curso | Verificado con OpenCode 2.2.5 el 2026-11-17: dos delegaciones en el mismo turno se bloquean. Pero OpenCode lanza los subagentes en segundo plano (`background: true`) y la llamada termina enseguida, así que una segunda delegación **en un turno posterior**, con el primer subagente aún trabajando, no se detecta. La instrucción del plan ("Parallel delegation: not allowed") es lo que la frena en ese caso |
| La ventana depende de la fecha de hoy | El mismo día, cualquier máquina da el mismo valor; en días distintos puede cambiar |
| Los CR implementados sin `scope` cuentan en `(unmapped)` | No se pueden atribuir a un componente |
| `restricted_components` se resuelve con el `components.json` del árbol de trabajo | El gate de un PR no lo aplica; para el CI está `TRUST_RESTRICTED_COMPONENT` |

## Engram: memoria operativa, no fuente de verdad

Engram guarda sesiones, decisiones y seguimiento de tareas entre sesiones. Nunca es autoridad: no está en Git ni en el
CI y cualquier agente puede escribir en él. Por eso el registro de IDs vive en el repositorio (`baseline.json`): el CI y
la aprobación humana tienen que verlo. Si una memoria contradice el baseline, la memoria está obsoleta.
