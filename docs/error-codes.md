# Códigos de error, aviso y nota

Catálogo completo de los códigos que agd puede emitir: 116 códigos distintos. Busca el código que te salió
(Ctrl+F) y lee su fila: cuándo aparece y qué hacer. Una prueba (`tests/unit/error-codes.test.mjs`) extrae los
códigos del código fuente y falla si aquí falta alguno o sobra alguno.

## Cómo leer un código

| Dónde lo ves | Forma | Efecto |
|---|---|---|
| `agd verify` (también `--diff`, `--strict`) | `✗ CODE: mensaje` (error) · `⚠ CODE: mensaje` (aviso) · `ℹ mensaje` (nota, sin código) | Cualquier error termina con código de salida 1. Con `--json`, los tres niveles salen con su `code` |
| Cualquier otro comando `agd …` | `agd: mensaje` en la salida de error; varios mensajes llevan el código entre paréntesis | Código de salida 1 y no se escribe nada |
| El guard dentro de OpenCode | El agente recibe el mensaje `AGD: …` o `AGD_…: …` como resultado de la herramienta negada | La acción no se ejecuta; queda en `.engineering/local/governance.jsonl` como `denied` con su `code` |

**Convención de nombres.** El prefijo `AGD_` significa negación en tiempo de ejecución por el guard (dentro de
OpenCode). Sin prefijo, el código lo emite el CLI: `agd verify`, el gate de CI o un comando `agd change …`.

**Niveles.**

| Nivel en este catálogo | Significado |
|---|---|
| error | Hace fallar el comando o el gate |
| aviso · tolerado | Aviso que `--strict` deja como aviso: está en `ci.tolerated_warnings` por defecto (un proyecto lo hace estricto con `ci.strict_warnings`) |
| aviso · falla en `--strict` | Aviso que `--strict` (el modo del CI) convierte en error |
| nota | Información; solo se ve su código con `--json` |
| negación | El guard impide la acción del agente |
| nota al agente | La acción ya ocurrió; el guard añade una nota a su resultado y cambia algo de la sesión (por ejemplo, el modelo) |

El CI ejecuta `agd verify --strict`. Qué avisos se toleran es configurable:
[governance.md](governance.md#modo-estricto-y-avisos-tolerados).

## Códigos que describen el mismo problema

Varios códigos nombran una misma situación vista desde comandos distintos. No se han renombrado (romperían scripts
existentes; ver "Decisiones pendientes" en el [README](../README.md#decisiones-pendientes)). Cada uno tiene su fila
más abajo.

| Problema | Código | Quién lo emite |
|---|---|---|
| El change request no existe | `CR_NOT_FOUND` | Los comandos que reciben un CR como argumento (`agd change …`, `agd plan`, `agd bmad import`) |
| | `CR_UNKNOWN` | `agd verify --diff`: un commit, el PR o la rama citan un CR inexistente |
| | `UNKNOWN_CHANGE_REF` | `agd verify`: un ítem del baseline menciona un CR inexistente (aviso) |
| Una dependencia que viola una regla de arquitectura | `ARCHITECTURE_VIOLATION` | `agd verify`, sobre el código ya escrito |
| | `AGD_ARCHITECTURE_VIOLATION` | El guard, antes de que la edición se escriba |
| El CR no declara alcance | `CR_SCOPE_MISSING` | `agd verify` (aviso) y `agd change approve` / `promote` (error): CR aún sin aprobar |
| | `CR_WITHOUT_SCOPE` | `agd verify --diff`: CR ya aprobado y citado por código |
| Un borrador quedó desfasado respecto al baseline | `CR_DRAFT_STALE` | `agd verify` (aviso) |
| | `STALE_DRAFTS` | `agd change approve` |
| | `PROMOTE_CONFLICT` | `agd change promote` |
| Un archivo del baseline cambió después de la aprobación | `NORMATIVE_NOT_IN_PROMOTION` | `agd verify --diff`: el archivo no figura en ninguna aprobación del PR |
| | `NORMATIVE_CHANGED_AFTER_APPROVAL` | `agd verify --diff`: figura, pero su contenido ya no coincide con la huella |
| El CR citado no autoriza código | `CR_NOT_APPROVED` | `agd verify --diff` (el CR sigue `proposed`, o se rechazó o retiró) y `agd plan` (sigue `proposed`) |

## Índice del baseline

Los emite la lectura de `docs/`. Aparecen en `agd verify` y bloquean `agd change approve` (dentro de
`BASELINE_INVALID`).

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `MISSING_ID` | error | Un documento con *front matter* (un ADR o un contrato) no tiene `id` | Añadir `id: ADR-NNNN` o `id: CT-N` |
| `DUPLICATE_ID` | error | Un ID está definido dos veces (el mensaje da los dos archivos y líneas) | Dejar una sola definición; el otro ítem recibe un ID nuevo |
| `ADR_NO_FRONTMATTER` | error | Un archivo de `docs/architecture/adr/` no tiene *front matter* | Añadirlo (formato en `docs/architecture/adr/README.md` del proyecto) |
| `FRONTMATTER` | error | El *front matter* de un ADR o de un contrato usa una sintaxis no admitida (el mensaje indica la línea) | Dejar solo `clave: valor` y listas simples |
| `BAD_STATUS` | error | Un ítem tiene un estado desconocido | Usar `draft`, `proposed`, `accepted`, `deprecated`, `superseded` o `rejected` |
| `MISSING_SOURCE` | aviso · falla en `--strict` | No existe la carpeta de decisiones, o una fuente declarada en `normative.*` de `governance.json` | Crear la ruta o quitarla de `governance.json` |

## Consistencia del baseline (`agd verify`)

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `NO_BASELINE` | error | Falta `.engineering/baseline.json` | Restaurarlo desde Git ([Recuperación](governance.md#recuperación)) |
| `BASELINE_NOT_ACCEPTED` | aviso · tolerado | El baseline todavía no se ha aprobado (proyecto recién iniciado) | Hacer el bootstrap y aprobar `CR-0001` |
| `BASELINE_UNTRACKED` | aviso · falla en `--strict` | Archivos del baseline aceptado sin commit | Hacer el commit de aprobación (el mensaje da el comando) |
| `ID_REMOVED` | error | Un ID del registro de IDs ya no está en `docs/` | Restaurarlo y marcarlo `superseded` o `deprecated` |
| `UNKNOWN_REF` | error | Un ítem vigente, o un componente, referencia un ID que no existe | Corregir la referencia o definir el ítem en un CR |
| `STALE_REF` | error | Un ítem vigente, o un componente, depende de un ítem `superseded`, `deprecated` o `rejected` | Apuntar al sucesor que indica el mensaje |
| `SUPERSEDED_WITHOUT_SUCCESSOR` | error | Un ítem `superseded` no nombra sucesor | Añadir `Superseded-by: <ID>` |
| `UNKNOWN_SUCCESSOR` | error | El sucesor nombrado no existe | Corregir el ID del sucesor |
| `INACTIVE_SUCCESSOR` | error | El sucesor nombrado tampoco está vigente | Apuntar al ítem vigente |
| `ONE_WAY_SUPERSESSION` | aviso · falla en `--strict` | Un ADR sustituye a otro, pero no lo lista en `supersedes` | Añadirlo a `supersedes` del ADR sucesor |
| `ADR_FILENAME` | aviso · falla en `--strict` | El archivo de un ADR no empieza por su `id` | Renombrar el archivo (`ADR-0002-…md`) |
| `UNKNOWN_CHANGE_REF` | aviso · falla en `--strict` | Un ítem vigente menciona un CR que no existe | Corregir o quitar la mención |
| `DESIGN_NOT_NORMATIVE` | aviso · falla en `--strict` | BMAD está instalado y `docs/design/` no está cubierto por `normative_paths` | Añadir `"docs/**"` a `normative_paths` y ejecutar `agd configure` |
| `OWNERS_PLACEHOLDER` | aviso · falla en `--strict` | `owners` sigue en `@your-github-user` | Poner revisores reales en `owners` de `governance.json` y en `.github/CODEOWNERS` |
| `NO_POLICY` | error | Falta `.engineering/policy/engineering-policy.md` | `agd upgrade` |

## Componentes y trazabilidad (`agd verify`)

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `COMPONENT_ID` | error | Un componente de `components.json` no tiene `id` | Añadirlo |
| `COMPONENT_PATHS` | aviso · falla en `--strict` | Un componente no tiene `paths` | Añadir sus rutas de código |
| `COMPONENTS_EMPTY` | aviso · tolerado | El baseline está aceptado, hay código gobernado y `components.json` no mapea ningún componente | Añadir componentes en un CR |
| `COMPONENT_MATCHES_NOTHING` | aviso · tolerado | Las rutas de un componente no coinciden con ningún archivo versionado | Nada si el código aún no existe; corregir la ruta si la carpeta se renombró |
| `UNMAPPED_IMPLEMENTATION` | aviso · tolerado (error con `traceability.unmapped_implementation: "error"`) | Hay código gobernado que ningún componente cubre | Mapearlo en `components.json`, o poner el ajuste en `"off"` |
| `RESTRICTED_COMPONENT_UNKNOWN` | aviso · falla en `--strict` | `restricted_components` nombra algo que no es un componente de `components.json`: ninguna ruta queda solo humana por él | Corregir el nombre en `.engineering/governance.json` (edición solo humana) |

## Reglas de arquitectura

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `ARCH_RULES_INVALID` | error | `rules.json` no se puede leer, o una regla no tiene `id`, está duplicada, no tiene `from`, no prohíbe ni permite nada, tiene un `except` que cubre todo su `from`, o apunta a un ADR inexistente o no vigente | Corregir la regla que indica el mensaje, dentro de un CR |
| `ARCHITECTURE_VIOLATION` | error | `agd verify`: un archivo importa algo que una regla prohíbe o no permite | Usar el puerto que define la arquitectura; si el diseño debe cambiar, abrir un CR |
| `AGD_ARCHITECTURE_VIOLATION` | negación | El guard: una edición de un agente introduciría ese import | Lo mismo; la edición no se escribió |
| `RULE_MATCHES_NOTHING` | aviso · tolerado | El `from` de una regla no coincide con ningún archivo versionado | Nada si el código aún no existe; corregir el `from` si la carpeta se renombró |
| `RULE_UNSUPPORTED_FILES` | aviso · falla en `--strict` | Una regla cubre archivos de un lenguaje que el verificador de imports no lee: sobre ellos no se aplica | Acotar el `from`, o declarar esos archivos en `except` (dentro de un CR, con `--ack`) |
| `ADR_WITHOUT_RULE` | aviso · tolerado | Un ADR aceptado no tiene ninguna regla que lo cite ni la marca `enforcement: review-only` | Añadir una regla con `"adr": "ADR-NNNN"`, o la marca en su *front matter*, dentro de un CR |
| `RULE_FIXTURE_NOT_CAUGHT` | error | `agd verify --checks`: la regla que nombra un fixture de `.engineering/rule-fixtures/` ya no marca sus archivos (se añadió un `except`, se amplió una lista `allow_only_*`, se estrechó el `from`), o el fixture no reproduce el error | Restaurar la regla en un CR; si el cambio de la regla es intencionado, el humano ajusta el fixture ([governance.md](governance.md#fixtures-de-regresión)) |
| `RULE_FIXTURE_UNKNOWN_RULE` | error | `agd verify --checks`: un fixture nombra una regla que no está en `rules.json` (o conserva el marcador `<AR-n…>` del esqueleto) | Corregir el `id`; si la regla se eliminó, el humano borra el fixture |
| `RULE_FIXTURE_INVALID` | error | `agd verify --checks`: un fixture no es JSON, no tiene `rule` o `files`, una ruta no es relativa al repositorio (con `/`, sin `..`), un contenido no es texto, o `expect` no es `"violation"` | Corregir el archivo que indica el mensaje |
| `RULE_FIXTURES_OK` | nota | `agd verify --checks`: cada fixture sigue marcado por su regla. El mensaje los lista | — |

`agd arch check` imprime las mismas violaciones sin código y termina con salida 1.

## Documentación (`agd verify`)

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `DOC_LEVEL_UP` | aviso · tolerado | El proyecto creció y pasó a un nivel de documentación mayor | `agd docs` y planificar los documentos nuevos |
| `DOC_MISSING` | aviso · tolerado (error con `documentation.enforce: "error"`) | Falta un documento que el nivel actual exige | `agd docs` explica cómo crearlo |
| `DOC_ASSESS_FAILED` | aviso · falla en `--strict` | La evaluación de documentación falló (el mensaje trae la causa) | Corregir la causa; suele ser `.engineering/policy/documentation.json` ausente o dañado: `agd upgrade` |

## Change requests: estructura (`agd verify`)

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `DUPLICATE_CR` | error | Un mismo CR existe en dos carpetas | Dejar una; suele venir de un merge mal resuelto |
| `CR_DIRNAME` | error | El `id` del *front matter* no coincide con el nombre de la carpeta | Corregir uno de los dos |
| `CR_STATE_MISMATCH` | error | El `status` no corresponde a la carpeta (`proposed/`, `approved/`, `archived/`) | No mover carpetas a mano: usar `agd change approve` / `close` / `reject` |
| `CR_TYPE` | error | `type` no es `feature`, `structural` ni `patch` | Corregirlo |
| `CR_UNSIGNED` | error | Un CR en `approved/` sin `approved_by` | Lo movió alguien a mano: devolverlo a `proposed/` y aprobarlo con `agd change approve` |
| `CR_UNKNOWN_AFFECTS` | aviso · tolerado | `affects` lista un ID que no está en el baseline | Si es nuevo, va en `introduces` |
| `CR_DRAFT_NOT_NORMATIVE` | error | Un borrador apunta a una ruta que no es normativa | Quitar el borrador: el código no necesita borradores |
| `CR_DRAFT_UNLOCKED` | error | Hay un archivo en `drafts/` sin entrada en `drafts.lock.json` | Crearlo con `agd change draft` |
| `CR_DRAFT_STALE` | aviso · tolerado | El archivo original cambió después de hacer el borrador | `agd change rebase <CR>` y revisar de nuevo |

## Change requests: qué impide aprobar

`agd verify` los muestra como avisos mientras el CR sigue `proposed`; `agd change approve` y `promote` los emiten
como errores y no escriben nada.

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `CR_SCOPE_MISSING` | aviso · tolerado en `verify`; error al aprobar | El CR no tiene `scope` | Añadir `scope: ["src/x/**", "tests/x/**"]` al *front matter* (o crearlo con `--scope`) |
| `CR_ACCEPTANCE_MISSING` | aviso · tolerado en `verify`; error al aprobar | Un CR `feature` o `structural` no tiene criterios de aceptación | Añadir líneas `- AC-1 [FR-3]: …` (o crearlo con `--criteria`) |
| `CR_ACCEPTANCE_MALFORMED` | aviso · tolerado en `verify`; error al aprobar y en `agd change new --criteria` | Una línea de la sección no es un criterio válido, no cita IDs o repite un `AC-N` | Corregir la línea que indica el mensaje |
| `CR_ACCEPTANCE_UNKNOWN_ID` | error | Un criterio cita un ID que no existe o no está vigente una vez aceptado el cambio | Citar un ID vigente, o definirlo en el mismo CR |
| `CR_OPEN_QUESTIONS` | aviso · tolerado en `verify`; error al aprobar | `open_questions` del *front matter* no está vacío | Responder las preguntas en el diseño y vaciar la lista |
| `APPROVAL_NEEDS_ACK` | error | El digest tiene puntos de atención | Revisarlos y repetir el comando con `--ack` |
| `BASELINE_INVALID` | error | `docs/` tiene errores de `agd verify` en el momento de aprobar | Corregir cada error que lista el mensaje |
| `CR_EMPTY` | error | Un CR `feature` o `structural` no cambia ningún archivo ni ID; o `promote` de un CR sin borradores | Hacer el cambio de diseño; una corrección sin cambio de diseño es `--type patch` |
| `INTRODUCED_MISSING` | error | Un ID de `introduces` no está definido en `docs/` | Definirlo o quitarlo de `introduces` |
| `ID_REUSED` | error | Un ID de `introduces` ya estaba registrado | Usar un ID nuevo |
| `ID_REMOVED` | error | El cambio borra un ID registrado | Restaurarlo y marcarlo `superseded` o `deprecated` |
| `ID_CHANGED_WITHOUT_AFFECTS` | error | Cambió el título de un ID que el CR no lista en `affects` | Listarlo en `affects` |
| `ID_REWRITTEN_WITHOUT_AFFECTS` | error | Cambió el texto de un ítem aceptado que el CR no lista en `affects` | Listarlo en `affects`, o restaurar el texto y sustituir el ítem por uno nuevo |
| `ID_NOT_INTRODUCED` | aviso (lo imprime `approve` / `promote`; no bloquea) | Un ID nuevo que el CR no lista en `introduces` | Listarlo en `introduces` la próxima vez |

## Change requests: ventana de diseño, borradores y cierre

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `CR_NOT_FOUND` | error | El CR dado como argumento no existe | `agd change list` |
| `CR_NOT_PROPOSED` | error | `agd change reject` sobre un CR aprobado o archivado | Un CR aprobado se deshace en Git ([Recuperación](governance.md#recuperación)) |
| `CR_NOT_APPROVED` | error | `agd plan` sobre un CR aún `proposed` | Esperar a la aprobación humana |
| `DESIGN_WINDOW_OPEN` | error | `agd change design` con una ventana abierta para otro CR | Aprobar, rechazar o cerrar la abierta (`agd change design --close`) |
| `DESIGN_WINDOW_OPEN_USE_DOCS` | error | `agd change draft` o `agd change adr` con una ventana abierta | Editar `docs/` directamente dentro de la ventana |
| `DESIGN_WINDOW_NO_SNAPSHOT` | error | `approve` de una ventana abierta por un agd anterior, sin archivos registrados y con archivos normativos cambiados | Cerrar la ventana y aprobar de nuevo ([Recuperación](governance.md#recuperación)) |
| `CR_MIXED_DRAFTS_AND_WINDOW` | error | `approve` de un CR con borradores y con archivos editados en su ventana | Quedarse con uno de los dos caminos |
| `STALE_DRAFTS` | error | `approve`: el original cambió después de hacer el borrador | `agd change rebase <CR>` y revisar de nuevo |
| `PROMOTE_CONFLICT` | error | `promote`: un borrador no es ruta normativa, no está en `drafts.lock.json` o su original cambió | Corregir el borrador o `agd change rebase <CR>` |
| `PROMOTE_INVALID` | error | `promote`: el baseline resultante no pasa `agd verify`; la promoción se deshace sola | Corregir los borradores |
| `CR_CRITERIA_UNSTATED` | error | `close` como `implemented` sin declarar todos los criterios | `--met all`, o `--met` / `--waived` por criterio |
| `CR_CRITERIA_INVALID` | error | `close` declara un ID que no es criterio del CR, uno repetido, o usa `--met` / `--waived` / `--evidence` / `--replay` en un CR sin criterios. También: un `--evidence` o `--replay` sin `AC-n=` delante o para un criterio no declarado como cumplido, un `--replay` sin argumentos o con una comilla sin cerrar, un `--reason "AC-n=…"` para uno no renunciado, o un `--reason` sin ningún `--waived` | Declarar cada criterio una vez; sin criterios, cerrar sin esas opciones. La evidencia va con los cumplidos y la razón con los renunciados |
| `CR_EVIDENCE_MISSING` | error | `close` como `implemented` con `verification.require_evidence: true`: falta `--evidence` (o `--replay`) de un criterio cumplido o `--reason` de uno renunciado. El mensaje da cada uno con la opción exacta | Añadir `--replay "AC-n=<argumentos>"` o `--evidence "AC-n=<comando o archivo>: <resultado>"` por criterio cumplido y `--reason "AC-n=<por qué>"` por renunciado ([verification.md](verification.md#evidencia-al-cerrar)) |
| `CR_REPLAY_FAILED` | error | `close` con `--replay`: `<verification.control_cli> <argumentos>` terminó con salida distinta de 0, superó `verification.replay_timeout_seconds`, no pudo arrancar, o `control_cli` está vacío. El mensaje da el criterio, el comando y el resultado; no se archiva nada | Corregir el comportamiento o los argumentos y cerrar de nuevo; sin CLI de control, cerrar con `--evidence` ([verification.md](verification.md#evidencia-reproducible---replay)) |
| `CR_AGENT_CLOSE_REFUSED` | error | `close --by agent` sin la prueba completa: algún criterio sin `--replay` o sin declarar como cumplido, uno dispensado, un estado distinto de `implemented`, un CR sin criterios, o `change_control.agent_close: false`. También con archivos sin commit fuera de `changes/` ("the implementation is not committed"): los replays probarían el árbol de trabajo y el CI repite el commit. El mensaje dice qué falta; no se archiva nada | Que el humano cierre con su nombre: `!agd change close CR-XXXX --met …`; si solo falta el commit, hacer el commit de la implementación con `Change-Request: CR-XXXX` y cerrar de nuevo ([governance.md](governance.md#cierre-por-el-agente)) |

## Mapa de funcionalidades (`agd verify`)

Solo aparecen en proyectos que usan la verificación: existe el directorio `verification.feature_map_dir` o hay
`verification.control_cli`. Son consejo, no bloqueo: toleradas por defecto. Detalle en [verification.md](verification.md).

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `FEATURE_MAP_MISSING` | aviso · tolerado | Un `UJ-n` aceptado no tiene entrada en el mapa | Crear `<feature_map_dir>/UJ-<n>-<slug>.md` con la skill `engineering-verify` (`/verificar`) |
| `FEATURE_MAP_UNKNOWN_JOURNEY` | aviso · tolerado | Una entrada no nombra ningún `UJ-n`, nombra uno que no existe, o uno sustituido, obsoleto o rechazado | Renombrarla según un journey vigente, pasar lo útil al journey que lo sustituye, o borrarla |
| `FEATURE_MAP_INCOMPLETE` | aviso · tolerado | A una entrada le falta alguna de las secciones `## Sub-features`, `## How to get to it`, `## Driving it`, `## Gotchas` | Añadir la sección con lo que se sabe hoy |

## Gate de un PR (`agd verify --diff <base>`)

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `GOVERNANCE_CHANGED` | aviso · tolerado | El PR modifica `.engineering/governance.json`; se juzga con el de la rama base | Revisión humana del cambio |
| `HUMAN_ONLY_CHANGED` | aviso · tolerado | El PR toca rutas solo humanas (todo commit de aprobación lo hace) | Revisión de CODEOWNERS |
| `SUPPRESSION_ADDED` | aviso · tolerado | El PR añade a código gobernado una supresión de lint o de tipos (`eslint-disable`, `@ts-ignore`, `# noqa`…; lista en `garden.suppression_patterns`). El mensaje da cada archivo con sus patrones | Corregir la causa, o justificar cada supresión ante el revisor. Para que bloquee, añadir el código a `ci.strict_warnings` |
| `NORMATIVE_WITHOUT_PROMOTION` | error | `docs/` cambió y el PR no contiene ninguna aprobación nueva | Hacer el cambio dentro de un CR y aprobarlo |
| `NORMATIVE_NOT_IN_PROMOTION` | error | Un archivo de `docs/` cambió y no figura en la aprobación del PR | Llevar esa edición a un CR nuevo, o revertirla |
| `NORMATIVE_CHANGED_AFTER_APPROVAL` | error | Un archivo aceptado ya no coincide con la huella registrada al aprobar | Revertir la edición posterior, o llevarla a un CR nuevo |
| `NORMATIVE_DIFFERS_FROM_DRAFT` | error | Camino de borradores: el archivo no es igual al borrador aprobado | Volver a promover, o revertir la edición |
| `PROMOTED_CR_NOT_APPROVED` | error | `baseline.json` registra una aprobación de un CR que no está aprobado en el PR | `baseline.json` se editó a mano: restaurarlo |
| `PROMOTED` | nota | El PR contiene una aprobación nueva | — |
| `TRIVIAL_IMPLEMENTATION` | nota | El código cambiado no supera `change_control.trivial_max_changed_lines` | — |
| `IMPLEMENTATION_WITHOUT_CR` | error | Código gobernado por encima del umbral sin ningún CR citado | Citar el CR en un commit (`Change-Request: CR-XXXX`), en el PR o en el nombre de la rama |
| `CR_UNKNOWN` | error | El CR citado no existe | Corregir la cita |
| `CR_NOT_APPROVED` | error | El CR citado sigue `proposed`, o se archivó como rechazado o retirado | Aprobarlo antes de implementar, o citar otro |
| `CR_CLOSED` | error | El CR citado ya estaba archivado en la rama base | Abrir un CR nuevo (cerrarlo en el mismo PR que lo implementa sí es válido) |
| `CR_APPROVED_IN_SAME_CHANGE` | error | Con `require_prior_approval: true`, el CR se aprueba en el mismo PR que su código | Integrar primero el PR de diseño |
| `IMPLEMENTATION_BEFORE_APPROVAL` | error | Hay commits de implementación anteriores al commit de aprobación | Reordenar: primero el commit de aprobación |
| `CR_OK` | nota | El CR citado autoriza la implementación | — |
| `CR_WITHOUT_SCOPE` | aviso · tolerado | El CR citado no tiene `scope` (aprobado antes de que fuera obligatorio): autoriza cualquier ruta | Nada; los CR nuevos lo declaran |
| `IMPLEMENTATION_OUT_OF_SCOPE` | error | Archivos de código fuera del `scope` de los CR citados | Citar el CR que los autoriza o abrir uno nuevo |
| `TRUST_RESTRICTED_COMPONENT` | aviso · tolerado | El PR cambia código de un componente con nivel `restricted` (confianza por debajo de `trust.solo_min`). El mensaje da cada componente con su confianza y sus archivos | Revisar esos archivos paso a paso; `agd garden` propone cómo estrechar el componente. Para que bloquee, añadir el código a `ci.strict_warnings` |
| `REPLAY_OK` | nota | El PR cierra CR con `criteria_replay` y cada reproducción pasó con la CLI de control de la rama base. El mensaje las lista | — |
| `REPLAY_FAILED` | error | Una reproducción de `criteria_replay` de un CR que el PR cierra terminó con salida distinta de 0 (o superó el tiempo, o no arrancó) con la CLI de control de la rama base | Corregir el comportamiento, o los argumentos del cierre; la CLI de control la cambia un PR aparte ([verification.md](verification.md#evidencia-reproducible---replay)) |
| `REPLAY_UNAVAILABLE` | aviso · **no tolerado** | El PR cierra CR con `criteria_replay`, pero la rama base no tiene `verification.control_cli` (típico: el mismo PR la añade) | Integrar antes el cambio de `governance.json` que fija `control_cli`, o cerrar con `--evidence`. Para tolerarlo, añadir el código a `ci.tolerated_warnings` |
| `REPLAY_SKIPPED` | nota | Hay `criteria_replay` y `verification.replay_in_ci` es `false` en la rama base: no se reproducen | — |
| `VERIFICATION_FAILED` | error | `agd verify --checks`: `ci.verification_command` terminó con salida distinta de 0 | Corregir lo que reporta ese comando (tests, linters, build) |

## Política de modelos

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `NO_MODEL_POLICY` | aviso · falla en `--strict` | Falta `.engineering/models.json` | Restaurarlo desde Git o desde la plantilla del harness |
| `MODEL_MODE` | error | `mode` no es `observe`, `correct` ni `enforce` | Corregirlo |
| `MODEL_ROLE` | error | Un agente está asignado a un rol que no existe | Corregir `agents` o crear el rol |
| `MODEL_REF` | error | Un modelo no tiene la forma `proveedor/modelo#variante` | Corregir la referencia |
| `ESCALATION_PATTERN` | error | Una entrada de `escalation.commands` no es una expresión regular válida: no reconocería ningún comando | Corregirla en `.engineering/models.json` (edición solo humana) |
| `AGD_MODEL_POLICY_VIOLATION` | negación | Modo `enforce`: un agente corre en un modelo fuera de su rol | Elegir un modelo permitido, o cambiar la política (humano) |
| `AGD_NO_PROGRESS` | nota al agente | `escalation.after_failures` ejecuciones seguidas de un comando de verificación fallaron en la misma sesión. Si queda un modelo de la cadena del rol que la sesión no haya probado, el guard la pasa a él; si no queda ninguno, pide al agente que deje de cambiar código y te informe. Queda como `escalation` o `escalation.exhausted` en `routing.jsonl` | Con escalamiento: nada, la sesión sigue en otro modelo. Agotado: leer el informe del agente y decidir (aclarar el requisito, partir la tarea, corregir el test). Ajuste: `escalation` en `models.json` ([model-routing.md](model-routing.md#escalamiento-por-falta-de-progreso)) |

## Negaciones del guard (dentro de OpenCode)

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `AGD_HUMAN_ONLY` | negación | Un agente intenta editar una ruta solo humana. Si la ruta es de un componente de `restricted_components`, el mensaje lo dice | El cambio lo hace un humano; en un componente restringido, el agente propone la edición y el humano la escribe |
| `AGD_NORMATIVE` | negación | Un agente intenta editar `docs/` sin ventana de diseño abierta | Crear el CR y pedir al humano `!agd change design CR-XXXX` |
| `AGD_NO_ACTIVE_CHANGE` | negación | Con `runtime.implementation_edits: "require-active-change"`, se edita código sin un CR aprobado e iniciado | El humano ejecuta `agd change start <CR>` |
| `AGD_HUMAN_COMMAND` | negación | Un agente ejecuta un comando `agd` solo humano (por ejemplo `change approve` o `ci import`; directo, envuelto en otro comando o citado en su texto), o usa la API de shell de la sesión. También un `change close` del agente al que le falta algo para el [cierre por el agente](governance.md#cierre-por-el-agente) (`--by agent`, `--met all`, un `--replay` por criterio, ningún `--waived`); el mensaje dice qué | El humano lo escribe con `!agd …`, o el agente completa los replays |
| `AGD_SHELL_PROTECTED` | negación | Antes del comando: el texto de un comando de shell escribiría en rutas protegidas. Después: el comando cambió archivos protegidos y el guard los restauró (nota añadida al resultado) | No repetir el comando; el baseline se edita dentro de la ventana de diseño |
| `AGD_PARALLEL_NOT_TRUSTED` | negación | Un agente delega en un subagente mientras otra delegación de la misma sesión sigue en curso, y el CR que se implementa alcanza un componente por debajo del nivel `parallel`. El mensaje nombra el componente, su nivel y su confianza | Esperar a que termine el subagente en curso y delegar de uno en uno. Para ganar confianza: una palanca de verificación (`verification.control_cli` o `ci.verification_command`) y reglas para los errores repetidos (`agd garden`). Interruptor: `runtime.trust_gate` |
| `AGD_PREFLIGHT_REQUIRED` | negación | Un agente de implementación edita sin un `agd preflight` vigente en su sesión. Un preflight con una petición de menos de 3 palabras no cuenta (la CLI lo avisa con `⚠`) | Ejecutar el preflight con una petición real (al menos 3 palabras) y reintentar |

`AGD_ARCHITECTURE_VIOLATION` y `AGD_MODEL_POLICY_VIOLATION` están en sus áreas, más arriba. Cuándo el guard se
equivoca y cómo relajarlo: [governance.md](governance.md#recuperación).

## CLI y entorno

| Código | Nivel | Cuándo aparece | Qué hacer |
|---|---|---|---|
| `NO_PROJECT` | error | El comando se ejecuta fuera de un proyecto gobernado | Entrar al proyecto, usar `-C <dir>`, o `agd init` |
| `NO_GOVERNANCE` | error | Falta `.engineering/governance.json` | Restaurarlo desde Git |
| `INVALID_JSON` | error | Un archivo JSON (`governance.json`, `baseline.json`, `models.json`, `rules.json`…) no se puede leer | Corregirlo o restaurarlo desde Git; el mensaje da el archivo y la posición |
| `GIT` | error | Un comando de Git que agd necesita falló (el mensaje trae la salida de Git) | Resolver el problema de Git; en CI, comprobar `fetch-depth: 0` y que la rama base exista |
| `NOT_HARNESS` | error | `init` o `upgrade` ejecutados desde el CLI vendorizado del proyecto | Usar el lanzador `agd` del clon del harness |
| `INIT_IN_HARNESS` | error | `agd init` dentro del clon de agd | Gobernar el proyecto en su propia carpeta (o `--in-harness`) |
| `CHECKSUM` | error | Un binario descargado no coincide con el SHA-256 de `stack.lock.json` | No instalar; reintentar la descarga y, si persiste, revisar el lock |
| `CI_IMPORT_SKIPPED` | nota | `agd change close` no importó las ejecuciones del CI del CR: `gh` no está instalado, no tiene sesión, no hay red o tardó más de 20 s, el clon no tiene remoto (el mensaje dice también si `gh` no está en el `PATH`), ninguna rama cita el CR, la salida no es válida o `ci.import_at_close` es `false`. El cierre sí se hizo y `metrics.json` se escribió (con `ci` en `null` si no había nada importado) | Nada obligatorio. Para importarlas: el comando manual del mensaje (`gh run list --branch <rama> … > runs.json && agd ci import --file runs.json`) ([governance.md](governance.md#resultados-del-ci-agd-ci-import)) |
| `CI_IMPORT_INVALID` | error | `agd ci import` recibió algo que no es el arreglo JSON de `gh run list --json databaseId,headBranch,headSha,conclusion,name,createdAt,event` (no es JSON, no es un arreglo, falta un campo o tiene otro tipo, `headSha` no es hexadecimal), o `.engineering/ci-results.json` no se puede leer. No se escribe nada | Repetir con exactamente esos campos de `--json`; si el archivo está dañado, restaurarlo desde Git ([governance.md](governance.md#resultados-del-ci-agd-ci-import)) |

Los errores que no llevan código propio (por ejemplo, un uso incorrecto de un comando) muestran solo el mensaje
`agd: …`. Un fallo inesperado termina con código de salida 2 y el mensaje `agd: unexpected error`.
