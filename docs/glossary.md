# Glosario

Una definición por término, con el archivo o el comando donde vive. Los nombres de comandos, opciones, claves y
códigos se escriben en inglés, tal como están en el código.

## Diseño y aprobación

| Término | Definición | Dónde vive |
|---|---|---|
| **Baseline** (línea base) | El diseño aprobado del producto: requisitos, reglas de negocio, arquitectura, decisiones y contratos. Manda sobre el código. Tiene versión (`x.y.z`) y estado (`draft` hasta la primera aprobación, luego `accepted`). | `docs/` y `.engineering/baseline.json` |
| **ID** | Identificador estable de un ítem del baseline. Tipos: `FR` (requisito), `BR` (regla de negocio), `NFR` (no funcional), `CT` (contrato), `UJ` (*user journey*), `AD` (decisión del spine de arquitectura) y `ADR` (decisión, un archivo cada una). Nunca se renumera ni se reutiliza. | `docs/`; se consulta con `agd context <ID>` |
| **Registro de IDs** | Lista de todos los IDs aceptados, con su título, estado, el CR y la versión que los definió y la huella de su texto. Impide borrar, reutilizar o reescribir un ítem sin declararlo. El código lo llama *ledger* o *registry*. | Clave `ids` de `.engineering/baseline.json` |
| **Change request (CR)** | La unidad de cambio: una carpeta `CR-NNNN-título/` con `change.md` (análisis de impacto, alcance, criterios). Todo cambio de diseño, y todo cambio de código por encima del umbral trivial, pertenece a uno. | `changes/`; `agd change new`, `agd change list`, `agd change show` |
| **Estados de un CR** | `proposed` (en redacción, sin autoridad) → `approved` (autoriza implementar) → archivado como `implemented`, `rejected` o `withdrawn`. El estado es la carpeta: `changes/proposed/`, `changes/approved/`, `changes/archived/`. | `agd change approve`, `reject`, `close` |
| **Ventana de diseño** | Periodo, abierto y cerrado por un humano, en el que los agentes pueden editar `docs/` para un CR concreto. Solo puede haber una abierta. La aprobación acepta todo archivo del baseline que cambió desde que se abrió. | `agd change design <CR>` · `--close`; estado en `.engineering/local/design-window.json` |
| **Alcance** (`scope`) | Las rutas de código que un CR autoriza, como globs. El CI rechaza código fuera de él. | *Front matter* de `change.md`; `agd change new --scope` |
| **Criterio de aceptación** | Un enunciado verificable de qué significa "terminado": `- AC-1 [FR-3, BR-2]: texto`. Fuera del CR se cita como `CR-0007/AC-1`. | Sección "Acceptance criteria" de `change.md`; `agd change new --criteria` |
| **Digest de aprobación** | Resumen determinista de lo que una aprobación aceptaría: IDs añadidos, cambiados y reescritos, cambios de reglas, archivos, veredicto de la revisión y puntos de atención. | `agd change digest <CR>`; el texto detrás, con `agd change diff <CR>` |
| **Puntos de atención** | Los cambios del digest que debilitan o reescriben diseño ya aceptado (un ítem reescrito o con otro título, una regla eliminada o modificada, un `except` nuevo, una revisión con veredicto "changes required"). La aprobación los exige reconocidos con `--ack`. | Sección `Attention` del digest; `agd change approve <CR> --ack` |
| **Commit de aprobación** | El commit que contiene lo que dejó `agd change approve`: `docs/`, la carpeta del CR en `changes/approved/` y `baseline.json`. Debe ir antes que los commits de implementación de ese CR. | Git; lo comprueba `agd verify --diff` |
| **Orden de trabajo** | El contrato para el implementador, generado del CR aprobado y del baseline sin ningún modelo de por medio: alcance, cada criterio con sus IDs, reglas y verificaciones. | `agd plan <CR>`; el guard la añade a cada delegación |
| **Patch** | Una corrección que hace que el código cumpla el baseline ya aceptado, sin cambiar el diseño. | Aparece en tres lugares, ver abajo |

**Los tres lugares de "patch".** Es un solo concepto:

| Lugar | Qué significa ahí |
|---|---|
| Clase de petición (`agd preflight`, agente `agd`) | La petición es una corrección, no diseño nuevo |
| Umbral trivial (`change_control.trivial_max_changed_lines`, 40 líneas) | Una corrección que no lo supera no necesita CR |
| Tipo de CR (`agd change new --type patch`) | Una corrección que lo supera necesita un CR con `scope`; es el único tipo que se aprueba sin cambiar el baseline. Si llega a cambiarlo, sube la versión `x.y.z` en `z` |

## Rutas y código

| Término | Definición | Dónde vive |
|---|---|---|
| **Rutas normativas** | Las rutas que forman el baseline. Por defecto `docs/**`, salvo el mapa de funcionalidades (`verification.feature_map_dir`). Solo se editan dentro de un CR. | `normative_paths` en `.engineering/governance.json` |
| **Rutas solo humanas** | Rutas que ningún agente puede modificar: aprobaciones (`changes/approved/**`, `changes/archived/**`), `.engineering/**`, `.claude/settings.json` y el gobierno de los propios agentes (`.opencode/agents/**`, `skills/**`, `plugins/**`, `commands/**`, `.opencode/opencode.jsonc`, `.github/workflows/**`, `.github/CODEOWNERS`). | `human_only_paths` en `governance.json`; las de los agentes se añaden siempre |
| **Código gobernado** | Lo que el gate de CI trata como implementación: todo lo que está bajo `implementation_paths` o tiene extensión de código, salvo las rutas normativas, las solo humanas, `changes/**` y `change_control.exempt_paths`. Los tests cuentan. | `agd verify --diff`; detalle en [governance.md](governance.md#qué-revisa-el-gate-de-un-pr-agd-verify---diff-originmain) |
| **Componente** | Un grupo de rutas de código con los IDs que lo gobiernan. Permite pedir solo el diseño que aplica a un archivo. | `docs/architecture/components.json`; `agd context --paths <archivo>` |
| **Regla de arquitectura** | Una restricción de dependencias ejecutable, derivada de un ADR: qué puede o no importar un área del código. | `docs/architecture/rules.json`; `agd arch check` |
| **Huellas** (*fingerprints*) | Hashes SHA-256 que fijan lo aceptado: de cada archivo del baseline al aprobarlo, del texto de cada ID, de cada regla de arquitectura, y de cada archivo gestionado por agd. | `history[].sha256`, `ids`, `rules` en `baseline.json`; `.engineering/agd.lock.json` |

## Agentes y controles

| Término | Definición | Dónde vive |
|---|---|---|
| **Guard** (`agd-guard`) | El plugin de OpenCode que aplica las reglas mientras los agentes trabajan: asigna modelos, niega ediciones y comandos, exige el preflight, comprueba reglas de arquitectura y registra todo. | `.opencode/plugins/agd-guard.js`; registros en `.engineering/local/` |
| **Preflight** | La consulta obligatoria del baseline antes de editar: qué ítems gobiernan la petición, qué CR abiertos la tocan, qué rutas están protegidas. | `agd preflight "<petición>" --paths …` |
| **Gate de CI** | El workflow que juzga cada PR con el agd y el `governance.json` de la rama base, en modo estricto. | `.github/workflows/engineering-gates.yml`; `agd verify --strict --diff <base>` |
| **Agente** | Un agente de OpenCode. `agd` es el agente por defecto y lleva todo el flujo; `agd-analyst` y `agd-architect` son agentes de diseño opcionales; `agd-reviewer` revisa; los de Gentle AI implementan. | `.opencode/agents/`; configuración global de Gentle AI |
| **Rol** | Un tipo de trabajo con sus modelos permitidos (`architecture`, `orchestration`, `implementation`…). Cada agente se asigna a un rol. | `roles` y `agents` en `.engineering/models.json` |
| **Perfil** | Una elección de con qué familia de modelos (Claude, GPT, OpenCode Go) empieza cada rol; el resto queda como cadena de reserva. | `profiles` y `profile` en `models.json`; `agd models profile` |
| **Modos de enrutamiento** | `observe`: solo registra. `correct` (por defecto): asigna y corrige modelos, y registra. `enforce`: además bloquea al agente que corre fuera de su rol. | `mode` en `models.json` |

## Medición y corrección

| Término | Definición | Dónde vive |
|---|---|---|
| **Jardinero** (*gardener*) | El bucle que mide dónde fallan los agentes, por componente, y convierte cada error repetido en una regla aprobada por un humano. | `agd garden`; [governance.md](governance.md#del-error-a-la-regla) |
| **Señal** | Un tipo de error que agd ya registra: negación del guard, archivo restaurado, edición fuera de lo declarado, modelo fuera de rol, aprobación con `--ack`, criterio dispensado, CR descartado, `except`, revert, supresión de lint, ejecución fallida del CI. Cada una es del repositorio o de la máquina local. | Columnas de `agd garden` |
| **Puntuación** (*score*) | Suma ponderada de las señales de un componente; ordena la tabla y decide qué componentes tienen hallazgo. | `agd garden`; umbral en `garden.min_score` |
| **Escalera de corrección** | Los cinco peldaños con que se corrige un error repetido, del control más estrecho al más humano: regla de arquitectura, lint o comprobación estática, contrato (`CT-n`), skill o prompt, revisión humana. | Hallazgos de `agd garden` |
| **Supresión** | Una marca en el código que apaga el linter o el verificador de tipos (`eslint-disable`, `@ts-ignore`, `# noqa`…). | `garden.suppression_patterns`; aviso `SUPPRESSION_ADDED` en el CI |
| **Resultados del CI** | Las ejecuciones del CI que un humano importa con `agd ci import` desde `gh run list`, cada una atribuida a un CR por su rama o por el *trailer* de su commit (salvo las `push` de la rama por defecto, que no se atribuyen por *trailer*). Archivo solo humano y versionado: todos los clones ven lo mismo. | `.engineering/ci-results.json`; señal `ci_failed`; [governance.md](governance.md#resultados-del-ci-agd-ci-import) |
| **Efectividad de una regla** | Si los errores bajaron después de una regla de arquitectura: la puntuación de sus componentes en dos ventanas iguales, antes y después de la aceptación que la añadió. Veredictos `effective` (la mitad o menos), `no change`, `worse` (más), `too early` (poco tiempo o pocos errores antes). | `agd garden`, sección `Rules`; claves `garden.rule_*`; [governance.md](governance.md#funcionó-la-regla) |
| **Fixture de regresión** | El error que motivó una regla de arquitectura, guardado como archivos virtuales en `.engineering/rule-fixtures/<nombre>.json` (solo humano). Si la regla deja de marcarlo, el gate falla. | `agd verify --checks` (`RULE_FIXTURE_NOT_CAUGHT`); `agd garden --fixture`; [governance.md](governance.md#fixtures-de-regresión) |
| **Informe de métricas** | Las cifras del piloto convertidas en decisiones (paralelo o restringido por componente, reglas a mantener o quitar, tendencias de días y coste), solo con datos del repositorio. Sin datos suficientes lo dice (`not enough data yet`). | `agd metrics`; resumen del job en cada push a la rama por defecto; [metrics.md](metrics.md) |
| **Decisiones pendientes** | Las líneas de `agd metrics` que esperan por el humano (esperas, criterios sin replay, componentes restringidos o que pasaron a paralelo, reglas sin efecto o peores, hallazgos del jardinero). El guard las añade al prompt del agente `agd` al empezar la sesión y el agente las transmite sin actuar sobre ellas. | `agd metrics --pending`; [metrics.md](metrics.md#decisiones-al-empezar-la-sesión) |
| **Línea de partida antes de agd** | El historial de Git de los 90 días antes del commit que instaló agd: commits por semana, proporción de reverts y de fixes, mediana de archivos por commit. Con qué se compara el piloto. | `.engineering/baseline-metrics.json`; `agd metrics`, sección `Before agd`; [metrics.md](metrics.md#antes-de-agd-la-línea-de-partida) |
| **Esperando al humano** / **construyendo** | Las dos partes del tiempo de un CR: de `created` a `approved_at` (incluye la ventana de diseño) y de `approved_at` a `closed_at`. | `agd metrics`, sección `Delivery` |
| **Confianza** (*trust*) | Por componente, la fracción de CR implementados limpios (sin criterios dispensados, sin `--ack`, sin revert, sin ejecuciones fallidas del CI, aunque luego pasara) entre los implementados que lo alcanzaron en la ventana; los rechazados y retirados no cuentan. Solo datos del repositorio, para que el CI calcule lo mismo. Con pocos CR, `unknown`. | `agd garden` (columna `trust`); claves `trust.*`; [governance.md](governance.md#confianza-antes-que-paralelismo) |
| **Nivel de confianza** | `parallel` (confianza ≥ `trust.parallel_min` y palanca de verificación): subagentes en paralelo. `solo` (o confianza `unknown`): uno cada vez. `restricted` (< `trust.solo_min`): uno cada vez y en pasos pequeños revisados por el humano. | `agd plan` (sección `## Trust`); el guard (`AGD_PARALLEL_NOT_TRUSTED`) |
| **Palanca de verificación** | Lo que permite demostrar el comportamiento: `verification.control_cli` o `ci.verification_command`. Sin ella ningún componente llega a `parallel`. | `.engineering/governance.json` |
| **Componente restringido** | Un componente que un humano lista en `restricted_components`: sus rutas son solo humanas, los agentes proponen y el humano escribe. Distinto del nivel `restricted`, que solo avisa. | `restricted_components` en `.engineering/governance.json` |

## Verificación de la aplicación

| Término | Definición | Dónde vive |
|---|---|---|
| **CLI de control** | Un programa pequeño del propio proyecto con el que un agente maneja la aplicación en ejecución como lo haría un usuario (`doctor`, `send`, `snapshot`…), con salida JSON y `--dry-run` en lo destructivo. agd no lo escribe: lo exige, define su contrato y lo nombra en la orden de trabajo. | Código del proyecto; su comando en `verification.control_cli`; [verification.md](verification.md) |
| **Mapa de funcionalidades** (*feature map*) | Un archivo Markdown por *user journey* (`UJ-n`) con cuatro secciones: subfuncionalidades, cómo se llega como usuario, cómo manejarlo con la CLI de control y trampas conocidas. Derivado y no normativo: los agentes lo mantienen sin ventana de diseño. | `verification.feature_map_dir` (por defecto `docs/verification/features/`); avisos `FEATURE_MAP_*` |
| **Evidencia** | Por criterio cumplido, el comando o archivo que lo demuestra y su resultado: `AC-1=<comando o archivo>: <resultado>`. Se guarda en el CR archivado. | `agd change close --evidence`; `criteria_evidence` en el *front matter* |
| **Evidencia reproducible** (*replay*) | Evidencia que se vuelve a ejecutar: solo los argumentos de la CLI de control (`AC-1=<argumentos>`). `close` ejecuta `<control_cli> <argumentos>` sin shell antes de archivar y el gate del PR lo repite con la `control_cli` de la rama base; pasa si sale con 0. Cuenta como evidencia. | `agd change close --replay`; `criteria_replay` en el *front matter*; `CR_REPLAY_FAILED`, `REPLAY_FAILED`; [verification.md](verification.md#evidencia-reproducible---replay) |
| **Cierre por el agente** | El agente cierra un CR él mismo cuando cada criterio está cumplido (ninguno dispensado) y tiene un `--replay` que pasa. Cualquier otro cierre es humano. El CR archivado registra `closed_by: agent`; la decisión final del humano es el merge. Solo en OpenCode: en Claude Code el cierre sigue negado. | `agd change close --by agent`; `change_control.agent_close`; `AGD_HUMAN_COMMAND`, `CR_AGENT_CLOSE_REFUSED`; [governance.md](governance.md#cierre-por-el-agente) |
| **Métricas del CR** | `metrics.json` en la carpeta archivada del CR: sesiones, tokens y coste por modelo, errores por señal del jardinero, replays, tiempos (creado → ventana de diseño → aprobado → cerrado) y ejecuciones del CI. Lo escribe el cierre con los registros locales de esa máquina; lo no medido es `null`. | `agd change close`; [governance.md](governance.md#métricas-del-cr-metricsjson) |
| **Atribución de una línea de registro** | Cada línea que el guard escribe en `usage.jsonl`, `routing.jsonl` y `governance.jsonl` lleva `branch` y `cr`: el CR que nombra la rama (`change_control.branch_pattern`), si no el iniciado con `agd change start`, si no `null`. | `.engineering/local/*.jsonl`; [governance.md](governance.md#métricas-del-cr-metricsjson) |
| **Listón de prueba** (*proof bar*) | Lo mínimo para dar un criterio por cumplido contra la aplicación: recorrer el camino del usuario, comprobar los efectos (datos, mensajes, registros) y no solo lo que se ve, y decir qué no se pudo verificar y por qué. | Skill `engineering-verify`; [verification.md](verification.md#el-listón-de-prueba) |

## Términos con otro significado en Gentle AI

Los prompts propios de Gentle AI usan dos de estas palabras para otra cosa. Dentro de un proyecto gobernado, en
esta documentación y en los mensajes de `agd`, valen las definiciones de arriba.

| Término | En agd | En los prompts de Gentle AI |
|---|---|---|
| *preflight* | Consultar el diseño aprobado antes de editar (`agd preflight`) | La comprobación previa de su propia revisión nativa (`gentle-ai review status`) |
| *baseline* / *base* | El diseño aprobado (`docs/`) | El estado de Git anterior al cambio (por ejemplo, tests que ya fallaban antes) |
