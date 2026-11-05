# Gobierno de arquitectura

## Jerarquía de autoridad

1. **Baseline** — `docs/product/` (FR, BR, NFR), `docs/architecture/` (arquitectura, `components.json`, ADR),
   `docs/contracts/` (CT). Versionado en `.engineering/baseline.json` (`version`, `status`, `history`).
2. **Change requests aprobados** — `changes/approved/`.
3. **Código y tests** — cómo se implementa hoy; si contradice al baseline, es un defecto o un CR pendiente.
4. **Historial, sin autoridad** — `changes/proposed/` (hasta aprobarse), `changes/archived/`, `odd/`, `.atl/`,
   memorias de Engram, sesiones anteriores.

Cuestionar el baseline está bien; cambiarlo exige el mismo rigor con el que se aprobó.

## Formato del baseline

Cada ítem tiene un ID estable que nunca se reutiliza:

```markdown
## FR-012: Analysts can see enrichment before triage
- Status: accepted
- Rules: BR-004
- Decisions: ADR-0003

Acceptance criteria:
- Given an alert with an IP indicator, when it is opened, then reputation data is shown.
```

- Prefijos: `FR`, `BR`, `NFR`, `CT` (encabezados en Markdown) y `ADR` (un archivo por decisión con front matter).
- Estados: `draft`, `proposed`, `accepted`, `deprecated`, `superseded` (con `Superseded-by:`), `rejected`.
- Toda mención de un ID se indexa como referencia. `agd verify` falla si un ítem vigente referencia algo
  inexistente u obsoleto, si hay IDs duplicados o un *superseded* sin sucesor.
- `docs/architecture/components.json` mapea rutas de código → IDs. Con eso `agd context --paths src/x.py`
  entrega solo los requisitos de ese componente, y `verify` avisa de código sin componente.

## Ciclo de vida de un change request

```
agd change new ──▶ changes/proposed/CR-0007-*/change.md      (agentes)
agd change draft / adr ──▶ drafts/<ruta normativa>          (agentes; se guarda el hash del original)
            revisión (agd-reviewer, PR)
agd change approve ──▶ changes/approved/                     (humano; falla si el original cambió)
agd change promote ──▶ drafts → docs/, baseline +versión      (humano; valida y revierte si queda inválido)
       implementación ODD con "Change-Request: CR-0007"
agd change close ──▶ changes/archived/                       (humano)
```

Versión del baseline al promover: `patch` → x.y.**z**, `feature` → x.**y**.0, `structural` → **x**.0.0
(el primer bootstrap queda en 1.0.0).

**Concurrencia optimista:** si dos CRs editan el mismo documento, el segundo en aprobarse o promoverse
detecta que su original cambió y exige `agd change rebase` + nueva revisión. Nada se sobrescribe en silencio.

## Barreras y qué garantiza cada una

| Barrera | Dónde | Qué impide | Se puede evadir |
|---|---|---|---|
| Política + skills | instrucciones de OpenCode/Claude Code, `AGENTS.md` | Codificar sin preflight, leer historial como verdad | Sí: un LLM puede ignorarlas |
| Permisos nativos | `.opencode/opencode.jsonc` (`permissions`) | Herramientas de edición sobre `docs/`, aprobaciones, `.engineering/` | No por edición; sí por shell → siguiente fila |
| `agd-guard` (permisos) | plugin | Escrituras por shell a rutas protegidas, comandos humanos (`agd change approve…`) | Con ingenio (scripts indirectos). Es defensa en profundidad |
| Gate de CI | `.github/workflows/engineering-gates.yml` | Integrar código no trivial sin CR aprobado **antes**; docs normativos distintos a los borradores aprobados; baseline inconsistente | No, si la rama está protegida |
| CODEOWNERS + branch protection | GitHub | Que alguien (o un agente con tus credenciales) apruebe y fusione cambios normativos sin revisión | No |

La garantía dura está en Git. Configura en GitHub, para `main`:

1. *Require a pull request before merging* + *Require review from Code Owners*.
2. *Require status checks to pass*: `governance` (job de `engineering-gates`).
3. Revisa que `.github/CODEOWNERS` tenga revisores reales (`agd verify` avisa si sigue el placeholder).

Una cadena de texto como `approved: true` escrita por un agente **no** es una aprobación: el gate verifica
que el CR estuviera en `changes/approved/` en la rama base, y moverlo ahí es un cambio humano-exclusivo revisado
por CODEOWNERS.

## Qué revisa el gate de un PR (`agd verify --diff origin/main`)

- **Normativo:** todo archivo de `docs/` modificado debe ser parte de una promoción nueva en `baseline.json`
  y su contenido debe ser idéntico al borrador del CR aprobado.
- **Implementación:** si cambian más de `trivial_max_changed_lines` (40) líneas en rutas de implementación,
  el PR debe referenciar un CR (`Change-Request: CR-XXXX` en un commit o en la descripción, o rama
  `cr/CR-XXXX-…`) que exista, esté aprobado y ya estuviera aprobado en la rama base.
- **Humano-exclusivo:** se reporta para que CODEOWNERS lo revise.

Todo es configurable en `.engineering/governance.json` (`implementation_paths`, umbrales, patrones).

## Runtime estricto (opcional)

`"runtime": { "implementation_edits": "require-active-change" }` hace que el guard niegue editar código
salvo que un humano haya marcado un CR aprobado como activo (`agd change start CR-XXXX`). Útil en repos
críticos; para el día a día basta el gate de CI.
