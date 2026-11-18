# Trabajar desde OpenCode

Todo el día a día ocurre dentro de OpenCode. La terminal solo hace falta para instalar o actualizar la
máquina (`./bootstrap/install.sh`, `agd update`), y aun eso puedes lanzarlo desde OpenCode con `!`.

## Tres formas de interactuar

| Forma | Cómo | Para qué |
|---|---|---|
| **Conversación** | Escribes normal con `agd`, el agente por defecto; **Tab** cambia de agente si lo prefieres | Todo el flujo en un chat: consultar, diseñar (con la ventana abierta) e implementar |
| **Comandos `/`** | `/implementar …`, `/disenar …` | Lanzan cada flujo con el agente correcto y las instrucciones correctas |
| **Modo shell `!`** | `!` al inicio del mensaje, luego el comando | Lo que **solo tú** puedes hacer: aprobar, rechazar, cerrar, actualizar |

Los agentes ejecutan solos los comandos de consulta (`agd preflight`, `agd context`, `agd verify`, `agd change new`,
`agd change digest`, `agd plan`…);
tú no tienes que escribirlos. Lo que se ejecuta con `!` lo ejecutas tú, sin pasar por ningún agente: por eso las
aprobaciones van por ahí, y el guard impide que un agente las ejecute (ni directamente, ni escondidas en otro comando).

## Un solo agente: `agd`

`.opencode/opencode.jsonc` declara `default_agent: "agd"`. En el mismo chat, `agd`:

1. Ejecuta `agd preflight` y clasifica la petición: pregunta, *patch*, trabajo autorizado por un CR, diseño necesario
   o conflicto.
2. Si hace falta rediseñar, explica en pocas líneas qué cambia en el baseline y por qué, crea el CR con su alcance
   (`--scope`) y sus criterios de aceptación, y te pide elegir: abrir la ventana de diseño con
   `!agd change design CR-0007` o seguir explorando la idea. Luego espera.
3. Con la ventana abierta, diseña en el mismo chat con las skills de BMAD, te pregunta lo que falte (una cosa a la vez),
   ejecuta `agd verify` y `agd change digest CR-0007`, y te pide revisar el digest y aprobar con
   `!agd change approve CR-0007`. Si el digest lista puntos de atención, te los nombra: la aprobación necesita
   `--ack`, y esa decisión es tuya. Sin ventana no puede editar `docs/`.
4. Tras la aprobación hace primero el commit de aprobación (`docs/`, el CR y `baseline.json`). Después ejecuta
   `agd plan CR-0007` (la orden de trabajo), implementa con Gentle AI ODD (delega en sus subagentes, que reciben esa
   orden de trabajo) y firma los commits con `Change-Request: CR-0007`. Delega en paralelo solo si la orden de trabajo
   dice `Parallel delegation: allowed`; si no, un subagente cada vez (el guard niega el segundo simultáneo con
   `AGD_PARALLEL_NOT_TRUSTED`).
5. Termina con el resultado por criterio. Si cada criterio tiene un `--replay` que pasa, cierra el CR él mismo
   (`change close CR-0007 --by agent …`) después del commit de la implementación, y hace el commit del cierre
   ([cierre por el agente](governance.md#cierre-por-el-agente)). Si no, te da el comando exacto para que lo escribas
   tú: `!agd change close CR-0007 --met AC-1,AC-2 --waived AC-3`. El cierre es el último commit de la rama.

Todo ocurre en una rama corta por CR (`cr/CR-0007-…`) que termina en un PR; el orden, dicho una vez, está en
[workflow.md](workflow.md#la-rama-de-un-change-request).

`agd` nunca abre la ventana ni aprueba: esos pasos los escribes tú con `!`. `agd-analyst` y `agd-architect` siguen
disponibles (Tab o `/disenar`, `/arquitectura`), pero solo tienen sentido si quieres un modelo concreto para cada
fase; nunca son una forma de evitar la ventana. Mientras la ventana está abierta, `agd` usa el modelo del rol de
diseño (`design_window_role` en `models.json`). Detalle de la ventana y sus límites:
[governance.md](governance.md#ventana-de-diseño).

## Comandos `/` del proyecto

| Comando | Agente | Qué hace |
|---|---|---|
| `/bootstrap <contexto>` | `agd-analyst` | Diseño inicial del proyecto con BMAD: brief, PRD, reglas, UX e historias |
| `/disenar <petición>` | `agd-analyst` | Cambiar requisitos, reglas de negocio, UX o historias, dentro de un change request |
| `/arquitectura <petición>` | `agd-architect` | Diseñar o rediseñar la arquitectura: spine, ADR, componentes, contratos y reglas ejecutables |
| `/documentacion` | `agd-architect` | Qué documentación necesita el proyecto ahora (tamaño y riesgo), qué basta y qué falta |
| `/revisar CR-0007` | `agd-reviewer` | Revisión independiente con otro modelo; escribe `review.md` |
| `/aprobar CR-0007` | `agd-reviewer` | Prepara tu decisión: qué cambia, riesgos, verificaciones y el comando exacto |
| `/implementar CR-0007` o `/implementar <bug>` | `gentle-orchestrator` | Implementación ODD con preflight obligatorio y respeto del diseño |
| `/verificar [CR-0007]` | `agd` | Verificar contra la aplicación en ejecución: crea la CLI de control si falta, mantiene el mapa de funcionalidades y, con un CR, prueba cada criterio y te da el cierre con evidencia ([verification.md](verification.md)) |
| `/estado` | el actual | Baseline, CRs, pendientes tuyos y uso de modelos |
| `/modelos` | (menú, sin agente) | Elegir el modelo de cada rol de Gentle AI y de BMAD, asignar roles, modo y auxiliares; se aplica al momento |

Además siguen disponibles los de BMAD (`/bmad-prd`, `/bmad-architecture`…) y los de Gentle AI.

## Lo que haces tú con `!`

```text
!agd change design CR-0007           abrir la ventana de diseño de un CR (agd puede editar docs/)
!agd change design --close           cerrarla sin aprobar
!agd change digest CR-0007           qué aceptaría la aprobación: IDs, reglas, archivos y puntos de atención
!agd change diff CR-0007             el texto detrás del digest: diff de los archivos que se aceptarían
!agd change approve CR-0007          aceptar un diseño (sube la versión del baseline y cierra la ventana)
!agd change approve CR-0007 --ack    aceptarlo cuando el digest lista puntos de atención (APPROVAL_NEEDS_ACK)
!agd change reject CR-0007 --reason "…"    rechazar un CR aún no aprobado
!agd plan CR-0007                    orden de trabajo del CR aprobado: alcance, criterios, reglas, verificaciones
!agd verify --checks                 ejecutar el comando de verificación del proyecto (tests), si está definido
!agd change close CR-0007 --met all  cerrar cuando la implementación terminó: todos los criterios cumplidos
!agd change close CR-0007 --met AC-1 --waived AC-2 --reason "AC-2=…"    cerrar con un criterio dispensado y su razón
!agd change close CR-0007 --met all --evidence "AC-1=<comando>: <resultado>"    cerrar con la evidencia de cada criterio
!agd change close CR-0007 --met all --replay "AC-1=<argumentos>"    evidencia reproducible: ejecuta la CLI de control antes de cerrar
!agd status                          estado rápido
!agd docs                            qué documentación corresponde al proyecto ahora
!agd garden --since 30d              dónde fallan los agentes, por componente, y qué corrección sugiere
!agd routing report --since 7d       qué modelo corrió en cada fase
!agd usage --since 7d                tokens y costo por modelo
!agd limits                          límites de 5 h, semanal y mensual por proveedor
!agd models profile ahorra-claude     cambiar de perfil de modelos
!agd models check                    ¿están disponibles los modelos de la política?
!agd update --check                  ¿hay versiones nuevas del stack?
```

`agd change digest`, `agd change diff`, `agd plan`, `agd garden` y `agd verify` son de solo lectura: también los
ejecutan los agentes. El resto de los comandos `agd change …` de la lista son solo tuyos. La referencia completa de comandos y
opciones es `agd help`.

`agd` queda en tu `PATH` con `./bootstrap/install.sh` (lanzador en `~/.local/bin`, o `%LOCALAPPDATA%\Programs\agd\bin`
en Windows). Si no, usa `!node .engineering/agd/agd.mjs …`.

## Un día normal

Con el agente `agd` (por defecto), todo en un chat:

```text
enriquecer alertas con threat intel antes del triage
  → agd hace el preflight: es diseño nuevo. Abre CR-0007 con su alcance (--scope) y sus criterios
    (--criteria), explica qué cambia y te pide abrir la ventana
!git checkout -b cr/CR-0007-enrichment
!agd change design CR-0007
  → agd actualiza el PRD, las historias, el spine, ADR-0004 y la regla AR-3 con BMAD; ejecuta agd verify
    y agd change digest CR-0007, y te pide aprobar
/aprobar CR-0007                     (opcional: resumen para decidir)
!agd change digest CR-0007           (qué vas a aceptar)
!agd change diff CR-0007             (su texto)
!agd change approve CR-0007          (con --ack si el digest lista puntos de atención)
  → agd hace el commit de aprobación (docs + CR + baseline.json), ejecuta agd plan CR-0007 e implementa
    con Gentle AI en la misma rama, dentro del alcance del CR, con "Change-Request: CR-0007", y respeta
    AR-3; informa del resultado por criterio
!agd verify --checks                 (los tests del proyecto, si definiste ci.verification_command)
/verificar CR-0007                   (opcional, con CLI de control: prueba cada criterio contra la aplicación)
!agd change close CR-0007 --met all --evidence "AC-1=…"   (último commit de la rama; después, el PR)
```

Con agentes de diseño separados (solo si quieres un modelo concreto por fase):

```text
/disenar  enriquecer alertas con threat intel antes del triage
  → el analista abre CR-0007, actualiza el PRD y las historias con BMAD y te dice qué revisar
/arquitectura  CR-0007: dónde vive el enriquecimiento
  → el arquitecto actualiza el spine, escribe ADR-0004 y la regla AR-3 en rules.json
!agd change digest CR-0007
!agd change approve CR-0007
/implementar CR-0007
!agd change close CR-0007 --met all
```

Si durante `/implementar` Gentle AI descubre que necesita otro diseño, no lo cambia: abre un CR, te explica por qué y
te sugiere abrir su ventana de diseño (o `/arquitectura`, `/disenar`).

## Rutina del jardinero

Una vez por semana (o al cerrar cada CR), pide al agente `agd`:

```text
ejecuta agd garden --since 30d y resume los hallazgos
  → agd ejecuta el comando (es de solo lectura), te muestra los componentes que superan el umbral, la evidencia
    y el peldaño sugerido; si lo pides, abre el CR con el comando "next" del hallazgo
!agd change design CR-XXXX           (tú decides si la regla entra)
```

Las negaciones y restauraciones del guard solo cuentan en la máquina donde ocurrieron (`.engineering/local/` no se
versiona). Detalle de señales, puntuación y escalera: [governance.md](governance.md#del-error-a-la-regla).

## Rutina de verificación

Con CLI de control (`verification.control_cli`), después de cada CR cerrado y una vez por semana:

```text
/verificar
  → agd repite la receta "Driving it" de cada entrada del mapa de funcionalidades, corrige lo que cambió,
    añade los journeys nuevos y borra los sustituidos; ejecuta agd verify hasta que no quedan avisos FEATURE_MAP_*
```

El mapa no es parte del baseline: no hace falta ventana de diseño. Si `.engineering/governance.json` necesita un
cambio (registrar la CLI), `agd` te da el JSON y lo editas tú. Detalle: [verification.md](verification.md).

## Qué te protege mientras trabajas así

- **Decisiones pendientes al empezar:** en cada sesión del agente `agd`, el guard añade a su prompt de sistema lo que
  espera por ti (`agd metrics --pending`: reglas sin efecto, componentes restringidos o que pasaron a paralelo,
  hallazgos del jardinero, criterios sin replay, esperas). El agente te lo dice en una línea por decisión y nunca
  actúa sobre ello sin ti; si no hay nada, no dice nada. Se calcula aparte, una vez por commit y día, con un límite de
  tiempo ([detalle](metrics.md#decisiones-al-empezar-la-sesión)).
- **Preflight obligatorio:** un agente de implementación no puede editar ningún archivo hasta que se ejecutó
  `agd preflight` con una petición real en su sesión (los subagentes lo heredan de la sesión que los delegó); vale
  4 horas. Si lo intenta, recibe el mensaje `AGD_PREFLIGHT_REQUIRED` con el comando exacto a ejecutar.
- **Los comandos de shell no pueden tocar lo protegido:** si un comando de un agente cambia `docs/` fuera de la
  ventana, o una ruta solo humana, el guard lo deshace y se lo dice al agente (`AGD_SHELL_PROTECTED`); lo descartado
  queda en `.engineering/local/reverted/`.
- **El texto sin aprobar va etiquetado:** `agd context` y `agd preflight` marcan como `UNAPPROVED` lo que difiere del
  baseline aceptado.
- **Reglas de arquitectura en cada edición:** si una edición introduce un import prohibido por `docs/architecture/rules.json`,
  se bloquea antes de escribirse, con la regla y el ADR que rompe (`AGD_ARCHITECTURE_VIOLATION`).
- **El baseline solo cambia dentro de una ventana de diseño que abres tú** (o con los agentes de diseño), y lo acepta solo un humano.
- **La aprobación es informada:** el digest muestra qué cambia, y reescribir un ítem aceptado o debilitar una regla
  exige que repitas la aprobación con `--ack`.
- **El código queda dentro del alcance del CR:** cada subagente recibe la orden de trabajo del CR aprobado, y el CI
  rechaza código fuera de su `scope` (`IMPLEMENTATION_OUT_OF_SCOPE`).
- **Confianza antes que paralelismo:** donde el CR toca un componente por debajo del nivel `parallel`, los subagentes
  trabajan de uno en uno (`AGD_PARALLEL_NOT_TRUSTED`); en uno `restricted`, además, en pasos pequeños que revisas tú
  ([detalle](governance.md#confianza-antes-que-paralelismo)).
- **Cada agente en el modelo de su rol**, con registro en `!agd routing report`.
- **Límites en la barra lateral:** la sección "Límites" muestra, por proveedor, barras de 0 a 100 % para la ventana de
  5 horas y la semanal, leídas de las respuestas de Claude y ChatGPT ([detalle](model-routing.md)).
- **Consumo en la barra lateral:** la sección "Consumo" muestra los tokens (entrada, salida, caché) y el costo por modelo
  de la sesión y sus subagentes, más el total del proyecto hoy y en 7 días. Se actualiza después de cada respuesta.

Todo queda registrado en `.engineering/local/` (`routing.jsonl`, `usage.jsonl`, `governance.jsonl`, `preflight.json`).
