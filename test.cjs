"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { copyFileSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { testTouchInput } = require("./tests/touch.cjs");

const root = __dirname;
const { values } = parseArgs({ options: {
  vault: { type: "string" },
  "vault-path": { type: "string" },
  install: { type: "boolean" },
} });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 60000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `${command} exited with ${result.status}`);
  return result.stdout;
}

run(process.execPath, [path.join(root, "build.cjs")]);
run(process.execPath, ["--check", path.join(root, "main.js")]);
run(process.execPath, ["--test", path.join(root, "tests/markdown.test.cjs"), path.join(root, "tests/i18n.test.cjs")], { stdio: "inherit" });

if (values.vault || values["vault-path"] || values.install) {
  assert.ok(values.vault && values["vault-path"], "Supply both --vault and --vault-path.");
  const { id } = require("./manifest.json");
  const installed = path.join(values["vault-path"], ".obsidian", "plugins", id);
  const vaultArg = `vault=${values.vault}`;
  if (values.install) {
    const expected = Buffer.from(path.resolve(values["vault-path"]), "utf8").toString("base64");
    const probe = `require('path').resolve(app.vault.adapter.getBasePath())===require('path').resolve(Buffer.from('${expected}','base64').toString('utf8'))?'NMM_VAULT_MATCH':'NMM_VAULT_MISMATCH'`;
    assert.match(run("obsidian", [vaultArg, "eval", `code=${probe}`]), /NMM_VAULT_MATCH\b/,
      "The open Obsidian vault does not match --vault-path.");
    assert.equal(JSON.parse(readFileSync(path.join(installed, "manifest.json"), "utf8")).id, id);
  }
  for (const file of ["main.js", "styles.css", "manifest.json"]) {
    if (values.install) copyFileSync(path.join(root, file), path.join(installed, file));
    assert.ok(readFileSync(path.join(root, file)).equals(readFileSync(path.join(installed, file))),
      `Installed ${file} differs from this build. Install the current build before running UI tests.`);
  }
  const scriptFiles = ["ui-helpers.js", "obsidian.js"]
    .map(file => Buffer.from(path.join(root, "tests", file), "utf8").toString("base64"));
  run("obsidian", [vaultArg, "plugin:reload", `id=${id}`]);
  const [helpers, suite] = scriptFiles.map(file =>
    `require('fs').readFileSync(Buffer.from('${file}','base64').toString('utf8'),'utf8')`);
  const script = `eval(${helpers} + '\\n' + ${suite})`;
  const output = run("obsidian", [vaultArg, "eval", `code=${script}`]);
  process.stdout.write(output);
  assert.match(output, /NOTMINDMAP_UI_PASS/, "Obsidian UI suite failed or did not complete.");
  testTouchInput((...args) => run("obsidian", [vaultArg, ...args]));
}
