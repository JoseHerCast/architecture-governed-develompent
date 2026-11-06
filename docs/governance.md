# Gobierno de arquitectura

## La regla central

| Trabajo | Quién | ¿Puede cambiar el baseline (`docs/`)? |
|---|---|---|
| **Diseño / rediseño** | El agente `agd` mientras un humano mantiene abierta la ventana de diseño de un CR; `agd-analyst`, `agd-architect` (opcionales) y las skills de BMAD que ejecutan (también Claude Code, si lo usas para arquitectura) | **Sí**, dentro de un change request que aprueba un humano |
| **Implementación** | El agente `agd` fuera de la ventana, Gentle AI ODD (`gentle-orchestrator`, `gentle-ai-*`, revisores, jueces) y cualquier otro agente | **No.** Lo respeta; si el trabajo exige otro diseño, abre un CR y se detiene |

La decisión explícita de diseñar o rediseñar la toma un humano: abre la ventana de diseño del CR con
`agd change design CR-XXXX` (en OpenCode, `!agd change design CR-XXXX`). Elegir un agente de diseño (Tab en OpenCode)
sigue siendo una alternativa válida. La implementación nunca ajusta el diseño por su cuenta, ni "un poquito", ni porque
así sea más fácil.

## Jerarquía de autoridad

1. **Baseline** — `docs/`, versionado en `.engineering/baseline.json` (`version`, `status`, `history`):
   - `docs/design/` (BMAD): brief, PRD (`FR-N`, `NFR-N`, `UJ-N`), UX, spine de arquitectura, épicas e historias.
   - `docs/product/business-rules.md` (`BR-N`).
   - `docs/architecture/adr/` (ADR), `docs/architecture/components.json` (código → IDs).
   - `docs/contracts/` (`CT-N`).
2. **Change requests aprobados** — `changes/approved/`. Autorizan implementación.
3. **Código y tests** — cómo se implementa hoy; si contradice al baseline, es un defecto o un CR pendiente.
4. **Sin autoridad** — `changes/proposed/` (hasta aprobarse), `changes/archived/`, `odd/`, `.atl/`, `_bmad-output/`,
   notas de trabajo de BMAD (`review-*.md`, `*.memlog.md`), memorias de Engram, sesiones anteriores.

## Formato del baseline

agd indexa todo Markdown bajo `docs/` (salvo notas de trabajo). Reconoce los IDs como los escribe BMAD y como los escribirías a mano:

```markdown
#### FR-1: Analyst triages an incoming alert          ← PRD de BMAD
- **NFR-2**: p95 enrichment under 2 s.                 ← NFR en viñeta (BMAD)
## BR-4: An alert is validated before it becomes an incident
- Status: accepted
- Superseded-by: BR-9                                  ← cuando cambia de significado
```

- Los IDs (`FR`, `NFR`, `BR`, `CT`, `ADR`) son estables: nunca se renumeran ni se reutilizan. Para cambiar el significado
  de un ítem se marca `superseded` y se crea uno nuevo; `agd context` redirige al sucesor.
- `agd verify` falla si un ítem vigente referencia algo inexistente u obsoleto, si hay IDs duplicados o un *superseded* sin sucesor.
- `components.json` mapea rutas de código → IDs: `agd context --paths src/x.py` entrega solo lo que gobierna ese archivo.

## Ciclo de un cambio de diseño

```
(agd o la implementación detecta que necesita otro diseño) ─┐
                                                            ▼
agd change new "…" --type feature|structural   → changes/proposed/CR-0007-*/change.md (análisis de impacto)
agd change design CR-0007          (humano)    → abre la ventana de diseño
agd + BMAD en el mismo chat                    → edita docs/; cada archivo queda registrado para CR-0007
  (alternativa: agd-analyst / agd-architect)
agd verify                                     → baseline consistente
agd change approve CR-0007         (humano)    → valida, sube versión, registra archivos, huellas e IDs; cierra la ventana
commit de aprobación (docs + CR + baseline.json)
commits de implementación con "Change-Request: CR-0007" → agd con Gentle AI ODD (misma rama o PR posterior)
agd change close CR-0007           (humano)    → archivado
```

Versión del baseline al aprobar: `patch` → x.y.**z**, `feature` → x.**y**.0, `structural` → **x**.0.0 (el bootstrap queda en 1.0.0).

**Opcional — borradores:** un agente de implementación que no puede editar `docs/` puede proponer texto exacto con
`agd change draft CR-0007 <archivo>`; en ese caso se aprueba y se aplica con `agd change promote`, con control de
concurrencia (si el original cambió, exige `agd change rebase`).

## Ventana de diseño

Un humano decide cuándo se puede tocar el baseline y para qué CR. Es un comando solo humano: el guard lo niega a
cualquier agente, igual que `approve`.

| Comando | Efecto |
|---|---|
| `agd change design CR-0007` | Abre la ventana para un CR en estado `proposed`. Solo puede haber una abierta (`DESIGN_WINDOW_OPEN`). |
| `agd change design --close` | La cierra sin aprobar; los archivos ya editados quedan como están. |
| `agd change approve CR-0007` | Acepta **solo** los archivos registrados en la ventana de ese CR y la cierra. |
| `agd change reject CR-0007` | Rechaza el CR y cierra su ventana. |
| `agd status` | Muestra la ventana abierta y los archivos registrados. |

- El estado vive en `.engineering/local/design-window.json` (ruta solo humana).
- Mientras está abierta, el guard permite editar las rutas normativas a los agentes que tienen el *allow* nativo de
  `docs/**`: `agd` y los agentes de diseño. Cada archivo editado se registra para ese CR.
- Al aprobar otro CR, los archivos registrados en la ventana nunca entran en su aprobación.
- Sin ventana abierta, el guard niega a `agd` editar el baseline. `agd-analyst` y `agd-architect` conservan su permiso
  por nombre (compatibilidad).

Límites conocidos:

- Las escrituras por shell dentro de la ventana se permiten, pero **no se registran**; usa la edición normal.
- Los subagentes de Gentle AI no pueden editar `docs/` ni con la ventana abierta: el *deny* nativo de OpenCode es
  final y el guard no puede levantarlo.
- El registro de IDs compara todo el índice: si se aprueba otro CR mientras hay una ventana abierta, sus IDs nuevos
  pueden atribuirse a ese otro CR.

## Registro de IDs

`baseline.json` guarda en `ids` cada ID del baseline (`title`, `status`, CR y versión que lo definió), y cada entrada de
`history` guarda en `ids` el diff de esa aprobación (`added`, `changed`, `removed`). `agd change approve` (y `promote`)
lo calcula comparando `docs/` con el registro y rechaza la aprobación, sin escribir nada, si:

| Código | Causa |
|---|---|
| `CR_EMPTY` | El CR no cambia ningún archivo del baseline ni ningún ID |
| `INTRODUCED_MISSING` | Un ID de `introduces` no existe en el baseline |
| `ID_REUSED` | Un ID de `introduces` ya estaba definido; usa uno nuevo |
| `ID_REMOVED` | Se borró un ID; márcalo `superseded` o `deprecated` en lugar de borrarlo |
| `ID_CHANGED_WITHOUT_AFFECTS` | Cambió el título de un ID que el CR no lista en `affects` |

Aviso (no bloquea): `ID_NOT_INTRODUCED`, un ID nuevo que el CR no lista en `introduces`.

Baselines anteriores sin `ids`: el registro se siembra en la siguiente aprobación (entrada marcada `seeded: true`). Solo
los IDs de `introduces` se atribuyen a ese CR; los demás quedan con `cr: null`, y las comprobaciones de IDs borrados o
cambiados empiezan con la aprobación siguiente.

## Barreras y qué garantiza cada una

| Barrera | Dónde | Qué impide |
|---|---|---|
| Política + skills | instrucciones inyectadas a todos los agentes, `AGENTS.md`, skills `engineering-*`, overrides de BMAD | Implementar sin preflight; leer historial como verdad; renumerar IDs |
| Permisos nativos de OpenCode | `.opencode/opencode.jsonc` (deny `docs/**` global) + allow solo en los agentes de diseño | Que un agente de implementación edite `docs/`; que cualquiera toque aprobaciones o `.engineering/` |
| `agd-guard` | plugin | Escrituras por shell a `docs/` desde implementación; comandos humanos (`agd change approve`, `agd update`…) desde cualquier agente, incluso escondidos en otro comando. Lo de solo lectura sí pasa: Git de consulta (`status`, `log`, `diff`, `branch`, `stash list`, `remote`, `rev-list`, `merge-base`…), lectores de PowerShell y copiar *desde* una ruta protegida hacia otra carpeta. |
| Huellas del baseline | `agd change approve`, `agd verify` | Que una aprobación pase por alto archivos aceptados borrados o editados: se comparan con las huellas SHA-256 de `baseline.json`, aunque el baseline no esté en Git. `verify` avisa `BASELINE_UNTRACKED` si el baseline aceptado no tiene commit. |
| Preflight obligatorio | plugin | Que un agente de implementación edite archivos sin haber consultado el baseline en su sesión |
| Reglas de arquitectura | plugin + CI (`docs/architecture/rules.json`) | Ediciones que introducen dependencias prohibidas por un ADR (bloqueo al editar, error en `agd verify`) |
| Gate de CI | `engineering-gates.yml` | Cambios en `docs/` sin un CR aprobado en el mismo PR; ediciones posteriores a la aprobación (huella SHA-256); código no trivial sin un CR aprobado, o comprometido antes del commit de aprobación |
| CODEOWNERS + branch protection | GitHub | Que alguien (o un agente con tus credenciales) integre cambios de diseño sin revisión humana |

La garantía dura está en Git. Configura en GitHub, para `main`: *Require a pull request before merging*,
*Require review from Code Owners* y el status check `governance`.

## Qué revisa el gate de un PR (`agd verify --diff origin/main`)

- **Diseño:** todo archivo de `docs/` modificado debe pertenecer a una aprobación nueva registrada en `baseline.json`
  (CR aprobado en ese PR) y su contenido debe coincidir con la huella registrada al aprobar.
- **Implementación:** más de 40 líneas en rutas de implementación exigen `Change-Request: CR-XXXX` (commit o descripción
  del PR, o rama `cr/CR-XXXX-…`) de un CR aprobado o archivado como `implemented`. Un CR rechazado o retirado no autoriza
  código (`CR_NOT_APPROVED`).
- **Orden en la misma rama** (`change_control.require_prior_approval: false`, por defecto): diseño y código pueden ir en
  una sola rama y PR si el commit de aprobación es ancestro de cada commit de implementación de ese CR. Si no,
  `IMPLEMENTATION_BEFORE_APPROVAL`. Con un *squash* todo queda en un commit: pasa solo si el CR se aprueba en ese mismo commit.
- **Modo estricto** (`require_prior_approval: true`): el CR debe estar aprobado ya en la rama base, es decir, PR de diseño
  integrado antes que el código (`CR_APPROVED_IN_SAME_CHANGE`).
- Todo es configurable en `.engineering/governance.json` (`design_agents`, `normative_paths`, `implementation_paths`, umbrales).

## Reglas de arquitectura ejecutables

```json
{
  "python_roots": ["src", "."],
  "rules": [
    {
      "id": "AR-1", "adr": "ADR-0002",
      "description": "El núcleo de detección no depende de adaptadores ni de infraestructura",
      "from": ["src/core/**"],
      "forbid_paths": ["src/adapters/**"],
      "forbid_modules": ["sqlalchemy*", "httpx*"],
      "except": ["src/core/legacy_loader.py"]
    }
  ]
}
```

- Lenguajes: Python (absolutos y relativos), TypeScript/JavaScript (`import`, `export … from`, `require`, `import()`),
  Go (resuelve el módulo de `go.mod`), Java/Kotlin y C# (por nombre de paquete o namespace, vía `forbid_modules`).
- `except` es deuda conocida y explícita para código existente; el código nuevo cumple la regla desde el primer día.
- Las escribe `agd-architect` dentro de un CR (son parte del baseline). `agd verify` valida que cada regla apunte a un ADR vigente.
- `agd context --paths src/core/x.py` muestra a los agentes las reglas que aplican a ese archivo antes de editarlo.

## Preflight obligatorio

`runtime.require_preflight` (activado por defecto): ningún agente de implementación puede editar archivos hasta que se
ejecutó `agd preflight` en su sesión raíz; los subagentes lo heredan. Vigencia: `preflight_ttl_hours` (12 h). Exentos:
los agentes de diseño y `changes/proposed/**`, `odd/**`, `.atl/**`, `_bmad-output/**`.

## Runtime estricto (opcional)

`"runtime": { "implementation_edits": "require-active-change" }` hace que el guard niegue editar código salvo que un humano
haya marcado un CR aprobado como activo (`agd change start CR-XXXX`).

## Engram: memoria operativa, no fuente de verdad

Engram guarda sesiones, decisiones y seguimiento de tareas entre sesiones. Nunca es autoridad: no está en Git ni en el
CI y cualquier agente puede escribir en él. Por eso el registro de IDs vive en el repositorio (`baseline.json`): el CI y
la aprobación humana tienen que verlo. Si una memoria contradice el baseline, la memoria está obsoleta.
