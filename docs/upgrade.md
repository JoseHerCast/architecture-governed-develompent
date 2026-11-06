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

## Verificado (2026-11-05, Linux, binarios reales)

Engram 3.6.2 → 3.6.1 → rollback (con el servidor de Engram corriendo); OpenCode + SDK 2.2.5 → 2.2.4 → rollback con
`gentle-ai sync`; BMAD 6.12.4 → 6.12.3 → rollback en un proyecto; bloqueo de versión mayor; `update --check` contra npm y GitHub.

## Qué no hacer

- No uses los auto-actualizadores de cada herramienta (`opencode upgrade`, etc.): romperían el lock y la reproducibilidad.
- No instales a la vez `opencode-ai` (V1) y `@opencode/cli` (V2) globalmente.
- No ejecutes `engram setup opencode` si `gentle-ai install` ya lo configuró.
