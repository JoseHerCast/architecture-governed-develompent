# BMAD Method: descubrimiento y diseño

agd integra **BMAD Method 6.12.4** como la herramienta de descubrimiento y diseño del flujo gobernado:
brief de producto, PRD, UX, arquitectura, lluvia de ideas y revisión crítica. La implementación sigue
siendo exclusiva de Gentle AI (ODD) bajo un change request aprobado.

## Qué hace agd con BMAD

`agd init` (o `agd bmad install` en un proyecto ya gobernado) ejecuta el instalador oficial con la versión fijada:

```bash
npx -y bmad-method@6.12.4 install --modules bmm --tools opencode --yes --no-shims \
  --output-folder _bmad-output --set bmm.project_knowledge=_bmad-output/project-knowledge …
```

y después:

1. **Quita las 12 skills de implementación** (y sus comandos): `bmad-agent-dev`, `bmad-build`, `bmad-build-auto`,
   `bmad-code-review`, `bmad-correct-course`, `bmad-create-epics-and-stories`, `bmad-sprint-planning`,
   `bmad-qa-generate-e2e-tests`, `bmad-retrospective`, `bmad-walkthrough`, `bmad-spec`, `bmad-project-context`.
   Motivo verificado: BMAD instala sus skills en `.agents/skills`, OpenCode 2.2.5 las carga y el registro de skills
   de Gentle AI las indexa; con ellas, el orquestador podría implementar por la vía de BMAD en lugar de ODD.
   La lista está en `.engineering/governance.json` → `bmad.excluded_skills` y se vuelve a aplicar en cada actualización.
2. **Redirige su salida fuera de `docs/`.** Los documentos de BMAD van a `_bmad-output/` (ignorado por Git y marcado
   como no normativo). Así no se acumulan documentos que luego se lean como verdad, que era justo el problema con `odd/`.
3. **Refresca el registro de skills de Gentle AI** para que vea las 17 skills que quedan más las 3 de ingeniería.

Skills que quedan: `bmad-help`, `bmad-forge-idea`, `bmad-brainstorming`, `bmad-deep-recon`, `bmad-product-brief`,
`bmad-prfaq`, `bmad-prd`, `bmad-ux`, `bmad-architecture`, `bmad-review`, `bmad-party-mode`, `bmad-advanced-elicitation`,
`bmad-customize` y los agentes-persona `bmad-agent-analyst`, `bmad-agent-pm`, `bmad-agent-architect`, `bmad-agent-ux-designer`.

## Cómo se usa en el flujo

1. En OpenCode, con **Tab** pasa a `agd-analyst` (modelo del rol `requirements`) y pide, por ejemplo,
   *"usa bmad-product-brief y luego bmad-prd para este proyecto"*. Para arquitectura, cambia a `agd-architect`
   (rol `architecture`) y usa `bmad-architecture`. Las skills de BMAD corren con el modelo del agente que las invoca,
   así que la política de modelos sigue aplicando.
2. Cuando los documentos estén listos, congélalos dentro del change request:

   ```bash
   agd change new "Initial engineering baseline" --type structural
   ```

   ```bash
   agd bmad import CR-0001
   ```

   Quedan en `changes/proposed/CR-0001-*/inputs/bmad/` con un `manifest.json` (hash de cada archivo y versión de BMAD).
   Son **evidencia**, no baseline: viajan con el CR y se archivan con él.
3. El arquitecto convierte esos documentos al formato del baseline (IDs FR/BR/NFR, ADR, `components.json`) como
   borradores del CR (skill `engineering-bootstrap`). Lo que apruebas y promueves son esos borradores.

Para features grandes funciona igual: `bmad-prd` en modo actualización + `bmad-architecture`, `agd bmad import CR-XXXX`,
borradores, aprobación.

## Comandos

| Comando | Quién |
|---|---|
| `agd bmad status` | cualquiera (incluidos agentes) |
| `agd bmad import <CR> [--from <dir>]` | agentes de diseño / humano |
| `agd bmad install [--force] [--dry-run]` | humano |
| `agd bmad prune` | humano |
| `agd update bmad-method --all-projects` | humano (actualiza la versión fijada y todos los proyectos) |

## Ajustes

En `.engineering/governance.json` → `bmad`: `enabled`, `modules`, `tools` (agrega `"claude-code"` si usas Claude Code
directamente para la fase de arquitectura), `output_folder`, idiomas (`communication_language`: Spanish,
`document_output_language`: English) y `excluded_skills`. Para no instalar BMAD: `agd init --no-bmad` o `"enabled": false`.

`_bmad/` (configuración y manifiesto de BMAD) y `.agents/skills/bmad-*` se versionan en Git, para que todas las máquinas
tengan el mismo BMAD sin reinstalar.

## Verificado

Con BMAD 6.12.4 real (2026-11-05): instalación no interactiva desde `agd init`, poda (17 skills restantes), salida en
`_bmad-output/`, bloque de `AGENTS.md` de agd intacto, registro de Gentle AI con 17 + 3 skills, `agd verify` en verde,
actualización a 6.12.3 y vuelta a 6.12.4 con `agd update` / `--rollback`, e importación a un CR.
No verificado: sesiones reales de las skills de BMAD con modelos comerciales.
