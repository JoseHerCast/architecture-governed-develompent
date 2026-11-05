# Suscripciones: Claude Pro + ChatGPT Plus + OpenCode Go

Objetivo: producir más software correcto por hora y por dólar, no consumir más tokens. Cada rol de
`models.json` se asigna a la suscripción que mejor equilibra calidad, velocidad y cuota.

## Conexión en OpenCode 2.2.5

| Suscripción | Proveedor en refs | Conexión | Notas |
|---|---|---|---|
| ChatGPT Plus (US$20) | `openai` | `opencode auth login openai` → método *ChatGPT* (interactivo) | En el catálogo de OpenCode 2.2.5 existen `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-luna` (y variantes `-fast`). La disponibilidad en Plus depende del despliegue de OpenAI. |
| OpenCode Go (US$10) | `opencode-go` | `opencode auth login opencode-go` (API key, interactivo) | El catálogo de Go se descarga en tiempo de ejecución; confirma los IDs exactos con `opencode models`. Cuotas por modelo con ventanas de 5 h, semanal y mensual. |
| Claude Pro (US$20) | `claude-agent` | `opencode auth login claude-agent` | Usa el login de Claude Code de tu máquina. Ver salvedad abajo. |
| (alternativa) API de Anthropic | `anthropic` | `opencode auth login anthropic` (API key) | Pago por uso; está como segunda opción del rol `architecture`. |

Después de conectar: `agd models check`. Cualquier rol en ✗ significa un proveedor sin conectar o un ID
distinto en tu catálogo; corrige `.engineering/models.json` antes de pasar a `enforce`.

## Reparto por defecto

| Rol | Modelo preferido | Suscripción | Por qué |
|---|---|---|---|
| `architecture` (agd-architect) | Opus 5.5 high | Claude Pro | Máximo razonamiento, volumen bajo; la cuota de Pro es la más escasa |
| `requirements` (agd-analyst) | GPT-6.1 Sol high | ChatGPT Plus | Precisión en reglas y criterios de aceptación |
| `design-review` (agd-reviewer) | GPT-6.1 Sol high | ChatGPT Plus | Revisor de otra familia que el autor |
| `orchestration` (gentle-orchestrator) | Sol medium (o Terra medium) | ChatGPT Plus | Decide qué delegar; medio esfuerzo = rápido |
| `exploration` (gentle-ai-explore) | GLM 5.3 Flash (o Luna) | OpenCode Go | Lectura de alto volumen |
| `implementation` (gentle-ai-worker, jd-fix-agent) | GLM 5.3 Flash (o Kimi K2.7 Code, Terra) | OpenCode Go | Cambios acotados desde un contrato explícito, verificados por tests |
| `verification` (gentle-ai-verify, validator, refuter) | Sol medium | ChatGPT Plus | Modelo distinto al que implementó |
| `review` (review-*, jd-judge-a) | Sol high | ChatGPT Plus | Lentes de riesgo, legibilidad, confiabilidad, resiliencia |
| `review-independent` (jd-judge-b) | Sonnet 5.5 high | Claude Pro | Segundo juez ciego de otro proveedor |
| títulos y resúmenes de sesión | GLM 5.3 Flash | OpenCode Go | Evita gastar Opus/Sol en tareas triviales |

Es una hipótesis operativa: mídela con `agd routing report` y con el tiempo hasta un cambio aceptado
(intentos, correcciones, regresiones), y ajusta.

## Salvedad sobre Claude Pro desde OpenCode

La integración `claude-agent` de OpenCode reutiliza el login de Claude Code, pero ejecuta herramientas,
permisos y compactación de OpenCode; los hooks, la memoria automática y otras funciones propias de
Claude Code no aplican. Anthropic restringe el uso de credenciales de suscripción en aplicaciones de terceros,
y al momento de escribir esto no encontré una confirmación pública independiente de que esta integración esté
autorizada. Si prefieres no asumir ese riesgo, usa el **camino conservador**:

1. Para las sesiones de arquitectura, abre **Claude Code** directamente en el repo (`claude`, luego `/model opus`).
2. `agd init` ya dejó `CLAUDE.md` (importa `AGENTS.md` y la política) y `.claude/settings.json`
   (niega editar rutas normativas y humano-exclusivas, y los comandos `agd change approve|promote|…`).
3. Las skills están en `.opencode/skills/`; pídele a Claude Code que lea
   `.opencode/skills/engineering-bootstrap/SKILL.md` o `engineering-change/SKILL.md`.
4. Quita `claude-agent/...` del rol `architecture` en `models.json` (o deja solo `anthropic/...` si usas API).

En ese camino el guard de modelos no aplica a Claude Code (el modelo lo eliges tú), pero el gate de CI sí:
el CR y sus borradores siguen el mismo ciclo.

## Consejos de cuota

- La cuota de Claude Pro es la restricción principal: Opus solo para decisiones (bootstrap, CRs estructurales,
  ADR sucesores). La implementación nunca debería tocar Opus.
- Pasa contratos, no conversaciones: el *Preflight report* y el CR son el contexto de los subagentes.
- `agd context` con IDs o `--paths` en lugar de leer `docs/` completo.
- Escala por evidencia: si GLM falla los tests dos veces en la misma tarea, sube a Terra/Sol para esa tarea
  (pasa el `model` en la delegación solo si el rol lo permite, o ajusta la política).
