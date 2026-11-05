# Actualizar el stack y hacer rollback

## Principio

`stack.lock.json` es la única fuente de verdad de versiones. Se cambia **un componente a la vez**, en una rama,
y solo se promueve si pasan las pruebas.

## Procedimiento

1. Rama de actualización en este repo:

   ```bash
   git checkout -b stack/gentle-ai-4.4.0
   ```

2. Edita el componente en `stack.lock.json`: `version` y, para releases de GitHub, los `sha256` de cada plataforma
   tomados del `checksums.txt` publicado en el release. Sube `stack_version` y `verified_on`.
3. Instala en un HOME aislado o en una máquina de prueba (no en tu entorno principal):

   ```bash
   HOME=/tmp/agd-try XDG_CONFIG_HOME=/tmp/agd-try/.config AGD_BIN_DIR=/tmp/agd-try/bin NPM_CONFIG_PREFIX=/tmp/agd-try/npm ./bootstrap/install.sh --setup-gentle-ai
   ```

4. Verifica:

   ```bash
   npm test
   ```

   ```bash
   npm run test:host
   ```

   ```bash
   agd doctor --deep
   ```

   Y en un proyecto gobernado de prueba: `agd models show` (¿siguen cargándose todos los agentes de la política?) y
   `gentle-ai sync --dry-run` (¿qué tocaría?).
5. Si una versión nueva de Gentle AI agrega o renombra agentes, actualiza el mapa `agents` de
   `template/.engineering/models.json` (y en tus proyectos, su `models.json`).
6. Commit, PR, merge. En cada máquina: `git pull && ./bootstrap/install.sh`.
7. En cada proyecto: `agd upgrade` (respeta tus modificaciones) y commit.

## Rollback

- **Stack:** `git revert` del commit de `stack.lock.json` y vuelve a ejecutar `./bootstrap/install.sh`; reinstala
  exactamente las versiones anteriores (las releases verifican checksum).
- **Gentle AI:** tiene su propio mecanismo de snapshots y rollback (`docs/rollback.md` en su repo).
- **Archivos de un proyecto:** haz checkout de la versión anterior de este repo (`git checkout v<anterior>`) y
  ejecuta `agd upgrade <proyecto> --force`, o simplemente revierte el commit del upgrade en el proyecto.

## Qué no hacer

- No uses `latest` ni rangos de versión.
- No ejecutes `engram setup opencode` si `gentle-ai install` ya lo configuró; úsalo solo si `gentle-ai doctor` reporta
  que falta la integración.
- No instales a la vez `opencode-ai` (V1) y `@opencode/cli` (V2) de forma global.
