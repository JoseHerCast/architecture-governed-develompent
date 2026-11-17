# Arquitectura del harness

## Responsabilidades (sin solapamientos)

| Pieza | Es dueña de | No hace |
|---|---|---|
| **Baseline** (`docs/`, `baseline.json`) | Qué software debe existir: FR, BR, NFR, arquitectura, ADR, contratos | — |
| **agd CLI** (`.engineering/agd/`) | Índice del baseline, ciclo de CRs, orden de trabajo (`agd plan`, `lib/plan.mjs`), verificación, gate de CI, instalación | No orquesta agentes |
| **agd-guard** (plugin) | Modelo por agente, auditoría, negación de escrituras protegidas, instantánea y restauración alrededor de los comandos de shell, preflight obligatorio, entrega de la orden de trabajo a los subagentes | No decide qué implementar |
| **Agente `agd`** (por defecto) | Todo el flujo en un chat: preflight, CR, diseño con BMAD dentro de la ventana que abre un humano, commit de aprobación e implementación con Gentle AI | No abre la ventana, no aprueba, no cierra |
| **Agentes de diseño** (`agd-analyst`, `agd-architect`) + BMAD | Opcionales, para quien quiere un modelo por fase: escriben el baseline (`docs/`) dentro de un CR | No escriben código |
| **`agd-reviewer`** | Revisión independiente de un CR | No edita el baseline |
| **Gentle AI** | Ejecución ODD: orquestación, exploración, implementación, verificación, revisiones | No puede cambiar el baseline; si hace falta otro diseño abre un CR y se detiene |
| **BMAD** (`.agents/skills/bmad-*`) | Documentos de diseño en `docs/design/` (brief, PRD, UX, arquitectura, historias) | No implementa (sus skills de ejecución se eliminan) |
| **Engram** | Memoria operativa entre sesiones | No es fuente de verdad |
| **CI + CODEOWNERS** | Garantía final de que lo integrado respeta el baseline | — |

Hay un solo ejecutor de implementación (Gentle AI) y un solo motor de diseño (BMAD, que ejecuta `agd` dentro de la
ventana de diseño, o los agentes de diseño) ([bmad.md](bmad.md)). Términos: [glossary.md](glossary.md).

## Dónde vive cada configuración

```
~/.config/opencode/            ← global, propiedad de Gentle AI (agentes ODD, permisos, MCP de Engram, plugins)
  opencode.json
  plugins/  skills/  node_modules/@opencode/plugin
<proyecto>/
  AGENTS.md                    ← tuyo; agd solo mantiene el bloque <!-- agd:begin … agd:end -->
  CLAUDE.md                    ← semilla (importa AGENTS.md y la política)
  .opencode/
    opencode.jsonc             ← GENERADO por agd: default_agent agd + instructions + permissions (+ opencode.extra.json)
    plugins/agd-guard.js       ← gestionado
    agents/agd.md  agd-*.md    ← gestionados (agd, agd-analyst, agd-architect, agd-reviewer)
    skills/engineering-*/      ← gestionados (Gentle AI los indexa con skill-registry refresh)
    commands/                  ← gestionados: los comandos /
  .claude/settings.json        ← GENERADO: mismas negaciones para Claude Code
  .engineering/
    governance.json            ← semilla, tuya (humano-exclusivo)
    models.json                ← semilla, tuya (humano-exclusivo)
    baseline.json              ← lo actualiza `agd change approve` (versión, historial, huellas, registro de IDs y de reglas)
    opencode.extra.json        ← semilla: ajustes extra de OpenCode (plugins, etc.)
    policy/engineering-policy.md ← gestionado (instrucción cargada en cada sesión)
    policy/documentation.json  ← gestionado (catálogo de documentación)
    templates/docs/            ← gestionado (plantillas de `agd docs new`)
    agd/                       ← CLI vendorizado (gestionado) — CI no necesita este repo
    agd.lock.json              ← hashes de los archivos gestionados
    local/                     ← NO se versiona; estado y registros de esta copia de trabajo:
      design-window.json       ←   ventana de diseño abierta: CR, huella inicial de docs/, archivos editados
      active-change.json       ←   CR iniciado con `agd change start`
      preflight.json           ←   preflight vigente por sesión
      cli-activity.json        ←   marca de los comandos solo humanos (el guard no deshace lo que hicieron)
      reverted/<fecha-hora>/   ←   lo que el guard retiró al restaurar rutas protegidas tras un comando de shell
      routing.jsonl  usage.jsonl  governance.jsonl ← registros de modelos, consumo y gobierno
  docs/                        ← BASELINE: se edita dentro de un CR (ventana de diseño); implementación no
    design/                    ← BMAD (planning_artifacts): brief/, prd/prd.md, ux/, architecture/, epics.md
    product/business-rules.md  architecture/adr/  architecture/components.json  contracts/
    verification/features/     ← mapa de funcionalidades: NO normativo, lo mantienen los agentes (verification.feature_map_dir)
  changes/                     ← change requests (proposed / approved / archived)
  _bmad/  .agents/skills/bmad-*  ← BMAD fijado y podado (se versiona); _bmad/custom/*.toml con los overrides de agd
  _bmad-output/                ← trabajo no normativo de BMAD (no se versiona)
  .github/workflows/engineering-gates.yml ← gestionado
  .github/CODEOWNERS           ← semilla
```

- **Gestionado:** agd lo reemplaza en `agd upgrade`, salvo que lo hayas modificado (lo detecta por hash y lo reporta;
  `--force` lo reemplaza). Si un archivo deja de distribuirse y no lo tocaste, se elimina.
- **Semilla:** se crea una vez y pasa a ser del proyecto. agd nunca lo sobrescribe.
- **Generado:** se reconstruye con `agd configure` a partir de `.engineering/*.json`.

## Decisiones de diseño del propio harness

1. **Una sola implementación en Node, sin dependencias.** Node ≥ 22 ya es requisito de OpenCode y del plugin;
   los scripts de bootstrap solo validan prerrequisitos. Mismo comportamiento en Linux, macOS y Windows.
2. **El CLI se vendoriza en cada proyecto.** El CI del proyecto y el plugin no dependen de tener este repo clonado,
   y el plugin importa la misma lógica de política que el CLI (una sola fuente de reglas).
3. **Modelos por agente en memoria, no en archivos ajenos.** Editar la config de Gentle AI sería frágil
   (sus `sync` la reescriben y la clave `agents` reemplaza agentes). `agent.transform` es nativo y no destructivo.
4. **Separación por autorización humana, no por documento.** El baseline se edita solo mientras un humano mantiene
   abierta la ventana de diseño de un CR (o con los agentes de diseño, elegidos explícitamente) y nunca durante la
   implementación; lo que se integra es exactamente lo que un humano aceptó (huella SHA-256 al aprobar).
   Así el diseño es ágil con BMAD y la implementación no puede desviarlo. Los borradores dentro del CR quedan como opción
   para que la implementación proponga texto sin tocar `docs/`.
5. **IDs estables + estados en lugar de borrar.** Lo *superseded* se conserva para historia, pero `agd context`
   redirige al sucesor y `verify` impide depender de lo obsoleto.
6. **Defensa en profundidad, con la garantía en Git.** Instrucciones < permisos nativos < guard < CI + CODEOWNERS.
   Ninguna capa intermedia se presenta como infalible ([governance.md](governance.md)).
