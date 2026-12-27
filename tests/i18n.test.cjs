"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { LOCALES, messages, setLanguage, t } = require("../i18n");

test("translations have the same interpolation fields in every locale", () => {
  const fields = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();
  for (const [key, translations] of Object.entries(messages)) {
    assert.equal(translations.length, LOCALES.length, key);
    for (const [index, locale] of LOCALES.entries()) {
      assert.ok(translations[index]?.trim(), key + " / " + locale);
      assert.deepEqual(fields(translations[index]), fields(key), key + " / " + locale);
    }
  }
  for (const file of ["view.js", "markdown.js"]) {
    const source = readFileSync(path.join(__dirname, "..", file), "utf8");
    for (const [, key] of source.matchAll(/\bt\("([^"\n]+)"/g)) {
      assert.ok(Object.hasOwn(messages, key), "Missing translations for " + key);
    }
  }
});

test("Obsidian locales and regional variants select the right messages", () => {
  for (const [locale, expected] of Object.entries({
    en: "Go to node", zh: "定位节点", "zh-Hans": "定位节点", "zh-TW": "前往節點",
    "zh_Hant_HK": "前往節點", ja: "ノードに移動", "ko-KR": "노드로 이동", "es-MX": "Ir al nodo",
    fr: "Go to node",
  })) {
    setLanguage(locale);
    assert.equal(t("Go to node"), expected, locale);
  }
  setLanguage("es");
  assert.equal(t("Actions · {n} selected", { n: 4 }), "Acciones · selección de 4");
  assert.equal(t("untranslated {n}", { n: 4 }), "untranslated 4");
  setLanguage();
});
