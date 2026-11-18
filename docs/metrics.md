# Métricas del piloto (`agd metrics`)

`agd metrics` responde qué decidir con los datos del piloto: qué componentes pueden trabajar en paralelo, qué reglas
sobran, si los *features* tardan o cuestan más que antes y cuánto esperan por ti. Solo lee datos del repositorio, así
que da lo mismo en todos los clones y en el CI. Nadie tiene que ejecutarlo: el CI lo publica en cada push a la rama
por defecto.

## Ruta rápida

1. Trabaja como siempre. Cada cierre de un CR deja su `metrics.json` ([detalle](governance.md#métricas-del-cr-metricsjson)).
2. Haz merge. En el push a `main` o `master`, el job `governance` de `engineering-gates.yml` escribe el informe en el
   resumen del job (pestaña **Summary** de la ejecución en GitHub Actions).
3. Lee solo la sección **Decisions**. Cada línea es una decisión que puedes tomar hoy, o dice cuántos datos faltan.

A mano, en cualquier clon:

```bash
agd metrics                 # últimos 30 días, texto
agd metrics --since 2w      # otro periodo: 12h, 7d, 2w o una fecha (2026-10-01)
agd metrics --markdown      # lo mismo que publica el CI
agd metrics --json          # todas las cifras, para otro programa
```

Es de solo lectura: el agente `agd` también puede ejecutarlo.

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

## Qué significa cada cifra

El periodo es `--since` (30 días por defecto) hasta ahora. Un CR pertenece al periodo por su `closed_at`. El periodo
anterior tiene la misma duración y termina donde empieza este.

| Sección | Cifra | Cómo se calcula | De dónde sale |
|---|---|---|---|
| Delivery | Cerrados | CR archivados en el periodo, por estado y por tipo | `changes/archived/*/change.md` |
| Delivery | Cerrados por el agente | `closed_by: agent` frente al resto | *Front matter* del CR |
| Delivery | Esperando al humano | Mediana de días de `created` a `approved_at`; si hubo ventana de diseño, separada en "hasta abrirla" (`created` → `design_opened_at`) y "dentro" (`design_opened_at` → `approved_at`) | *Front matter* del CR |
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

## Equivalente manual de cada paso automático

Nada depende de un único servicio: cada paso tiene su comando.

| Paso automático | Quién lo hace | A mano |
|---|---|---|
| Registrar coste y errores de un CR | `agd change close` escribe `metrics.json` | Sin registros locales no hay forma de recuperarlos; el informe los da como `n/a` |
| Importar las ejecuciones del CI de un CR | El cierre, con `gh` | `gh run list --branch <rama> --json databaseId,headBranch,headSha,conclusion,name,createdAt,event > runs.json && agd ci import --file runs.json` |
| Publicar el informe | El workflow, en cada push a la rama por defecto | `agd metrics` (o `--markdown`) en cualquier clon actualizado |
| Calcular confianza y niveles | `agd metrics`, `agd plan`, el guard | `agd garden` (columnas `trust` y `level`) |
| Veredicto de las reglas | `agd metrics` | `agd garden`, sección `Rules` |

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
| Veredicto de una regla | `garden.rule_window_days`, `rule_min_days`, `rule_min_events` | `.engineering/governance.json` |

Términos: [glossary.md](glossary.md#medición-y-corrección).
