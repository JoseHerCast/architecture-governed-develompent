# Enrutamiento de modelos

## Por qué "todo terminaba en Sol"

Reproducido en OpenCode 2.2.5 con un proveedor simulado (ver `tests/host/`). Hay tres mecanismos:

1. **Herencia.** Un subagente sin `model` propio corre con el modelo por defecto de la sesión. Si tu
   sesión está en Sol, Explore/Worker/Verify también.
2. **Sobrescritura en la delegación.** La herramienta `subagent` acepta un parámetro `model`. Si el
   orquestador lo pasa (por ejemplo, el mismo modelo en que él corre), **gana sobre el modelo configurado
   del agente**. Lo vimos: un worker configurado en `cheap` corrió en `strong` porque el padre pidió `strong`.
3. **Configuración que no aplica.** Asignaciones a agentes heredados (`sdd-*`) que el flujo ODD actual ya
   no usa, o definiciones en `agents` (clave V2) que **reemplazan** el agente completo en vez de fusionarlo.

## Cómo lo resuelve `agd-guard`

El plugin (`.opencode/plugins/agd-guard.js`) lee `.engineering/models.json` y actúa en cuatro puntos del
runtime de OpenCode V2, todos verificados:

| Hook | Qué hace |
|---|---|
| `agent.transform` | Asigna en memoria el modelo preferido del rol a cada agente de la política. No reescribe archivos de Gentle AI ni crea agentes que no existen. |
| `tool.execute.before` (`subagent`) | Si la delegación pide un modelo fuera del rol (o ninguno), lo reemplaza por el preferido y lo registra como `subagent.corrected`. |
| `session.context` | En modo `enforce`, aborta antes de llamar al modelo si el agente corre fuera de su rol (`AGD_MODEL_POLICY_VIOLATION`). |
| `session.model.request` | Registra **cada** petición (incluidas título y compactación) en `.engineering/local/routing.jsonl`. |

### Modos

| `mode` | Asigna modelos | Corrige delegaciones | Bloquea | Registra |
|---|---|---|---|---|
| `observe` | no | no | no | sí |
| `correct` (por defecto) | sí | sí | no | sí |
| `enforce` | sí | sí | **sí** | sí |

Empieza en `correct`. Cuando `agd models check` diga que todos los roles son satisfacibles, pasa a `enforce`.
`unmapped_agents: "deny"` además bloquea agentes que no estén en la política (en `enforce`).

## La política: `.engineering/models.json`

Es un archivo humano-exclusivo (los agentes no pueden editarlo). Estructura:

```json
{
  "mode": "correct",
  "roles": {
    "implementation": { "models": ["opencode-go/glm-5.3-flash", "openai/gpt-6.1-terra#medium"] }
  },
  "agents": { "gentle-ai-worker": "implementation" },
  "auxiliary_models": { "title": "opencode-go/glm-5.3-flash" }
}
```

- Referencias `proveedor/modelo#variante`, tal como las lista `opencode models`. Sin `#variante`, se acepta
  cualquier variante.
- `models[0]` es el preferido (el que se asigna); el resto son alternativas **permitidas** (no se usan solas:
  si corre una de ellas, es cumplimiento; si corre otra, es violación).
- `auxiliary_models`: los ayudantes integrados de OpenCode (`title`, `summary`) corren por defecto con el
  modelo del agente principal; una sesión del arquitecto gastaría cuota de Opus para ponerse título.
  `compaction` se deja en el modelo de la sesión a propósito: un mal resumen degrada el resto de la sesión.

La política por defecto mapea los 14 agentes de Gentle AI 4.3.1 y los 3 de agd. Ver
[subscriptions.md](subscriptions.md) para la lógica de qué suscripción cubre cada rol.

## Visibilidad

```bash
agd models check
```

Compara cada modelo de la política con `opencode models` (lo que tu OpenCode puede usar ya autenticado).

```bash
agd models show
```

Muestra el modelo que OpenCode resuelve para cada agente ahora mismo (`opencode debug agents`).

```bash
agd routing report --since 24h
```

Resumen por agente de lo que realmente corrió. Cada línea de `routing.jsonl` incluye agente, rol, tipo de
petición, modelo, modelos esperados, estado (`compliant`, `violation`, `unmapped`, `auxiliary`), si se
bloqueó, la sesión y el CR activo.

**Nivel de evidencia:** `selected`, es decir, el modelo al que OpenCode despachó la petición. No se captura
la identidad que reporta el proveedor en la respuesta. Para trazas completas (tokens, latencia) usa
Langfuse ([langfuse.md](langfuse.md)).

## Interacción con "Configure Models" de Gentle AI

Si asignas modelos también desde el TUI de Gentle AI, esos quedan en su configuración y tienen precedencia
al cargar (un modelo definido en config gana sobre la asignación en memoria). El guard igual corrige las
delegaciones, registra y, en `enforce`, bloquea lo que no cumpla. Recomendación: una sola fuente, `models.json`.

## Cambiar la estrategia

Edita `models.json` (humano), reinicia OpenCode y revisa con `agd models show`. Mide con
`agd routing report` y con el tiempo hasta cambio aceptado, no con tokens por segundo.
