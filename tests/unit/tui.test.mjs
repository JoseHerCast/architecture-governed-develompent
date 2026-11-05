import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { parseJsonc } from "../../tools/agd/lib/util.mjs";
import { initProject } from "../../tools/agd/lib/scaffold.mjs";
import { registerTuiPlugin } from "../../tools/agd/lib/stack.mjs";

const PLUGIN = path.resolve("harness/opencode/tui/agd-models");

test("TUI plugin registration: cli.json, legacy tui.json, idempotent, replaces stale clones", () => {
  const fresh = mkdtempSync(path.join(os.tmpdir(), "agd-cli-"));
  assert.equal(registerTuiPlugin(PLUGIN, fresh).changed, true);
  assert.deepEqual(JSON.parse(readFileSync(path.join(fresh, "cli.json"), "utf8")).plugins, [PLUGIN]);
  assert.equal(registerTuiPlugin(PLUGIN, fresh).changed, false);

  // Gentle AI writes tui.json; OpenCode migrates it to cli.json on first start, so we join that file.
  const legacy = mkdtempSync(path.join(os.tmpdir(), "agd-cli-"));
  writeFileSync(path.join(legacy, "tui.json"), JSON.stringify({ plugin: ["opencode-subagent-statusline"] }));
  registerTuiPlugin(PLUGIN, legacy);
  assert.deepEqual(JSON.parse(readFileSync(path.join(legacy, "tui.json"), "utf8")).plugin, ["opencode-subagent-statusline", PLUGIN]);

  const moved = mkdtempSync(path.join(os.tmpdir(), "agd-cli-"));
  writeFileSync(path.join(moved, "cli.json"), JSON.stringify({ plugins: ["/old/clone/harness/opencode/tui/agd-models", "other"] }));
  registerTuiPlugin(PLUGIN, moved);
  assert.deepEqual(JSON.parse(readFileSync(path.join(moved, "cli.json"), "utf8")).plugins, ["other", PLUGIN]);
});

async function boot(root, answers) {
  const queue = [...answers];
  const seen = [];
  const pick = (opts) => {
    const next = queue.shift();
    seen.push(opts.title ?? opts.message);
    if (next === undefined) return undefined;
    if (typeof next === "function") return next(opts);
    return next;
  };
  let reloaded = 0;
  const toasts = [];
  let command;
  const ctx = {
    location: { directory: root },
    client: { location: { reload: async () => void reloaded++ } },
    data: {
      location: {
        model: { list: () => [{ providerID: "fixture", id: "strong", name: "Fixture Strong", enabled: true, status: "active", variants: [{ id: "high" }] }], sync: async () => {} },
        agent: { list: () => [{ id: "gentle-ai-worker", model: { providerID: "fixture", id: "strong" } }, { id: "agd-architect" }, { id: "title" }], sync: async () => {} },
      },
    },
    keymap: { layer: (f) => (command = f().commands[0]) },
    ui: {
      toast: { show: (t) => toasts.push(t) },
      dialog: {
        select: async (o) => {
          const v = pick(o);
          return typeof v === "string" && v.startsWith("=") ? o.options.find((x) => x.title === v.slice(1))?.value : v;
        },
        confirm: async (o) => pick(o),
        prompt: async (o) => pick(o),
        alert: async (o) => void pick(o),
        set: () => {},
      },
    },
  };
  const plugin = (await import(pathToFileURL(path.join(PLUGIN, "tui.js")).href)).default;
  plugin.setup(ctx);
  return { command, seen, toasts, get reloaded() { return reloaded; }, run: async () => { command.run(); await new Promise((r) => setTimeout(r, 50)); } };
}

test("/modelos without profiles: change a role's preferred model with confirmation, then reload", async () => {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-tui-")), "p");
  initProject(root, { bmad: false });
  const file = path.join(root, ".engineering/models.json");
  const { profile, fallback, families, catalog, profiles, ...plain } = parseJsonc(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(plain, null, 2));
  const t = await boot(root, ["=implementation", "preferred", (o) => o.options[0].value, "high", true, undefined]);
  assert.equal(t.command.slash.name, "modelos");
  assert.equal(t.command.palette, true);
  await t.run();
  const models = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(models.roles.implementation.models[0], "fixture/strong#high");
  assert.ok(models.roles.implementation.models.includes("opencode-go/glm-5.3-flash"), "previous preferred kept as allowed alternative");
  assert.equal(t.reloaded, 1);
  assert.match(t.seen.find((s) => /^¿Guardar/.test(s)) ?? "", /Guardar/);
  assert.ok(t.seen.some((s) => /Diseño|Modelos por rol/.test(s)));
});

test("/modelos with profiles: switch the active profile, and set a family's model for a role", async () => {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-tui-")), "p");
  initProject(root, { bmad: false });
  const file = path.join(root, ".engineering/models.json");
  const sw = await boot(root, [{ type: "profile" }, "ahorra-claude", true, undefined]);
  await sw.run();
  assert.equal(JSON.parse(readFileSync(file, "utf8")).profile, "ahorra-claude");
  assert.ok(sw.seen.includes("Perfil de modelos") && sw.seen.some((s) => /^¿Guardar/.test(s)), sw.seen.join(" | "));
  assert.equal(sw.reloaded, 1);

  const fam = await boot(root, ["=implementation", "family:go", (o) => o.options[0].value, "high", true, undefined]);
  await fam.run();
  const go = JSON.parse(readFileSync(file, "utf8")).catalog.implementation.go;
  assert.equal(go[0], "fixture/strong#high");
  assert.ok(go.includes("opencode-go/glm-5.3-flash"), "previous model kept behind it");
});

test("/modelos: cancelling the confirmation writes nothing; agent role assignment works", async () => {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "agd-tui-")), "p");
  initProject(root, { bmad: false });
  const before = readFileSync(path.join(root, ".engineering/models.json"), "utf8");
  const cancel = await boot(root, ["=architecture", "preferred", (o) => o.options[0].value, "", false, undefined]);
  await cancel.run();
  assert.equal(readFileSync(path.join(root, ".engineering/models.json"), "utf8"), before);
  assert.equal(cancel.reloaded, 0);

  const assign = await boot(root, [{ type: "agent" }, "agd-architect", "implementation", true, undefined]);
  await assign.run();
  assert.equal(JSON.parse(readFileSync(path.join(root, ".engineering/models.json"), "utf8")).agents["agd-architect"], "implementation");
});

test("/modelos outside a governed project only shows a notice", async () => {
  const t = await boot(mkdtempSync(path.join(os.tmpdir(), "agd-tui-")), []);
  await t.run();
  assert.match(t.toasts[0].message, /no es un proyecto gobernado/);
});
