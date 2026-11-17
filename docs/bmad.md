# BMAD Method: el motor de diseño

agd integra **BMAD Method 6.12.4** como el motor con el que se diseña el baseline: brief de producto, PRD, UX,
arquitectura, épicas e historias. **BMAD escribe directamente la documentación normativa** (`docs/design/`) cuando lo
ejecutan los agentes de diseño. La implementación (Gentle AI ODD) la lee y la respeta, pero no puede cambiarla.

## Qué hace agd con BMAD

`agd init` (o `agd bmad install` en un proyecto ya gobernado) ejecuta el instalador oficial con la versión fijada y:

1. **Hace de `docs/design/` la carpeta de planificación de BMAD** (`planning_artifacts`). Lo que BMAD produce es el baseline.
2. **Fija una ubicación por documento** en lugar de las carpetas fechadas por ejecución que BMAD usa por defecto:

   | Documento | Ruta | Skill |
   |---|---|---|
   | Brief | `docs/design/brief/` | `bmad-product-brief` |
   | PRD (`FR-N`, `NFR-N`, `UJ-N`) | `docs/design/prd/prd.md` | `bmad-prd` |
   | UX | `docs/design/ux/` | `bmad-ux` |
   | Spine de arquitectura | `docs/design/architecture/` | `bmad-architecture` |
   | Épicas e historias | `docs/design/epics.md` | `bmad-create-epics-and-stories` |

   Así una actualización edita el mismo documento: no se acumulan versiones. El historial está en Git y en los CRs.
3. **Inyecta las reglas del baseline en cada skill de diseño** (`persistent_facts`). Llegan a los cinco workflows que
   agd sobrescribe (`bmad-product-brief`, `bmad-prd`, `bmad-ux`, `bmad-architecture`,
   `bmad-create-epics-and-stories`), no a las demás skills:

   | Hecho inyectado | Para qué |
   |---|---|
   | La política de ingeniería (`.engineering/policy/engineering-policy.md`) | Las mismas reglas que los demás agentes |
   | "Actualiza en su lugar; nunca una copia fechada" | Un documento, una ubicación |
   | "Todo cambio pertenece a un CR; lo acepta un humano con `agd change approve`" | BMAD no aprueba |
   | "IDs estables; *supersede* en vez de renumerar" | El registro de IDs |
   | Las rutas fijas de cada documento, y que las reglas de negocio van en `docs/product/business-rules.md` | Que agd encuentre cada documento donde lo espera |
   | Los identificadores que agd registra (`FR-N`, `BR-N`, `NFR-N`, `CT-N`, `UJ-N`, `AD-N`, `ADR-NNNN`), sin ceros a la izquierda (`FR-1`, no `FR-001`), en un título o una viñeta en negrita | Que el índice los lea |
   | Las historias conservan la numeración `Story N.M` de BMAD y citan los `FR` que implementan | Las historias no son IDs registrados |
   | Todo workflow termina dentro de agd: `agd verify`, y pedir al usuario `!agd change digest` y `!agd change approve` | El paso de cierre |
   | Nunca declarar el trabajo "ready for development" ni derivar a skills de implementación | La implementación empieza con `agd plan` de un CR aprobado, fuera de BMAD |
4. Todo esto vive en los **overrides de equipo de BMAD** (`_bmad/custom/*.toml`), que su instalador nunca toca; agd los
   reescribe en cada `bmad install`, `agd upgrade` y `agd update`. Lo tuyo fuera del bloque `# agd:begin … # agd:end` se conserva.
5. **Quita las 11 skills de ejecución** (y sus comandos): `bmad-agent-dev`, `bmad-build`, `bmad-build-auto`, `bmad-code-review`,
   `bmad-correct-course`, `bmad-sprint-planning`, `bmad-qa-generate-e2e-tests`, `bmad-retrospective`, `bmad-walkthrough`,
   `bmad-spec`, `bmad-project-context`. Motivo verificado: OpenCode carga `.agents/skills` y el registro de Gentle AI las
   indexa; con ellas el orquestador podría implementar por la vía de BMAD en lugar de ODD. Lista en
   `.engineering/governance.json` → `bmad.excluded_skills`.

Quedan 18 skills: `bmad-help`, `bmad-forge-idea`, `bmad-brainstorming`, `bmad-deep-recon`, `bmad-product-brief`, `bmad-prfaq`,
`bmad-prd`, `bmad-ux`, `bmad-architecture`, `bmad-create-epics-and-stories`, `bmad-review`, `bmad-party-mode`,
`bmad-advanced-elicitation`, `bmad-customize` y las personas `bmad-agent-analyst`, `bmad-agent-pm`, `bmad-agent-architect`,
`bmad-agent-ux-designer`.

## Con qué modelo trabaja

BMAD no tiene un modelo propio por skill: sus skills usan el modelo del agente que las ejecuta. Con `agd` dentro de la
ventana de diseño es su rol de diseño (`design_window_role`, por defecto `architecture`); con los agentes separados,
el rol de `agd-analyst` (producto y requisitos) o el de `agd-architect` (arquitectura). Se cambia en `/modelos` (o en
`.engineering/models.json`). Detalle: [model-routing.md](model-routing.md#modelo-de-diseño-mientras-hay-una-ventana-abierta).

## Requisito: `uv`

Las skills de BMAD ejecutan sus scripts de Python con `uv` (resuelven su configuración antes de empezar). Sin `uv` en
el `PATH`, los workflows de BMAD (PRD, UX, arquitectura, historias) fallan al arrancar. `agd doctor` lo comprueba en
los proyectos con BMAD instalado (comprobación `uv`). Instalación: <https://docs.astral.sh/uv/>.

## Quién puede usarlo para escribir

Las skills de BMAD escriben con los permisos del agente que las invoca:

- Con **`agd`** mientras tú mantienes abierta la ventana de diseño de un CR (`!agd change design CR-XXXX`): puede
  escribir `docs/`. Es el camino por defecto.
- Con **`agd-analyst`** o **`agd-architect`** (sesión de diseño explícita, para quien quiere un modelo por fase):
  pueden escribir `docs/`.
- Con cualquier agente de Gentle AI: OpenCode y el guard niegan la escritura en `docs/`. Si la implementación descubre que
  hace falta otro diseño, abre un CR y te pide abrir su ventana de diseño.

Los cambios de diseño se aceptan con `agd change approve CR-XXXX` (humano), que valida el baseline, sube su versión y
registra la huella de cada archivo; el CI rechaza ediciones posteriores a esa aprobación.

## Comandos

| Comando | Quién |
|---|---|
| `agd bmad status` | cualquiera (incluidos agentes) |
| `agd bmad import <CR> [--from <dir>]` | agentes / humano (adjunta material de trabajo, p. ej. investigación en `_bmad-output/`, como evidencia del CR) |
| `agd bmad install [--force] [--dry-run] [--no-skill-registry]` | humano (al terminar ejecuta `gentle-ai skill-registry refresh`, salvo con esa opción) |
| `agd bmad prune` | humano |
| `agd update bmad-method --all-projects` | humano (actualiza la versión fijada y todos los proyectos) |

## Ajustes

En `.engineering/governance.json` → `bmad`: `enabled`, `modules`, `tools` (agrega `"claude-code"` si usas Claude Code
directamente para la fase de arquitectura), `design_folder` (`docs/design`), `output_folder` (trabajo no normativo),
idiomas (`communication_language`: Spanish, `document_output_language`: English) y `excluded_skills`. Después:
`agd bmad install --force`. Para no usar BMAD: `agd init --no-bmad` (se siembran plantillas de requisitos y arquitectura escritas a mano).

`_bmad/` (configuración y manifiesto de BMAD) y `.agents/skills/bmad-*` se versionan en Git, para que todas las máquinas
tengan el mismo BMAD sin reinstalar.

## Verificado

Con BMAD 6.12.4 real (2026-11-05): instalación desde `agd init`, poda (18 skills), y los propios resolvers de BMAD
(`_bmad/scripts/resolve_config.py` y `resolve_customization.py`) confirman `planning_artifacts = docs/design`, las rutas
fijas de PRD/UX/arquitectura, los `persistent_facts` y los idiomas. En OpenCode 2.2.5 con Gentle AI 4.3.1, la última regla
de edición sobre `docs/**` es `allow` para `agd-analyst`/`agd-architect` y `deny` para el revisor y todos los agentes de
Gentle AI. Actualización 6.12.4 ⇄ 6.12.3 con `agd update`.
No verificado: sesiones reales de las skills de BMAD con modelos comerciales.
