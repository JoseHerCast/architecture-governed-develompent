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
| `tool.execute.before` (`subagent`) | Si la delegación pide un modelo fuera del rol (o ninguno), lo reemplaza por el preferido y lo registra como `subagent.corrected`. Antes, si otra delegación de la misma sesión sigue en curso y el CR que se implementa toca un componente por debajo del nivel `parallel`, la niega (`AGD_PARALLEL_NOT_TRUSTED`, [confianza](governance.md#confianza-antes-que-paralelismo)): corregir el modelo no cambia cuántos subagentes corren a la vez. |
| `tool.execute.after` (`subagent`) | Marca la delegación como terminada, para que la siguiente no cuente como simultánea. |
| `session.context` | En modo `enforce`, aborta antes de llamar al modelo si el agente corre fuera de su rol (`AGD_MODEL_POLICY_VIOLATION`). |
| `session.model.request` | Registra **cada** petición (incluidas título y compactación) en `.engineering/local/routing.jsonl`. |
| `event.subscribe` (`session.step.ended`) | Registra tokens y costo de cada paso en `.engineering/local/usage.jsonl`, con el agente, rol y modelo de la petición. |

### Modos

| `mode` | Asigna modelos | Corrige delegaciones | Bloquea | Registra |
|---|---|---|---|---|
| `observe` | no | no | no | sí |
| `correct` (por defecto) | sí | sí | no | sí |
| `enforce` | sí | sí | **sí** | sí |

Empieza en `correct`. Cuando `agd models check` diga que todos los roles son satisfacibles, pasa a `enforce`.
`unmapped_agents: "deny"` además bloquea agentes que no estén en la política (en `enforce`).

## Configurarla desde OpenCode: `/modelos`

En la TUI de OpenCode escribe `/modelos` (o búscalo en la paleta con `ctrl+p` → "AGD"). Se abre un menú con los roles
agrupados en **Diseño · BMAD** (los agentes `agd-*`, con los que corren las skills de BMAD) y **Gentle AI**
(implementación y revisión). Desde ahí puedes:

- cambiar el modelo preferido de un rol, eligiendo de la lista de modelos que tu OpenCode tiene conectados (y su variante);
- agregar o quitar alternativas permitidas;
- asignar un agente a un rol, o crear un rol nuevo;
- cambiar los modelos auxiliares (títulos y resúmenes) y el modo (`observe` / `correct` / `enforce`);
- ver qué modelo usa realmente cada agente en este momento.

Cada cambio muestra un resumen y pide confirmación. Se escribe en `.engineering/models.json` y el menú pide a OpenCode
que recargue los agentes ([cuándo hace falta reiniciar](#cuándo-hace-falta-reiniciar-opencode)). Es una acción tuya
desde la interfaz; los agentes siguen sin poder modificar la política. El plugin lo registra `agd install` en la
configuración de interfaz de OpenCode (`cli.json`), y `agd doctor` comprueba que esté registrado.

**BMAD no tiene un modelo por skill:** sus skills corren con el modelo del agente que las invoca: `agd` dentro de la
ventana de diseño (con su rol de diseño, ver abajo), o `agd-analyst` y `agd-architect` si usas los agentes separados.
Para cambiar el modelo con el que trabaja BMAD, cambia el rol de esos agentes.

### Cuándo hace falta reiniciar OpenCode

El guard asigna el modelo de cada agente cuando OpenCode carga los agentes. La regla es una sola:

| Cómo cambiaste la política | Qué hacer |
|---|---|
| Con `/modelos` | Nada: el menú recarga los agentes y lo confirma ("Aplicada: OpenCode recargó los agentes"). Si no pudo, el mismo aviso te pide reiniciar |
| Editando `models.json` a mano, o con `agd models profile <nombre>` | Reiniciar OpenCode (o entrar en `/modelos` → Perfil y guardar) |

Sin reiniciar, la corrección de delegaciones, el registro y el bloqueo de `enforce` ya leen la política nueva; lo
que sigue con el modelo anterior es el agente principal de las sesiones abiertas.

### Modelo de diseño mientras hay una ventana abierta

En el flujo de un solo agente, `agd` diseña e implementa en el mismo chat. Para que diseñe con el modelo de diseño,
`models.json` tiene un mapa opcional en su raíz:

```json
"design_window_role": { "agd": "architecture" }
```

| Momento | Rol de `agd` |
|---|---|
| Sin ventana de diseño | El de `agents`: `orchestration` |
| Con una ventana abierta (`agd change design <CR>`) | El de `design_window_role`: `architecture` |

- Vale para cualquier agente de `agents`; el rol debe existir en `roles`. Sin la clave, el agente usa siempre su rol.
- Mientras la ventana está abierta, se aceptan como cumplimiento tanto los modelos del rol de diseño como los del
  rol habitual: una sesión que empezó antes de abrir la ventana no se bloquea.
- Al abrirse o cerrarse la ventana, el guard pide a OpenCode que recargue los agentes en la siguiente petición al
  modelo. **No está verificado que una sesión ya abierta cambie de modelo en ese momento.** Para estar seguro de
  diseñar con el modelo de diseño: abre la ventana y empieza una sesión nueva, o compruébalo con `agd models show`,
  que indica `(design window CR-0007 open; usually orchestration)`.
- En modo `observe` no se asigna nada.
- Un `models.json` creado antes de esta opción no la tiene: añádela a mano ([upgrade.md](upgrade.md)).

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

La política por defecto mapea 18 agentes: los 14 de Gentle AI 4.3.1 y los 4 de agd (`agd`, `agd-analyst`,
`agd-architect`, `agd-reviewer`). Ver
[subscriptions.md](subscriptions.md) para la lógica de qué suscripción cubre cada rol.

## Visibilidad

```bash
agd models check
```

Compara cada modelo de la política con `opencode models` (lo que tu OpenCode puede usar ya autenticado).

```bash
agd models show
```

Muestra el modelo que OpenCode resuelve para cada agente ahora mismo (`opencode debug agents`); `--all` incluye los
agentes fuera de la política. `models check` y `models show` son de solo lectura: no escriben en `routing.jsonl`.

```bash
agd routing report --since 24h
```

Resumen por agente de lo que realmente corrió. Cada línea de `routing.jsonl` incluye agente, rol, tipo de
petición, modelo, modelos esperados, estado (`compliant`, `violation`, `unmapped`, `auxiliary`), si se
bloqueó, la sesión y el CR activo.

**Nivel de evidencia:** `selected`, es decir, el modelo al que OpenCode despachó la petición. No se captura
la identidad que reporta el proveedor en la respuesta. Para trazas completas (latencia, herramientas, prompts) usa
Langfuse ([langfuse.md](langfuse.md)).

## Consumo: tokens y costo por modelo

El guard escribe una línea en `.engineering/local/usage.jsonl` por cada paso del modelo (evento `session.step.ended`
de OpenCode). Cada línea incluye sesión, agente, rol, modelo, tokens de entrada, salida, razonamiento y caché
(lectura y escritura) y costo. No se versiona.

**En OpenCode**, la barra lateral de la sesión muestra la sección **Consumo**:

```text
Consumo
gpt-6.1-terra#high          18k
  ent 15k · sal 3.1k · caché 40k · $0.21
claude-sonnet              1.0k
  ent 900 · sal 100
Sesión                      19k · $0.21
Proyecto hoy               1.5k · $0.50
Proyecto 7 días            3.5k · $0.50
```

- Los datos de la sesión salen de sus mensajes y los de sus subagentes, así que cada delegación cuenta con el modelo
  que realmente la atendió.
- Los totales del proyecto salen de `usage.jsonl`.
- La sección se actualiza después de cada respuesta.
- Viene en el mismo plugin de TUI que `/modelos`, así que no hay nada extra que registrar.

**En la terminal:**

```bash
agd usage --since 7d                 # por modelo
agd usage --since 30d --group-by role   # por rol: diseño (BMAD) vs. implementación (Gentle AI)
agd usage --group-by agent              # también: day, session (--by es un alias de --group-by en este comando)
agd usage --json                     # para hojas de cálculo o dashboards
```

**Qué significa el costo:** es el que OpenCode calcula con su catálogo de precios (models.dev).

- Con una API por token es tu gasto real.
- Con una suscripción (Claude Pro, ChatGPT Plus) puede salir en $0 o con el precio equivalente de API, no lo que
  pagas.
- Con OpenCode Go, compáralo con el panel de tu cuenta.
- Cuánto te queda del límite de la suscripción no sale del costo: está en la sección siguiente.

Los tokens, en cambio, son exactos en todos los casos: es la medida para comparar modelos y fases.
Los tokens de caché se muestran aparte y no se suman al total, porque cuestan mucho menos.

## Límites de suscripción: barras de 5 horas y semanal

En la barra lateral, sobre "Consumo", la sección **Límites** muestra una barra de 0 a 100 % por proveedor, para la
ventana de 5 horas y para la semanal, con la hora a la que se reinicia:

```text
Límites
ChatGPT                  hace 3 h
  sem ██████████  95%
Claude                 hace 3 min
  5h  ████████░░  78%  13:00
  sem ███░░░░░░░  31%  lun 09:00
```

**Cómo se obtiene:** de forma pasiva. Claude y ChatGPT incluyen el uso de tu cuenta en las respuestas que OpenCode
ya recibe, y el guard lo lee con los hooks `http.response` y `experimental.ws.receive`.

| Proveedor | Qué se lee | Estado |
|---|---|---|
| Claude (Pro/Max por OAuth) | `anthropic-ratelimit-unified-5h-*` y `anthropic-ratelimit-unified-7d-*` (uso 0–1 y reinicio) | formato tomado de herramientas de la comunidad; Anthropic no lo documenta |
| ChatGPT (Plus por OAuth, Codex) | `x-codex-primary-*` (5 h) y `x-codex-secondary-*` (semanal), o `rate_limits` en el stream | ídem; OpenAI no lo documenta |
| OpenCode Go | La API de uso del propio OpenCode (`client.experimental.usage.limits()`): ventana de 5 h, semanal y **mensual** | oficial de OpenCode, aunque experimental; la consulta el plugin de la TUI cada minuto y tras cada respuesta |

- No se leen credenciales ni se hacen peticiones extra.
- El dato se guarda por usuario, no por proyecto, porque el límite es de tu cuenta. En Windows va en
  `%LOCALAPPDATA%\agd\limits.json`; en Linux y macOS, en `~/.local/state/agd/limits.json`.
- Entre usos, la barra muestra el último valor visto, con su antigüedad ("hace 3 h").
- Cuando pasa la hora de reinicio, la barra baja a 0 % ("reiniciado").
- Una barra al 90 % o más se resalta.
- Solo se capturan límites en proyectos gobernados, donde corre el guard.

**En la terminal:**

```bash
agd limits              # las mismas barras
agd limits --discover   # además, cada encabezado con forma de límite que envió cada proveedor
```

`--discover` sirve para confirmar formatos si una barra no aparece. Nunca guarda encabezados de autorización ni cookies.

## Perfiles y fallback: Claude → GPT → OpenCode Go

Para no depender siempre de GPT o de Claude, `models.json` define, por rol, **modelos equivalentes de cada familia**
(`catalog`) y **perfiles** que eligen con qué familia empieza cada rol. Cada rol se convierte en una **cadena de
fallback**:

```text
familia principal del perfil → las otras, en orden Claude → GPT → OpenCode Go (siempre al final)
```

La plantilla trae tres perfiles de calidad parecida, para repartir las cuotas:

| Perfil | Cuándo usarlo | Diseño (arquitectura, requisitos) | Volumen (orquestación, exploración, implementación) | Revisión |
|---|---|---|---|---|
| `equilibrado` | uso normal | Claude y GPT | OpenCode Go (orquesta GPT) | GPT y Claude (independiente) |
| `ahorra-claude` | la cuota de Claude va justa | GPT | OpenCode Go | Go y GPT (independiente) |
| `ahorra-gpt` | la cuota de ChatGPT va justa | Claude | OpenCode Go | Go y Claude (independiente) |

Ejemplo, rol `architecture` en `equilibrado`:

```text
claude-agent/claude-opus-5-5#high → openai/gpt-6.1-sol#high → opencode-go/kimi-k2.7-code → opencode-go/glm-5.3-flash
```

**Cómo funciona el fallback** (verificado en OpenCode 2.2.5 con un proveedor que responde 429):

1. **Al iniciar**, cada agente toma el primer modelo de su cadena cuyo proveedor tenga cuota. Un proveedor se salta si
   está en pausa o si alguna de sus ventanas pasó el 98 % (`fallback.exhausted_at`).
2. **Si a mitad de una sesión** un proveedor responde que se acabó la cuota (OpenCode lo clasifica como
   `provider.quota` / 429):
   - el guard pone ese proveedor **en pausa** hasta su reinicio (el `retry-after`, o el reinicio de su ventana);
   - cambia la sesión al siguiente modelo disponible de la cadena;
   - **reintenta la misma petición en el acto**, sin que hagas nada.
3. Las sesiones siguientes empiezan directamente en el siguiente eslabón mientras dure la pausa.
4. La barra lateral muestra "Claude en pausa hasta 14:20". El cambio queda registrado como evento `fallback` en
   `agd routing report`.
5. Los agentes sin rol usan la cadena de `fallback.default_role` (orquestación).

**Cambiar de perfil:**
- en OpenCode: `/modelos` → **Perfil activo**. Ahí mismo eliges, por rol, el modelo de Claude, GPT u OpenCode Go y
  ves su cadena completa;
- en la terminal:

```bash
agd models profile                 # perfiles, cuál está activo y con qué familia empieza cada rol
agd models profile ahorra-claude   # cambiar (solo humanos; después, reinicia OpenCode)
```

**Un `models.json` sin perfiles** sigue funcionando como antes. Para añadirlos sin perder tus modelos:

```bash
agd models profiles init   # tus modelos pasan al catálogo de su familia; lo que falte sale de la plantilla
agd models check           # verifica cada modelo de cada cadena y que todas terminen en OpenCode Go
```

Los ids de OpenCode Go de la plantilla (`kimi-k2.7-code`, `glm-5.3-flash`) se verifican con `agd models check`:
si alguno no existe en tu cuenta, cámbialo en `/modelos`. Pon al menos dos modelos de Go por rol. Así, cuando un perfil
empieza con Go, el segundo sigue siendo el colchón final.

## Escalamiento por falta de progreso

El fallback cambia de modelo cuando **un proveedor se queda sin cuota**. El escalamiento lo cambia cuando **un
modelo deja de avanzar**, aunque le quede cuota: la verificación falla una y otra vez en la misma sesión.

**Qué cuenta.** Solo el código de salida de los comandos de verificación que el agente ejecuta en la shell:

| Comando | Dónde se configura |
|---|---|
| El de los tests, linters y build | `ci.verification_command` en `governance.json` |
| La CLI de control de la aplicación (también ejecuta los replays) | `verification.control_cli` en `governance.json` |
| Cualquier otro que quieras contar (por ejemplo `npm test` o `pytest` si no hay `verification_command`) | `escalation.commands` en `models.json`: expresiones regulares |

Ningún otro comando cuenta ni rompe la racha. Un comando que el guard o los permisos niegan no llegó a
ejecutarse: tampoco cuenta. No hay juicio de un LLM: es determinista.

**Qué pasa:**

1. Cada ejecución que falla suma uno a la racha de esa sesión; una que pasa la pone a cero. Cada subagente tiene su
   propia sesión y su propia racha.
2. Al llegar a `escalation.after_failures` (3 por defecto) fallos seguidos, el guard pasa la sesión al **siguiente
   modelo de la cadena de su rol** que no haya probado ya, saltando los proveedores en pausa, el mismo orden
   del fallback. El agente recibe, con el resultado del comando que falló, la nota `AGD_NO_PROGRESS`. La nota
   dice a qué modelo pasó y le pide nombrar la causa antes de volver a editar.
3. Si en la cadena no queda ningún modelo sin probar, el guard no cambia nada y la nota pide al agente **dejar de
   cambiar código e informarte**: qué falla, qué intentó y su mejor hipótesis.
4. Cada paso queda en `routing.jsonl` como `escalation` o `escalation.exhausted` (agente, rol, modelo de origen
   y destino, fallos, comando). `agd routing report` lista los cambios de modelo de las sesiones, tanto los
   del fallback como los del escalamiento.

En modo `observe` solo se registra (`observed_only`): ni cambia el modelo ni avisa al agente.

```jsonc
// .engineering/models.json (edición solo humana)
"escalation": {
  "after_failures": 3,             // 0 lo apaga
  "commands": ["^npm test", "\\bpytest\\b"]   // opcional; agd verify da ESCALATION_PATTERN si una no es válida
}
```

**El orden de la cadena decide hacia dónde escala.** Con el perfil `equilibrado`, la implementación empieza en
OpenCode Go y escala a Claude y luego a GPT: escala a un modelo más capaz. Un rol que ya empieza en Claude
escala a GPT y después a Go, que es un cambio de enfoque más que un modelo mejor. Si quieres otro orden para el
escalamiento, ordena la cadena del rol.

## Interacción con "Configure Models" de Gentle AI

Si asignas modelos también desde el TUI de Gentle AI, esos quedan en su configuración y tienen precedencia
al cargar (un modelo definido en config gana sobre la asignación en memoria). El guard igual corrige las
delegaciones, registra y, en `enforce`, bloquea lo que no cumpla. Recomendación: una sola fuente, `models.json`.

## Cambiar la estrategia

Usa `/modelos`, o edita `models.json` (humano) y reinicia OpenCode
([la regla](#cuándo-hace-falta-reiniciar-opencode)). Revisa con `agd models show`. Mide con
`agd routing report` y con el tiempo hasta cambio aceptado, no con tokens por segundo.
