# Gobierno de arquitectura

## La regla central

| Trabajo | Quién | ¿Puede cambiar el baseline (`docs/`)? |
|---|---|---|
| **Diseño / rediseño** | El agente `agd` mientras un humano mantiene abierta la ventana de diseño de un CR; `agd-analyst`, `agd-architect` (opcionales) y las skills de BMAD que ejecutan (también Claude Code, si lo usas para arquitectura) | **Sí**, dentro de un change request que aprueba un humano |
| **Implementación** | El agente `agd` fuera de la ventana, Gentle AI ODD (`gentle-orchestrator`, `gentle-ai-*`, revisores, jueces) y cualquier otro agente | **No.** Lo respeta; si el trabajo exige otro diseño, abre un CR y se detiene |

La decisión explícita de diseñar o rediseñar la toma un humano: abre la ventana de diseño del CR con
`agd change design CR-XXXX` (en OpenCode, `!agd change design CR-XXXX`). Elegir un agente de diseño (Tab en OpenCode)
sigue siendo una alternativa válida. La implementación nunca ajusta el diseño por su cuenta, ni "un poquito", ni porque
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
   notas de trabajo de BMAD (`review-*.md`, `*.memlog.md`), memorias de Engram, sesiones anteriores.

## Formato del baseline

agd indexa todo Markdown bajo `docs/` (salvo notas de trabajo). Reconoce los IDs como los escribe BMAD y como los escribirías a mano:

```markdown
#### FR-1: Analyst triages an incoming alert          ← PRD de BMAD
- **NFR-2**: p95 enrichment under 2 s.                 ← NFR en viñeta (BMAD)
## BR-4: An alert is validated before it becomes an incident
- Status: accepted
- Superseded-by: BR-9                                  ← cuando cambia de significado
```

- Los IDs (`FR`, `NFR`, `BR`, `CT`, `ADR`) son estables: nunca se renumeran ni se reutilizan. Para cambiar el significado
  de un ítem se marca `superseded` y se crea uno nuevo; `agd context` redirige al sucesor.
- `agd verify` falla si un ítem vigente referencia algo inexistente u obsoleto, si hay IDs duplicados o un *superseded* sin sucesor.
- `components.json` mapea rutas de código → IDs: `agd context --paths src/x.py` entrega solo lo que gobierna ese archivo.

## Ciclo de un cambio de diseño

```
(agd o la implementación detecta que necesita otro diseño) ─┐
                                                            ▼
agd change new "…" --type feature|structural --scope "src/x/**,tests/x/**"
                                               → changes/proposed/CR-0007-*/change.md (análisis de impacto,
                                                 alcance y criterios de aceptación)
agd change design CR-0007          (humano)    → abre la ventana de diseño
agd + BMAD en el mismo chat                    → edita docs/; cada archivo queda registrado para CR-0007
  (alternativa: agd-analyst / agd-architect)
agd verify                                     → baseline consistente
agd change digest CR-0007                      → qué aceptaría la aprobación (solo lectura)
agd change approve CR-0007 [--ack] (humano)    → valida, sube versión, registra archivos, huellas e IDs; cierra la ventana
commit de aprobación (docs + CR + baseline.json)
agd plan CR-0007                               → orden de trabajo: alcance, criterios, IDs, reglas, verificaciones
commits de implementación con "Change-Request: CR-0007" → agd con Gentle AI ODD (misma rama o PR posterior)
agd change close CR-0007 --met all (humano)    → archivado, con cada criterio declarado cumplido o dispensado
```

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
- Entre corchetes van los IDs del baseline que gobiernan el criterio (`FR`, `BR`, `NFR`, `CT`, `ADR`), al menos uno.
  Deben estar vigentes una vez aceptado el cambio; pueden ser IDs que el propio CR introduce.
- Los comentarios HTML se ignoran. Cualquier otra línea no vacía de la sección es un error.
- Los CR `feature` y `structural` necesitan al menos un criterio. En un `patch` son opcionales, pero si existen deben
  estar bien formados.
- `agd change new` no tiene opción para los criterios: se escriben en `change.md`.

| Código | Cuándo (al aprobar o promover) | Qué hacer |
|---|---|---|
| `CR_SCOPE_MISSING` | El CR no tiene `scope` | Añadir `scope` al *front matter* de `change.md` |
| `CR_ACCEPTANCE_MISSING` | Un CR `feature` o `structural` no tiene ningún criterio | Añadir una línea por criterio con el formato anterior |
| `CR_ACCEPTANCE_MALFORMED` | Una línea de la sección no es un criterio válido, no cita IDs o repite un `AC-N` | Corregir la línea que indica el mensaje |
| `CR_ACCEPTANCE_UNKNOWN_ID` | Un criterio cita un ID que no existe en el baseline o no está vigente | Citar un ID vigente, o definirlo en el mismo CR |

Los dos requisitos se pueden desactivar en `.engineering/governance.json` con `change_control.require_scope: false` y
`change_control.require_acceptance: false`.

## Ventana de diseño

Un humano decide cuándo se puede tocar el baseline y para qué CR. Es un comando solo humano: el guard lo niega a
cualquier agente, igual que `approve`.

| Comando | Efecto |
|---|---|
| `agd change design CR-0007` | Abre la ventana para un CR en estado `proposed`. Solo puede haber una abierta (`DESIGN_WINDOW_OPEN`). |
| `agd change design --close` | La cierra sin aprobar; los archivos ya editados quedan como están. |
| `agd change digest CR-0007` | Muestra qué aceptaría la aprobación. Solo lectura; también lo ejecutan los agentes. |
| `agd change approve CR-0007 [--ack]` | Acepta **solo** los archivos registrados en la ventana de ese CR y la cierra. |
| `agd change reject CR-0007` | Rechaza el CR y cierra su ventana. |
| `agd status` | Muestra la ventana abierta y los archivos registrados. |

- El estado vive en `.engineering/local/design-window.json` (ruta solo humana).
- Mientras está abierta, el guard permite editar las rutas normativas a los agentes que tienen el *allow* nativo de
  `docs/**`: `agd` y los agentes de diseño. Cada archivo editado se registra para ese CR.
- Al aprobar otro CR, los archivos registrados en la ventana nunca entran en su aprobación.
- Sin ventana abierta, el guard niega a `agd` editar el baseline. `agd-analyst` y `agd-architect` conservan su permiso
  por nombre (compatibilidad).

Límites conocidos:

- Las escrituras por shell dentro de la ventana se permiten, pero **no se registran**; usa la edición normal.
- Los subagentes de Gentle AI no pueden editar `docs/` ni con la ventana abierta: el *deny* nativo de OpenCode es
  final y el guard no puede levantarlo.
- El registro de IDs compara todo el índice: si se aprueba otro CR mientras hay una ventana abierta, sus IDs nuevos
  pueden atribuirse a ese otro CR.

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
Attention (1): review these; accepting them needs --ack on approve/promote
  ! FR-1: the body of an accepted item was rewritten
```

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
Commit trailer: Change-Request: CR-0001
```

**Inyección en las delegaciones.** El guard añade un bloque al `prompt` de cada llamada a la herramienta `subagent`,
para que el subagente reciba el contrato y no un resumen del agente que delega:

| Situación | Qué se añade |
|---|---|
| Hay exactamente un CR aprobado | Su orden de trabajo completa, cortada a `runtime.work_order_max_chars` (8000) con la indicación de cómo leer el resto |
| Hay varios CR aprobados | La lista de CR aprobados y el comando `agd plan <CR>` |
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
(`criteria_met`, `criteria_waived`). Un CR sin criterios (un `patch`, o uno aprobado antes de que existieran) y un
cierre con `--status withdrawn` no piden nada.

| Código | Cuándo | Qué hacer |
|---|---|---|
| `CR_CRITERIA_UNSTATED` | Falta declarar algún criterio | Añadirlo a `--met` o a `--waived` (o usar `--met all`) |
| `CR_CRITERIA_INVALID` | Se declara un ID que no es un criterio del CR, o el mismo criterio dos veces | Declarar cada criterio una sola vez |

## Barreras y qué garantiza cada una

| Barrera | Dónde | Qué impide |
|---|---|---|
| Política + skills | instrucciones inyectadas a todos los agentes, `AGENTS.md`, skills `engineering-*`, overrides de BMAD | Implementar sin preflight; leer historial como verdad; renumerar IDs |
| Permisos nativos de OpenCode | `.opencode/opencode.jsonc` (deny `docs/**` global) + allow solo en los agentes de diseño | Que un agente de implementación edite `docs/`; que cualquiera toque aprobaciones o `.engineering/` |
| `agd-guard` | plugin | Escrituras por shell a `docs/` desde implementación; comandos humanos (`agd change approve`, `agd update`…) desde cualquier agente, incluso escondidos en otro comando. Lo de solo lectura sí pasa: Git de consulta (`status`, `log`, `diff`, `branch`, `stash list`, `remote`, `rev-list`, `merge-base`…), lectores de PowerShell y copiar *desde* una ruta protegida hacia otra carpeta. |
| Huellas del baseline | `agd change approve`, `agd verify` | Que una aprobación pase por alto archivos aceptados borrados o editados: se comparan con las huellas SHA-256 de `baseline.json`, aunque el baseline no esté en Git. `verify` avisa `BASELINE_UNTRACKED` si el baseline aceptado no tiene commit. |
| Preflight obligatorio | plugin | Que un agente de implementación edite archivos sin haber consultado el baseline en su sesión |
| Reglas de arquitectura | plugin + CI (`docs/architecture/rules.json`) | Ediciones que introducen dependencias prohibidas por un ADR (bloqueo al editar, error en `agd verify`) |
| Aprobación informada | `agd change digest`, `agd change approve` / `promote` | Que se acepte sin verlo un ítem reescrito, una regla debilitada o un `except` nuevo (`--ack`); que se apruebe un CR sin alcance o sin criterios |
| Orden de trabajo | `agd plan`, plugin | Que el implementador reciba una paráfrasis del diseño en lugar del CR aprobado |
| Gate de CI | `engineering-gates.yml` | Cambios en `docs/` sin un CR aprobado en el mismo PR; ediciones posteriores a la aprobación (huella SHA-256); código no trivial sin un CR aprobado, fuera del alcance del CR citado, amparado en un CR ya cerrado o comprometido antes del commit de aprobación; que un PR relaje su propio gate editando `governance.json` |
| CODEOWNERS + branch protection | GitHub | Que alguien (o un agente con tus credenciales) integre cambios de diseño sin revisión humana |

La garantía dura está en Git. Configura en GitHub, para `main`: *Require a pull request before merging*,
*Require review from Code Owners* y el status check `governance`.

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
- **Modo estricto** (`require_prior_approval: true`): el CR debe estar aprobado ya en la rama base, es decir, PR de diseño
  integrado antes que el código (`CR_APPROVED_IN_SAME_CHANGE`).
- **Gobierno de la rama base:** el diff se juzga con el `governance.json` de la rama base, no con el del PR. Si el PR
  lo modifica, el gate avisa `GOVERNANCE_CHANGED` y los valores nuevos aplican después del merge. Si la base no tiene
  `governance.json` (primera adopción), se usa el del PR.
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

Los avisos no hacen fallar el gate.

Límite conocido: el workflow ejecuta el CLI vendorizado del propio PR (`.engineering/agd/agd.mjs`). Un PR que
modifique ese CLI se juzga con su versión; `.engineering/**` es ruta solo humana, así que el cambio queda señalado
con `HUMAN_ONLY_CHANGED` y lo revisa CODEOWNERS.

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
- Las escribe `agd-architect` dentro de un CR (son parte del baseline). `agd verify` valida que cada regla apunte a un ADR vigente.
- `agd context --paths src/core/x.py` muestra a los agentes las reglas que aplican a ese archivo antes de editarlo.

## Preflight obligatorio

`runtime.require_preflight` (activado por defecto): ningún agente de implementación puede editar archivos hasta que se
ejecutó `agd preflight` en su sesión raíz; los subagentes lo heredan. Vigencia: `preflight_ttl_hours` (12 h). Exentos:
los agentes de diseño y `changes/proposed/**`, `odd/**`, `.atl/**`, `_bmad-output/**`.

## Runtime estricto (opcional)

`"runtime": { "implementation_edits": "require-active-change" }` hace que el guard niegue editar código salvo que un humano
haya marcado un CR aprobado como activo (`agd change start CR-XXXX`).

## Engram: memoria operativa, no fuente de verdad

Engram guarda sesiones, decisiones y seguimiento de tareas entre sesiones. Nunca es autoridad: no está en Git ni en el
CI y cualquier agente puede escribir en él. Por eso el registro de IDs vive en el repositorio (`baseline.json`): el CI y
la aprobación humana tienen que verlo. Si una memoria contradice el baseline, la memoria está obsoleta.
