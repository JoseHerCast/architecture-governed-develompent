# Langfuse (opcional)

`agd routing report` cubre la pregunta "¿qué modelo corrió en cada fase?". Para trazas completas (tokens,
latencias, herramientas, reintentos, compactaciones) usa el plugin oficial de Langfuse para OpenCode.

- Plugin: `@langfuse/opencode-observability-plugin` **0.7.0** (soporta OpenCode V2).
- Requiere **Node ≥ 22** y **Langfuse Cloud o Langfuse self-hosted ≥ 4.59.0**. Si tu servidor está en v3, migra
  primero (v3 recibe parches de seguridad hasta el 31 de enero de 2027) como un cambio independiente, con respaldo.
- No verifiqué el plugin contra un servidor Langfuse real en este harness.

## Activarlo en un proyecto

Agrégalo a `.engineering/opencode.extra.json` (fija la versión; nunca `@latest`):

```json
{
  "plugins": [
    {
      "package": "@langfuse/opencode-observability-plugin@0.7.0",
      "options": { "tags": ["project:mi-proyecto"] }
    }
  ]
}
```

Regenera la config:

```bash
agd configure
```

Credenciales por variables de entorno (en tu perfil, nunca en Git):

```bash
export LANGFUSE_PUBLIC_KEY="pk-lf-..." LANGFUSE_SECRET_KEY="sk-lf-..." LANGFUSE_BASE_URL="https://langfuse.tu-dominio"
```

## Privacidad

El plugin puede registrar prompts, razonamientos y resultados de herramientas. Para proyectos de clientes, revisa
qué captura antes de activarlo y apunta a tu instancia self-hosted.
