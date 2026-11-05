# Trabajar desde OpenCode

Todo el día a día ocurre dentro de OpenCode. La terminal solo hace falta para instalar o actualizar la
máquina (`./bootstrap/install.sh`, `agd update`), y aun eso puedes lanzarlo desde OpenCode con `!`.

## Tres formas de interactuar

| Forma | Cómo | Para qué |
|---|---|---|
| **Conversación** | Escribes normal; **Tab** cambia de agente | Diseñar con `agd-analyst` / `agd-architect`, implementar con `gentle-orchestrator` |
| **Comandos `/`** | `/implementar …`, `/disenar …` | Lanzan cada flujo con el agente correcto y las instrucciones correctas |
| **Modo shell `!`** | `!` al inicio del mensaje, luego el comando | Lo que **solo tú** puedes hacer: aprobar, rechazar, cerrar, actualizar |

Los agentes ejecutan solos los comandos de consulta (`agd preflight`, `agd context`, `agd verify`, `agd change new`…);
tú no tienes que escribirlos. Lo que se ejecuta con `!` lo ejecutas tú, sin pasar por ningún agente: por eso las
aprobaciones van por ahí, y el guard impide que un agente las ejecute (ni directamente, ni escondidas en otro comando).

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
| `/estado` | el actual | Baseline, CRs, pendientes tuyos y uso de modelos |
| `/modelos` | (menú, sin agente) | Elegir el modelo de cada rol de Gentle AI y de BMAD, asignar roles, modo y auxiliares; se aplica al momento |

Además siguen disponibles los de BMAD (`/bmad-prd`, `/bmad-architecture`…) y los de Gentle AI.

## Lo que haces tú con `!`

```text
!agd change approve CR-0007          aceptar un diseño (sube la versión del baseline)
!agd change reject CR-0007 --reason "…"
!agd change close CR-0007            cerrar cuando la implementación terminó
!agd status                          estado rápido
!agd docs                            qué documentación corresponde al proyecto ahora
!agd routing report --since 7d       qué modelo corrió en cada fase
!agd usage --since 7d                tokens y costo por modelo
!agd limits                          límites de 5 h, semanal y mensual por proveedor
!agd models profile ahorra-claude     cambiar de perfil de modelos
!agd models check                    ¿están disponibles los modelos de la política?
!agd update --check                  ¿hay versiones nuevas del stack?
```

`agd` queda en tu `PATH` con `./bootstrap/install.sh` (lanzador en `~/.local/bin`, o `%LOCALAPPDATA%\Programs\agd\bin`
en Windows). Si no, usa `!node .engineering/agd/agd.mjs …`.

## Un día normal

```text
/disenar  enriquecer alertas con threat intel antes del triage
  → el analista abre CR-0007, actualiza el PRD y las historias con BMAD y te dice qué revisar
/arquitectura  CR-0007: dónde vive el enriquecimiento
  → el arquitecto actualiza el spine, escribe ADR-0004 y la regla AR-3 en rules.json
/aprobar CR-0007
  → resumen para decidir
!agd change approve CR-0007
  (commit y PR del diseño; tras el merge)
/implementar CR-0007
  → Gentle AI hace el preflight, implementa con los modelos de cada rol y respeta AR-3
!agd change close CR-0007
```

Si durante `/implementar` Gentle AI descubre que necesita otro diseño, no lo cambia: abre un CR, te explica por qué y
te sugiere `/arquitectura` o `/disenar`.

## Qué te protege mientras trabajas así

- **Preflight obligatorio:** un agente de implementación no puede editar ningún archivo hasta que se ejecutó
  `agd preflight` en su sesión (los subagentes lo heredan de la sesión que los delegó). Si lo intenta, recibe el mensaje
  `AGD_PREFLIGHT_REQUIRED` con el comando exacto a ejecutar.
- **Reglas de arquitectura en cada edición:** si una edición introduce un import prohibido por `docs/architecture/rules.json`,
  se bloquea antes de escribirse, con la regla y el ADR que rompe (`AGD_ARCHITECTURE_VIOLATION`).
- **El baseline solo lo cambian los agentes de diseño**, y lo acepta solo un humano.
- **Cada agente en el modelo de su rol**, con registro en `!agd routing report`.
- **Límites en la barra lateral:** la sección "Límites" muestra, por proveedor, barras de 0 a 100 % para la ventana de
  5 horas y la semanal, leídas de las respuestas de Claude y ChatGPT ([detalle](model-routing.md)).
- **Consumo en la barra lateral:** la sección "Consumo" muestra los tokens (entrada, salida, caché) y el costo por modelo
  de la sesión y sus subagentes, más el total del proyecto hoy y en 7 días. Se actualiza después de cada respuesta.

Todo queda registrado en `.engineering/local/` (`routing.jsonl`, `usage.jsonl`, `governance.jsonl`, `preflight.json`).
