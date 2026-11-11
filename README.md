# Architecture-Governed Development (agd)

Un harness reproducible para desarrollar software con agentes de IA donde **los requerimientos, las
reglas de negocio y la arquitectura aprobados mandan sobre la implementación**, y donde cada fase usa
**el modelo correcto de la suscripción correcta**, con evidencia de que así fue.

Funciona sobre el stack que ya usas, sin reemplazarlo:

| Componente | Versión fijada | Rol |
|---|---|---|
| [OpenCode](https://www.npmjs.com/package/@opencode/cli) V2 | 2.2.5 | Interfaz única; conecta Claude Pro, ChatGPT Plus y OpenCode Go |
| [Gentle AI](https://github.com/Gentleman-Programming/gentle-ai) | 4.3.1 | Orquestación y ejecución ODD, revisiones (sin cambios) |
| [Engram](https://github.com/Gentleman-Programming/engram) | 3.6.2 | Memoria operativa entre sesiones (**no** normativa) |
| [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) | 6.12.4 | Motor de diseño: escribe el baseline (brief, PRD, UX, arquitectura, historias); sin sus skills de ejecución |
| **agd** (este repo) | 0.9.0 | Gobierno de arquitectura, enrutamiento de modelos, gates de CI, instalación y actualización reproducibles |
| Langfuse | plugin 0.7.0 | Opcional: trazas completas |

```mermaid
flowchart LR
  subgraph Diseño["Diseño / rediseño explícito"]
    A[agd-analyst + BMAD<br/>GPT-6.1 Sol high] -->|edita| D[docs/design · docs/product]
    B[agd-architect + BMAD<br/>Opus 5.5 high] -->|edita| E[docs/design/architecture · ADR · contratos]
    R[agd-reviewer<br/>Sol high] -. revisa .-> CR[Change request]
    D --- CR
    E --- CR
  end
  CR -->|humano: agd change approve| BL[(Baseline aceptado<br/>docs/ + baseline.json vX.Y)]
  subgraph Ejecución["Ejecución (Gentle AI ODD)"]
    O[gentle-orchestrator<br/>Sol medium] --> W[gentle-ai-worker<br/>GLM 5.3 Flash]
    O --> X[gentle-ai-explore<br/>GLM / Luna]
    O --> V[gentle-ai-verify<br/>Sol medium]
  end
  BL -->|agd context / preflight| O
  O -. "necesita otro diseño → abre CR y se detiene" .-> CR
  G{{agd-guard<br/>plugin OpenCode}} -. asigna/corrige/bloquea modelo<br/>niega a implementación editar docs/ .- Ejecución
  CI{{engineering-gates<br/>CI}} -. bloquea merge sin CR aprobado<br/>o con docs alterados .- BL
```

## Qué resuelve

1. **"Configuré Luna/Terra y todo termina en Sol."** Reproduje la causa en OpenCode 2.2.5: los subagentes
   sin modelo propio heredan el modelo por defecto, y el orquestador puede pasar `model` en cada llamada
   `subagent`, que **sobrescribe** el modelo del agente. El plugin `agd-guard` asigna a cada agente el
   modelo de su rol, corrige esas sobrescrituras, registra cada petición y, en modo `enforce`, bloquea
   cualquier agente que corra en un modelo fuera de su rol. → [docs/model-routing.md](docs/model-routing.md)
2. **El diseño manda sobre la implementación.** Un solo agente, `agd` (el agente por defecto en OpenCode), consulta el
   baseline, te dice cuándo una petición exige rediseño y abre un change request. Solo cuando tú abres su ventana de
   diseño (`!agd change design CR-0007`) edita `docs/` con BMAD; tras tu `agd change approve` implementa con Gentle AI
   ODD, en el mismo chat. Fuera de la ventana, la implementación no puede cambiar el baseline. `agd-analyst` y
   `agd-architect` siguen disponibles como alternativa. → [docs/governance.md](docs/governance.md)
3. **La implementación no puede saltarse el diseño.** Antes de editar cualquier archivo, un agente de implementación tiene
   que haber consultado el baseline (`agd preflight`): si no, la edición se niega. Y las decisiones de arquitectura son
   ejecutables (`docs/architecture/rules.json`): una edición que introduce un import prohibido (p. ej. el núcleo importando un
   adaptador) se bloquea al momento y el CI la rechaza.
4. **Documentación proporcional.** Un catálogo estándar en tres niveles: lo esencial para todo proyecto, lo que conviene
   cuando crece y lo que exige la escala. Además, documentos específicos que activa el riesgo (API → contratos, base de
   datos → modelo de datos, datos personales → seguridad y privacidad…). `agd docs` mide el repositorio y dice "con esto
   basta" o "ya creció, conviene definir X porque Y". → [docs/documentation.md](docs/documentation.md)
5. **Specs que no se acumulan ni quedan obsoletas.** Una ubicación fija por documento (BMAD actualiza en su lugar), IDs estables
   con estados (`superseded` redirige al sucesor) y un registro de IDs en `baseline.json` que impide reutilizarlos o
   borrarlos al aprobar. `odd/`, Engram (memoria operativa) y lo archivado son historial, nunca autoridad. Los agentes
   consultan solo lo relevante (`agd context FR-12`). Tres barreras: instrucciones y skills; permisos en tiempo de ejecución
   (OpenCode + guard); y CI (código no trivial sin un CR aprobado, fuera del alcance que ese CR autoriza, amparado en
   un CR ya cerrado o comprometido antes del commit de aprobación, o `docs/` modificado sin aprobación o después de
   ella, no se integra). El CI juzga cada PR con el `governance.json` de la rama base: un PR no relaja su propio gate.
   Cada CR declara su alcance y sus criterios de aceptación; la aprobación muestra un digest de lo que cambia y exige
   `--ack` para reescribir un ítem aceptado o debilitar una regla; el implementador recibe la orden de trabajo
   (`agd plan`) generada del CR, no un resumen.
6. **Diseño con BMAD, ejecución con Gentle AI.** BMAD queda configurado para escribir en `docs/design/` con rutas fijas y las
   reglas del baseline inyectadas; agd elimina sus 11 skills de ejecución, que competirían con ODD. → [docs/bmad.md](docs/bmad.md)
7. **Replicable y actualizable en cualquier máquina.** Un solo instalador (Node) para Linux, macOS y Windows con
   versiones fijadas y checksums SHA-256 verificados. `agd update` actualiza OpenCode, Gentle AI, Engram, BMAD y el
   plugin de Langfuse de forma controlada, con rollback. → [docs/upgrade.md](docs/upgrade.md)

## Instalación (una vez por máquina)

Requisitos: **git**, **Node.js ≥ 22** (y en Windows, **Go ≥ 1.25.10**, porque Gentle AI no publica binario para Windows).

```bash
git clone https://github.com/josehercast/architecture-governed-develompent.git ~/agd
cd ~/agd
```

Ver qué haría, sin cambiar nada:

```bash
./bootstrap/install.sh --dry-run
```

Instalar OpenCode, el SDK de plugins, Engram y Gentle AI (versiones de `stack.lock.json`) y configurar Gentle AI para OpenCode:

```bash
./bootstrap/install.sh --setup-gentle-ai
```

En Windows (PowerShell):

```powershell
powershell -ExecutionPolicy Bypass -File bootstrap\install.ps1 --setup-gentle-ai
```

La configuración de Gentle AI instala los componentes del preset `full-gentleman` **excepto GGA**: el guard de agd y
los gates de CI ya gobiernan commits y revisiones. Esto no desinstala una copia previa de GGA ni sus hooks en otros
repositorios; para quitarla: `gentle-ai uninstall --agent opencode --components gga` (pide confirmación; revisa antes qué hooks de GGA tienes en otros repos).

Los binarios quedan en `~/.local/bin` (Windows: `%LOCALAPPDATA%\Programs\agd\bin`); el instalador te dice si
falta agregarlo al `PATH`. Agrega también `~/agd/bin` al `PATH` para tener el comando `agd`.

Conecta tus suscripciones (interactivo; las credenciales nunca salen de tu máquina ni van a Git):

```bash
opencode auth login openai
```

```bash
opencode auth login opencode-go
```

```bash
opencode auth login claude-agent
```

Comprueba todo:

```bash
agd doctor
```

Detalles y salvedades de cada suscripción: [docs/subscriptions.md](docs/subscriptions.md).

## Gobernar un proyecto

```bash
agd init ~/code/mi-proyecto --name mi-proyecto --owner @tu-usuario
```

El proyecto vive en su propia carpeta y repositorio, nunca dentro del clon de agd. Los `docs/` del clon son los
manuales de agd: gobernados como baseline, cada actualización de agd parecería un cambio de diseño. `agd init` lo
rechaza salvo con `--in-harness`.

Haz commit del baseline en cuanto se apruebe (`agd verify` avisa con `BASELINE_UNTRACKED`), para que las revisiones
y el CI vean sus cambios posteriores.

```bash
cd ~/code/mi-proyecto && gentle-ai skill-registry refresh
```

```bash
agd models check
```

Los modelos se configuran **por proyecto**, en `.engineering/models.json`: `roles` define el modelo preferido y las
alternativas permitidas, y `agents` asigna cada agente a un rol. Lo más cómodo es hacerlo desde OpenCode con **`/modelos`**.
Las skills de BMAD usan el modelo del agente que las ejecuta (`agd-analyst`, `agd-architect`); los agentes de Gentle AI
usan sus roles en ese mismo archivo. Detalle en [docs/model-routing.md](docs/model-routing.md).

`init` nunca sobrescribe tus archivos. Agrega `.engineering/` (política, baseline, CLI vendorizado),
`docs/` (plantillas del baseline), `changes/`, `.opencode/` (plugin, agentes, skills), BMAD (`_bmad/`,
`.agents/skills/bmad-*`, salvo `--no-bmad`), el gate de CI, `CODEOWNERS` y un bloque en `AGENTS.md`, y registra
el proyecto para `agd update --all-projects`. Haz commit de todo (lo local ya queda en `.gitignore`).

Después abre `opencode` y pídele al agente `agd` (el agente por defecto): *"Haz el bootstrap del baseline de ingeniería
de este proyecto"*. Abre `CR-0001` y te pide abrir su ventana de diseño (`!agd change design CR-0001`); diseña en el mismo
chat. Cuando estés conforme: `!agd change approve CR-0001`. A partir de ahí `agd` implementa con Gentle AI. Si prefieres
agentes separados, cambia con **Tab** a `agd-analyst` y luego a `agd-architect`. El flujo completo, con ejemplos, está en
[docs/workflow.md](docs/workflow.md). Repositorio nuevo o existente, paso a paso: [docs/getting-started.md](docs/getting-started.md).

## Trabajar desde OpenCode

No necesitas la terminal para el día a día. Dentro de OpenCode:

- **Comandos `/`**: `/bootstrap`, `/disenar`, `/arquitectura`, `/documentacion`, `/revisar`, `/aprobar`, `/implementar`, `/estado`,
  y **`/modelos`** para elegir con menús qué modelo usa cada rol de Gentle AI y de BMAD.
  Cada uno abre el flujo con el agente y las reglas correctas.
- **Conversación normal** con `agd`, el agente por defecto: consulta, diseña cuando abres la ventana e implementa tras
  tu aprobación. **Tab** sigue cambiando a `agd-analyst`, `agd-architect` o el orquestador de Gentle AI.
- **Modo shell `!`** para lo que solo tú decides: `!agd change design CR-0007`, `!agd change approve CR-0007`,
  `!agd change close CR-0007 --met all`, `!agd status`, `!agd routing report`.

Los agentes ejecutan por sí mismos las consultas (`agd preflight`, `agd context`, `agd verify`). Detalle y un día de
ejemplo: [docs/opencode.md](docs/opencode.md).

## Mantener todo actualizado

```bash
agd update --check
```

```bash
agd update --all-projects
```

Descubre las versiones estables nuevas, bloquea los saltos de versión mayor (salvo `--allow-major`), mueve OpenCode
y su SDK juntos, fija los checksums de los releases, instala, ejecuta `gentle-ai sync`, actualiza BMAD y los archivos
gestionados en cada proyecto y muestra `agd doctor`. Si algo sale mal: `agd update --rollback --all-projects`.
Haz commit de `stack.lock.json` y en tus otras máquinas ejecuta `agd update --self --all-projects`.

## Comandos más usados

| Comando | Quién | Para qué |
|---|---|---|
| `agd preflight "<petición>" --paths src/x.py` | agente / humano | Qué dice el baseline sobre la petición, conflictos, CRs abiertos |
| `agd context FR-012 ADR-0003` · `--search` · `--paths` | agente | Texto normativo exacto, solo lo relevante, redirige lo *superseded* |
| `agd change new "<título>" --type feature --affects FR-12 --scope "src/x/**,tests/x/**"` | agente | Abrir un change request (diseño o rediseño) con las rutas de código que autoriza |
| `agd change design CR-0007` · `--close` | **humano** | Abrir la ventana de diseño de un CR (permite editar `docs/` y registra los archivos) · cerrarla sin aprobar |
| `agd change digest CR-0007` | agente / humano | Qué aceptaría la aprobación: IDs añadidos, cambiados y reescritos, cambios de reglas y `except`, archivos |
| `agd change approve CR-0007 [--ack]` | **humano** | Aceptar el diseño (valida, sube la versión del baseline, registra huellas e IDs); `--ack` acepta los puntos de atención del digest |
| `agd plan CR-0007` | agente / humano | Orden de trabajo de un CR aprobado: alcance, cada criterio con sus IDs y rutas, reglas, verificaciones |
| `agd change close CR-0007 --met all` · `--met AC-1 --waived AC-2` | **humano** | Cerrar el CR declarando cada criterio de aceptación como cumplido o dispensado |
| `agd verify` · `agd verify --diff origin/main` | CI / humano | Consistencia del baseline y reglas de arquitectura · gate de cambios del PR |
| `agd arch check [archivos]` | agente / humano / CI | Reglas de arquitectura ejecutables (`docs/architecture/rules.json`) |
| `agd docs [--expect has_api,…]` · `agd docs new <clave>` | agente / humano | Qué documentación corresponde ahora y por qué · crearla desde su plantilla |
| `agd models check` · `agd models show` | humano | ¿Los modelos de la política existen aquí? ¿Qué modelo tiene cada agente? |
| `agd routing report --since 7d` | humano | Qué modelo corrió realmente por agente, cumplimiento, correcciones |
| `agd usage --since 7d [--by model\|agent\|role\|day]` | humano / agente | Tokens y costo por modelo, agente, rol o día (también en la barra lateral de OpenCode) |
| `agd limits [--discover]` | humano / agente | Uso de los límites de 5 h, semanal y mensual de Claude, ChatGPT y OpenCode Go (también en la barra lateral) |
| `agd models profile [nombre]` | humano | Perfiles de modelos (equilibrado, ahorra-claude, ahorra-gpt) y cambio del activo; cada rol cae a Claude → GPT → OpenCode Go |
| `agd update [--check] [--all-projects] [--rollback]` | **humano** | Actualizar las herramientas del stack y los proyectos |
| `agd upgrade` | humano | Actualizar archivos gestionados de un proyecto (respeta tus modificaciones) |

## Qué está verificado y qué no

Verificado el 2026-11-05 en Linux con binarios reales (detalle en [docs/compatibility.md](docs/compatibility.md)):

- Instalación completa desde cero con el instalador (descargas con checksum, SDK, `gentle-ai install`), y `agd doctor` en verde.
- Con Gentle AI 4.3.1 real instalado, OpenCode 2.2.5 carga los 17 agentes de la política y cada uno resuelve el modelo de su rol, sin perder sus prompts.
- Prueba de host automatizada (`tests/host/`) contra OpenCode 2.2.5 con un proveedor de modelo simulado: asignación de modelos, corrección de `subagent`, bloqueo en `enforce`, negación de escrituras normativas por edición y por shell, inyección de la política.
- `gentle-ai sync` no modifica ningún archivo gestionado por agd.
- BMAD 6.12.4 real instalado por `agd init`: sus propios resolvers confirman que escribe en `docs/design/` con rutas fijas; quedan 18 skills de diseño.
- Separación diseño/implementación en OpenCode real: los agentes de diseño pueden editar `docs/` y todos los de Gentle AI no
  (ni por edición ni por shell); el arquitecto no puede escribir código.
- `agd update` con versiones reales: Engram, OpenCode + SDK y BMAD hacia atrás y rollback, con `gentle-ai sync`.

Verificado después en Windows:

- 2026-11-10: pruebas unitarias (`npm test`, 123/123) y prueba de host contra el binario real de OpenCode 2.2.5 con
  modelo simulado (5/5), incluida la llegada de la orden de trabajo al prompt del subagente.
- 2026-11-06: prueba en vivo del flujo de un solo agente (`agd`) con `opencode-go/kimi-k2.7-code`: preflight, CR,
  ventana de diseño, aprobación, commit con `Change-Request:` y `verify --diff` con diseño y código en una rama.

No verificado: los modelos comerciales de la política (sus IDs se validan en tu máquina con `agd models check`); con
un modelo real, la negación del guard, la delegación a subagentes de Gentle AI y el flujo de alcance, criterios y
orden de trabajo (cubiertos por pruebas unitarias y por la prueba de host con modelo simulado); la instalación real
en macOS y Windows (el CI de este repo corre las pruebas unitarias en los tres sistemas); y la postura de Anthropic
sobre usar Claude Pro desde OpenCode.

## Estructura del repositorio

```
bootstrap/        install.sh / install.ps1 (solo validan prerrequisitos y llaman a agd install)
bin/              lanzadores agd (sh, cmd, ps1)
stack.lock.json   versiones fijadas + checksums: la única fuente de verdad del stack
tools/agd/        CLI sin dependencias (se vendoriza en cada proyecto como .engineering/agd/)
harness/          archivos gestionados: plugin, agentes, skills, política, workflow de CI
template/         semillas del proyecto (se crean una vez y pasan a ser tuyas)
tests/unit/       pruebas unitarias (node --test)
tests/host/       prueba contra un binario real de OpenCode con proveedor loopback
docs/             documentación
```

## Documentación

- [docs/getting-started.md](docs/getting-started.md): empezar en un repositorio nuevo o existente.
- [docs/opencode.md](docs/opencode.md): trabajar desde OpenCode (comandos `/` y `!`).
- [docs/documentation.md](docs/documentation.md): qué documentación lleva cada proyecto según su tamaño y riesgo.
- [docs/workflow.md](docs/workflow.md): uso diario, del bootstrap a un feature, con ejemplo.
- [docs/model-routing.md](docs/model-routing.md): política de modelos, modos, auditoría.
- [docs/governance.md](docs/governance.md): baseline, change requests, gates, modelo de amenazas.
- [docs/subscriptions.md](docs/subscriptions.md): Claude Pro + ChatGPT Plus + OpenCode Go.
- [docs/architecture.md](docs/architecture.md): cómo encaja cada pieza y quién es dueño de cada archivo.
- [docs/compatibility.md](docs/compatibility.md): matriz de compatibilidad y hallazgos.
- [docs/upgrade.md](docs/upgrade.md): `agd update`, rollback y sincronizar varias máquinas.
- [docs/bmad.md](docs/bmad.md): BMAD para descubrimiento y diseño.
- [docs/langfuse.md](docs/langfuse.md): trazas completas (opcional).
