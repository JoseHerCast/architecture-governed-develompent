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
| **agd** (este repo) | 0.1.0 | Gobierno de arquitectura, enrutamiento de modelos, gates de CI, instalación reproducible |
| BMAD Method / Langfuse | 6.12.4 / plugin 0.7.0 | Opcionales y desacoplados |

```mermaid
flowchart LR
  subgraph Diseño["Diseño (antes del código)"]
    A[agd-analyst<br/>GPT-6.1 Sol high] --> CR[Change request<br/>changes/proposed]
    B[agd-architect<br/>Opus 5.5 high] --> CR
    R[agd-reviewer<br/>Sol high] -. revisa .-> CR
  end
  CR -->|humano: agd change approve| AP[changes/approved]
  AP -->|humano: agd change promote| BL[(Baseline normativo<br/>docs/ + baseline.json)]
  subgraph Ejecución["Ejecución (Gentle AI ODD)"]
    O[gentle-orchestrator<br/>Sol medium] --> W[gentle-ai-worker<br/>GLM 5.3 Flash]
    O --> X[gentle-ai-explore<br/>GLM / Luna]
    O --> V[gentle-ai-verify<br/>Sol medium]
  end
  BL -->|agd context / preflight| O
  G{{agd-guard<br/>plugin OpenCode}} -. asigna/corrige/bloquea modelo<br/>niega escrituras normativas .- Ejecución
  CI{{engineering-gates<br/>CI}} -. bloquea merge sin CR aprobado<br/>o con docs alterados .- BL
```

## Qué resuelve

1. **"Configuré Luna/Terra y todo termina en Sol."** Reproduje la causa en OpenCode 2.2.5: los subagentes
   sin modelo propio heredan el modelo por defecto, y el orquestador puede pasar `model` en cada llamada
   `subagent`, que **sobrescribe** el modelo del agente. El plugin `agd-guard` asigna a cada agente el
   modelo de su rol, corrige esas sobrescrituras, registra cada petición y, en modo `enforce`, bloquea
   cualquier agente que corra en un modelo fuera de su rol. → [docs/model-routing.md](docs/model-routing.md)
2. **Specs que se acumulan y quedan obsoletas.** El baseline (FR, BR, NFR, ADR, contratos) tiene IDs
   estables y estados (`accepted`, `superseded`…). Solo cambia mediante *change requests* cuyos borradores
   aprueba y promueve un humano. `odd/`, Engram y los cambios archivados son historial, nunca autoridad.
   Los agentes consultan solo lo relevante (`agd context FR-012`) en vez de leer todo. → [docs/governance.md](docs/governance.md)
3. **Diseñar antes de codificar, de verdad.** Tres barreras independientes: instrucciones + skills
   (preflight), permisos en tiempo de ejecución (el guard niega editar `docs/` y aprobar), y CI
   (código no trivial sin CR aprobado previamente, o docs que no coinciden con lo aprobado, no se integran).
4. **Replicable en cualquier máquina.** Un solo instalador (Node) para Linux, macOS y Windows con
   versiones fijadas y checksums SHA-256 verificados; todo lo del proyecto viaja en Git.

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

```bash
cd ~/code/mi-proyecto && gentle-ai skill-registry refresh
```

```bash
agd models check
```

`init` nunca sobrescribe tus archivos. Agrega `.engineering/` (política, baseline, CLI vendorizado),
`docs/` (plantillas del baseline), `changes/`, `.opencode/` (plugin, agentes, skills), el gate de CI,
`CODEOWNERS` y un bloque en `AGENTS.md`. Haz commit de todo menos `.engineering/local/`.

Después abre `opencode`, cambia con **Tab** al agente `agd-architect` y pídele:
*"Haz el bootstrap del baseline de ingeniería de este proyecto."* El flujo completo, con ejemplos, está en
[docs/workflow.md](docs/workflow.md).

## Comandos más usados

| Comando | Quién | Para qué |
|---|---|---|
| `agd preflight "<petición>" --paths src/x.py` | agente / humano | Qué dice el baseline sobre la petición, conflictos, CRs abiertos |
| `agd context FR-012 ADR-0003` · `--search` · `--paths` | agente | Texto normativo exacto, solo lo relevante, redirige lo *superseded* |
| `agd change new "<título>" --type feature --affects FR-012` | agente | Crear change request |
| `agd change draft CR-0007 docs/product/requirements.md` | agente | Copia editable del documento normativo dentro del CR |
| `agd change approve CR-0007` · `promote` · `close` | **humano** | Aprobar, aplicar al baseline (sube versión), cerrar |
| `agd verify` · `agd verify --diff origin/main` | CI / humano | Consistencia del baseline · gate de cambios del PR |
| `agd models check` · `agd models show` | humano | ¿Los modelos de la política existen aquí? ¿Qué modelo tiene cada agente? |
| `agd routing report --since 7d` | humano | Qué modelo corrió realmente por agente, cumplimiento, correcciones |
| `agd upgrade` | humano | Actualizar archivos gestionados (respeta tus modificaciones) |

## Qué está verificado y qué no

Verificado el 2026-11-05 en Linux con binarios reales (detalle en [docs/compatibility.md](docs/compatibility.md)):

- Instalación completa desde cero con el instalador (descargas con checksum, SDK, `gentle-ai install`), y `agd doctor` en verde.
- Con Gentle AI 4.3.1 real instalado, OpenCode 2.2.5 carga los 17 agentes de la política y cada uno resuelve el modelo de su rol, sin perder sus prompts.
- Prueba de host automatizada (`tests/host/`) contra OpenCode 2.2.5 con un proveedor de modelo simulado: asignación de modelos, corrección de `subagent`, bloqueo en `enforce`, negación de escrituras normativas por edición y por shell, inyección de la política.
- `gentle-ai sync` no modifica ningún archivo gestionado por agd.

No verificado: llamadas a los modelos comerciales reales (los IDs de la política se validan en tu máquina con
`agd models check`), macOS y Windows en ejecución real (el CI de este repo corre las pruebas unitarias en los tres
sistemas), y la postura de Anthropic sobre usar Claude Pro desde OpenCode.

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

- [docs/workflow.md](docs/workflow.md): uso diario, del bootstrap a un feature, con ejemplo.
- [docs/model-routing.md](docs/model-routing.md): política de modelos, modos, auditoría.
- [docs/governance.md](docs/governance.md): baseline, change requests, gates, modelo de amenazas.
- [docs/subscriptions.md](docs/subscriptions.md): Claude Pro + ChatGPT Plus + OpenCode Go.
- [docs/architecture.md](docs/architecture.md): cómo encaja cada pieza y quién es dueño de cada archivo.
- [docs/compatibility.md](docs/compatibility.md): matriz de compatibilidad y hallazgos.
- [docs/upgrade.md](docs/upgrade.md): actualizar el stack y hacer rollback.
- [docs/bmad.md](docs/bmad.md) y [docs/langfuse.md](docs/langfuse.md): componentes opcionales.
