# Verificar contra la aplicación

agd comprueba que el código respeta el diseño. Esta guía añade la otra mitad: que un agente demuestre que la
aplicación **funciona**, recorriéndola como un usuario. Hacen falta tres piezas: una CLI de control que el proyecto
escribe, un mapa de funcionalidades con una entrada por *user journey* (`UJ-n`), y la evidencia por criterio al cerrar
el CR. La mejor evidencia es reproducible: `--replay` guarda los argumentos de la CLI de control, `close` los ejecuta
antes de archivar y el CI los vuelve a ejecutar en cada PR.

## Ruta rápida

1. En OpenCode: `/verificar`. El agente crea la CLI de control (si no existe) y te pide añadir su comando a
   `.engineering/governance.json`, que solo editas tú:

   ```json
   "verification": { "control_cli": "node tools/control-app.mjs" }
   ```

2. `/verificar` otra vez: el agente escribe una entrada del mapa por cada `UJ-n` aceptado, en
   `docs/verification/features/`, hasta que `agd verify` no muestra avisos `FEATURE_MAP_*`.
3. Desde entonces, `agd plan CR-XXXX` trae la receta de cada criterio. Si cada criterio tiene un `--replay` que pasa,
   el agente cierra el CR él mismo ([cierre por el agente](governance.md#cierre-por-el-agente)). Si no, termina con el
   comando de cierre con evidencia, que escribes tú. `--replay` para lo que demuestra la CLI de control (se vuelve a
   ejecutar), `--evidence` para lo demás:

   ```text
   !agd change close CR-0007 --met AC-1,AC-2 --replay "AC-1=check-triage --alert 42" --evidence "AC-2=tests/triage.test.mjs: 6 passed"
   ```

## Por qué

Lauren Tan, en *The Complete Guide to pstack Pt. 1*, sostiene que la verificación (un agente que demuestra su propio
trabajo contra la aplicación en ejecución) es **infraestructura crítica, no una skill más**. Su principio *Build the
Lever*: dar a los agentes herramientas, no solo Markdown. Una CLI pequeña para manejar la aplicación, y un mapa por
funcionalidad que diga cómo llegar a ella y cómo manejarla, mantenido a diario. Su repositorio de ejemplo:
[poteto/verification-skill-example](https://github.com/poteto/verification-skill-example) (ficticio; el *driver*
no está incluido).

agd adopta la idea con una frontera clara: el baseline sigue siendo la fuente de verdad de lo que *debe* hacer la
aplicación; el mapa solo dice *cómo comprobarlo*.

## La CLI de control

Un programa del propio proyecto, en su código (por ejemplo `tools/control-app.mjs`), con el que un agente maneja la
aplicación en ejecución. agd no lo escribe: lo exige, define su contrato y lo nombra en la orden de trabajo.

| Propiedad | Qué significa |
|---|---|
| `doctor` primero | Dice si la aplicación está levantada y accesible, con qué configuración; si no, cómo arreglarlo |
| Subcomandos pequeños | Revelación progresiva: `new-session`, `send`, `press`, `snapshot`, `screenshot`, `wait-settle`, `feature-flag`, `trace`, `console`, `network-log`… los que tengan sentido en tu aplicación |
| Módulo profundo | Una API pequeña que esconde los detalles (selectores, esperas, autenticación) y se compone |
| `--json` | Salida legible por máquina en todos los comandos |
| `--dry-run` | En todo comando destructivo: dice qué haría, sin hacerlo |
| Errores que guían | Dicen qué hacer en lugar de qué falló: `app not running: start it with "npm run dev"` |
| `--help` rico | Por subcomando, con ejemplos |

Ejemplo mínimo (Node, sin dependencias), para una aplicación web local:

```js
#!/usr/bin/env node
// tools/control-app.mjs: drive the running app as a user would. Every command prints JSON.
const BASE = process.env.APP_URL ?? "http://localhost:3000";
const [cmd, ...args] = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const print = (data, code = 0) => { console.log(JSON.stringify(data)); process.exit(code); };

const commands = {
  async doctor() {
    try {
      const res = await fetch(`${BASE}/health`);
      print({ ok: res.ok, url: BASE, status: res.status });
    } catch {
      print({ ok: false, url: BASE, fix: 'app not running: start it with "npm run dev", or set APP_URL' }, 1);
    }
  },
  async "reset-data"() {
    if (dryRun) print({ ok: true, dryRun: true, would: `POST ${BASE}/test/reset` });
    const res = await fetch(`${BASE}/test/reset`, { method: "POST" });
    print({ ok: res.ok, status: res.status });
  },
};

if (!commands[cmd]) print({ ok: false, error: `unknown command "${cmd}"`, commands: Object.keys(commands) }, 2);
await commands[cmd]();
```

Cuando existe, un humano la registra en `.engineering/governance.json`:

| Clave de `verification` | Por defecto | Qué hace |
|---|---|---|
| `control_cli` | `""` | Prefijo del comando, desde la raíz del proyecto. Con valor, `agd plan` añade `<control_cli> doctor` al cierre |
| `feature_map_dir` | `docs/verification/features` | Directorio del mapa de funcionalidades |
| `require_evidence` | `false` | `true`: `agd change close` exige evidencia por criterio cumplido (`CR_EVIDENCE_MISSING`); un `--replay` cuenta como evidencia |
| `replay_timeout_seconds` | `120` | Tiempo máximo de cada `--replay`, al cerrar y en el CI; si se supera, falla |
| `replay_in_ci` | `true` | `agd verify --diff` reproduce los `--replay` de los CR que cierra el PR. `false`: solo una nota (`REPLAY_SKIPPED`) |

## El mapa de funcionalidades

Un archivo por *user journey*: `<feature_map_dir>/UJ-<n>-<slug>.md`. El primer título (o el *front matter*
`journey: UJ-n`) nombra el journey. Lleva estas cuatro secciones, con estos títulos exactos (`## Driving it` admite
un sufijo, como `## Driving it with control-app`), y una opcional:

| Sección | Contenido |
|---|---|
| `## Sub-features` | Las partes del journey que se pueden comprobar por separado |
| `## How to get to it` | Cómo se llega, desde el punto de vista del usuario |
| `## Driving it` | Los comandos de la CLI de control, listos para copiar. `agd plan` copia esta sección literal |
| `## Gotchas` | Lo que hace fallar una verificación ingenua: esperas, efectos asíncronos, datos previos |
| `## Evidence` (opcional) | Una ejecución de ejemplo con su resultado |

Un `README.md` en el directorio sirve de índice; no cuenta como entrada.

Entrada completa de ejemplo, `docs/verification/features/UJ-1-triage-alert.md`:

````markdown
# UJ-1: Analyst triages an alert

## Sub-features
- Alert queue, sorted by severity.
- Alert detail with its threat-intel source.
- Triage decision: escalate to incident or dismiss.

## How to get to it
1. Sign in as a user with the `analyst` role.
2. Open **Alerts** in the side menu: the queue lists open alerts.
3. Click an alert to open its detail; the **Triage** button is at the top right.

## Driving it
```bash
node tools/control-app.mjs doctor --json
node tools/control-app.mjs new-session --role analyst --json
node tools/control-app.mjs send "open alert 42" --json
node tools/control-app.mjs wait-settle --json
node tools/control-app.mjs snapshot --json
node tools/control-app.mjs press "Escalate" --json
node tools/control-app.mjs network-log --since 10s --json
```

## Gotchas
- The queue refreshes every 5 s: run `wait-settle` before `snapshot`, or the alert may not be there yet.
- Escalating creates an incident through a background job: check `network-log` for `POST /incidents`, not the screen.

## Evidence
`node tools/control-app.mjs press "Escalate" --json` → `{"ok":true,"incident":"INC-7"}`; `network-log` shows `POST /incidents 201`.
````

### Qué comprueba `agd verify`

Solo en proyectos que usan la verificación: existe el directorio `feature_map_dir` o hay `control_cli`. Un proyecto
que no usa ninguno de los dos no recibe ningún aviso. Los tres códigos están tolerados por defecto en `--strict`:
son consejo, no bloqueo ([catálogo](error-codes.md#mapa-de-funcionalidades-agd-verify)).

| Código | Cuándo |
|---|---|
| `FEATURE_MAP_MISSING` | Un `UJ-n` aceptado no tiene entrada (solo si el proyecto define alguno) |
| `FEATURE_MAP_UNKNOWN_JOURNEY` | Una entrada no nombra un journey, nombra uno que no existe, o uno sustituido, obsoleto o rechazado |
| `FEATURE_MAP_INCOMPLETE` | Falta alguna de las cuatro secciones |

### Por qué no es normativo

El mapa vive bajo `docs/`, pero no es baseline: cambia con cada pantalla, selector o trampa nueva, y un CR por cada
cambio lo dejaría desfasado. agd lo saca de las rutas normativas: no lo indexa, no lo incluye en las huellas de una
aprobación, el gate no lo trata como cambio de diseño, la instantánea de shell no lo restaura, y los agentes lo
editan sin ventana de diseño ni preflight. Si contradice al baseline, gana el baseline. Detalle:
[governance.md](governance.md#verificación-contra-la-aplicación).

## Cómo lo usa `agd plan`

Para cada criterio, `agd plan` busca sus journeys: los `UJ-n` que cita el criterio y los que citan sus IDs (un `FR`
cuyo texto menciona `UJ-1`). Copia literal la sección `## Driving it` de cada entrada. Si un criterio no tiene
journey, o su journey no tiene entrada, lo dice: `no feature map entry: verify with tests`. Con `control_cli`, el
cierre añade su `doctor`. La salida sigue siendo determinista: misma entrada, mismo texto.

```text
### CR-0002/AC-1
Text: An enriched alert shows its threat-intel source.
Governed by:
- FR-2 [accepted] Enrich alerts — docs/design/prd/prd.md:13
Components and code paths:
- none mapped to these IDs in components.json
Verify against the running app (feature map, not normative):
- UJ-1: docs/verification/features/UJ-1-triage-alert.md, "Driving it":
(la sección "Driving it" de la entrada, literal)

### CR-0002/AC-2
Text: Enrichment adds under 200 ms at p95.
...
Verify against the running app (feature map, not normative):
- no feature map entry: verify with tests (no user journey is cited by this criterion or its governing items)

## Closing
...
- node tools/control-app.mjs doctor (the app's control CLI: the running app is ready before you verify a criterion with it)
Report: one line per criterion ID, met or not met, with the test or evidence.
Close command for the user (one --evidence per met criterion, or --replay when the control CLI proves it (preferred: CI re-runs it); --reason for a waived one): agd change close CR-0002 --met AC-1,AC-2 --replay "AC-n=<args>" --evidence "AC-n=<command or file>: <result>"
--replay runs "node tools/control-app.mjs <args>" from the project root without a shell before closing; it must exit 0 and create its own state.
First commit the implementation: git add <files> && git commit -m "<type>: <summary>" -m "Change-Request: CR-0002". The agent close refuses while any file outside changes/ is uncommitted (CI replays the commit, not your working tree).
Close it yourself only when every criterion is met and each one has a replay that exits 0 (none waived, no --evidence-only criterion): node .engineering/agd/agd.mjs change close CR-0002 --by agent --met all --replay "AC-1=<args>" --replay "AC-2=<args>"
Then commit the close: git add changes && git commit -m "docs: close CR-0002" -m "Change-Request: CR-0002". Add .engineering/ci-results.json to that git add when the close says it imported CI runs (it prints the exact line; metrics.json is in the CR folder). Otherwise give the user the close command above.
```

Las dos últimas líneas aparecen con `verification.control_cli` y `change_control.agent_close` activos: si cada
criterio tiene un replay que pasa, el agente cierra el CR él mismo
([cierre por el agente](governance.md#cierre-por-el-agente)).

## El listón de prueba

Un criterio se da por cumplido contra la aplicación cuando el agente:

1. **Recorre el camino del usuario**, con la receta `Driving it`, después de `doctor`.
2. **Comprueba los efectos**, no solo lo que se ve: datos guardados, mensajes enviados, peticiones de red, registros.
3. **Dice qué no pudo verificar y por qué** (sin entorno, sin datos, sin acceso). Ese criterio se demuestra con un
   test, o se dispensa con su razón.

## Evidencia al cerrar

`agd change close` (humano) registra cómo se demostró cada criterio:

| Opción | Formato | Queda en el *front matter* del CR archivado |
|---|---|---|
| `--replay` (se repite) | `"AC-1=<argumentos de la CLI de control>"`, solo criterios cumplidos. Se ejecuta antes de archivar | `criteria_replay`; y en `criteria_evidence`, `AC-1=replay: <argumentos> (exit 0)` si ese criterio no tiene `--evidence` propio |
| `--evidence` (se repite) | `"AC-1=<comando o archivo>: <resultado>"`, solo criterios cumplidos | `criteria_evidence` |
| `--reason` (se repite) | `"AC-3=<por qué no se entregó>"`, solo criterios dispensados; sin `AC-n=`, vale para todos los dispensados | `criteria_waived_reasons` |

```text
!agd change close CR-0007 --met AC-1,AC-2 --waived AC-3 \
  --evidence "AC-1=node tools/control-app.mjs send 'triage 42' --json: incident INC-7 created" \
  --evidence "AC-2=tests/triage/duplicates.test.mjs: 6 passed" --reason "AC-3=needs the production feed"
```

- Sin `require_evidence` (por defecto), la evidencia es opcional y se guarda si se da. `agd garden` lo recuerda con
  una nota cuando algún criterio cumplido del periodo no tiene ni `--evidence` ni `--replay`, y nombra hasta cinco
  (`CR-x/AC-n`). La puntuación no cambia.
- Con `"verification": { "require_evidence": true }`, falta una evidencia o una razón y el cierre falla con
  `CR_EVIDENCE_MISSING`, que da la opción exacta que falta. Un `--replay` que pasa cuenta como evidencia.
- El agente termina su informe con el comando de cierre completo, con la evidencia, para que lo escribas tú.

## Evidencia reproducible (`--replay`)

`--evidence` es texto libre: nadie lo vuelve a ejecutar, así que un agente podría declarar un resultado inventado y
subir la confianza de su componente. `--replay` guarda solo los **argumentos** de la CLI de control; el comando lo
pone siempre la gobernanza.

```text
!agd change close CR-0007 --met AC-1,AC-2 --replay "AC-1=check-triage --alert 42" --replay "AC-2=check-dedup --json"
```

| Momento | Qué ejecuta | Con qué `control_cli` | Si falla |
|---|---|---|---|
| `agd change close` | `<control_cli> <argumentos>` por cada `--replay`, antes de archivar | El de `governance.json` del árbol de trabajo | `CR_REPLAY_FAILED`; no se archiva nada |
| `agd verify --diff` (CI) | Los `criteria_replay` de cada CR que el PR cierra como `implemented` | El de la **rama base**, nunca el del PR | `REPLAY_FAILED` (error). Sin `control_cli` en la base: `REPLAY_UNAVAILABLE` |

### El contrato del comando reproducible

| Regla | Por qué |
|---|---|
| **Sale con 0 si la comprobación pasa, con otro código si falla** | Es el único resultado que agd lee. Imprimir `{"ok":false}` y salir con 0 cuenta como aprobado |
| **Crea su propio estado** | En el CI no hay sesión previa: el comando prepara los datos que necesita (o usa datos fijos) y no depende de un comando anterior |
| **Determinista** | Mismo código, mismo resultado. Espera a la condición, no un tiempo fijo que a veces basta |
| **Rápido** | Por debajo de `verification.replay_timeout_seconds` (120 s por defecto) |
| **Sin shell** | Los argumentos llegan tal cual: `;`, `&&`, `\|`, `$VAR` o `>` son texto. Las comillas simples o dobles agrupan palabras y se quitan |

Un subcomando de comprobación (`check-triage --alert 42`) que maneja la aplicación y verifica sus efectos encaja
mejor que una secuencia de `send` y `snapshot`.

### Cómo se ejecuta

- Desde la raíz del proyecto, sin shell: el primer elemento de `control_cli` es el ejecutable (`node`, `python`…).
  En Windows, un *shim* `.cmd` (como `npm`) no arranca sin shell: usa `node <script>`.
- Con un entorno reducido: solo `PATH`, `PATHEXT`, `HOME`, `USERPROFILE`, `SYSTEMROOT`, `WINDIR`, `TEMP`, `TMP`,
  `TMPDIR` y `CI`. Los secretos del entorno de quien ejecuta no llegan; la CLI de control lee su configuración de
  archivos del proyecto o usa valores por defecto.
- Con el tiempo máximo `verification.replay_timeout_seconds`.
- Se ejecutan los argumentos guardados: el *front matter* cambia `"` por `'` y quita los espacios antes de `#`, y
  `close` ejecuta ya esa versión, así que el CI repite exactamente lo mismo.

### En el CI

`agd verify --diff` (el paso `verify --strict --diff` de `engineering-gates.yml`) reproduce, en el árbol del PR, los
`criteria_replay` de los CR que pasan a `archived` como `implemented` en ese PR. Si la CLI de control necesita la
aplicación en marcha, el workflow la levanta antes de ese paso; si no es posible, `"replay_in_ci": false` lo
desactiva (queda la nota `REPLAY_SKIPPED`) y la reproducción solo ocurre al cerrar.

`REPLAY_UNAVAILABLE` no está tolerado en `--strict`. Aparece cuando el mismo PR añade `control_cli` y cierra con
`--replay`: integra antes el cambio de `governance.json` (requiere revisión humana y solo se aplica después del
merge), o cierra ese CR con `--evidence`. Tolerarlo dejaría pasar como reproducible una evidencia que nadie ha
reproducido.

### Por qué es seguro

- Un PR no puede cambiar el prefijo del comando: `control_cli` se lee de la rama base, como `ci.verification_command`.
- Un PR sí elige los argumentos, pero sin shell no puede encadenar otro programa: solo pasa texto a la CLI de
  control. Lo que la CLI hace con ese texto es código del proyecto, revisado como cualquier otro.
- Límite conocido: el PR puede modificar el código de la propia CLI de control, porque vive en el repositorio. Ese
  cambio se ve en el diff y lo revisa un humano; para blindarlo, añade su ruta a `human_only_paths`.

## Mantenimiento

El mapa solo sirve si está al día. Ejecuta `/verificar` (o pide al agente la skill `engineering-verify`):

- **Después de cada CR cerrado como `implemented`:** repasar las entradas de los journeys que tocó.
- **De forma periódica** (por ejemplo, semanal): repetir cada `Driving it`, corregir lo que cambió, añadir los
  journeys nuevos, borrar las entradas de los sustituidos y anotar las trampas nuevas.
- **Cuando `agd verify` muestra `FEATURE_MAP_*`.**

## Qué no hace agd

- No escribe la CLI de control de tu aplicación: la escribe el agente (con la skill) o tú, como código del proyecto.
- No ejecuta la CLI de control por su cuenta: solo los `--replay` registrados al cerrar (y, en el CI, los de los CR
  que cierra el PR). Para tests, linters y build está `ci.verification_command`
  ([governance.md](governance.md#comando-de-verificación-del-proyecto-verify---checks)).
- No comprueba que una `--evidence` de texto sea cierta: `close` es una declaración humana y la evidencia la hace
  auditable. Lo que deba poder comprobarse, va con `--replay`.
- No hace normativo el mapa: no autoriza nada y no manda sobre el baseline.
