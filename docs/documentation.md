# Documentación proporcional

Los agentes de agd saben qué documentación lleva cualquier proyecto de software y cuánta corresponde según su
tamaño y lo que hace. La regla es **proporcionalidad**: todo lo que el proyecto necesita hoy y nada que no necesite.

En OpenCode:

```text
/documentacion
```

O el reporte directo: `!agd docs`.

## Cómo decide

La evaluación es determinista: mide el repositorio, no depende de la opinión del modelo.

**1. El tamaño decide el nivel.**

| Nivel | Cuándo | Idea |
|---|---|---|
| **1 · Esencial** | Siempre | Qué se construye, para quién, cómo está armado y por qué |
| **2 · En crecimiento** | ≥ 3 000 líneas, ≥ 40 archivos, ≥ 3 personas activas, ≥ 4 componentes o ≥ 15 requisitos | Reglas, calidad medible, historias, pruebas y reglas de arquitectura |
| **3 · Escala o crítico** | ≥ 25 000 líneas, ≥ 300 archivos, ≥ 8 personas, ≥ 10 componentes, ≥ 60 requisitos, o criticidad `high` declarada | Operación, seguridad profunda, capacidad y continuidad |

**2. El riesgo activa documentos concretos, sin subir el nivel.** Si el código tiene interfaz, API, base de datos,
autenticación, datos personales, despliegue o muchas integraciones, se exige el documento que cubre ese riesgo, aunque el
proyecto sea pequeño. Un microservicio de 500 líneas con datos personales necesita seguridad y privacidad, no un plan de
capacidad.

Las señales se detectan en el código (imports de FastAPI, SQLAlchemy, JWT…; archivos de interfaz; migraciones;
Dockerfile o Terraform; nombres de campos como `email` o `national_id`) y el reporte muestra la evidencia de cada una.
Están afinadas para no confundir direcciones IP, menciones a RFC o nombres propios con datos personales.

## El catálogo

| Documento | Nivel | También lo exige… | Cómo se crea |
|---|---|---|---|
| Visión / brief de producto | 1 | | BMAD `bmad-product-brief` |
| Requisitos funcionales (FR) | 1 | | BMAD `bmad-prd` |
| Arquitectura: contexto y bloques | 1 | | BMAD `bmad-architecture` |
| Decisiones (ADR) | 1 | | Un archivo en `docs/architecture/adr/`, escrito dentro de la ventana de diseño del CR (`agd change design <CR>`, la abre un humano) |
| Mapa de componentes | 1 (si hay código) | | `components.json` |
| README (ejecutar, probar, desplegar) | 1 (si hay código) | | plantilla |
| UX | — | interfaz de usuario | BMAD `bmad-ux` |
| Contratos (APIs, eventos, puertos) | 2 | API o eventos | plantilla |
| Modelo de datos | 2 | base de datos | plantilla |
| Seguridad | 2 | autenticación o datos personales | plantilla |
| Reglas de negocio (BR) | 2 | muchos requisitos | `business-rules.md` |
| NFR medibles | 2 | | BMAD `bmad-prd` |
| Épicas e historias | 2 | | BMAD `bmad-create-epics-and-stories` |
| Glosario | 2 | | plantilla o sección del PRD |
| Reglas de arquitectura ejecutables | 2 | varios componentes | `rules.json` |
| Estrategia de pruebas | 2 | | plantilla |
| Gobierno de datos y privacidad | 3 | datos personales | plantilla |
| Runbook (despliegue y operación) | 3 | despliegue (desde nivel 2) | plantilla |
| Mapa de integraciones | 3 | ≥ 3 familias de integraciones (desde nivel 2) | plantilla |
| Modelo de amenazas (STRIDE) | 3 | datos sensibles expuestos (desde nivel 2) | plantilla |
| Observabilidad y SLOs | 3 | | plantilla |
| Capacidad y rendimiento | 3 | | plantilla |
| Respaldo y recuperación | 3 | | plantilla |
| Modelo C4 (Structurizr) | 3 | | plantilla |

Un documento cuenta como presente cuando tiene contenido real: una plantilla recién creada y sin llenar **no** cuenta.

## Qué pasa a lo largo del proyecto

- **Bootstrap:** el analista y el arquitecto empiezan por `agd docs --expect …` (lo que el producto tendrá) y producen
  exactamente esa lista.
- **Al aprobar** un change request se registra el nivel en `baseline.json`.
- **Cuando el proyecto crece,** `agd verify` avisa `DOC_LEVEL_UP` y el preflight lo menciona: los agentes te dirán
  *"el proyecto creció (motivo); ahora conviene definir X e Y"*. `/estado` también lo resume.
- **Si no falta nada:** *"proyecto pequeño, con esto basta por ahora"*, y qué haría falta al crecer.
- Los documentos se crean dentro de la ventana de diseño de un CR (`agd docs new <clave>` o BMAD), o con los agentes
  de diseño. Fuera de la ventana, un agente solo puede señalar lo que falta: `agd docs new` es entonces un comando
  solo humano.
- `agd change adr` existe únicamente para el camino alternativo de borradores, sin ventana
  ([governance.md](governance.md#un-solo-camino-de-diseño-por-cr)).

## Ajustes por proyecto (`.engineering/governance.json` → `documentation`)

```json
{
  "level": "auto",
  "criticality": "high",
  "enforce": "warn",
  "exclude": ["c4"],
  "require": ["threat-model"]
}
```

- `level`: `auto` o fijo (1, 2, 3).
- `criticality: "high"` para dominios críticos (seguridad, finanzas, salud) lleva el proyecto a nivel 3. Una plataforma SOC
  probablemente lo amerita.
- `enforce: "error"` hace que el CI falle si falta documentación requerida (por defecto solo avisa).
- `exclude` y `require` sirven para documentos puntuales.

Los umbrales y el catálogo están en `.engineering/policy/documentation.json`, gestionado por agd: se actualiza con `agd upgrade`.
