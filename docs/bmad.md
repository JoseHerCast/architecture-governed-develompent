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
3. **Inyecta las reglas del baseline en cada skill de diseño** (`persistent_facts`): la política de ingeniería, "actualiza
   en su lugar", "todo cambio pertenece a un CR" y "IDs estables, *supersede* en vez de renumerar".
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

## Quién puede usarlo para escribir

Las skills de BMAD escriben con los permisos del agente que las invoca:

También usan el modelo de ese agente: configúralo en `.engineering/models.json` del proyecto gobernado,
mediante `agents` y `roles`. No se configura un modelo independiente por skill de BMAD en esta integración.
Consulta [model-routing.md](model-routing.md) para verificar la asignación y su precedencia.

- Con **`agd-analyst`** o **`agd-architect`** (sesión de diseño explícita): pueden escribir `docs/`.
- Con cualquier agente de Gentle AI: OpenCode y el guard niegan la escritura en `docs/`. Si la implementación descubre que
  hace falta otro diseño, abre un CR y te pasa el turno a un agente de diseño.

Los cambios de diseño se aceptan con `agd change approve CR-XXXX` (humano), que valida el baseline, sube su versión y
registra la huella de cada archivo; el CI rechaza ediciones posteriores a esa aprobación.

## Comandos

| Comando | Quién |
|---|---|
| `agd bmad status` | cualquiera (incluidos agentes) |
| `agd bmad import <CR> [--from <dir>]` | agentes / humano (adjunta material de trabajo, p. ej. investigación en `_bmad-output/`, como evidencia del CR) |
| `agd bmad install [--force] [--dry-run]` | humano |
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
