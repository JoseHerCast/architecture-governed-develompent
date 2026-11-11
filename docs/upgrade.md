# Actualizar herramientas

Todas las versiones viven en `stack.lock.json`. `agd update` las mueve de forma controlada: descubre versiones
nuevas, descarga sus checksums, reescribe el lock (guardando el anterior), instala, ejecuta `gentle-ai sync`,
refresca tus proyectos y muestra el estado final.

## Ver qué hay nuevo

```bash
agd update --check
```

Consulta npm (`@opencode/cli`, `bmad-method`, plugin de Langfuse) y los tags de GitHub (Gentle AI, Engram) vía
`git ls-remote`, sin la API de GitHub (que limita peticiones). Solo considera versiones estables.

## Actualizar todo

```bash
agd update --all-projects
```

Lo que hace, en orden:

1. Calcula la versión estable más reciente de cada componente. Un **cambio de versión mayor queda bloqueado**
   (por ejemplo OpenCode 2 → 3 o Gentle AI 4 → 5) hasta que lo autorices con `--allow-major` después de revisar el
   changelog y la compatibilidad.
2. **OpenCode y su SDK de plugins se mueven juntos** (`@opencode/cli` y `@opencode/plugin` con la misma versión);
   si el SDK aún no está publicado para esa versión, no se actualiza nada.
3. Para Gentle AI y Engram descarga `checksums.txt` del release y fija el SHA-256 de cada plataforma; si una plataforma
   que antes tenía binario deja de tenerlo, se detiene.
4. Escribe `stack.lock.json` (sube `stack_version`) y guarda el anterior en `.stack.lock.previous.json`.
5. Instala lo que cambió. Los binarios en ejecución (como el servidor de Engram) se reemplazan de forma atómica;
   el proceso viejo sigue hasta que reinicies OpenCode.
6. Si cambió Gentle AI o el SDK: `gentle-ai sync`, para que Gentle AI regenere sus agentes, skills y plugins
   para las versiones nuevas.
7. En cada proyecto registrado (`agd projects`): `agd upgrade` (archivos gestionados y CLI vendorizado con el lock nuevo),
   actualización de BMAD a la versión fijada (con poda) y del plugin de Langfuse si lo tienes en `opencode.extra.json`.
8. Muestra `agd doctor`.

Al final: haz commit de `stack.lock.json` en el repo del harness y push. En las demás máquinas:

```bash
agd update --self --all-projects
```

(`--self` hace `git pull --ff-only` del harness e instala exactamente las versiones del lock compartido.)
Y en cada proyecto, commit de los cambios que dejó `agd upgrade`.

## Actualizar solo una pieza o fijar una versión

```bash
agd update gentle-ai
```

```bash
agd update opencode --to 2.2.4
```

```bash
agd update bmad-method --projects ~/code/soc-platform
```

Componentes: `opencode` (arrastra `opencode-plugin-sdk`), `gentle-ai`, `engram`, `bmad-method`, `langfuse-plugin`.
Opciones útiles: `--no-install` (solo reescribe el lock), `--no-sync` (sin `gentle-ai sync`), `--dry-run`.

## Rollback

```bash
agd update --rollback --all-projects
```

Restaura el lock anterior y reinstala esas versiones (también en los proyectos). Ejecutarlo dos veces vuelve a aplicar
la actualización. Para ir más atrás, usa Git sobre `stack.lock.json` y `agd install`. Gentle AI además guarda sus propios
snapshots (ver `docs/rollback.md` en su repositorio).

## Antes de compartir un lock nuevo con tu equipo

```bash
npm test
```

```bash
npm run test:host
```

Y en un proyecto real: `agd models show` (¿siguen cargándose todos los agentes de la política?). Si una versión nueva de
Gentle AI agrega o renombra agentes, actualiza el mapa `agents` de `.engineering/models.json`; `agd doctor --deep` avisa
cuando la política nombra agentes que OpenCode ya no carga.

## Proyectos instalados antes del agente único `agd`

1. `agd upgrade` en el proyecto: copia el agente `agd` y las skills actualizadas y regenera `.opencode/opencode.jsonc`
   con `default_agent: "agd"`. Si después cambias `governance.json`, ejecuta `agd configure`.
2. Agrega `"agd": "orchestration"` al mapa `agents` de `.engineering/models.json` (`agd upgrade` no modifica ese archivo).
3. `change_control.require_prior_approval` sigue en `true` en tu `.engineering/governance.json` (se escribió así al
   instalar): diseño y código en PRs separados. Cámbialo a `false` si quieres el flujo en una sola rama.
4. El registro de IDs de `baseline.json` se crea solo en la siguiente aprobación ([governance.md](governance.md#registro-de-ids)).

## Proyectos instalados antes del alcance, los criterios y la orden de trabajo

Después de `agd upgrade`, el CLI vendorizado, el guard y las skills aplican reglas nuevas aunque tu
`.engineering/governance.json` no las mencione: `agd upgrade` no modifica ese archivo y las claves que faltan toman
su valor por defecto. Qué significa cada regla: [governance.md](governance.md).

**Valores por defecto nuevos**

| Clave | Valor | Efecto |
|---|---|---|
| `change_control.require_scope` | `true` | Ningún CR se aprueba sin `scope` (rutas de código que autoriza) |
| `change_control.require_acceptance` | `true` | Un CR `feature` o `structural` no se aprueba sin criterios de aceptación |
| `change_control.exempt_paths` | `.opencode/**`, `.claude/**`, `.github/**`, `.agents/**`, `.atl/**`, `_bmad/**`, `_bmad-output/**`, `node_modules/**` | Rutas que nunca cuentan como código gobernado |
| `runtime.inject_work_order` | `true` | El guard añade la orden de trabajo (`agd plan`) a cada delegación a un subagente |
| `runtime.work_order_max_chars` | `8000` | Tamaño máximo de ese bloque |

**Qué empieza a fallar**

| Situación | Resultado | Qué hacer |
|---|---|---|
| Aprobar (o promover) un CR sin `scope`, incluidos los que ya estaban en `proposed` | `CR_SCOPE_MISSING` | Añadir `scope: ["src/x/**", "tests/x/**"]` al *front matter* de `change.md` |
| Aprobar un CR `feature` o `structural` sin criterios | `CR_ACCEPTANCE_MISSING` | Añadir líneas `- AC-1 [FR-3]: …` en su sección "Acceptance criteria" |
| Aprobar un CR cuya sección "Acceptance criteria" tiene texto libre | `CR_ACCEPTANCE_MALFORMED` | Dejar en la sección solo líneas de criterio |
| PR con más de 40 líneas de código fuera de `implementation_paths` (por ejemplo `scripts/`, `tools/` o tests en otra carpeta) | `IMPLEMENTATION_WITHOUT_CR`: ese código ahora está gobernado | Citar un CR aprobado, o añadir la ruta a `exempt_paths` |
| PR con código fuera del `scope` del CR citado | `IMPLEMENTATION_OUT_OF_SCOPE` | Citar el CR que lo autoriza o abrir uno nuevo |
| PR que cita un CR ya archivado en la rama base | `CR_CLOSED` | Abrir un CR nuevo (para una corrección, `--type patch`) |
| Aprobar un cambio que reescribe un ítem aceptado, o que elimina, modifica o exceptúa una regla | `APPROVAL_NEEDS_ACK` | Revisar el digest y repetir con `--ack` |
| Reescribir el texto de un ítem aceptado sin listarlo en `affects` | `ID_REWRITTEN_WITHOUT_AFFECTS` | Listarlo en `affects` |
| `agd change draft` o `agd change adr` con una ventana de diseño abierta | `DESIGN_WINDOW_OPEN_USE_DOCS` | Editar `docs/` dentro de la ventana |
| Cerrar como `implemented` un CR con criterios | `CR_CRITERIA_UNSTATED` | `agd change close CR-XXXX --met all` (o `--met`/`--waived` por criterio) |

**Qué solo avisa**

- Un CR aprobado antes de este cambio, sin `scope`, sigue autorizando cualquier ruta: el gate avisa `CR_WITHOUT_SCOPE`
  y no falla. Sin criterios con el formato nuevo, se cierra como antes, sin `--met`.
- `HUMAN_ONLY_CHANGED` y `GOVERNANCE_CHANGED` son avisos del gate, no errores.

**Qué se siembra solo, en la siguiente aprobación**

- Huellas de texto por ID (`body_sha256`): se registran sin comparar. La comprobación de texto reescrito empieza con
  la aprobación siguiente.
- Registro de reglas (`rules` en `baseline.json`): si esa aprobación no toca `docs/architecture/rules.json`, las
  reglas actuales quedan registradas como aceptadas. Si lo toca, agd no puede saber qué cambió: la aprobación falla
  con `APPROVAL_NEEDS_ACK` una sola vez; revisa el archivo completo y repite con `--ack`.

**Cómo relajar cada regla**

En `.engineering/governance.json` (ruta solo humana), añade las claves que quieras cambiar dentro de los objetos
`change_control` y `runtime` que ya existen:

```json
{
  "change_control": {
    "require_scope": false,
    "require_acceptance": false,
    "exempt_paths": [".opencode/**", ".claude/**", ".github/**", ".agents/**", ".atl/**", "_bmad/**", "_bmad-output/**", "node_modules/**", "scripts/**"]
  },
  "runtime": {
    "inject_work_order": false
  }
}
```

- `exempt_paths` es una lista: la tuya sustituye a la lista por defecto completa. Copia los valores por defecto y
  añade tus rutas.
- No hay interruptor para volver a gobernar solo `implementation_paths`: lo que no deba exigir CR se declara en
  `exempt_paths`.
- El gate de CI juzga cada PR con el `governance.json` de la rama base. Un cambio de estas claves aplica a partir
  del PR siguiente a su merge; en el PR que lo introduce, el gate avisa `GOVERNANCE_CHANGED`.

## Verificado (2026-11-05, Linux, binarios reales)

Engram 3.6.2 → 3.6.1 → rollback (con el servidor de Engram corriendo); OpenCode + SDK 2.2.5 → 2.2.4 → rollback con
`gentle-ai sync`; BMAD 6.12.4 → 6.12.3 → rollback en un proyecto; bloqueo de versión mayor; `update --check` contra npm y GitHub.

## Qué no hacer

- No uses los auto-actualizadores de cada herramienta (`opencode upgrade`, etc.): romperían el lock y la reproducibilidad.
- No instales a la vez `opencode-ai` (V1) y `@opencode/cli` (V2) globalmente.
- No ejecutes `engram setup opencode` si `gentle-ai install` ya lo configuró.
