# Empezar: repositorio nuevo o existente

Los dos casos usan los mismos pasos: instalas agd en el proyecto, apruebas una línea base inicial (`CR-0001`) y a
partir de ahí trabajas en un solo chat con el agente `agd`. Solo cambia de dónde sale esa línea base: en un
repositorio nuevo la diseñas; en uno existente se documenta lo que el código ya hace.

Requisito previo: agd instalado en la máquina (ver [README](../README.md#instalación-una-vez-por-máquina)).

## Repositorio nuevo

1. Prepara el proyecto y haz commit:

   ```bash
   agd init ~/code/mi-proyecto --name mi-proyecto --owner @tu-usuario
   cd ~/code/mi-proyecto && gentle-ai skill-registry refresh
   git add -A && git commit -m "chore: add agd governance"
   ```

2. Abre `opencode`. El agente por defecto es `agd`. Pídele:
   *"Haz el bootstrap del baseline. Es <qué hace el producto, para quién>."*
3. `agd` crea `CR-0001`, explica qué va a diseñar y se detiene. Abre el modo diseño desde el modo shell de OpenCode:

   ```text
   !agd change design CR-0001
   ```

4. Diseñáis en el mismo chat con BMAD. El agente pregunta de una en una y escribe:
   visión, requisitos (`FR-…`), reglas de negocio (`BR-…`), arquitectura, ADR y reglas ejecutables
   (`docs/architecture/rules.json`). Termina con `agd verify` y te pide aprobar.
5. Revisa `docs/` y aprueba:

   ```text
   !agd change approve CR-0001
   ```

   La línea base queda en `1.0.0 accepted` y el modo diseño se cierra. Haz commit de `docs/`, `changes/` y
   `.engineering/baseline.json`.

## Repositorio existente

Los mismos pasos, con tres diferencias:

| Paso | Qué cambia |
|---|---|
| 1. `agd init` | Se ejecuta dentro del repositorio. Nunca sobrescribe tus archivos; solo añade los de agd. |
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
| corrige código que no cumple la línea base (*patch*) | lo corrige citando los IDs | revisas el PR |
| está cubierta por un CR aprobado | implementa con `Change-Request: CR-XXXX` | revisas el PR |
| exige cambiar el diseño | crea el CR, explica por qué y se detiene | abres `!agd change design CR-XXXX` o sigues explorando |
| — dentro del modo diseño | diseña en el mismo chat y pide aprobar | apruebas con `!agd change approve CR-XXXX` |
| — tras la aprobación | implementa con Gentle AI en la misma rama | revisas el PR y cierras con `!agd change close CR-XXXX` |

Diseño y código pueden ir en la misma rama y el mismo PR, siempre que el commit de aprobación vaya antes que los
de implementación (el CI lo comprueba).

## Comprobar que todo está bien

- [ ] `agd verify` pasa.
- [ ] `agd status` muestra la línea base `accepted` y ningún modo diseño abierto.
- [ ] Al abrir `opencode`, el agente activo es `agd`.

## Siguiente lectura

- [workflow.md](workflow.md): un ejemplo completo, de un *feature* a un conflicto con la arquitectura.
- [opencode.md](opencode.md): comandos `/` y `!` dentro de OpenCode.
- [governance.md](governance.md): reglas de la línea base, los CR y el CI.
