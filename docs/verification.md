# Verificar contra la aplicación

agd comprueba que el código respeta el diseño. Esta guía añade la otra mitad: que un agente demuestre que la
aplicación **funciona**, recorriéndola como un usuario. Hacen falta tres piezas: una CLI de control que el proyecto
escribe, un mapa de funcionalidades con una entrada por *user journey* (`UJ-n`), y la evidencia por criterio al cerrar
el CR.

## Ruta rápida

1. En OpenCode: `/verificar`. El agente crea la CLI de control (si no existe) y te pide añadir su comando a
   `.engineering/governance.json`, que solo editas tú:

   ```json
   "verification": { "control_cli": "node tools/control-app.mjs" }
   ```

2. `/verificar` otra vez: el agente escribe una entrada del mapa por cada `UJ-n` aceptado, en
   `docs/verification/features/`, hasta que `agd verify` no muestra avisos `FEATURE_MAP_*`.
3. Desde entonces, `agd plan CR-XXXX` trae la receta de cada criterio y el agente termina con el comando de cierre
   con evidencia, que escribes tú:

   ```text
   !agd change close CR-0007 --met AC-1,AC-2 --evidence "AC-1=node tools/control-app.mjs send 'triage 42' --json: incident INC-7 created" --evidence "AC-2=tests/triage.test.mjs: 6 passed"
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
| `require_evidence` | `false` | `true`: `agd change close` exige evidencia por criterio cumplido (`CR_EVIDENCE_MISSING`) |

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
Close command for the user (one --evidence per met criterion; --reason for a waived one): agd change close CR-0002 --met AC-1,AC-2 --evidence "AC-n=<command or file>: <result>"
```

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
| `--evidence` (se repite) | `"AC-1=<comando o archivo>: <resultado>"`, solo criterios cumplidos | `criteria_evidence` |
| `--reason` (se repite) | `"AC-3=<por qué no se entregó>"`, solo criterios dispensados; sin `AC-n=`, vale para todos los dispensados | `criteria_waived_reasons` |

```text
!agd change close CR-0007 --met AC-1,AC-2 --waived AC-3 \
  --evidence "AC-1=node tools/control-app.mjs send 'triage 42' --json: incident INC-7 created" \
  --evidence "AC-2=tests/triage/duplicates.test.mjs: 6 passed" --reason "AC-3=needs the production feed"
```

- Sin `require_evidence` (por defecto), la evidencia es opcional y se guarda si se da. `agd garden` lo recuerda con
  una nota: los criterios se cierran sin evidencia registrada. La puntuación no cambia.
- Con `"verification": { "require_evidence": true }`, falta una evidencia o una razón y el cierre falla con
  `CR_EVIDENCE_MISSING`, que da la opción exacta que falta.
- El agente termina su informe con el comando de cierre completo, con la evidencia, para que lo escribas tú.

## Mantenimiento

El mapa solo sirve si está al día. Ejecuta `/verificar` (o pide al agente la skill `engineering-verify`):

- **Después de cada CR cerrado como `implemented`:** repasar las entradas de los journeys que tocó.
- **De forma periódica** (por ejemplo, semanal): repetir cada `Driving it`, corregir lo que cambió, añadir los
  journeys nuevos, borrar las entradas de los sustituidos y anotar las trampas nuevas.
- **Cuando `agd verify` muestra `FEATURE_MAP_*`.**

## Qué no hace agd

- No escribe la CLI de control de tu aplicación: la escribe el agente (con la skill) o tú, como código del proyecto.
- No ejecuta la CLI ni la aplicación: ni en `verify`, ni en el CI, ni al cerrar. Para eso está
  `ci.verification_command` ([governance.md](governance.md#comando-de-verificación-del-proyecto-verify---checks)).
- No comprueba que la evidencia sea cierta: `close` es una declaración humana; la evidencia la hace auditable.
- No hace normativo el mapa: no autoriza nada y no manda sobre el baseline.
