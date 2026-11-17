// Documentation "happy path": which documents a project needs now, given its size and what it does.
// Deterministic: signals come from the repository (files, imports, team), never from an LLM's opinion.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS, loadBaseline, loadComponents } from "./config.mjs";
import { buildIndex } from "./docs.mjs";
import { git, isGitRepo, lsFiles } from "./git.mjs";
import { literalPrefix, matchAny } from "./glob.mjs";
import { loadRules } from "./archrules.mjs";
import { AgdError, parseJsonc, toPosix } from "./util.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CATALOG_PATH = ".engineering/policy/documentation.json";

export function loadCatalog(root) {
  const candidates = [path.join(root, CATALOG_PATH), path.resolve(HERE, "../../../harness/policy/documentation.json")];
  const file = candidates.find((f) => existsSync(f));
  if (!file) throw new AgdError(`Documentation catalog not found (${CATALOG_PATH}); run "agd upgrade"`);
  return parseJsonc(readFileSync(file, "utf8"), file);
}

export const CODE_EXT = /\.(py|ts|tsx|js|jsx|mjs|cjs|go|java|kt|kts|cs|rb|php|rs|swift|scala|c|cc|cpp|h|hpp|vue|svelte|ex|exs|dart)$/i;
/**
 * Governed implementation: anything under implementation_paths or with a code extension, except the
 * baseline, human-only paths, change requests and change_control.exempt_paths. Tests are governed.
 */
export function isGovernedImplementation(gov, file) {
  const outside = [...(gov.normative_paths ?? []), ...(gov.human_only_paths ?? []), ...(gov.change_control?.exempt_paths ?? []), `${gov.changes_dir}/**`];
  if (matchAny(file, outside)) return false;
  return matchAny(file, gov.implementation_paths) || CODE_EXT.test(file);
}

const UI_EXT = /\.(tsx|jsx|vue|svelte|html|css|scss|sass|less)$/i;

// Signal → regexes over code contents. Kept deliberately conservative.
const CONTENT_SIGNALS = {
  has_api: [
    /@(app|router|bp|api)\.(get|post|put|patch|delete|route)\s*\(/, /\bAPIRouter\s*\(|\bFastAPI\s*\(|\bFlask\s*\(/, /\bexpress\s*\(\s*\)|\brouter\.(get|post|put|delete)\s*\(/,
    /@(RestController|GetMapping|PostMapping|RequestMapping|Controller)\b/, /\bhttp\.HandleFunc\s*\(|\bgin\.(Default|New)\s*\(|\becho\.New\s*\(|\bfiber\.New\s*\(/,
    /\bnew\s+Hono\s*\(|\bfastify\s*\(|\bNestFactory\b|\bgraphql\b/i, /\[(HttpGet|HttpPost|ApiController)\]/,
  ],
  has_database: [
    /\b(sqlalchemy|psycopg2?|asyncpg|pymongo|motor|django\.db|peewee|tortoise|sqlite3|sqlmodel)\b/, /from\s+["'](typeorm|prisma|@prisma\/client|mongoose|sequelize|knex|drizzle-orm|pg|mysql2?|better-sqlite3)["']/,
    /require\(\s*["'](pg|mysql2?|mongoose|sequelize|knex)["']\s*\)/, /"database\/sql"|gorm\.io|jackc\/pgx|go\.mongodb\.org/, /\bjavax\.persistence\b|\bjakarta\.persistence\b|\bJpaRepository\b|\bDbContext\b/,
  ],
  has_events: [/\b(kafka|confluent_kafka|aiokafka|kafkajs|pika|aio_pika|amqplib|nats|celery|rq|dramatiq|google\.cloud\.pubsub|azure\.servicebus)\b/i, /\b(SQS|SNS|EventBridge|Kinesis)\w*Client\b/],
  has_auth: [/\b(jwt|jsonwebtoken|python-jose|oauth2?|authlib|passlib|bcrypt|argon2|passport|next-auth|keycloak|auth0|cognito|spring-security|SecurityFilterChain|OAuth2PasswordBearer|flask_login|django\.contrib\.auth)\b/i],
  // Field-like names only; generic words such as "address" (IP addresses) or "rfc" (standards) are excluded.
  has_pii: [/\b(email|e_mail|phone(?:_number)?|telefono|tel[eé]fono|ssn|curp|dni|passport_number|birth_?date|date_of_birth|fecha_nacimiento|national_id|credit_card|card_number|iban|home_address|postal_address)\b/i],
};
const INTEGRATION_FAMILIES = {
  http: /\b(requests|httpx|aiohttp|axios|node-fetch|got|urllib3|okhttp|RestTemplate|WebClient|HttpClient)\b/,
  aws: /\b(boto3|botocore|@aws-sdk|aws-sdk|github\.com\/aws)\b/,
  gcp: /\b(google\.cloud|@google-cloud)\b/,
  azure: /\b(azure\.|@azure\/)/,
  llm: /\b(openai|anthropic|langchain|langgraph|llama_index|litellm|@ai-sdk)\b/,
  payments: /\b(stripe|paypal|mercadopago|conekta)\b/,
  messaging: /\b(twilio|sendgrid|mailgun|slack_sdk|@slack\/|discord)\b/,
  search: /\b(elasticsearch|opensearch|meilisearch|algolia)\b/,
  siem: /\b(splunk|sentinel|elastic|wazuh|virustotal|misp|thehive|crowdstrike)\b/i,
};

function readSmall(file, max = 300_000) {
  try {
    const st = statSync(file);
    if (st.size > max) return "";
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function walkFiles(root) {
  const out = [];
  const skip = new Set([".git", "node_modules", ".venv", "venv", "dist", "build", "target", ".engineering", "_bmad", "_bmad-output", ".agents", ".opencode"]);
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (skip.has(e)) continue;
      const full = path.join(dir, e);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.push(toPosix(path.relative(root, full)));
      if (out.length > 20000) return;
    }
  };
  walk(root);
  return out;
}

/**
 * Measure the repository. `expect` lets agents declare intended features of a greenfield project
 * (e.g. ["has_ui", "has_api", "has_pii"]) before any code exists.
 */
export function collectSignals(root, gov, { expect = [] } = {}) {
  const files = isGitRepo(root) ? lsFiles(root) : walkFiles(root);
  const ignore = ["docs/**", "changes/**", "tests/**", "test/**", "**/test_*.py", "**/*.test.*", "**/*.spec.*", "odd/**", ".agents/**", ".opencode/**", "_bmad/**", ".engineering/**"];
  const code = files.filter((f) => CODE_EXT.test(f) && !matchAny(f, ignore));
  const impl = code.filter((f) => matchAny(f, gov.implementation_paths ?? []) || !gov.implementation_paths?.length);
  const counted = impl.length ? impl : code;
  const evidence = {};
  const note = (signal, what) => {
    evidence[signal] ??= [];
    if (evidence[signal].length < 3) evidence[signal].push(what);
  };

  let loc = 0;
  const families = new Set();
  const piiTerms = new Set();
  for (const f of counted.slice(0, 5000)) {
    const text = readSmall(path.join(root, f));
    if (!text) continue;
    loc += text.split("\n").filter((l) => l.trim()).length;
    for (const [signal, patterns] of Object.entries(CONTENT_SIGNALS)) {
      if (signal === "has_pii") {
        for (const m of text.matchAll(new RegExp(patterns[0].source, "gi"))) piiTerms.add(m[1].toLowerCase());
        continue;
      }
      if (!evidence[signal] && patterns.some((re) => re.test(text))) note(signal, f);
    }
    for (const [family, re] of Object.entries(INTEGRATION_FAMILIES)) if (re.test(text)) families.add(family);
  }
  if (piiTerms.size >= 3) note("has_pii", `campos: ${[...piiTerms].slice(0, 5).join(", ")}`);

  // File-based signals.
  const uiFiles = files.filter((f) => UI_EXT.test(f) && !matchAny(f, ["docs/**", "**/node_modules/**", "_bmad/**"]));
  if (uiFiles.length >= 3) note("has_ui", `${uiFiles.length} archivos de interfaz (p. ej. ${uiFiles[0]})`);
  const apiSpec = files.find((f) => /(openapi|swagger)[^/]*\.(ya?ml|json)$|\.proto$|\.graphql$/i.test(f));
  if (apiSpec) note("has_api", apiSpec);
  const dbFile = files.find((f) => /(^|\/)(migrations|alembic|prisma)\/|\.sql$|schema\.prisma$/i.test(f));
  if (dbFile) note("has_database", dbFile);
  const deploy = files.find((f) => /(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml|Chart\.yaml|serverless\.ya?ml|fly\.toml|vercel\.json|netlify\.toml|app\.yaml|Procfile)$|\.tf$|(^|\/)(k8s|kubernetes|helm|deploy)\//i.test(f));
  if (deploy) note("has_deployment", deploy);

  // Team and baseline.
  let contributors = 0;
  if (isGitRepo(root)) {
    const authors = git(root, ["log", "--since=180.days", "--format=%ae"], { allowFail: true }) ?? "";
    contributors = new Set(authors.split("\n").filter(Boolean)).size;
  }
  let requirements = 0;
  try {
    requirements = [...buildIndex(root, gov).items.keys()].filter((id) => id.startsWith("FR-")).length;
  } catch {
    requirements = 0;
  }
  const declared = loadComponents(root, gov).components.length;
  const modules = new Set(counted.map((f) => f.split("/").slice(0, 2).join("/")).filter((m) => m.includes("/"))).size;
  const components = declared || modules;

  const signals = {
    has_code: counted.length > 0,
    has_ui: Boolean(evidence.has_ui),
    has_api: Boolean(evidence.has_api),
    has_database: Boolean(evidence.has_database),
    has_events: Boolean(evidence.has_events),
    has_auth: Boolean(evidence.has_auth),
    has_pii: Boolean(evidence.has_pii),
    has_deployment: Boolean(evidence.has_deployment),
    many_requirements: requirements >= 8,
    multi_component: components >= 3,
    many_integrations: families.size >= 3,
  };
  for (const s of expect) {
    if (s in signals) {
      signals[s] = true;
      note(s, "declarado como previsto");
    }
  }
  signals.exposes_sensitive_data = signals.has_pii && (signals.has_api || signals.has_ui);
  if (families.size >= 3) note("many_integrations", [...families].join(", "));
  return {
    signals,
    evidence,
    metrics: { impl_files: counted.length, impl_loc: loc, contributors, components, requirements, integrations: families.size },
  };
}

function meaningfulChars(text) {
  return text
    .replace(/^---[\s\S]*?\n---\n/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .split("\n")
    .filter((l) => !/^\s*(#|>|\|?\s*-{3,})/.test(l))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim().length;
}

function filesFor(root, globs, exclude = []) {
  const out = [];
  for (const g of globs) {
    const base = literalPrefix(g).replace(/\/$/, "");
    const full = path.join(root, base);
    if (!existsSync(full)) continue;
    if (statSync(full).isFile()) {
      if (!matchAny(base, exclude)) out.push(base);
      continue;
    }
    const walk = (d) => {
      for (const e of readdirSync(d)) {
        const p = path.join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else {
          const rel = toPosix(path.relative(root, p));
          if (matchAny(rel, [g]) && !matchAny(rel, exclude) && !/(^|\/)(\.gitkeep|README\.md)$/.test(rel)) out.push(rel);
        }
      }
    };
    walk(full);
  }
  return [...new Set(out)];
}

/** Is this document present (with real content, not just the seeded template)? */
export function isPresent(root, gov, spec, ctx) {
  if (spec.any_of) return spec.any_of.some((s) => isPresent(root, gov, s, ctx));
  if (spec.ids) return [...ctx.index.items.values()].filter((i) => i.id.startsWith(`${spec.ids.prefix}-`) && i.status !== "superseded").length >= spec.ids.min;
  if (spec.components_min) return loadComponents(root, gov).components.length >= spec.components_min;
  if (spec.rules_min) {
    try {
      return loadRules(root, gov).rules.length >= spec.rules_min;
    } catch {
      return false;
    }
  }
  const files = filesFor(root, spec.any_paths ?? [], spec.exclude ?? []);
  if (spec.min_files) return files.length >= spec.min_files;
  if (spec.contains) {
    const re = new RegExp(spec.contains, spec.flags ?? "");
    return files.some((f) => re.test(readSmall(path.join(root, f))));
  }
  const min = spec.min_chars ?? 1;
  return files.some((f) => (f.endsWith(".json") || f.endsWith(".dsl") ? readSmall(path.join(root, f)).length : meaningfulChars(readSmall(path.join(root, f)))) >= min);
}

function levelFor(metrics, signals, catalog, docsCfg) {
  const reasons = [];
  const t = catalog.thresholds;
  const LABELS = { impl_loc: "líneas de código", impl_files: "archivos de código", contributors: "personas activas (180 días)", components: "componentes", requirements: "requisitos FR" };
  const hits = (th) => Object.entries(th).filter(([k, v]) => metrics[k] >= v).map(([k, v]) => `${metrics[k]} ${LABELS[k]} (≥ ${v})`);
  let level = 1;
  const l2 = hits(t.level2);
  if (l2.length) {
    level = 2;
    reasons.push(...l2);
  }
  const l3 = hits(t.level3);
  if (l3.length) {
    level = 3;
    reasons.splice(0, reasons.length, ...l3);
  }
  // Risk does not raise the whole level: it makes specific documents required (see "triggers").
  if (docsCfg.criticality === "high" && level < 3) {
    level = 3;
    reasons.push('criticidad "high" declarada en governance.json');
  }
  if (docsCfg.level && docsCfg.level !== "auto") {
    reasons.splice(0, reasons.length, `nivel fijado en governance.json (${docsCfg.level})`);
    level = Number(docsCfg.level);
  }
  if (!reasons.length) reasons.push("proyecto pequeño: por debajo de todos los umbrales de crecimiento");
  return { level, reasons };
}

const SIGNAL_LABELS = {
  has_ui: "tiene interfaz de usuario",
  has_api: "expone una API",
  has_database: "usa base de datos",
  has_events: "usa colas o eventos",
  has_auth: "maneja autenticación",
  has_pii: "maneja datos personales",
  has_deployment: "se despliega (Docker/K8s/IaC)",
  many_requirements: "tiene muchos requisitos",
  multi_component: "tiene varios componentes",
  many_integrations: "se integra con varios sistemas externos",
  exposes_sensitive_data: "expone datos sensibles",
  has_code: "ya tiene código",
};

export function assessDocumentation(root, gov, { expect = [] } = {}) {
  const catalog = loadCatalog(root);
  const docsCfg = { level: "auto", criticality: "normal", exclude: [], require: [], ...(gov.documentation ?? {}) };
  const { signals, evidence, metrics } = collectSignals(root, gov, { expect });
  const { level, reasons } = levelFor(metrics, signals, catalog, docsCfg);
  const index = buildIndex(root, gov);
  const docs = catalog.documents
    .filter((d) => !docsCfg.exclude.includes(d.key))
    .map((d) => {
      const why = [];
      if (d.requires_signal && !signals[d.requires_signal]) return { ...d, required: false, why: [], present: isPresent(root, gov, d.present, { index }) };
      if (d.level && level >= d.level) why.push(`nivel ${d.level}`);
      if (level >= (d.triggers_min_level ?? 1)) for (const s of d.triggers ?? []) if (signals[s]) why.push(SIGNAL_LABELS[s] ?? s);
      if (docsCfg.require.includes(d.key)) why.push("requerido en governance.json");
      return { ...d, required: why.length > 0, why, present: isPresent(root, gov, d.present, { index }) };
    });
  const baseline = loadBaseline(root);
  const recorded = baseline.documentation_level ?? null;
  const missing = docs.filter((d) => d.required && !d.present).sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
  const upcoming = docs.filter((d) => !d.required && !d.present && d.level === level + 1);
  return { level, levelName: catalog.levels[String(level)]?.name, reasons, signals, evidence, metrics, docs, missing, upcoming, recorded, grew: recorded !== null && level > recorded, catalog };
}

export function renderAssessment(a) {
  const L = [];
  L.push(`# Documentación del proyecto — nivel ${a.level} (${a.levelName})`);
  L.push(`Por qué: ${a.reasons.join("; ")}.`);
  if (a.grew) L.push(`\n> El proyecto creció: el baseline se aprobó en nivel ${a.recorded} y ahora corresponde nivel ${a.level}.`);
  const active = Object.entries(a.signals).filter(([k, v]) => v && SIGNAL_LABELS[k] && k !== "has_code");
  L.push(`\nMétricas: ${a.metrics.impl_files} archivos y ${a.metrics.impl_loc} líneas de código · ${a.metrics.components} componentes · ${a.metrics.contributors} personas activas · ${a.metrics.requirements} requisitos FR.`);
  if (active.length) L.push(`Señales: ${active.map(([k]) => `${SIGNAL_LABELS[k]}${a.evidence[k] ? ` (${a.evidence[k][0]})` : ""}`).join("; ")}.`);
  L.push(`\n| | Documento | Nivel | Por qué aplica | Responsable |`);
  L.push(`|---|---|---|---|---|`);
  for (const d of a.docs.filter((x) => x.required)) L.push(`| ${d.present ? "✓" : "✗"} | ${d.title} | ${d.level ?? "señal"} | ${d.why.join(", ")} | ${d.owner} |`);
  if (!a.missing.length) {
    L.push(`\n✓ Tiene toda la documentación que corresponde a su nivel. ${a.level === 1 ? "Proyecto pequeño: con esto basta; no hace falta más por ahora." : ""}`);
  } else {
    L.push(`\n## Qué conviene definir ahora (${a.missing.length})`);
    for (const d of a.missing) {
      const how = [d.create?.bmad && `BMAD \`${d.create.bmad}\``, d.create?.template && `\`agd docs new ${d.key}\``, d.create?.agd && `\`${d.create.agd}\``].filter(Boolean).join(" o ");
      L.push(`- **${d.title}** — ${d.purpose} _(aplica: ${d.why.join(", ")}; lo hace ${d.owner}${how ? ` con ${how}` : ""})_`);
    }
  }
  if (a.upcoming.length && a.level < 3) {
    L.push(`\n## Cuando crezca al nivel ${a.level + 1} (no hace falta todavía)`);
    L.push(a.upcoming.map((d) => d.title).join(" · "));
  }
  return L.join("\n");
}
