# Empezar: repositorio nuevo o existente

Los dos casos usan los mismos pasos: instalas agd en el proyecto, apruebas una línea base inicial (`CR-0001`) y a
partir de ahí trabajas en un solo chat con el agente `agd`. Solo cambia de dónde sale esa línea base: en un
repositorio nuevo la diseñas; en uno existente se documenta lo que el código ya hace.

Requisito previo: agd instalado en la máquina (ver [README](../README.md#instalación-una-vez-por-máquina)).

## Repositorio nuevo

1. Prepara el proyecto y haz commit. Es el único commit que va directo a la rama por defecto; todo lo demás va en
   una rama por change request:

   ```bash
   agd init ~/code/mi-proyecto --name mi-proyecto --owner @tu-usuario
   cd ~/code/mi-proyecto
   git add -A && git commit -m "chore: add agd governance"
   git checkout -b cr/CR-0001-initial-baseline
   ```

   `agd init` instala BMAD y actualiza el registro de skills de Gentle AI (`gentle-ai skill-registry refresh`); si
   `gentle-ai` no está en el `PATH`, lo dice y te da el comando para ejecutarlo después.

2. Abre `opencode`. El agente por defecto es `agd`. Pídele:
   *"Haz el bootstrap del baseline. Es <qué hace el producto, para quién>."*
3. `agd` crea `CR-0001`, explica qué va a diseñar y se detiene. Como todo CR, `CR-0001` declara su alcance (`scope`:
   las rutas de código que autoriza, por ejemplo `src/**` y `tests/**`) y, antes de aprobarse, al menos un criterio
   de aceptación. Abre la ventana de diseño desde el modo shell de OpenCode:

   ```text
   !agd change design CR-0001
   ```

4. El diseño se hace en el mismo chat con BMAD. El agente pregunta de una en una y escribe:
   visión, requisitos (`FR-…`), reglas de negocio (`BR-…`), arquitectura, ADR y reglas ejecutables
   (`docs/architecture/rules.json`). Completa los criterios de aceptación del CR (una línea cada uno:
   `- AC-1 [FR-1, BR-1]: …`), termina con `agd verify` y te pide aprobar.
5. Revisa `docs/` y lo que la aprobación va a aceptar, y aprueba:

   ```text
   !agd change digest CR-0001
   !agd change diff CR-0001
   !agd change approve CR-0001
   ```

   `digest` lista lo que se acepta y `diff` muestra su texto. La línea base queda en `1.0.0 accepted` y la ventana
   de diseño se cierra. Si falta el alcance o un criterio, o queda una pregunta abierta, `approve` lo indica y no
   escribe nada. También puedes editar `docs/` tú mismo mientras la ventana está abierta: la aprobación lo acepta y
   lo lista como `Edited outside the agent`.
6. Dile a `agd` que continúe. Su primer paso es el **commit de aprobación** (`docs/`, `changes/` y
   `.engineering/baseline.json`); después implementa lo que `CR-0001` autoriza. Si prefieres hacer tú ese commit:

   ```bash
   git add docs changes .engineering/baseline.json
   git commit -m "docs: approve CR-0001" -m "Change-Request: CR-0001"
   ```

7. Abre el PR de la rama. Cuando la implementación de `CR-0001` esté terminada, ciérralo como último commit de la
   rama que la contiene (`!agd change close CR-0001 --met all`). El orden completo, dicho una vez:
   [la rama de un change request](workflow.md#la-rama-de-un-change-request).

Antes del primer PR, pon revisores reales en `owners` de `.engineering/governance.json` y en `.github/CODEOWNERS`
si no usaste `--owner`: el CI falla con `OWNERS_PLACEHOLDER` mientras siga el valor de ejemplo.

## Repositorio existente

Los mismos pasos, con tres diferencias:

| Paso | Qué cambia |
|---|---|
| 1. `agd init` | Se ejecuta sobre el repositorio (`agd init .` desde su raíz). Nunca sobrescribe tus archivos; solo añade los de agd ([lista](../README.md#qué-crea-agd-init)). |
| 2. Petición | *"Haz el bootstrap del baseline a partir del código existente."* El agente primero lee el código (ingeniería inversa) y marca como supuesto todo lo que deduce. |
| 4. Diseño | La línea base describe **lo que el código hace hoy**, no lo que quieres que haga. Los ADR registran la arquitectura actual. Las violaciones que ya existen se declaran como deuda con `except` en `rules.json`; el código nuevo cumple la regla desde el primer día. |

Al aprobar, revisa sobre todo los supuestos: lo que apruebas pasa a ser la referencia contra la que se mide todo
cambio posterior. Las mejoras que quieras hacer entran después, cada una como un CR normal.

> **No verificado todavía:** el bootstrap de un repositorio existente no se ha probado en vivo. En un repositorio
> grande, limita el alcance: pide primero la arquitectura y los módulos principales y documenta el resto en CR
> posteriores.

## Después del bootstrap: el día a día

Igual en los dos casos. Le pides cosas a `agd` en lenguaje normal y él las clasifica:

| La petición… | `agd`… | Tú… |
|---|---|---|
| es una pregunta | responde citando los IDs | — |
| corrige código que no cumple la línea base (*patch*, hasta 40 líneas) | lo corrige citando los IDs | revisas el PR |
| es esa misma corrección, pero más grande | crea un CR `--type patch` con alcance; no cambia la línea base | apruebas con `!agd change approve CR-XXXX` |
| está cubierta por un CR aprobado | ejecuta `agd plan CR-XXXX` e implementa con `Change-Request: CR-XXXX` | revisas el PR |
| exige cambiar el diseño | crea el CR con su alcance y sus criterios de aceptación, explica por qué y se detiene | abres `!agd change design CR-XXXX` o sigues explorando |
| — dentro de la ventana de diseño | diseña en el mismo chat y pide aprobar | revisas `!agd change digest CR-XXXX` y apruebas con `!agd change approve CR-XXXX` (con `--ack` si el digest lista puntos de atención) |
| — tras la aprobación | hace el commit de aprobación, implementa con Gentle AI en la misma rama, dentro del alcance del CR, e informa del resultado por criterio | cierras con `!agd change close CR-XXXX --met all` (último commit de la rama) y abres el PR; si cada criterio tiene un `--replay`, cierra `agd` y tú solo revisas el PR y haces merge |

Cada change request va en su propia rama corta (`cr/CR-XXXX-título`) y un PR. Dentro de la rama el orden es fijo:
diseño, commit de aprobación, implementación, cierre. El CI comprueba que el commit de aprobación va antes que los
de implementación y que el código está dentro del alcance del CR. Detalle:
[la rama de un change request](workflow.md#la-rama-de-un-change-request).

| Concepto | Qué es | Dónde se escribe |
|---|---|---|
| Alcance (`scope`) | Rutas de código que el CR autoriza | `agd change new … --scope "src/x/**,tests/x/**"` o el *front matter* de `change.md` |
| Criterios de aceptación | Qué significa "terminado": `- AC-1 [FR-3, BR-2]: …` | `agd change new … --criteria "FR-3,BR-2: …"` o la sección "Acceptance criteria" de `change.md` |
| Digest | Qué aceptaría la aprobación: IDs, reglas, archivos y puntos de atención | `agd change digest CR-XXXX`; su texto, con `agd change diff CR-XXXX` |
| Verificación | Lo que ejecutará el CI: el gate y el comando de verificación del proyecto | `agd verify --strict --diff origin/main` · `agd verify --checks` |
| Cierre | Cada criterio declarado cumplido (`--met`) o dispensado (`--waived`), con su evidencia (`--evidence`, o `--replay` que se vuelve a ejecutar) o su razón (`--reason`) | `agd change close CR-XXXX --met all --evidence "AC-1=<comando>: <resultado>"`; con un `--replay` por criterio lo ejecuta el agente con `--by agent` ([cierre por el agente](governance.md#cierre-por-el-agente)) |

Detalle de cada uno: [governance.md](governance.md#alcance-y-criterios-de-aceptación-del-cr). Términos:
[glossary.md](glossary.md). Si algo falla: [governance.md](governance.md#recuperación) y
[error-codes.md](error-codes.md).

## Opcional: verificar contra la aplicación

Con la línea base aceptada, puedes dar a los agentes una forma de demostrar que la aplicación funciona, no solo que
el código respeta el diseño:

1. En OpenCode, `/verificar`. `agd` crea la CLI de control de tu aplicación (empieza por `doctor`) y te pide añadir
   su comando a `.engineering/governance.json`:

   ```json
   "verification": { "control_cli": "node tools/control-app.mjs" }
   ```

2. `/verificar` otra vez: escribe una entrada del mapa de funcionalidades por cada `UJ-n` aceptado, en
   `docs/verification/features/`. Los agentes lo mantienen sin ventana de diseño: no es parte de la línea base.
3. Desde entonces, `agd plan` trae para cada criterio la receta para verificarlo, y el comando de cierre lleva la
   evidencia.

Guía completa: [verification.md](verification.md). Si no lo usas, agd no te avisa de nada.

## Un piloto sin esfuerzo extra

Para saber en 2–4 semanas si agd compensa, no hace falta ningún paso nuevo:

1. Haz commit de lo que dejó `agd init`, incluido `.engineering/baseline-metrics.json`: el historial de Git antes de
   agd, con el que se compara el piloto.
2. Cierra cada CR como siempre: el cierre escribe su `metrics.json` (coste, errores, tiempos) y, con `gh`, importa
   sus ejecuciones del CI.
3. Haz merge: en cada push a la rama por defecto, el CI publica `agd metrics` en el resumen del job, con la sección
   **Before agd** (antes de agd frente a ahora).
4. Abre sesiones como siempre: el agente `agd` te dice al empezar lo que espera por ti, una línea por decisión. Si
   no dice nada, no hay nada que decidir. Mientras haya menos de 3 CR implementados en el periodo, el informe dirá
   `not enough data yet`.

A mano, en cualquier clon: `agd metrics` (todo) o `agd metrics --pending` (solo lo pendiente). Qué significa cada cifra y qué no se mide: [metrics.md](metrics.md).

## Comprobar que todo está bien

- [ ] `agd verify` pasa.
- [ ] `agd status` muestra la línea base `accepted` y ninguna ventana de diseño abierta.
- [ ] Al abrir `opencode`, el agente activo es `agd`.

## Siguiente lectura

- [workflow.md](workflow.md): un ejemplo completo, de un *feature* a un conflicto con la arquitectura.
- [opencode.md](opencode.md): comandos `/` y `!` dentro de OpenCode.
- [governance.md](governance.md): reglas de la línea base, los CR y el CI.
- [verification.md](verification.md): CLI de control, mapa de funcionalidades y evidencia al cerrar.
- [metrics.md](metrics.md): las cifras del piloto y las decisiones que sostienen.
