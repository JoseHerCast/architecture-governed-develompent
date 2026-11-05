# BMAD Method (opcional, desacoplado)

BMAD aporta talleres de descubrimiento muy buenos (analista, PM, arquitecto, PRD con IDs estables).
Instalarlo dentro del mismo runtime de OpenCode que Gentle AI duplicaría agentes, instrucciones y flujos, y el
orquestador de Gentle AI solo delega a sus propios agentes. Por eso agd lo trata como **herramienta externa cuyo
producto son documentos**, no como parte del runtime.

Versión fijada: `bmad-method` **6.12.4** (estable). La v7 está en *preview*: no la uses para un entorno reproducible.
No ejecuté el instalador de BMAD en la verificación de este harness.

## Cómo usarlo sin conflictos

1. Usa un directorio aparte (no el repo gobernado), por ejemplo `~/workshops/mi-proyecto`:

   ```bash
   mkdir -p ~/workshops/mi-proyecto && cd ~/workshops/mi-proyecto && npx bmad-method@6.12.4 install
   ```

2. Ejecuta allí los flujos de análisis, PRD y arquitectura de BMAD con el modelo que prefieras.
3. Lleva los entregables al repo gobernado como **insumo**, no como baseline: pídele a `agd-architect`
   *"Haz el bootstrap del baseline usando ~/workshops/mi-proyecto/docs/prd.md y architecture.md como insumo"*.
   El arquitecto los convierte al formato de agd (IDs FR/BR/NFR, ADR, `components.json`) dentro de un CR.
4. Revisión y aprobación como cualquier otro CR.

El baseline no depende de qué herramienta generó los documentos: lo que importa es que pasaron por un CR aprobado.
