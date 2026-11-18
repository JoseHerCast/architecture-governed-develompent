# Métricas del piloto (`agd metrics`)

`agd metrics` responde qué decidir con los datos del piloto: qué componentes pueden trabajar en paralelo, qué reglas
sobran, si los *features* tardan o cuestan más que antes y cuánto esperan por ti. Solo lee datos del repositorio, así
que da lo mismo en todos los clones y en el CI. Nadie tiene que ejecutarlo: el CI lo publica en cada push a la rama
por defecto, y el agente `agd` te dice al empezar cada sesión lo que espera por ti.

## Ruta rápida

1. Trabaja como siempre. Cada cierre de un CR deja su `metrics.json` ([detalle](governance.md#métricas-del-cr-metricsjson)).
2. Haz merge. En el push a `main` o `master`, el job `governance` de `engineering-gates.yml` escribe el informe en el
   resumen del job (pestaña **Summary** de la ejecución en GitHub Actions).
3. Lee solo la sección **Decisions**. Cada línea es una decisión que puedes tomar hoy, o dice cuántos datos faltan.
4. O no leas nada: al abrir una sesión, el agente `agd` te dice en una línea cada decisión pendiente
   ([decisiones al empezar la sesión](#decisiones-al-empezar-la-sesión)). Si no dice nada, no hay nada que decidir.

A mano, en cualquier clon:

```bash
agd metrics                 # últimos 30 días, texto
agd metrics --since 2w      # otro periodo: 12h, 7d, 2w o una fecha (2026-10-01)
agd metrics --markdown      # lo mismo que publica el CI
agd metrics --json          # todas las cifras, para otro programa
agd metrics --pending       # solo lo que espera por ti (lo que ve el agente al empezar); nada si no hay nada
```

Es de solo lectura: el agente `agd` también puede ejecutarlo. La excepción es `agd metrics --baseline`, que escribe la
[línea de partida antes de agd](#antes-de-agd-la-línea-de-partida) y es solo humano.

## Cómo leer las decisiones

Van primero y en orden fijo. Una línea aparece solo si los datos la sostienen.

| Línea | Cuándo aparece | Qué haces |
|---|---|---|
| `not enough data yet (N implemented change requests closed in the period, need M)` | Menos de `trust.min_crs` (3) CR implementados en el periodo | Nada. No hay decisiones de entrega, coste ni calidad con tan pocos datos |
| `days per feature rose 40% vs the previous period (median 2.0 → 2.8)` | El tipo tiene al menos `trust.min_crs` CR en los dos periodos, la mediana cambió un 25 % o más y al menos 1 día | Mira qué CR tardaron más (`agd metrics --json`, `current.delivery`) |
| `cost per feature rose 50% vs the previous period (median $2.00 → $3.00)` | Igual, contando solo CR con coste conocido, y un cambio de al menos $0.10 | Revisa el modelo de cada rol (`agd usage`, `agd models show`) |
| `feature change requests wait for the human longer than they take to build (…)` | Mediana de espera ≥ 1 día y mayor que la de construcción | Aprueba antes, o deja que el agente cierre ([cierre por el agente](governance.md#cierre-por-el-agente)) |
| `N of M met criteria have no replay (…)` | Algún criterio cumplido sin `--replay` | Añade un `--replay` a esos criterios: el agente podrá cerrar y el CI repetirlos |
| `cli: may run in parallel (trust 0.86): …` | Nivel `parallel` | Nada: los subagentes ya pueden ir en paralelo ahí |
| `cli: one subagent at a time (trust 0.60, parallel needs 0.80): …` | Nivel `solo` | Nada urgente; sube la confianza cerrando CR limpios |
| `cli: trust 0.90 but no verification lever: …` | Confianza suficiente sin `verification.control_cli` ni `ci.verification_command` | Define una de las dos claves |
| `tasks: restricted (trust 0.25): …; narrow it (agd garden), and as a last resort consider restricted_components` | Nivel `restricted` | Sigue los pasos de [estrechar un componente](governance.md#estrechar-un-componente) |
| `tasks: trust 0.90 while in restricted_components (…): consider removing it` | Ya no hace falta la restricción | Quítalo de `restricted_components` (edición humana) |
| `trust unknown for web: …` | Menos de `trust.min_crs` CR implementados en el componente | Nada |
| `AR-2: no change after 30 days (…): consider removing it` | Veredicto `no change` de [¿Funcionó la regla?](governance.md#funcionó-la-regla) | Decide si la regla sigue valiendo lo que cuesta |
| `AR-2: more mistakes after it (…): review it or remove it` | Veredicto `worse` | Revísala |
| `AR-2: effective after 30 days (…): keep it` | Veredicto `effective` | Mantenla |
| `tasks: recurring mistakes (garden score 9): suggested correction: contract (…)` | Un hallazgo del jardinero con las señales del repositorio | `agd garden --component tasks` y sigue [de hallazgo a regla](governance.md#de-hallazgo-a-regla-aprobada) |

Si nada cruza un umbral: `no decision needed: nothing crossed a threshold`.

## Decisiones al empezar la sesión

Sin rituales semanales: al empezar una sesión con el agente `agd`, el guard añade a su prompt de sistema las
decisiones que esperan por ti, y el agente te las dice en su primera respuesta, una línea cada una. Nunca actúa sobre
ellas sin ti. Si no hay ninguna, no se añade nada y el agente no menciona el tema.

```text
agd: pending decisions for the human (agd metrics; tell the human one line each, never act on them alone):
- tasks: restricted (trust 0.00): 0 of 3 change requests clean; narrow it (agd garden), …
- AR-1: no change after 23.5 days (score 9 → 9 in tasks): consider removing it
- … and 2 more: run agd metrics
```

**Qué cuenta como pendiente** (un subconjunto de la sección Decisions, en el mismo orden):

| Pendiente | No pendiente (información) |
|---|---|
| Los CR esperan al humano más de lo que tardan en construirse | Tendencias de días y coste |
| Criterios cumplidos sin `--replay` | `not enough data yet` |
| Un componente `restricted`, o en `restricted_components` con confianza suficiente | Un componente que ya era `parallel` al empezar el periodo |
| Un componente que pasó a `parallel` durante el periodo | Niveles `solo` y confianza desconocida |
| Reglas con veredicto `no change` o `worse` | Reglas `effective` |
| Hallazgos del jardinero con puntuación ≥ `garden.min_score` | |

Como mucho 5 líneas: la cabecera y 4 decisiones; si hay más, la última dice cuántas faltan (`agd metrics` las da todas).

**Por qué no frena la sesión**

| Pregunta | Respuesta |
|---|---|
| ¿Cuándo se calcula? | Al cargar el plugin, en un proceso aparte (`agd metrics --pending`), nunca en el bucle de OpenCode |
| ¿Cada cuánto? | Una vez por commit de `HEAD` y día; el resultado queda en `.engineering/local/session-decisions.json` |
| ¿Y si tarda? | Se corta a `runtime.session_decisions_budget_ms` (10 000 ms). La sesión empieza sin el bloque y queda un `guard.error` en `governance.jsonl` |
| ¿Cambia entre mensajes? | No: el bloque se fija por sesión, así la caché de prompts del proveedor sigue sirviendo |
| ¿Cómo lo apago? | `"runtime": { "session_decisions": false }` en `.engineering/governance.json` (edición humana) |

Cada vez que se muestra queda `decisions.shown` en `.engineering/local/governance.jsonl`.

## Antes de agd: la línea de partida

Para saber si agd compensa hace falta algo con qué comparar. `.engineering/baseline-metrics.json` guarda cómo era el
historial de Git **antes** de instalar agd, y `agd metrics` añade la sección **Before agd** con las mismas medidas en
el periodo actual:

```text
Before agd (Git history, 90 days before 2026-08-01 (10 commits) → commits of this period on HEAD; merges excluded)
  commits per week: 0.78 → 1.17
  revert commits: 20% → 0%
  fix commits: 30% → 20%
  files changed per commit (median): 2 → 1
```

| Medida | Cómo se cuenta |
|---|---|
| Commits por semana | Commits sin merges en la ventana, entre sus semanas (si el repositorio es más joven que la ventana, desde su primer commit) |
| Commits de revert | Asunto `Revert "…"`, cuerpo `This reverts commit …` o `revert:` convencional |
| Commits de fix | `fix:` / `fix(alcance):` convencional, o un asunto que empieza por *fix*, *fixes*, *fixed* o *hotfix* |
| Archivos por commit (mediana) | Archivos de `git log --numstat` de cada commit |

**De dónde sale**

- "Antes de agd" termina en el último commit anterior al que añadió `.engineering/governance.json`. Mientras ese
  archivo no está en ningún commit (justo después de `agd init`), en `HEAD`. Los dos casos dan el mismo resultado.
- La ventana son los 90 días que terminan en la fecha de ese commit.
- El lado "ahora" son los commits de `HEAD` en el periodo (`--since`). Si el periodo empieza antes del commit que
  añadió agd, empieza en ese commit: ningún commit anterior a agd cuenta como "ahora", y los commits por semana se
  dividen entre las semanas desde la adopción. El título lo dice: `commits on HEAD since agd was adopted (<fecha>; the
  period starts earlier)`.
- Solo depende de Git: el mismo historial da los mismos bytes en cualquier clon.

**Quién lo escribe**

| Cuándo | Qué pasa |
|---|---|
| `agd init` | Lo escribe solo (sin repositorio Git no escribe nada) |
| `agd upgrade` en un proyecto que no lo tiene | Lo escribe solo |
| `agd metrics --baseline` | Lo escribe si falta; si existe, lo deja y lo dice. `--force` lo recalcula |

Está en `.engineering/` y es solo humano, como el resto de esa carpeta: es la referencia con la que se juzga el
piloto, así que ni el agente ni un comando automático lo reemplazan. `agd metrics --baseline` es un comando humano
por lo mismo (el guard y la configuración de Claude Code se lo niegan al agente con `AGD_HUMAN_COMMAND`). Haz commit
del archivo junto con el resto de la instalación.

Los commits del periodo actual incluyen los de agd (aprobaciones, cierres): cuenta con ellos al comparar commits por
semana.

## Qué significa cada cifra

El periodo es `--since` (30 días por defecto) hasta ahora. Un CR pertenece al periodo por su `closed_at`. El periodo
anterior tiene la misma duración y termina donde empieza este.

| Sección | Cifra | Cómo se calcula | De dónde sale |
|---|---|---|---|
| Delivery | Cerrados | CR archivados en el periodo, por estado y por tipo | `changes/archived/*/change.md` |
| Delivery | Cerrados por el agente | `closed_by: agent` frente al resto | *Front matter* del CR |
| Delivery | Esperando al humano | Mediana de días de `created_at` a `approved_at`; si hubo ventana de diseño, separada en "hasta abrirla" (`created_at` → `design_opened_at`) y "dentro" (`design_opened_at` → `approved_at`). Un CR anterior sin `created_at` (fecha y hora) usa `created` (solo la fecha: medianoche UTC) | *Front matter* del CR |
| Delivery | Construyendo | Mediana de días de `approved_at` a `closed_at` | *Front matter* del CR |
| Cost | Coste y tokens | Mediana y total por tipo, solo de CR implementados con coste conocido. Tokens = `input` + `output` + `reasoning` (sin caché) | `metrics.json` de cada CR |
| Cost | Cobertura | CR con coste conocido frente a CR implementados | `metrics.json` |
| Quality | Criterios con replay | Criterios cumplidos con una entrada `criteria_replay` frente a todos los cumplidos | *Front matter* del CR |
| Quality | Limpios a la primera | La misma definición que la [confianza](governance.md#fórmula): sin criterios dispensados, sin `--ack`, sin revert, sin ejecuciones fallidas del CI | Historia del baseline, Git, `ci-results.json` |
| Quality | Fallos del CI por CR | Ejecuciones fallidas entre los CR que tienen ejecuciones importadas | `.engineering/ci-results.json` |
| Quality | Errores por CR | Media por señal entre los CR cuyo `metrics.json` midió esa señal; una señal sin datos no aparece | `metrics.json` |
| Trend | Periodo anterior → este | Cerrados, limpios a la primera, y por tipo: implementados, mediana de días y de coste | Lo mismo, en los dos periodos |
| Decisions | Confianza y nivel | `trust.*`, ventana propia (`trust.window_days`), no `--since` | Ver [confianza](governance.md#confianza-antes-que-paralelismo) |
| Decisions | Reglas | Todas las reglas que una aceptación añadió, con sus veredictos | Historia del baseline y eventos del repositorio |
| Decisions | Hallazgos | Puntuación del periodo con las señales del repositorio, umbral `garden.min_score` | `agd garden` sin registros locales |

**Lo que falta es `n/a` o "no cost data", nunca 0.** Un CR cerrado en una máquina sin los registros del guard tiene
`cost_usd: null` en su `metrics.json`; el informe lo cuenta como "sin dato" y dice cuántos lo tienen.

## Qué no mide

| No mide | Por qué |
|---|---|
| Coste de CR cerrados sin registros locales | `metrics.json` solo puede contar lo que la máquina del cierre registró |
| Sesiones de otras personas en el mismo CR | `metrics.json` cuenta solo la máquina que cerró |
| Negaciones, restauraciones y errores de modelo fuera de `metrics.json` | Viven en `.engineering/local/` de cada máquina; `agd garden` los muestra en esa máquina |
| Tiempo fuera de las herramientas | La espera se mide entre fechas registradas (crear, abrir ventana, aprobar, cerrar) |
| CR cerrados antes de las métricas por CR | No tienen `metrics.json`: cuentan en entrega y calidad, no en coste |
| Coste, días por CR y calidad antes de agd | Antes de agd no había CR ni registros: **Before agd** compara solo medidas de Git |

## Equivalente manual de cada paso automático

Nada depende de un único servicio: cada paso tiene su comando.

| Paso automático | Quién lo hace | A mano |
|---|---|---|
| Registrar coste y errores de un CR | `agd change close` escribe `metrics.json` | Sin registros locales no hay forma de recuperarlos; el informe los da como `n/a` |
| Importar las ejecuciones del CI de un CR | El cierre, con `gh` | `gh run list --branch <rama> --json databaseId,headBranch,headSha,conclusion,name,createdAt,event > runs.json && agd ci import --file runs.json` |
| Publicar el informe | El workflow, en cada push a la rama por defecto | `agd metrics` (o `--markdown`) en cualquier clon actualizado |
| Calcular confianza y niveles | `agd metrics`, `agd plan`, el guard | `agd garden` (columnas `trust` y `level`) |
| Veredicto de las reglas | `agd metrics` | `agd garden`, sección `Rules` |
| Decirte las decisiones pendientes | El guard, al empezar una sesión de `agd` | `agd metrics --pending` |
| Registrar la línea de partida antes de agd | `agd init`, `agd upgrade` | `agd metrics --baseline` (humano) |

## En el CI

El paso `Metrics summary (default branch)` de `engineering-gates.yml`:

- Corre solo en `push` (a `main` o `master`): es cuando un CR cerrado y su `metrics.json` ya están en la rama por
  defecto. En un PR los datos aún no se han integrado y el informe repetiría el de la rama base.
- Corre aunque un gate anterior haya fallado, pero no si se canceló la ejecución.
- Usa `permissions: contents: read`: el resumen del job no necesita permisos de escritura.
- Nunca hace fallar el job: si `agd metrics` falla, deja un `::warning::` visible y el resumen sin métricas.

Llega a los proyectos con `agd upgrade` ([upgrade.md](upgrade.md#proyectos-instalados-antes-de-agd-metrics)).

## Umbrales

| Umbral | Valor | Dónde se cambia |
|---|---|---|
| CR mínimos para decidir (periodo, tipo, confianza) | `trust.min_crs` (3) | `.engineering/governance.json` |
| Cambio mínimo de una tendencia | 25 % y, además, 1 día o $0.10 | Fijo en agd |
| Confianza para `parallel` y `solo` | `trust.parallel_min` (0.8), `trust.solo_min` (0.5) | `.engineering/governance.json` |
| Hallazgo del jardinero | `garden.min_score` (5) | `.engineering/governance.json` |
| Decisiones pendientes al empezar la sesión | `runtime.session_decisions` (true), `runtime.session_decisions_budget_ms` (10000) | `.engineering/governance.json` |
| Ventana de la línea de partida | 90 días | Fijo en agd |
| Veredicto de una regla | `garden.rule_window_days`, `rule_min_days`, `rule_min_events` | `.engineering/governance.json` |

Términos: [glossary.md](glossary.md#medición-y-corrección).
