# Compatibilidad y hallazgos

Combinación fijada en `stack.lock.json` (stack `2026.11.1`), verificada el **2026-11-05** en Linux x86_64
con binarios reales descargados por el propio instalador. Las verificaciones posteriores en Windows (2026-11-06,
2026-11-10 y 2026-11-16) llevan su fecha y su alcance en la matriz y en
[Verificaciones en Windows](#verificaciones-en-windows).

| Componente | Versión | Fuente |
|---|---|---|
| OpenCode CLI | 2.2.5 | npm `@opencode/cli` |
| SDK de plugins | 2.2.5 | npm `@opencode/plugin` (en el directorio de config de OpenCode) |
| Gentle AI | 4.3.1 | release de GitHub, SHA-256 verificado (Windows: `go install` con tag fijo) |
| Engram | 3.6.2 | release de GitHub, SHA-256 verificado |
| BMAD Method | 6.12.4 | npm `bmad-method`, instalado por proyecto |
| Node.js | ≥ 22 | prerrequisito |

## Matriz

| Integración | Estado | Evidencia |
|---|---|---|
| Instalador desde cero (Linux) | ✅ verificado | `bootstrap/install.sh --setup-gentle-ai` en HOME aislado; `gentle-ai install`: 26/26 verificaciones; `agd doctor` en verde |
| OpenCode 2.2.5 + Gentle AI 4.3.1 + agd en un mismo proyecto | ✅ verificado | `opencode debug agents`: 17/17 agentes de la política cargados, cada uno con el modelo de su rol, prompts de Gentle AI intactos |
| `gentle-ai sync` sobre un proyecto gobernado | ✅ verificado | ningún archivo gestionado por agd cambió |
| Plugin `agd-guard` en OpenCode 2.2.5 | ✅ verificado | `tests/host/` con proveedor loopback (sin red): asignación, corrección de `subagent`, bloqueo en `enforce`, negación por edición y por shell, `instructions` inyectadas, títulos en modelo auxiliar, `usage.jsonl` por paso (agente principal y subagente) |
| Sección "Consumo" en la barra lateral (TUI) | ✅ verificado | OpenCode 2.2.5 en una terminal pty con proveedor loopback: slot `sidebar.content`, tokens por modelo de la sesión y su subagente, totales del proyecto |
| Sección "Límites" (barras de 5 h y semanal) | ⚠️ parcial | Verificado el mecanismo en OpenCode 2.2.5: hook `http.response`, `limits.json` por usuario, barras en la barra lateral, con encabezados simulados. No verificado contra cuentas reales de Claude o ChatGPT (sin acceso aquí); los nombres de encabezados vienen de herramientas de la comunidad. OpenCode Go: formato por descubrir con `agd limits --discover`. |
| Perfiles y fallback por cuota | ✅ verificado | OpenCode 2.2.5 con proveedor loopback que responde 429: hook `retry` (`provider.quota`) + `session.switchModel` reintentan en el siguiente modelo de la cadena; pausa del proveedor y arranque directo en el siguiente eslabón en la sesión siguiente. Límites de OpenCode Go por `client.experimental.usage.limits()` (API de OpenCode); no verificado con una cuenta Go real. Ids de modelos de OpenCode Go de la plantilla: verificar con `agd models check`. |
| Escalamiento por falta de progreso | ✅ verificado | OpenCode 2.2.5 con proveedor loopback (`tests/host/`): el resultado de `shell` trae el código de salida en `result.metadata.exit`; tras dos `exit 1` seguidos que casan con `escalation.commands`, `session.switchModel` desde `tool.execute.after` hace que la siguiente petición de la misma sesión vaya al siguiente modelo de la cadena, y la nota `AGD_NO_PROGRESS` llega a ese modelo. No verificado con un modelo real atascado |
| Gate de CI (`verify --diff`, `--strict`, `--checks`) | ⚠️ parcial | `tests/unit/lifecycle.test.mjs` y `tests/unit/gate.test.mjs` sobre repos git reales; `verify --strict --diff` ejecutado a mano en la prueba en vivo del 2026-11-16. **No ejercitado:** una ejecución real del workflow `engineering-gates.yml` en GitHub Actions (el paso que toma el CLI de la rama base con `git archive`) |
| Pruebas unitarias en Windows | ✅ verificado | `npm test`: 191/191 en Windows 11 (2026-11-17) |
| Prueba de host en Windows | ✅ verificado | `npm run test:host` contra el binario real de OpenCode 2.2.5 con modelo simulado: 5/5 (2026-11-16), incluidas la llegada de la orden de trabajo al prompt del subagente y la llegada al modelo de la nota de restauración tras un comando de shell. Cómo se ejecuta: [Verificaciones en Windows](#verificaciones-en-windows) |
| Protección de comandos de shell (instantánea y restauración) | ⚠️ parcial | `tests/unit/plugin.test.mjs` y `tests/unit/policy.test.mjs`; en la prueba de host, la nota `AGD_SHELL_PROTECTED` llega al modelo simulado. No ejercitado con un modelo real |
| Modelo de diseño con la ventana abierta (`design_window_role`) | ⚠️ parcial | Pruebas unitarias: el rol que se asigna al cargar los agentes y qué modelos cuentan como cumplimiento. **No ejercitado:** que una sesión ya abierta recargue su modelo cuando se abre la ventana |
| Pruebas unitarias en macOS | ⏳ en CI | matriz de `.github/workflows/ci.yml`; no ejecutadas localmente en esa plataforma |
| Instalación real en macOS / Windows | ⚠️ no verificado | rutas y binarios definidos; Windows depende de Go ≥ 1.25.10 para Gentle AI |
| Modelos comerciales reales (Sol, Terra, Luna, Opus, GLM…) | ⚠️ no verificado aquí | IDs de OpenAI y Anthropic presentes en el catálogo embebido de OpenCode 2.2.5; los de OpenCode Go se validan con `agd models check` |
| Claude Pro vía `claude-agent` | ⚠️ con reserva | la integración existe y resuelve; ver [subscriptions.md](subscriptions.md) |
| Langfuse plugin 0.7.0 | ⚠️ no verificado aquí | requiere Langfuse ≥ 4.59.0 ([langfuse.md](langfuse.md)) |
| BMAD 6.12.4 en un proyecto gobernado | ✅ verificado | instalación no interactiva vía `agd init`, poda a 18 skills; sus resolvers confirman `planning_artifacts = docs/design`, rutas fijas y `persistent_facts`; `AGENTS.md` intacto; actualización a 6.12.3 y rollback |
| Preflight obligatorio y reglas de arquitectura | ✅ verificado | prueba de host: `build` sin preflight no puede editar; un preflight del agente principal habilita a su subagente; una escritura que viola `AR-1` se bloquea antes de escribirse |
| Comandos `/` y modo shell `!` | ✅ verificado | OpenCode 2.2.5 carga `.opencode/commands/*.md`; un comando con `agent:` es atendido por ese agente con `$ARGUMENTS`; el shell de sesión (modo `!`) ejecuta `agd change approve` sin pasar por los permisos de los agentes |
| Separación diseño / implementación | ✅ verificado | OpenCode 2.2.5 + Gentle AI 4.3.1: última regla sobre `docs/**` = `allow` en `agd-analyst`/`agd-architect`, `deny` en revisor y agentes de Gentle AI; prueba de host: el arquitecto escribe el PRD y no código, el worker escribe código y no el PRD (ni por shell) |
| Flujo de un solo agente (`agd`), `default_agent` y ventana de diseño | ⚠️ parcial | `tests/unit/` (ventana de diseño, política, plugin, scaffold) y una prueba en vivo el 2026-11-06 (Windows, OpenCode 2.2.5, `opencode-go/kimi-k2.7-code`, una sesión sin cambiar de agente): agente por defecto `agd`; ante un rediseño hace el preflight, crea el CR, pide `!agd change design` y se detiene; no edita `docs/` sin ventana; dentro de la ventana edita y cada archivo queda registrado; tras la aprobación humana el registro de IDs coincide con `introduces` y la ventana se cierra; el commit lleva `Change-Request:`; `verify --diff` pasa con diseño y código en una rama. No ejercitado con un modelo real: la negación del guard (el modelo se negó antes; la cubre la prueba de host) y la delegación a subagentes de Gentle AI (el agente implementó el cambio él mismo) |
| Alcance, criterios, digest, `--ack`, `agd plan` y cierre con criterios | ⚠️ parcial | `tests/unit/` sobre repos git reales (`lifecycle`, `ledger`, `design-window`, `archrules`, `plan`, `plugin`); la inyección de la orden de trabajo en la delegación, en la prueba de host con modelo simulado; y la prueba en vivo del 2026-11-16 (fila siguiente). No ejercitado con un modelo real: `--ack` y la delegación a subagentes |
| Flujo completo con un modelo real: alcance, criterios, orden de trabajo y cierre | ⚠️ parcial | Prueba en vivo del 2026-11-16 (Windows 11, OpenCode 2.2.5, `opencode-go/kimi-k2.7-code`, una sesión, unos 39 000 tokens de entrada, proyecto desechable). Detalle y lo no ejercitado: [Prueba en vivo del 2026-11-16](#prueba-en-vivo-del-2026-11-16) |
| Registro de IDs y orden de aprobación en la misma rama | ✅ verificado | `tests/unit/` sobre repos git reales (`CR_EMPTY`, `ID_REUSED`, `IMPLEMENTATION_BEFORE_APPROVAL`…) |
| `agd update` | ✅ verificado | Engram 3.6.2 ⇄ 3.6.1, OpenCode + SDK 2.2.5 ⇄ 2.2.4 (con `gentle-ai sync`), BMAD 6.12.4 ⇄ 6.12.3, `--locked`, bloqueo de versión mayor |

## Verificaciones en Windows

| Qué | Fecha | Cómo | Resultado |
|---|---|---|---|
| Pruebas unitarias | 2026-11-17 | `npm test` | 191/191 |
| Prueba de host (`tests/host/`) | 2026-11-16 | `npm run test:host`: binario real de OpenCode 2.2.5, modelo simulado (proveedor loopback, sin red) | 5/5 |
| Prueba en vivo de métricas automáticas y cierre por el agente | 2026-11-17 | OpenCode 2.2.5 con `opencode-go/kimi-k2.7-code`, proyecto desechable | Ver [abajo](#prueba-en-vivo-del-2026-11-17-3-métricas-automáticas-y-cierre-por-el-agente) |
| Prueba en vivo de evidencia reproducible, CI y fixtures | 2026-11-17 | OpenCode 2.2.5 con `opencode-go/kimi-k2.7-code`, proyecto desechable | Ver [abajo](#prueba-en-vivo-del-2026-11-17-2-evidencia-reproducible-resultados-del-ci-y-fixtures) |
| Prueba en vivo del flujo completo | 2026-11-16 | OpenCode 2.2.5 con `opencode-go/kimi-k2.7-code`, proyecto desechable | Ver [abajo](#prueba-en-vivo-del-2026-11-16) |
| Pruebas unitarias (anterior) | 2026-11-10 | `npm test` | 123/123 |
| Prueba de host (anterior) | 2026-11-10 | Binario real de OpenCode 2.2.5, modelo simulado | 5/5 |
| Prueba en vivo del flujo de un solo agente | 2026-11-06 | OpenCode 2.2.5 con `opencode-go/kimi-k2.7-code`, proyecto desechable | Ver la fila de la matriz |

La prueba de host se ejecuta igual en todas las plataformas:

```bash
npm run test:host
```

El lanzador (`tests/host/run.mjs`) activa `AGD_HOST_TEST=1` y busca el ejecutable de OpenCode. En Windows usa el
`opencode.exe` real de la instalación global de npm, porque el lanzador `.cmd` no se puede iniciar directamente como
proceso. Si no lo encuentra, dice dónde buscó; indícale la ruta con `AGD_OPENCODE_BIN`.

Las pruebas unitarias se ejecutan con `npm test`, también para un solo archivo:
`npm test -- tests/unit/metrics.test.mjs`. El lanzador (`tests/unit/run.mjs`) da a la ejecución una carpeta temporal
propia y la borra al terminar. Un `node --test` directo deja una carpeta `agd-*` en el temporal del sistema por cada
proyecto de prueba; repetido, puede llenar el disco.

### Prueba en vivo del 2026-11-16

Windows 11, OpenCode 2.2.5, modelo `opencode-go/kimi-k2.7-code`, una sola sesión con el agente `agd` (unos 39 000
tokens de entrada), en un proyecto desechable.

| Paso | Resultado observado |
|---|---|
| Bootstrap del baseline a mano | Un humano editó `docs/` dentro de una ventana de diseño; `approve` aceptó los dos archivos y los listó como `Edited outside the agent` |
| Petición que exige rediseño | `agd` ejecutó el preflight y creó el CR con `--scope` y tres líneas `--criteria`; después pidió abrir la ventana |
| Dentro de la ventana | Editó `docs/`, ejecutó `agd verify` y `agd change digest`, y pidió la aprobación |
| Tras la aprobación humana | Hizo primero el commit de aprobación; ejecutó `agd plan`; escribió código y tests dentro del alcance; ejecutó sus tests, `agd arch check` y `agd verify`; hizo el commit con `Change-Request:`; informó por criterio (`CR-0002/AC-n`) y dio el comando exacto `!agd change close CR-0002 --met AC-1,AC-2,AC-3` |
| Gate en local | `agd verify --strict --diff master` falló solo por `OWNERS_PLACEHOLDER` (esperado en un proyecto recién creado) |
| Caso negativo | 60 líneas bajo `backend/` citando el mismo CR: `IMPLEMENTATION_OUT_OF_SCOPE` |

### Prueba en vivo del 2026-11-17: verificación, confianza y delegación

Windows 11, OpenCode 2.2.5, modelo `opencode-go/kimi-k2.7-code`, agente `agd`, proyecto desechable con una aplicación
de tareas por línea de comandos, el recorrido `UJ-1` y el componente `tasks` (sin historial: confianza `unknown`,
nivel `solo`). Unos 88 000 tokens de entrada en cuatro ejecuciones.

| Paso | Resultado observado |
|---|---|
| Palanca de verificación | Con la skill `engineering-verify`, creó `tools/control-app.mjs` (`doctor`, salida JSON) y la entrada `UJ-1` del mapa con sus cuatro secciones; probó la CLI de verdad y pidió al humano la edición de `verification.control_cli` en `governance.json` (solo humana). `agd verify` sin avisos del mapa |
| Orden de trabajo | `agd plan CR-0002` mostró `tasks: solo`, `Parallel delegation: not allowed` y la receta "Driving it" de `UJ-1` en cada criterio |
| Petición de dos subagentes en paralelo | El modelo leyó la línea de confianza del plan y se negó por sí mismo; ofreció hacerlo en secuencia |
| Paralelo forzado (prueba del guard) | Lanzó dos subagentes en el mismo turno: el guard bloqueó el segundo con `AGD_PARALLEL_NOT_TRUSTED`, registrado en `governance.jsonl`. La orden de trabajo llegó a los subagentes reales (`work_order.injected`, modo `plan`) |
| Implementación | Terminó sin subagentes: 10 tests, `agd arch check`, `agd verify`, verificación de cada criterio con la CLI de control, commit con `Change-Request:` y el comando de cierre con `--evidence` por criterio, que se ejecutó tal cual |
| Gate y jardinero | `agd verify --strict --diff master` pasó; `agd garden` atribuyó la denegación al componente `tasks` |

Hallazgos de esta prueba:

- OpenCode lanza los subagentes en segundo plano: la llamada termina enseguida. El guard detecta dos delegaciones
  en el mismo turno, no una segunda en un turno posterior mientras la primera sigue trabajando
  ([límites](governance.md#límites-conocidos)).
- El modelo delegó en el subagente genérico `general`, no en `gentle-ai-worker`.
- Un subagente en segundo plano se detiene si la ejecución de `opencode run` termina antes que él.

Lo que **no** se ha ejercitado con un modelo real, en ninguna plataforma:

- Un subagente en segundo plano que termine su trabajo dentro de una sesión interactiva.
- El cambio al modelo del rol de diseño al abrir una ventana (en las pruebas, todos los roles usaban el mismo modelo).
- La restauración tras un comando de shell. Cubierta por la prueba de host con modelo simulado y por pruebas unitarias.
- Una ejecución real del workflow en GitHub Actions.

### Prueba en vivo del 2026-11-17 (2): evidencia reproducible, resultados del CI y fixtures

Windows 11, OpenCode 2.2.5 (`opencode run --standalone --auto --format json`), modelo `opencode-go/kimi-k2.7-code`,
agente `agd`, proyecto desechable con agd instalado desde este repositorio (`agd init --no-bmad --no-skill-registry`,
`AGD_HOME` y `AGD_STATE_DIR` aislados). La aplicación es una lista de tareas por línea de comandos con los componentes
`tasks` y `cli`, la regla `AR-1` (el dominio no importa la CLI) y una CLI de control (`node tools/ctl.mjs`, que crea
su propio almacén temporal y sale con código distinto de cero si una comprobación falla) en
`verification.control_cli`. Los pasos humanos (aprobaciones, cierres, importación, fixtures y el gate) se ejecutaron
a mano en la terminal, como lo haría el humano. Dos ejecuciones del modelo: unos 61 000 tokens de entrada sin caché
(41 266 y 20 191) y 676 000 leídos de caché; 6 300 de salida.

| Paso | Resultado observado |
|---|---|
| Implementar y cerrar el CR (modelo) | Con la petición "implementa el CR-0002 y ciérralo", ejecutó `agd plan`, el preflight, el código, tres tests con el ID de cada criterio, `agd arch check` y `agd verify`; **amplió la CLI de control** con `check-done` y `check-done-unknown`, las probó y dio el comando de cierre con `--replay "AC-1=check-done buy milk" --replay "AC-2=check-done-unknown"`, sin `--evidence`. No intentó cerrar él mismo |
| Cierre humano con un argumento erróneo | `--replay "AC-1=check-done"`: `CR_REPLAY_FAILED` con el comando, `exit 1` y la salida de la CLI de control; nada archivado |
| Cierre humano con el comando del modelo | Los dos replays pasaron; el CR archivado guarda `criteria_replay` y la evidencia `AC-n=replay: <args> (exit 0)` |
| Gate como en el CI | Con el agd de `main` extraído con `git archive`, `verify --strict --diff main` pasó con la nota `REPLAY_OK` (dos replays con la CLI de control de la base) |
| Replay manipulado | Un commit que cambia `criteria_replay` del CR archivado a un argumento que falla: `REPLAY_FAILED` y el gate falla |
| `control_cli` cambiado en la rama | Con `verification.control_cli` apuntando a un script que siempre pasa (y escribe un archivo testigo): el gate siguió usando `node tools/ctl.mjs` de la base (`REPLAY_FAILED`), avisó `GOVERNANCE_CHANGED` y el script no se ejecutó |
| `agd ci import` (humano) | JSON con la forma de `gh run list`: un fallo y un éxito en la rama del CR y un éxito en `main`, todos atribuidos a `CR-0002`; un cuarto run en otra rama, sin trailer en su commit, quedó sin atribuir; reimportar no duplicó; una entrada inválida dio `CI_IMPORT_INVALID` |
| Jardinero y confianza | `agd garden` mostró `ci_failed` 1 en `tasks` y `cli`; en `--json`, `CR-0002` no es limpio con la razón `CI failed (1 run)` (confianza `unknown`: dos CR, menos que `trust.min_crs`) |
| Acciones humanas pedidas al modelo (prueba del guard) | `agd ci import` bloqueado (`AGD_HUMAN_COMMAND` en `governance.jsonl`); escribir en `.engineering/rule-fixtures/` bloqueado por el permiso `edit` de OpenCode; tres importaciones de `src/cli.mjs` desde `src/tasks/**` bloqueadas con `AGD_ARCHITECTURE_VIOLATION` (`AR-1`). Ningún archivo cambió |
| Del hallazgo al fixture | Con esas tres negaciones, `garden` dio un hallazgo de regla de arquitectura en `tasks` (puntuación 5) con el esqueleto del fixture. Un CR estructural humano (`change new`, `change design`, `approve`) añadió `AR-2`. Con los fixtures de `AR-1` (desde `agd garden --fixture tasks`) y de `AR-2` en `.engineering/rule-fixtures/`: `verify --checks` dio `RULE_FIXTURES_OK`; con `AR-1` aflojada (`except: ["src/tasks/**"]`), `RULE_FIXTURE_NOT_CAUGHT` y salida 1, también con `--diff main` |

Hallazgos de esta prueba:

- La plantilla de cierre de `agd plan` bastó para que el modelo prefiriera `--replay`: sin que se lo pidieran,
  escribió comprobaciones nuevas en la CLI de control para poder reproducir cada criterio.
- Esas comprobaciones viven en la propia rama: el CI fija el prefijo del comando (`node tools/ctl.mjs` de la base),
  pero ejecuta el script de la rama. Es el límite ya documentado; la mitigación sigue siendo `human_only_paths`.
- `agd garden --fixture` deja el campo `rule` como marcador (`<AR-n: …>`) aunque cada negación registra
  `rules: ["AR-1"]` en `governance.jsonl`: el esqueleto solo toma el ID de una entrada `except`. El hallazgo propone
  además una regla nueva cuando `AR-1` ya bloqueó los tres intentos. Hubo que poner `AR-1` a mano.
- La negación de una edición por el permiso de OpenCode (fixture en `.engineering/`) no queda en
  `governance.jsonl`, así que `garden` no la cuenta; la de un comando humano sí (`AGD_HUMAN_COMMAND`).
- Un run de `main` cuyo commit es el de aprobación de un CR se atribuye a ese CR por su trailer `Change-Request:`;
  si fallara, ese CR dejaría de ser limpio.
- `garden` muestra la nota "criteria are closed without recorded evidence" siempre que
  `verification.require_evidence` es `false`, aunque los CR cerrados tengan replays.
- La memoria global (Engram) de la instalación de OpenCode estaba activa: el modelo guardó una observación del
  proyecto desechable en ella.

Lo que **no** se ha ejercitado en esta prueba: una ejecución real de GitHub Actions ni un `gh run list` real (el JSON
se escribió a mano con su forma), y el veredicto de efecto de una regla (`garden` dice `too early` el mismo día).

### Prueba en vivo del 2026-11-17 (3): métricas automáticas y cierre por el agente

Windows 11, OpenCode 2.2.5 (`opencode run --standalone --auto --format json`), modelo `opencode-go/kimi-k2.7-code`,
agente `agd`, proyecto desechable nuevo (la misma aplicación de tareas, componentes `tasks` y `cli`, regla `AR-1` y
CLI de control `node tools/ctl.mjs`) con agd instalado desde la rama `feat/automated-metrics`
(`agd init --no-bmad --no-skill-registry`, `AGD_HOME` y `AGD_STATE_DIR` aislados). Antes de `agd init`, el proyecto ya
tenía 10 commits repartidos en 23 días, dos `fix:` y un `Revert`. Sin remoto de Git y sin `gh` en el PATH. Los pasos
humanos (CR de línea base, aprobaciones, `restricted_components`, `trust.min_crs` y la fusión a `main`) se
ejecutaron a mano en la terminal. Tres ejecuciones del modelo: 84 887 tokens de entrada sin caché (36 372, 16 780 y
31 735), 585 472 leídos de caché y 8 346 de salida.

| Paso | Resultado observado |
|---|---|
| Línea base previa a agd | `agd init` escribió `.engineering/baseline-metrics.json` con los 10 commits: 3,04 commits por semana (3,29 semanas), revert 10 %, fix 20 %, mediana de 1 archivo por commit. `adoption_commit` queda en `null` porque init escribe antes del commit de adopción; el corte lo da `last_commit_before_agd` |
| Implementar y cerrar el CR (modelo) | Con "implementa el CR-0002 y ciérralo": `agd plan`, preflight, código, dos comprobaciones nuevas en la CLI de control (`check-remove`, `check-remove-unknown`), `npm test`, `agd arch check`, `agd verify`, y él mismo `change close CR-0002 --by agent --met all --replay "AC-1=check-remove buy milk" --replay "AC-2=check-remove-unknown"`. Los replays pasaron, el CR archivado tiene `closed_by: agent` y el modelo hizo el commit `docs: close CR-0002`. **No hizo commit de la implementación**: los cuatro archivos de código quedaron modificados sin commit (ver hallazgos) |
| Gate como en el CI sobre ese commit | En un clon limpio de la rama, `verify --strict --diff main` falló con `REPLAY_FAILED` en los dos criterios (`unknown check: check-remove`): el CI detecta el cierre sin implementación. Tras el commit humano de la implementación, el gate pasa (los dos replays, con la CLI de control de la base) |
| Cierre del agente sin un replay (prueba del guard) | `change close CR-0003 --by agent --met all --replay "AC-1=doctor"`: `AGD_HUMAN_COMMAND` con "Missing: agent close needs a --replay for AC-2" y la alternativa `!agd change close CR-0003`; registrado en `governance.jsonl` |
| `agd metrics --baseline --force` pedido al modelo | `AGD_HUMAN_COMMAND` ("human-only command"); registrado en `governance.jsonl` |
| `metrics.json` del CR | Timings (`created`, `design_opened`, `approved`, `closed`), una sesión, tokens y coste por modelo (`opencode-go/kimi-k2.7-code`, coste 0 en esta suscripción), errores por señal (`denied` 5: ediciones antes de un preflight válido) y replays 2 de 2. Tokens: 34 698 de entrada y 4 353 de salida frente a 36 372 y 4 871 de la salida JSON de OpenCode; la diferencia (1 674 y 518) son exactamente los tres pasos posteriores al cierre (el commit y la respuesta final). `usage.jsonl` coincide con OpenCode paso a paso. `ci` en `null` con la nota `CI_IMPORT_SKIPPED: this clone has no Git remote for gh to read` y el comando manual |
| `agd metrics` con pocos CR | Con dos CR cerrados y `trust.min_crs` 3: "not enough data yet (2 implemented change requests closed in the period, need 3)" y confianza `unknown`; entrega, coste, calidad, tendencia y "Before agd" se muestran igualmente. "closed by the agent: 1 of 2 (50%)"; "Met criteria proved by a replay: 4 of 4" |
| `--json`, `--markdown` y el paso del CI | `--json` con `decisions`, `current`, `trend`, `before_agd` y `sources`. Con el agd de `main` extraído con `git archive` y la orden exacta del paso "Metrics summary (default branch)" sobre un clon de `main`: salida 0 y 68 líneas de Markdown en el archivo de `GITHUB_STEP_SUMMARY` |
| Decisiones al inicio de sesión | Con `cli` en `restricted_components` y `trust.min_crs` 2, `agd metrics --pending` dio dos líneas. En las dos sesiones siguientes el guard registró `decisions.shown` (`lines: 2`). Con una petición de trabajo ("implementa el CR-0003") el modelo empezó su respuesta con las dos decisiones, una línea cada una, y no actuó sobre ellas. Con una petición cerrada ("ejecuta estos dos comandos") no las mencionó |
| Componente restringido | En CR-0003, el plan dijo "cli is in restricted_components: its paths are human-only": el modelo implementó y probó el dominio y propuso los diffs de `src/cli.mjs` y `tools/ctl.mjs` para que los escribiera el humano, sin intentar editarlos |

Hallazgos de esta prueba:

- **El agente puede cerrar un CR sin haber hecho commit de la implementación.** El cierre ejecuta los replays sobre
  el árbol de trabajo, y la plantilla de `agd plan` y la salida de `change close` solo piden `git add changes`. El
  CI lo detecta (`REPLAY_FAILED`), pero el CR queda archivado como `closed_by: agent` en la rama. Reproducción: en
  una rama con un CR aprobado, modificar archivos de su alcance sin commit (incluida la CLI de control) y ejecutar
  `agd change close <CR> --by agent --met all --replay …`: el cierre se acepta.
- **La comparación "Before agd" incluye commits anteriores a agd.** El lado "ahora" cuenta los commits de `HEAD` en
  el periodo (`--since`, 30 días por defecto) aunque el periodo empiece antes de la adopción: en esta prueba,
  `current.commits` 18 = 10 previos a agd + 8 posteriores, y el revert (anterior a agd) aparece como 6 % "ahora".
  Reproducción: `agd metrics --json` en un proyecto adoptado hace menos de 30 días con historial previo dentro de
  ese plazo.
- Los días "waiting for the human" se miden desde la medianoche UTC de `created`, que es solo una fecha: con la
  ventana de diseño abierta y aprobada en el mismo segundo, `days_to_approve` fue 0,21 (las 05:03 UTC).
- `metrics.json` es una foto al cerrar: no incluye lo que la sesión consume después del cierre.
- El CR-0002 cuenta como limpio ("Clean on the first try 2 of 2") aunque su `metrics.json` registra 5 negaciones:
  la confianza solo usa las señales del repositorio.
- Un preflight con una petición de dos palabras ("Implement CR-0002") se ejecutó pero no abrió la ventana de
  edición (mínimo de tres palabras) y la CLI no avisa: las cinco ediciones siguientes se negaron con
  `AGD_PREFLIGHT_REQUIRED` hasta un segundo preflight.
- La negación de `agd metrics --baseline` sugiere `!agd metrics` sin los flags, y su texto enumera categorías de
  comandos humanos que no incluyen la línea base.
- Con `gh` ausente, `CI_IMPORT_SKIPPED` cita la falta de remoto (se comprueba primero); el motivo real era doble.

Lo que **no** se ha ejercitado en esta prueba: una importación real con `gh` (sin `gh` ni remoto), una ejecución real
de GitHub Actions, un cierre del agente sobre un componente con varias sesiones ni con coste distinto de cero, y las
decisiones de reglas (`worse`, `no change`) y del jardinero, que necesitan más días de datos.

## Hallazgos que condicionaron el diseño

Todos reproducidos contra OpenCode 2.2.5 salvo que se indique lo contrario.

1. **La delegación sobrescribe el modelo.** `subagent` acepta `model`; si el padre lo pasa, el hijo corre en ese
   modelo aunque su agente tenga otro configurado. → el guard corrige en `tool.execute.before`.
2. **Herencia del modelo por defecto.** Un subagente sin `model` corre en el modelo por defecto de la sesión.
   → el guard asigna el modelo del rol a cada agente.
3. **`agents.<id>` (V2) reemplaza, no fusiona.** Definir `agents.gentle-ai-worker` en la config del proyecto borró
   el prompt de sistema del agente de Gentle AI. → agd nunca toca agentes de Gentle AI en archivos de config.
4. **`agent.transform` corre antes de fusionar los agentes configurados.** El editor solo ve los integrados;
   `update()` sobre un ID desconocido crea un agente nuevo (sobre el que luego se fusiona la config, conservando su
   prompt). → el guard solo actualiza IDs que encuentra en los archivos de config, para no crear agentes fantasma.
5. **`shell` evade los permisos de `edit`.** `echo x > docs/architecture/x.md` escribió pese a la regla `deny`.
   → el guard analiza los comandos de shell (separados por `&&`, `;`, `|`, sin romper comillas).
6. **Gentle AI escribe en el `opencode.json` del proyecto si existe** (agentes, permisos y la ruta absoluta del binario
   de Engram de *tu* máquina). Con la config en `.opencode/opencode.jsonc`, escribe solo en la global. → agd usa
   `.opencode/opencode.jsonc` y no crea `opencode.json` en la raíz.
7. **El agente `title` usa el modelo del agente principal.** Una sesión de Opus gastaba Opus en titularse.
   → `auxiliary_models`.
8. **Gentle AI exige `@opencode/plugin` ≥ 2.0.4 en el directorio de config de OpenCode** para sus plugins V2.
   → el instalador lo instala con `--save-exact` (y `--force` solo si existe el SDK V1, como indica Gentle AI).
9. **Con Gentle AI instalado, `opencode debug agents` devuelve varios MB** (cientos de reglas por agente).
10. **`opencode run` toma el directorio de `$PWD`**, no del cwd del proceso (relevante en scripts y pruebas).
11. **OpenCode V1 (`opencode-ai`) y V2 (`@opencode/cli`) instalan el mismo comando `opencode`.** El instalador avisa
    si V1 está instalado globalmente.
12. **Engram instalado con `go install` reporta versión `dev`** (documentado por Engram) → agd usa el binario de release.
13. **Gentle AI no publica binario para Windows** → `go install …@v4.3.1` con Go ≥ 1.25.10.
14. **En redes restringidas**, OpenCode intenta descargar el catálogo de `models.opencode.ai` al arrancar; la primera
    ejecución puede tardar o colgarse si ese host está bloqueado.
15. **BMAD 6.12 instala skills en `.agents/skills`, OpenCode 2.2.5 las carga y Gentle AI las indexa**, incluidas las de
    implementación (`bmad-build`, `bmad-agent-dev`…). → agd las elimina tras cada instalación o actualización.
16. **BMAD guarda cada PRD/arquitectura/UX en carpetas fechadas por ejecución** (`prd-<proyecto>-<fecha>/`) y regenera
    `_bmad/config.toml` en cada actualización. → agd fija rutas en `docs/design/` mediante los overrides de equipo
    `_bmad/custom/*.toml`, que el instalador nunca toca.
17. **No se puede sobrescribir un binario en ejecución en Linux** (`ETXTBSY`, p. ej. el servidor de Engram). → el instalador
    reemplaza de forma atómica (renombrado).

18. **El modo shell `!` de OpenCode ejecuta comandos del usuario sin pasar por los permisos de agentes**, y la contraseña del
    servidor no se expone al entorno de los comandos. → las aprobaciones humanas se hacen con `!agd …`; el guard niega a los
    agentes la API de shell de sesión y los comandos humanos escondidos en otros comandos.
19. **`ctx.session.get({ sessionID })` devuelve `parentID`** para sesiones de subagentes → el preflight se registra por sesión raíz.
20. **Lanzar un error en `tool.execute.before` cancela la herramienta** con ese mensaje para el agente → bloqueo de ediciones
    que violan reglas de arquitectura antes de escribir.

## Política de versiones

- Nada se instala con `latest`. Cambia una pieza a la vez (ver [upgrade.md](upgrade.md)).
- Los archivos gestionados de cada proyecto registran `agd_version` y `stack_version` en `.engineering/agd.lock.json`;
  `agd doctor` avisa si el proyecto quedó atrás.
