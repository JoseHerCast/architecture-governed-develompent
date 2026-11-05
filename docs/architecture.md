# Arquitectura del harness

## Responsabilidades (sin solapamientos)

| Pieza | Es dueña de | No hace |
|---|---|---|
| **Baseline** (`docs/`, `baseline.json`) | Qué software debe existir: FR, BR, NFR, arquitectura, ADR, contratos | — |
| **agd CLI** (`.engineering/agd/`) | Índice del baseline, ciclo de CRs, verificación, gate de CI, instalación | No orquesta agentes |
| **agd-guard** (plugin) | Modelo por agente, auditoría, negación de escrituras protegidas | No decide qué implementar |
| **Agentes de diseño** (`agd-analyst`, `agd-architect`) + BMAD | Diseño y rediseño: escriben el baseline (`docs/`) dentro de un CR | No escriben código |
| **`agd-reviewer`** | Revisión independiente de un CR | No edita el baseline |
| **Gentle AI** | Ejecución ODD: orquestación, exploración, implementación, verificación, revisiones | No puede cambiar el baseline; si hace falta otro diseño abre un CR y se detiene |
| **BMAD** (`.agents/skills/bmad-*`) | Documentos de diseño en `docs/design/` (brief, PRD, UX, arquitectura, historias) | No implementa (sus skills de ejecución se eliminan) |
| **Engram** | Memoria operativa entre sesiones | No es fuente de verdad |
| **CI + CODEOWNERS** | Garantía final de que lo integrado respeta el baseline | — |

Hay un solo ejecutor de implementación (Gentle AI) y un solo motor de diseño (BMAD, vía los agentes de diseño) ([bmad.md](bmad.md)).

## Dónde vive cada configuración

```
~/.config/opencode/            ← global, propiedad de Gentle AI (agentes ODD, permisos, MCP de Engram, plugins)
  opencode.json
  plugins/  skills/  node_modules/@opencode/plugin
<proyecto>/
  AGENTS.md                    ← tuyo; agd solo mantiene el bloque <!-- agd:begin … agd:end -->
  CLAUDE.md                    ← semilla (importa AGENTS.md y la política)
  .opencode/
    opencode.jsonc             ← GENERADO por agd: instructions + permissions (+ opencode.extra.json)
    plugins/agd-guard.js       ← gestionado
    agents/agd-*.md            ← gestionados
    skills/engineering-*/      ← gestionados (Gentle AI los indexa con skill-registry refresh)
  .claude/settings.json        ← GENERADO: mismas negaciones para Claude Code
  .engineering/
    governance.json            ← semilla, tuya (humano-exclusivo)
    models.json                ← semilla, tuya (humano-exclusivo)
    baseline.json              ← lo actualiza `agd change approve` (versión, historial, huellas)
    opencode.extra.json        ← semilla: ajustes extra de OpenCode (plugins, etc.)
    policy/engineering-policy.md ← gestionado (instrucción cargada en cada sesión)
    agd/                       ← CLI vendorizado (gestionado) — CI no necesita este repo
    agd.lock.json              ← hashes de los archivos gestionados
    local/                     ← NO se versiona: routing.jsonl, usage.jsonl, governance.jsonl, active-change.json
  docs/                        ← BASELINE: lo editan los agentes de diseño dentro de un CR; implementación no
    design/                    ← BMAD (planning_artifacts): brief/, prd/prd.md, ux/, architecture/, epics.md
    product/business-rules.md  architecture/adr/  architecture/components.json  contracts/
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
4. **Separación por rol, no por documento.** El baseline lo editan los agentes de diseño (decisión explícita al elegirlos)
   y nunca los de implementación; lo que se integra es exactamente lo que un humano aceptó (huella SHA-256 al aprobar).
   Así el diseño es ágil con BMAD y la implementación no puede desviarlo. Los borradores dentro del CR quedan como opción
   para que la implementación proponga texto sin tocar `docs/`.
5. **IDs estables + estados en lugar de borrar.** Lo *superseded* se conserva para historia, pero `agd context`
   redirige al sucesor y `verify` impide depender de lo obsoleto.
6. **Defensa en profundidad, con la garantía en Git.** Instrucciones < permisos nativos < guard < CI + CODEOWNERS.
   Ninguna capa intermedia se presenta como infalible ([governance.md](governance.md)).
