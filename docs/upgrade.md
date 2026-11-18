# Actualizar herramientas

Todas las versiones viven en `stack.lock.json`. `agd update` las mueve de forma controlada: descubre versiones
nuevas, descarga sus checksums, reescribe el lock (guardando el anterior), instala, ejecuta `gentle-ai sync`,
refresca tus proyectos y muestra el estado final.

## Ver qué hay nuevo

```bash
agd update --check
```

Consulta npm (`@opencode/cli`, `bmad-method`, plugin de Langfuse) y los tags de GitHub (Gentle AI, Engram) vía
`git ls-remote`, sin la API de GitHub (que limita peticiones). Solo considera versiones estables.

## Actualizar todo

```bash
agd update --all-projects
```

Lo que hace, en orden:

1. Calcula la versión estable más reciente de cada componente. Un **cambio de versión mayor queda bloqueado**
   (por ejemplo OpenCode 2 → 3 o Gentle AI 4 → 5) hasta que lo autorices con `--allow-major` después de revisar el
   changelog y la compatibilidad.
2. **OpenCode y su SDK de plugins se mueven juntos** (`@opencode/cli` y `@opencode/plugin` con la misma versión);
   si el SDK aún no está publicado para esa versión, no se actualiza nada.
3. Para Gentle AI y Engram descarga `checksums.txt` del release y fija el SHA-256 de cada plataforma; si una plataforma
   que antes tenía binario deja de tenerlo, se detiene.
4. Escribe `stack.lock.json` (sube `stack_version`) y guarda el anterior en `.stack.lock.previous.json`.
5. Instala lo que cambió. Los binarios en ejecución (como el servidor de Engram) se reemplazan de forma atómica;
   el proceso viejo sigue hasta que reinicies OpenCode.
6. Si cambió Gentle AI o el SDK: `gentle-ai sync`, para que Gentle AI regenere sus agentes, skills y plugins
   para las versiones nuevas.
7. En cada proyecto registrado (`agd projects`): `agd upgrade` (archivos gestionados y CLI vendorizado con el lock nuevo),
   actualización de BMAD a la versión fijada (con poda) y del plugin de Langfuse si lo tienes en `opencode.extra.json`.
8. Muestra `agd doctor`.

Al final: haz commit de `stack.lock.json` en el repo del harness y push. En las demás máquinas:

```bash
agd update --self --all-projects
```

(`--self` hace `git pull --ff-only` del harness e instala exactamente las versiones del lock compartido.)
Y en cada proyecto, commit de los cambios que dejó `agd upgrade`.

## Actualizar solo una pieza o fijar una versión

```bash
agd update gentle-ai
```

```bash
agd update opencode --to 2.2.4
```

```bash
agd update bmad-method --projects ~/code/soc-platform
```

Componentes: `opencode` (arrastra `opencode-plugin-sdk`), `gentle-ai`, `engram`, `bmad-method`, `langfuse-plugin`.
Opciones útiles: `--no-install` (solo reescribe el lock), `--no-sync` (sin `gentle-ai sync`), `--dry-run`.

## Rollback

```bash
agd update --rollback --all-projects
```

Restaura el lock anterior y reinstala esas versiones (también en los proyectos). Ejecutarlo dos veces vuelve a aplicar
la actualización. Para ir más atrás, usa Git sobre `stack.lock.json` y `agd install`. Gentle AI además guarda sus propios
snapshots (ver `docs/rollback.md` en su repositorio).

## Antes de compartir un lock nuevo con tu equipo

```bash
npm test
```

```bash
npm run test:host
```

Y en un proyecto real: `agd models show` (¿siguen cargándose todos los agentes de la política?). Si una versión nueva de
Gentle AI agrega o renombra agentes, actualiza el mapa `agents` de `.engineering/models.json`; `agd doctor --deep` avisa
cuando la política nombra agentes que OpenCode ya no carga.

## Proyectos instalados antes del agente único `agd`

1. `agd upgrade` en el proyecto: copia el agente `agd` y las skills actualizadas y regenera `.opencode/opencode.jsonc`
   con `default_agent: "agd"`. Si después cambias `governance.json`, ejecuta `agd configure`.
2. Agrega `"agd": "orchestration"` al mapa `agents` de `.engineering/models.json` (`agd upgrade` no modifica ese archivo).
3. `change_control.require_prior_approval` sigue en `true` en tu `.engineering/governance.json` (se escribió así al
   instalar): diseño y código en PRs separados. Cámbialo a `false` si quieres el flujo en una sola rama.
4. El registro de IDs de `baseline.json` se crea solo en la siguiente aprobación ([governance.md](governance.md#registro-de-ids)).

## Proyectos instalados antes del alcance, los criterios y la orden de trabajo

Después de `agd upgrade`, el CLI vendorizado, el guard y las skills aplican reglas nuevas aunque tu
`.engineering/governance.json` no las mencione: `agd upgrade` no modifica ese archivo y las claves que faltan toman
su valor por defecto. Qué significa cada regla: [governance.md](governance.md).

**Valores por defecto nuevos**

| Clave | Valor | Efecto |
|---|---|---|
| `change_control.require_scope` | `true` | Ningún CR se aprueba sin `scope` (rutas de código que autoriza) |
| `change_control.require_acceptance` | `true` | Un CR `feature` o `structural` no se aprueba sin criterios de aceptación |
| `change_control.exempt_paths` | `.opencode/**`, `.claude/**`, `.github/**`, `.agents/**`, `.atl/**`, `_bmad/**`, `_bmad-output/**`, `node_modules/**` | Rutas que nunca cuentan como código gobernado |
| `runtime.inject_work_order` | `true` | El guard añade la orden de trabajo (`agd plan`) a cada delegación a un subagente |
| `runtime.work_order_max_chars` | `8000` | Tamaño máximo de ese bloque |

**Qué empieza a fallar**

| Situación | Resultado | Qué hacer |
|---|---|---|
| Aprobar (o promover) un CR sin `scope`, incluidos los que ya estaban en `proposed` | `CR_SCOPE_MISSING` | Añadir `scope: ["src/x/**", "tests/x/**"]` al *front matter* de `change.md` |
| Aprobar un CR `feature` o `structural` sin criterios | `CR_ACCEPTANCE_MISSING` | Añadir líneas `- AC-1 [FR-3]: …` en su sección "Acceptance criteria" |
| Aprobar un CR cuya sección "Acceptance criteria" tiene texto libre | `CR_ACCEPTANCE_MALFORMED` | Dejar en la sección solo líneas de criterio |
| PR con más de 40 líneas de código fuera de `implementation_paths` (por ejemplo `scripts/`, `tools/` o tests en otra carpeta) | `IMPLEMENTATION_WITHOUT_CR`: ese código ahora está gobernado | Citar un CR aprobado, o añadir la ruta a `exempt_paths` |
| PR con código fuera del `scope` del CR citado | `IMPLEMENTATION_OUT_OF_SCOPE` | Citar el CR que lo autoriza o abrir uno nuevo |
| PR que cita un CR ya archivado en la rama base | `CR_CLOSED` | Abrir un CR nuevo (para una corrección, `--type patch`) |
| Aprobar un cambio que reescribe un ítem aceptado, o que elimina, modifica o exceptúa una regla | `APPROVAL_NEEDS_ACK` | Revisar el digest y repetir con `--ack` |
| Reescribir el texto de un ítem aceptado sin listarlo en `affects` | `ID_REWRITTEN_WITHOUT_AFFECTS` | Listarlo en `affects` |
| `agd change draft` o `agd change adr` con una ventana de diseño abierta | `DESIGN_WINDOW_OPEN_USE_DOCS` | Editar `docs/` dentro de la ventana |
| Cerrar como `implemented` un CR con criterios | `CR_CRITERIA_UNSTATED` | `agd change close CR-XXXX --met all` (o `--met`/`--waived` por criterio) |

**Qué solo avisa**

- Un CR aprobado antes de este cambio, sin `scope`, sigue autorizando cualquier ruta: el gate avisa `CR_WITHOUT_SCOPE`
  y no falla. Sin criterios con el formato nuevo, se cierra como antes, sin `--met`.
- `HUMAN_ONLY_CHANGED` y `GOVERNANCE_CHANGED` son avisos del gate, no errores.

**Qué se siembra solo, en la siguiente aprobación**

- Huellas de texto por ID (`body_sha256`): se registran sin comparar. La comprobación de texto reescrito empieza con
  la aprobación siguiente.
- Registro de reglas (`rules` en `baseline.json`): si esa aprobación no toca `docs/architecture/rules.json`, las
  reglas actuales quedan registradas como aceptadas. Si lo toca, agd no puede saber qué cambió: la aprobación falla
  con `APPROVAL_NEEDS_ACK` una sola vez; revisa el archivo completo y repite con `--ack`.

**Cómo relajar cada regla**

En `.engineering/governance.json` (ruta solo humana), añade las claves que quieras cambiar dentro de los objetos
`change_control` y `runtime` que ya existen:

```json
{
  "change_control": {
    "require_scope": false,
    "require_acceptance": false,
    "exempt_paths": [".opencode/**", ".claude/**", ".github/**", ".agents/**", ".atl/**", "_bmad/**", "_bmad-output/**", "node_modules/**", "scripts/**"]
  },
  "runtime": {
    "inject_work_order": false
  }
}
```

- `exempt_paths` es una lista: la tuya sustituye a la lista por defecto completa. Copia los valores por defecto y
  añade tus rutas.
- No hay interruptor para volver a gobernar solo `implementation_paths`: lo que no deba exigir CR se declara en
  `exempt_paths`.
- El gate de CI juzga cada PR con el `governance.json` de la rama base. Un cambio de estas claves aplica a partir
  del PR siguiente a su merge; en el PR que lo introduce, el gate avisa `GOVERNANCE_CHANGED`.

## Proyectos instalados antes del gate estricto y la protección de comandos de shell

Aplica a todo proyecto cuyo último `agd upgrade` es anterior a esta versión. Después de `agd upgrade`, haz commit de
lo que cambió en una rama y abre un PR: en ese PR el workflow avisa de que usa la copia de agd del propio PR (la rama
base aún no tiene el gate estricto). Es lo esperado una sola vez.

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Más rutas solo humanas: `.opencode/agents/**`, `.opencode/skills/**`, `.opencode/plugins/**`, `.opencode/commands/**`, `.github/workflows/**` (antes solo el plugin y el workflow de agd) | Los agentes ya no pueden editar sus propios prompts, skills, comandos ni ningún workflow de CI. Se añaden aunque tu `governance.json` tenga su propia lista. `.opencode/opencode.jsonc` y `.claude/settings.json` se regeneran con las negaciones nuevas |
| El CI ejecuta `agd verify --strict` con el agd de la rama base | Los avisos fuera de `ci.tolerated_warnings` hacen fallar el gate |
| El workflow añade el paso `agd verify --checks` | No ejecuta nada hasta que definas `ci.verification_command` |
| Instantánea alrededor de cada comando de shell (`runtime.protect_shell_writes`) | Lo que un comando de un agente cambie en rutas protegidas se restaura; lo descartado va a `.engineering/local/reverted/` |
| `agd change reject` solo admite CR `proposed` | Sobre un CR aprobado falla con `CR_NOT_PROPOSED`; una aprobación se deshace en Git ([governance.md](governance.md#recuperación)) |
| La aprobación acepta todo archivo normativo cambiado desde que se abrió la ventana, incluidos los que editas tú | El digest los lista como `Edited outside the agent` |
| `open_questions` bloquea la aprobación | `CR_OPEN_QUESTIONS` |
| Preflight: solo cuenta una petición real (tres palabras o más; `--help` no) | Un agente que "pasaba" el preflight con `agd preflight --help` ahora recibe `AGD_PREFLIGHT_REQUIRED` |
| `agd change close --met` / `--waived` en un CR sin criterios es un error | `CR_CRITERIA_INVALID`: cerrar con `agd change close CR-XXXX` a secas |
| Se indexan `UJ-N` y `AD-N` | Si tu baseline ya los define, entran al registro de IDs en la siguiente aprobación; una referencia a uno inexistente pasa a ser `UNKNOWN_REF` |

**Opciones eliminadas del CLI**

| Antes | Ahora |
|---|---|
| `--yes` (no hacía nada) | No existe. Quítala de tus scripts: como ya no es una opción conocida, toma como valor el argumento que la sigue (`agd update --yes opencode` ignoraría `opencode`) |
| `agd init --dir <dir>` | El directorio es el argumento: `agd init <dir>` |

**Qué fallará primero en el CI, y cómo arreglarlo**

| Código | Por qué aparece ahora | Arreglo |
|---|---|---|
| `OWNERS_PLACEHOLDER` | `owners` sigue en `@your-github-user` | Poner revisores reales en `owners` de `governance.json` y en `.github/CODEOWNERS` |
| `RULE_UNSUPPORTED_FILES` | Una regla cubre archivos de un lenguaje que agd no analiza | Acotar su `from` en un CR, o tolerar el código (abajo) |
| `NO_MODEL_POLICY` | Falta `.engineering/models.json` | Restaurarlo |
| `ONE_WAY_SUPERSESSION`, `ADR_FILENAME`, `UNKNOWN_CHANGE_REF`, `COMPONENT_PATHS` | Avisos antiguos que nadie atendió | Corregirlos en un CR |

Para tolerar un código mientras lo corriges, añádelo a `ci.tolerated_warnings` en `governance.json`. Desde la
versión de `agd garden` la lista se suma a la de por defecto, así que basta con el código:

```json
{ "ci": { "tolerated_warnings": ["RULE_UNSUPPORTED_FILES"] } }
```

El gate usa la lista de la rama base: el cambio aplica a partir del PR siguiente a su merge. Significado de cada
código: [error-codes.md](error-codes.md).

**Qué no se actualiza solo** (son archivos tuyos: semillas o baseline), con la edición exacta:

| Qué | Dónde | Edición manual |
|---|---|---|
| CODEOWNERS no cubre `docs/design/` | `.github/CODEOWNERS` | Añadir la línea `/docs/design/ @tu-usuario` (los mismos revisores que `/docs/product/`) |
| `ADR-0001` no lleva la marca de revisión humana; `agd verify` avisa `ADR_WITHOUT_RULE` (tolerado) | `docs/architecture/adr/ADR-0001-…md` | Es baseline: dentro de un CR `--type patch` con su ventana abierta, añadir `enforcement: review-only` al *front matter*, y aprobar. Sube la versión `x.y.z` en `z` y no pide `--ack` |
| La vigencia del preflight sigue en 12 horas | `.engineering/governance.json` | Cambiar `"preflight_ttl_hours": 12` por `4` dentro de `runtime`, o borrar la línea |
| `agd` no cambia al modelo de diseño al abrir una ventana | `.engineering/models.json` | Añadir al objeto raíz `"design_window_role": { "agd": "architecture" }` (el rol debe existir en `roles`) |
| El comando de tests no se ejecuta en el CI | `.engineering/governance.json` | Añadir `"ci": { "verification_command": "<tu comando de tests>" }` |
| La protección del archivo del workflow | GitHub | Opcional: un *repository ruleset* que exija el workflow desde la rama por defecto ([governance.md](governance.md#límites-conocidos-del-gate)) |

Si una ventana de diseño estaba abierta durante la actualización, su aprobación puede fallar con
`DESIGN_WINDOW_NO_SNAPSHOT`: [qué hacer](governance.md#recuperación).

## Proyectos instalados antes de `agd garden`

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Comando `agd garden` | Lo pueden ejecutar tú y los agentes; solo lee ([governance.md](governance.md#del-error-a-la-regla)) |
| Clave nueva `garden` (`suppression_patterns`, `min_score`) | Se aplican los valores por defecto aunque tu `governance.json` no la tenga |
| `agd change approve --ack` y `agd change promote --ack` registran `acknowledged` en la historia de `baseline.json` | `agd garden` cuenta las aprobaciones con `--ack` desde esta versión; las anteriores no se pueden contar |
| Aviso nuevo `SUPPRESSION_ADDED` en `agd verify --diff` | Tolerado: el revisor lo ve y el CI no falla, aunque tu `governance.json` liste la lista antigua (ver abajo) |
| `ci.tolerated_warnings` es aditiva y aparece `ci.strict_warnings` | Ver abajo |

**Avisos tolerados: la lista ahora se suma.** La lista efectiva de `ci.tolerated_warnings` es la de por defecto más
la de tu `governance.json`. La lista completa que escribió `agd init` sigue siendo válida y no hace falta editarla:
los códigos nuevos de agd, como `SUPPRESSION_ADDED`, quedan tolerados solos.

| Quieres | Edición en `.engineering/governance.json` |
|---|---|
| Que el revisor vea las supresiones sin bloquear (lo que trae cualquier proyecto) | Nada |
| Que una supresión nueva bloquee el PR | Añadir `"strict_warnings": ["SUPPRESSION_ADDED"]` dentro de `ci` |
| Que un código que quitaste de tu lista para hacerlo estricto siga siéndolo | Listarlo en `ci.strict_warnings`: quitarlo de `tolerated_warnings` ya no basta |

El gate juzga cada PR con el agd y el `governance.json` de la rama base: el comportamiento nuevo aplica cuando esta
versión de agd ya está en la rama base, y un cambio de `ci.strict_warnings`, a partir del PR siguiente a su merge.

## Proyectos instalados antes de la confianza por componente

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Claves nuevas `trust` (`window_days` 90, `min_crs` 3, `parallel_min` 0.8, `solo_min` 0.5) y `restricted_components` (`[]`) | Valores por defecto aunque tu `governance.json` no las tenga. Ningún componente queda restringido solo |
| Claves nuevas `runtime.trust_gate` (`true`) y `runtime.trust_gate_timeout_minutes` (`30`) | El guard deja de permitir dos delegaciones simultáneas de la misma sesión cuando el CR que se implementa toca un componente por debajo de `parallel` (`AGD_PARALLEL_NOT_TRUSTED`). La delegación de uno en uno sigue igual |
| `agd plan` y la orden de trabajo | Sección `## Trust` con el nivel de cada componente y la línea `Parallel delegation` |
| `agd garden` | Columnas `trust` y `level`, y pasos para estrechar los componentes `restricted` |
| Aviso nuevo `TRUST_RESTRICTED_COMPONENT` en `agd verify --diff` | Tolerado: el revisor lo ve y el CI no falla |
| Aviso nuevo `RESTRICTED_COMPONENT_UNKNOWN` en `agd verify` | Solo si `restricted_components` nombra un componente que no existe |

**Qué esperar.** Un componente con menos de tres CR implementados tiene confianza `unknown` y nivel `solo`: todo funciona,
de uno en uno. Para recuperar la delegación en paralelo en un componente hacen falta una palanca de verificación
(`verification.control_cli` o `ci.verification_command`) y al menos `trust.min_crs` CR implementados, con al menos el 80 %
limpios; o, si lo decides tú, `"runtime": { "trust_gate": false }` (edición solo humana). Ver
[governance.md](governance.md#confianza-antes-que-paralelismo).

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Nada obligatorio | Los valores por defecto aplican solos |
| Si listas `restricted_components`: `agd configure` | Regenera `.opencode/opencode.jsonc` y `.claude/settings.json` con esas rutas como solo humanas |

## Proyectos instalados antes de la verificación contra la aplicación

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Clave nueva `verification` (`control_cli`, `feature_map_dir`, `require_evidence`) | Valores por defecto aunque tu `governance.json` no la tenga: sin CLI de control, mapa en `docs/verification/features`, evidencia opcional |
| Skill `engineering-verify` y comando `/verificar` | Se instalan en `.opencode/skills/` y `.opencode/commands/` |
| `docs/verification/features/**` deja de ser normativo | Los agentes lo editan sin ventana de diseño ni preflight; el índice, las aprobaciones y el gate lo ignoran |
| Avisos `FEATURE_MAP_MISSING`, `FEATURE_MAP_UNKNOWN_JOURNEY`, `FEATURE_MAP_INCOMPLETE` | Solo si existe el directorio del mapa o hay `control_cli`; tolerados en `--strict` |
| `agd change close --evidence` y `--reason` | Opcionales; obligatorios solo con `verification.require_evidence: true` (`CR_EVIDENCE_MISSING`) |
| `agd plan` | Con mapa o CLI de control, añade la receta `Driving it` por criterio y el `doctor` de la CLI |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| `agd configure` | Regenera `.opencode/opencode.jsonc` con la regla `allow` del mapa tras la de `docs/**`. Sin esto, `agd doctor` avisa de que la configuración generada no coincide |
| Si ya tenías archivos en `docs/verification/features/` | Ahora no son baseline: dejan de estar protegidos. Si eran diseño, muévelos fuera de ese directorio con un CR, o cambia `verification.feature_map_dir` |
| Opcional: `/verificar` y registrar `control_cli` | Ver [verification.md](verification.md) |

## Proyectos instalados antes de la evidencia reproducible

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Claves nuevas `verification.replay_timeout_seconds` (`120`) y `verification.replay_in_ci` (`true`) | Valores por defecto aunque tu `governance.json` no las tenga |
| `agd change close --replay "AC-n=<argumentos>"` | Opcional. Ejecuta `<control_cli> <argumentos>` sin shell antes de archivar (`CR_REPLAY_FAILED`) y cuenta como evidencia para `require_evidence` y la confianza. Los cierres con `--evidence` siguen igual |
| `agd verify --diff` | Solo si un CR que cierra el PR tiene `criteria_replay`: lo repite con la `control_cli` de la rama base (`REPLAY_FAILED`, `REPLAY_UNAVAILABLE`, `REPLAY_OK`). Sin `--replay`, nada cambia |
| `agd plan` y la skill `engineering-verify` | Con `control_cli`, el comando de cierre propone `--replay` |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Nada obligatorio | Un proyecto que no usa `--replay` no nota el cambio |
| Si la CLI de control se lanza con un *shim* `.cmd` en Windows o necesita variables de entorno | El replay corre sin shell y con un entorno reducido: usa `node <script>` como `control_cli` y lee la configuración de archivos del proyecto ([verification.md](verification.md#cómo-se-ejecuta)) |
| Si la CLI de control necesita la aplicación en marcha | Levántala en el workflow antes de `verify --strict --diff`, o `"replay_in_ci": false` |

## Proyectos instalados antes de los resultados del CI

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Comando nuevo `agd ci import` | Solo humano. Mientras no lo uses, no hay `.engineering/ci-results.json` y nada cambia |
| `.engineering/ci-results.json` en la lista fija de rutas solo humanas | Protegido también si tu `governance.json` lista su propio `human_only_paths` sin `.engineering/**` |
| Señal nueva `ci_failed` en `agd garden` (peso 2) | Columna nueva; `0` sin resultados importados. La puntuación de un componente solo sube después de importar |
| Confianza | Un CR implementado con una ejecución fallida atribuida deja de ser limpio (`CI failed (n runs)`), aunque después pasara. Tras la primera importación, la confianza de algunos componentes puede bajar y, con ella, su nivel |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Nada obligatorio | Sin importar, todo sigue igual |
| Opcional: importar y hacer commit del archivo | Ver [governance.md](governance.md#resultados-del-ci-agd-ci-import). Antes de la primera importación, mira `agd garden` para comparar la confianza antes y después |
| Si usas Claude Code: `agd configure` | Regenera `.claude/settings.json` con la ruta nueva y el comando `agd ci` entre los denegados |

## Proyectos instalados antes de la efectividad de las reglas

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Sección `Rules` en `agd garden` (y `rules` en `--json`) | Para cada regla que una aceptación añadió (`history[].rules.added` de `baseline.json`), la puntuación de sus componentes antes y después. Las reglas aceptadas antes de que existiera el registro de reglas no aparecen: nunca se registró cuándo se añadieron |
| Claves nuevas `garden.rule_window_days` (30), `garden.rule_min_days` (14), `garden.rule_min_events` (3) | Valores por defecto; no hace falta tocar `governance.json` |
| `agd verify --checks` comprueba `.engineering/rule-fixtures/*.json` | Sin esa carpeta no cambia nada. Con fixtures, un fixture que su regla no marca hace fallar el paso (`RULE_FIXTURE_NOT_CAUGHT`) aunque no haya `ci.verification_command` |
| `.engineering/rule-fixtures/**` en la lista fija de rutas solo humanas | Protegido también si tu `governance.json` lista su propio `human_only_paths` sin `.engineering/**` |
| `agd garden --fixture <componente>` | Imprime el esqueleto del fixture de un hallazgo `architecture rule`. Su `rule` sale de las negaciones `AGD_ARCHITECTURE_VIOLATION` (que guardan `rules`) y de las entradas `except`; con varias, la más nombrada |
| Hallazgo de una regla que ya funciona | Si la evidencia son solo negaciones de reglas que siguen en `rules.json`, el hallazgo dice que la regla funciona (`rule_working`) y su siguiente paso es guardar el fixture, no abrir un CR |
| Nota `criteria are closed without recorded evidence` | Un `criteria_replay` cuenta como evidencia: la nota solo aparece si algún criterio cumplido no tiene ni evidencia ni replay (y los nombra), o si aún no hay CR implementados |
| `agd ci import`: ejecuciones `push` de la rama por defecto | Ya no se atribuyen a un CR por el *trailer* de su commit (`main`, `master` y la rama de `origin/HEAD`). Al reimportar, las que un agd anterior atribuyó así pasan a `cr: null`, y su CR puede volver a ser limpio |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Nada obligatorio | Sin fixtures, el gate sigue igual |
| Si ya tienes `.engineering/ci-results.json`: vuelve a importar y haz commit | Corrige la atribución de las ejecuciones de `main` que un agd anterior guardó con un CR |
| Opcional: guardar un fixture por cada regla que salió de un hallazgo | Ver [governance.md](governance.md#fixtures-de-regresión) |
| Si usas Claude Code: `agd configure` | Regenera `.claude/settings.json` con la ruta solo humana nueva |

## Proyectos instalados antes del cierre por el agente

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Clave nueva `change_control.agent_close` (`true`) | El agente puede cerrar un CR él mismo cuando cada criterio está cumplido y tiene un `--replay` que pasa ([governance.md](governance.md#cierre-por-el-agente)). Sin replays, todo sigue igual: el cierre es tuyo |
| El guard de OpenCode admite `change close CR-XXXX --by agent --met all --replay "AC-n=…"` (uno por criterio) | Cualquier otro cierre de un agente sigue negado con `AGD_HUMAN_COMMAND`, y el mensaje dice qué falta |
| `agd change close --by agent` comprueba lo mismo en la CLI | Sin la prueba completa falla con `CR_AGENT_CLOSE_REFUSED` y no archiva nada. El CR archivado registra `closed_by: agent` |
| `agd plan` y el prompt del agente `agd` | Con `verification.control_cli`, la orden de trabajo da el comando de cierre del agente y el commit del cierre |
| La comprobación de rutas protegidas ignora los mensajes de `git commit -m` | Un asunto `docs: …` ya no se lee como una mención de `docs/` |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Nada obligatorio | Sin `--replay` el agente no puede cerrar |
| Si prefieres cerrar siempre tú: `"change_control": { "agent_close": false }` en `.engineering/governance.json` | Vuelve al cierre solo humano |
| Si usas Claude Code: nada | `.claude/settings.json` sigue negando `change close`: allí el cierre es siempre tuyo |

## Proyectos instalados antes de las métricas por CR

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| El guard añade `branch` y `cr` a cada línea nueva de `usage.jsonl`, `routing.jsonl` y `governance.jsonl` | El coste y los errores se atribuyen a un CR. Las líneas anteriores siguen leyéndose, pero no cuentan para ningún CR |
| `agd change close` escribe `metrics.json` en la carpeta archivada del CR | Coste, errores y tiempos del CR entran en el repositorio con el commit del cierre ([detalle](governance.md#métricas-del-cr-metricsjson)) |
| Clave nueva `ci.import_at_close` (`true`) | El cierre importa las ejecuciones del CI de la rama del CR con `gh` si está instalado y con sesión; si no, nota `CI_IMPORT_SKIPPED` y el cierre sigue |
| La aprobación guarda `design_opened_at` cuando el CR pasó por una ventana de diseño | Los tiempos del CR empiezan a contar desde el diseño. Los CR aprobados antes tienen `design_opened: null` |
| Un cierre por el agente conserva `.engineering/ci-results.json` si solo creció | El commit del cierre del agente puede llevar las ejecuciones importadas; quitar o reescribir un fallo se sigue restaurando |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Nada obligatorio | Sin `gh`, todo funciona igual que antes salvo la nota |
| Opcional: `gh auth login` en la máquina donde cierras | Para que el cierre importe el CI sin comando manual |
| Si no quieres que el cierre llame a `gh`: `"ci": { "import_at_close": false }` | `agd ci import` sigue siendo el camino manual |

## Proyectos instalados antes de `agd metrics`

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| Comando nuevo `agd metrics [--since 30d] [--json\|--markdown]` en el CLI vendorizado | El piloto en decisiones, con datos del repositorio ([metrics.md](metrics.md)). Lo puede ejecutar el agente |
| `.github/workflows/engineering-gates.yml` añade el paso `Metrics summary (default branch)` | En cada push a `main` o `master`, el resumen del job muestra `agd metrics --markdown`. Si falla, solo avisa (`::warning::`); el job no falla. Sigue con `permissions: contents: read` |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Commit de lo que cambió `agd upgrade`, en una rama y un PR | El workflow es un archivo gestionado: llega con `agd upgrade` y se versiona como el resto |
| Si `agd upgrade` dice `skipped-modified` para el workflow | Lo modificaste a mano. Copia el paso nuevo de `harness/github/workflows/engineering-gates.yml` al tuyo, o vuelve a la versión gestionada con `agd upgrade --force` (pierdes tus cambios) |
| Nada más | El informe sale solo en el primer push a la rama por defecto después del merge |

## Proyectos instalados antes de las decisiones al empezar la sesión

**Qué cambia solo, al ejecutar `agd upgrade`**

| Cambio | Efecto |
|---|---|
| El guard añade las decisiones pendientes al prompt de sistema del agente `agd` al empezar cada sesión | El agente te las dice una línea cada una; nada si no hay ninguna ([detalle](metrics.md#decisiones-al-empezar-la-sesión)) |
| Prompt del agente `agd`: sección 0 y `agd metrics` como resumen (`agd garden` para el detalle) | Te las transmite sin actuar sobre ellas |
| `agd upgrade` escribe `.engineering/baseline-metrics.json` si falta | `agd metrics` muestra **Before agd**: el historial de Git de los 90 días antes del commit que añadió `.engineering/governance.json` frente al periodo actual ([detalle](metrics.md#antes-de-agd-la-línea-de-partida)) |
| `agd metrics --pending` y `agd metrics --baseline` en el CLI vendorizado | El primero lo puede ejecutar el agente; el segundo es humano |
| `.claude/settings.json` niega `agd metrics --baseline` al agente de Claude Code | Igual que en OpenCode |
| El cierre por el agente se rechaza (`CR_AGENT_CLOSE_REFUSED`) con archivos sin commit fuera de `changes/` | Los replays prueban el código del commit, que es el que repite el CI. `agd plan` y el prompt del agente `agd` piden el commit de la implementación antes del cierre. Tu cierre no se rechaza: avisa con `⚠ uncommitted files outside changes/` ([detalle](governance.md#cierre-por-el-agente)) |
| **Before agd** empieza el lado "ahora" en el commit de adopción cuando `--since` llega antes | Los commits anteriores a agd ya no cuentan como "ahora"; el título lo indica |
| `agd change new` guarda `created_at` (fecha y hora) | Los días esperando al humano se miden desde la hora real. Los CR anteriores siguen usando `created` (medianoche UTC) |
| `agd preflight` avisa si la petición tiene menos de 3 palabras | Ese preflight no habilita la edición; la negación `AGD_PREFLIGHT_REQUIRED` también dice el mínimo |
| Las negaciones `AGD_HUMAN_COMMAND` sugieren `!agd …` con los argumentos originales | Puedes copiar el comando tal cual (sin `--by agent` en un cierre) |
| `CI_IMPORT_SKIPPED` sin remoto dice también si `gh` no está en el `PATH` | Un solo intento para arreglar los dos motivos |

**Lo que haces tú**

| Paso | Por qué |
|---|---|
| Commit de lo que cambió `agd upgrade`, incluido `.engineering/baseline-metrics.json` | Es dato del repositorio: todos los clones y el CI comparan con la misma línea de partida |
| Si `agd upgrade` no lo escribió (proyecto sin Git en ese momento) | `agd metrics --baseline` cuando ya haya commits |
| Opcional: `"runtime": { "session_decisions": false }` | Si no quieres el bloque al empezar la sesión |

## Verificado (2026-11-05, Linux, binarios reales)

Engram 3.6.2 → 3.6.1 → rollback (con el servidor de Engram corriendo); OpenCode + SDK 2.2.5 → 2.2.4 → rollback con
`gentle-ai sync`; BMAD 6.12.4 → 6.12.3 → rollback en un proyecto; bloqueo de versión mayor; `update --check` contra npm y GitHub.

## Qué no hacer

- No uses los auto-actualizadores de cada herramienta (`opencode upgrade`, etc.): romperían el lock y la reproducibilidad.
- No instales a la vez `opencode-ai` (V1) y `@opencode/cli` (V2) globalmente.
- No ejecutes `engram setup opencode` si `gentle-ai install` ya lo configuró.
