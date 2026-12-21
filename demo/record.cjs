"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { parseArgs } = require("node:util");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "vault-path": { type: "string" },
    port: { type: "string", default: "19387" },
    font: { type: "string" },
    commit: { type: "boolean" },
  },
});
const root = path.join(__dirname, "..");
const features = ["focus-selection", "focus", "summaries", "cross-links", "boundaries", "markers", "reference-preview", "tables"];
const selected = [...new Set(positionals.length ? positionals : [...features, "hero"])];
const assets = selected.map(scene => scene === "hero" ? "assets/demo.png" : `assets/features/${scene}.gif`);
assert(values["vault-path"], "Pass --vault-path for the dedicated public demo vault.");
assert(selected.every(scene => scene === "hero" || features.includes(scene)), "Unknown demo scene.");
assert(!selected.includes("hero") || values.font, "Pass --font with the path to SmileySans-Oblique.otf.");
assert(/^\d+$/.test(values.port) && Number(values.port) > 0 && Number(values.port) <= 65535, "Invalid debugger port.");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", timeout: 60000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `${command} exited with ${result.status}`);
  return result.stdout;
}

async function debuggerClient() {
  const response = await fetch(`http://127.0.0.1:${values.port}/json/list`, { signal: AbortSignal.timeout(5000) });
  assert(response.ok, "Could not list the Obsidian debugger targets.");
  for (const target of await response.json()) {
    if (target.type !== "page" || !target.url.startsWith("app://obsidian.md/")) continue;
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Obsidian debugger connection timed out.")), 5000);
      socket.addEventListener("open", () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Obsidian debugger connection failed.")); }, { once: true });
    });
    let id = 0;
    const pending = new Map();
    socket.addEventListener("message", ({ data }) => {
      const { id, error, result } = JSON.parse(data);
      const request = pending.get(id);
      if (request) {
        clearTimeout(request.timeout);
        pending.delete(id);
        if (error) request.reject(new Error(error.message));
        else request.resolve(result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const request = ++id;
      const timeout = setTimeout(() => {
        pending.delete(request);
        reject(new Error(method + " timed out."));
      }, 15000);
      pending.set(request, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id: request, method, params }));
    });
    const evaluate = async expression => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    const close = () => socket.close();
    try {
      const current = await evaluate("globalThis.app?.vault?.adapter?.getBasePath()");
      if (current && path.relative(path.resolve(values["vault-path"]), path.resolve(current)) === "") {
        return { send, evaluate, close };
      }
    } catch (error) {
      close();
      throw error;
    }
    close();
  }
  throw new Error("Open the specified dedicated demo vault in the Obsidian instance on this port.");
}

const read = file => fs.readFileSync(path.join(__dirname, file), "utf8");
const fixtures = new Map([...new Set([...selected, ...(selected.includes("reference-preview") ? ["Linked note"] : [])])]
  .map(name => [name, read(name + ".md")]));
const publicNoteNames = new Set([...features, "hero", "Linked note"].map(name => name + ".md"));
publicNoteNames.add("Lenna.png");
const working = fs.mkdtempSync(path.join(os.tmpdir(), "notmindmap-demo-"));
const fps = 10;


async function record() {
  if (values.commit) {
    assert.equal(run("git", ["diff", "--cached", "--name-only"]).trim(), "", "Commit or unstage existing staged changes first.");
    assert.equal(run("git", ["status", "--porcelain", "--", ...assets]).trim(), "",
      "Commit existing changes to the selected image files before using --commit.");
  }
  const { send, evaluate, close } = await debuggerClient();
  const session = "nmm-readme-" + Date.now();
  let started = false;
  const size = async (width, height) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await delay(120);
  };
  const screenshot = async (width, height, x = 0, y = 0) => {
    const result = await send("Page.captureScreenshot", {
      format: "png", fromSurface: true, clip: { x, y, width, height, scale: 1 },
    });
    assert(result.data.startsWith("iVBORw0KGgo"), "Screenshot did not return PNG data.");
    return Buffer.from(result.data, "base64");
  };
  try {
    const files = await evaluate("app.vault.getFiles().map(file => file.path)");
    assert(files.every(file => publicNoteNames.has(file) || file === "Welcome.md"),
      "Use a dedicated demo vault containing only public demo notes.");
    assert(await evaluate("Boolean(app.plugins.plugins.notmindmap)"), "Install and enable the current NotMindmap build in the demo vault.");
    assert(!await evaluate('Boolean(document.querySelector(".modal-container"))'), "Close Obsidian dialogs in the demo vault before recording.");
    assert(!await evaluate("Boolean(globalThis.nmmDemo)"), "A recording is already active in this window.");
    started = true;
    await evaluate(`
      (() => {
        const wc = require("electron").remote.getCurrentWindow().webContents;
        const state = globalThis.nmmDemo = {
          previous: app.workspace.getMostRecentLeaf(), wc,
          throttling: wc.getBackgroundThrottling(),
          dark: document.body.classList.contains("theme-dark"),
          light: document.body.classList.contains("theme-light"),
          folder: ${JSON.stringify(session)}, files: [], inlineTitle: app.vault.getConfig("showInlineTitle"),
        };
        wc.setBackgroundThrottling(false);
        app.vault.setConfig("showInlineTitle", false);
        state.leaf = app.workspace.getLeaf("tab");
        state.cursor = document.createElement("div");
        state.cursor.style.cssText = "position:fixed;width:17px;height:17px;border-radius:50%;border:2px solid #fff;background:#006eb7;box-shadow:0 0 0 1px #00446b;z-index:2147483646;pointer-events:none;display:none;transform:translate(-50%,-50%)";
        document.body.append(state.cursor);
      })()
    `);
    await evaluate("(() => {\n" + fs.readFileSync(path.join(root, "tests", "ui-helpers.js"), "utf8") + "\n" + read("scenes.js") + "\n})()");
    const image = selected.includes("hero") ? fs.readFileSync(path.join(__dirname, "Lenna.png")).toString("base64") : null;
    await evaluate(`(async () => {
      await app.vault.createFolder(nmmDemo.folder);
      const image = ${JSON.stringify(image)};
      if (image) nmmDemo.files.push(await app.vault.createBinary(nmmDemo.folder + "/Lenna.png", Uint8Array.from(atob(image), value => value.charCodeAt(0)).buffer));
      for (const [name, source] of ${JSON.stringify([...fixtures])}) {
        nmmDemo.files.push(await app.vault.create(nmmDemo.folder + "/" + name + ".md", source));
      }
    })()`);
    const show = async (scene, type) => {
      await evaluate(`(async () => {
        const state = nmmDemo;
        state.restoreView?.();
        state.cursor.style.display = "none";
        await state.leaf.setViewState({ type: ${JSON.stringify(type)}, active: true,
          state: { file: state.folder + "/" + ${JSON.stringify(scene)} + ".md", mode: "source", source: true } });
        await app.workspace.revealLeaf(state.leaf);
        const view = state.leaf.view;
        const content = view.contentEl;
        const parent = content.parentNode;
        const next = content.nextSibling;
        const style = content.getAttribute("style");
        state.restoreView = () => {
          parent.insertBefore(content, next?.parentNode === parent ? next : null);
          if (style === null) content.removeAttribute("style");
          else content.setAttribute("style", style);
        };
        document.body.append(content);
        Object.assign(view.contentEl.style, { position: "fixed", inset: "0", width: "100vw", height: "100vh",
          zIndex: "80", margin: "0", background: "var(--background-primary)" });
        if (view.getViewType() === "notmindmap") {
          if (view.file.name === "hero.md") {
            const deadline = Date.now() + 3000;
            let image;
            while (!(image = content.querySelector(".nmm-card img")) && Date.now() < deadline) {
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            if (!image) throw new Error("The Lenna embed did not render.");
            await image.decode();
          }
          await document.fonts.ready;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          await new Promise(resolve => setTimeout(resolve, 100));
          const boxes = [...view.cards.values()].map(card => view.box(card));
          const width = Math.max(...boxes.map(box => box.right)) - Math.min(...boxes.map(box => box.left));
          const height = Math.max(...boxes.map(box => box.bottom)) - Math.min(...boxes.map(box => box.top));
          view.setZoom(Math.min(1, (view.canvas.clientWidth - 56) / width, (view.canvas.clientHeight - 54) / height));
          view.recenter();
          view.draw();
        } else {
          view.contentEl.classList.add("nmm-demo-source");
          const style = document.createElement("style");
          style.textContent = ".nmm-demo-source .inline-title { display: none } .nmm-demo-source .cm-sizer { padding: 8px 12px !important; } .nmm-demo-source .cm-content { font: 13px/1.45 var(--font-monospace); } .nmm-demo-source .cm-line, .nmm-demo-source [class*=cm-header] { font-size: inherit !important; line-height: inherit !important; }";
          view.contentEl.append(style);
          const restore = state.restoreView;
          state.restoreView = () => { style.remove(); view.contentEl.classList.remove("nmm-demo-source"); restore(); };
        }
        if (content.getBoundingClientRect().left !== 0 || content.clientWidth !== innerWidth) {
          throw new Error("The demo view does not fill the capture.");
        }
      })()`);
      await delay(180);
    };
    for (const scene of selected) {
      await evaluate(`(() => {
        document.body.classList.toggle("theme-dark", ${scene !== "hero"});
        document.body.classList.toggle("theme-light", ${scene === "hero"});
        app.workspace.trigger("css-change");
      })()`);
      if (scene === "hero") {
        await size(284, 402);
        await show("hero", "markdown");
        const markdown = await screenshot(284, 402);
        const menuBox = await evaluate(`(async () => {
          const leaf = nmmDemo.leaf;
          leaf.view.contentEl.style.visibility = "hidden";
          const trigger = leaf.containerEl.querySelector(".view-header .view-actions .clickable-icon:last-child");
          if (!trigger) throw new Error("The note menu control is missing.");
          trigger.click();
          const deadline = Date.now() + 1500;
          let item;
          while (!item && Date.now() < deadline) {
            item = [...document.querySelectorAll(".menu-item")].find(el => el.textContent.trim() === "Mindmap Mode (by NotMindmap)");
            if (!item) await new Promise(resolve => setTimeout(resolve, 25));
          }
          if (!item) throw new Error("Could not find the NotMindmap entry in the note menu.");
          item.closest(".menu").style.zIndex = "2147483645";
          item.style.background = "var(--background-modifier-hover)";
          Object.assign(item.style, { outline: "2px dashed #006eb7", outlineOffset: "-1px", borderRadius: "5px" });
          await new Promise(resolve => setTimeout(resolve, 180));
          const menu = item.closest(".menu");
          const items = [...menu.querySelectorAll(".menu-item")];
          const index = items.indexOf(item);
          const context = items.slice(Math.max(0, index - 2), index + 3);
          const menuBounds = menu.getBoundingClientRect();
          const first = context[0].getBoundingClientRect();
          const last = context.at(-1).getBoundingClientRect();
          const box = { left: menuBounds.left, right: menuBounds.right,
            top: Math.max(menuBounds.top, first.top - 4), bottom: Math.min(menuBounds.bottom, last.bottom + 4) };
          if (!context.some(entry => entry.textContent.trim() === "Reading view") ||
              !context.some(entry => entry.textContent.trim() === "Source mode") || context.length < 5) {
            throw new Error("The menu capture is missing the surrounding native note actions.");
          }
          const x = Math.max(0, Math.floor(box.left));
          const y = Math.max(0, Math.floor(box.top));
          const itemBounds = item.getBoundingClientRect();
          if (box.bottom > innerHeight || box.right > innerWidth ||
              !item.contains(document.elementFromPoint((itemBounds.left + itemBounds.right) / 2,
                (itemBounds.top + itemBounds.bottom) / 2))) {
            throw new Error("The note menu is covered or outside the capture.");
          }
          return { x, y, width: Math.ceil(box.right) - x, height: Math.ceil(box.bottom) - y };
        })()`);
        const menu = await screenshot(menuBox.width, menuBox.height, menuBox.x, menuBox.y);
        await evaluate('document.querySelector(".menu-item:hover")?.blur(); document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
        await size(650, 420);
        await show("hero", "notmindmap");
        const map = await screenshot(650, 420);
        await size(1200, 560);
        const dataUri = (mime, data) => `data:${mime};base64,${data.toString("base64")}`;
        const html = read("hero.html")
          .replace("FONT_URL", dataUri("font/otf", fs.readFileSync(values.font)))
          .replace("MARKDOWN_IMAGE", dataUri("image/png", markdown))
          .replace("MENU_IMAGE", dataUri("image/png", menu))
          .replace("MAP_IMAGE", dataUri("image/png", map));
        await evaluate(`(async () => {
          document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)});
          await document.fonts.load('37px "Smiley Sans"');
          if (![...document.fonts].some(face => face.family.includes("Smiley Sans") && face.status === "loaded")) {
            throw new Error("Smiley Sans did not load.");
          }
          await Promise.all([...document.querySelectorAll(".nmm-demo-hero img")].map(image => image.decode()));
        })()`);
        fs.writeFileSync(path.join(working, "demo.png"), await screenshot(1200, 560));
        await evaluate('document.querySelector(".nmm-demo-hero").remove()');
        console.log("PASS hero · both Obsidian views and Smiley Sans");
        continue;
      }

      const width = 760;
      const height = await evaluate(`nmmDemoScenes[${JSON.stringify(scene)}].height ?? 360`);
      const frameCount = await evaluate(`nmmDemoScenes[${JSON.stringify(scene)}].frames`);
      assert(Number.isInteger(frameCount) && frameCount > 0, "Each demo scene needs a frame count.");
      await size(width, height);
      await show(scene, "notmindmap");
      const steps = await evaluate(`(async () => {
        nmmDemo.scene = nmmDemoScenes[${JSON.stringify(scene)}];
        await nmmDemo.scene.setup?.(nmmDemo.leaf.view);
        return nmmDemo.scene.steps.map(([frame]) => frame);
      })()`);
      const folder = fs.mkdtempSync(path.join(working, "frames-"));
      const drawFrame = async index => {
        const name = `frame-${String(index).padStart(2, "0")}.png`;
        fs.writeFileSync(path.join(folder, name), await screenshot(width, height));
      };
      const start = performance.now();
      for (let frame = 0; frame < frameCount; frame++) {
        await delay(Math.max(0, start + frame * (1000 / fps) - performance.now()));
        await evaluate(`(() => {
          const state = nmmDemo;
          const typing = state.typing;
          if (typing && ${frame} >= typing.start) {
            const progress = Math.min(1, (${frame} - typing.start + 1) / 8);
            typing.input.value = typing.text.slice(0, Math.ceil(typing.text.length * progress));
            typing.input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
            if (progress === 1) state.typing = null;
          }
        })()`);
        if (steps.includes(frame - 2)) {
          await evaluate(`nmmDemo.target?.click(); nmmDemo.target = null`);
          await evaluate("nmmDemo.action");
        }
        const step = steps.indexOf(frame);
        if (step !== -1) {
          await evaluate(`(() => {
            nmmDemo.action = nmmDemo.scene.steps[${step}][1](nmmDemo.leaf.view, (element, options) => {
              if (!element) throw new Error("Demo action target is missing.");
              const box = element.getBoundingClientRect();
              const x = box.left + box.width / 2, y = box.top + box.height / 2;
              if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) throw new Error("Action target is outside the capture.");
              Object.assign(nmmDemo.cursor.style, { left: x + "px", top: y + "px", display: "block" });
              return new Promise(resolve => nmmDemo.target = { click() {
                if (options) element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...options }));
                else element.click();
                resolve();
              } });
            }, (input, text) => {
              nmmDemo.cursor.style.display = "none";
              input.spellcheck = false;
              nmmDemo.typing = { input, text, start: ${frame} + 1 };
            });
            return true;
          })()`);
        }
        await drawFrame(frame);
      }
      run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-framerate", String(fps),
        "-i", path.join(folder, "frame-%02d.png"), "-filter_complex",
        "split[frames][colors];[colors]palettegen=max_colors=128:stats_mode=diff[palette];[frames][palette]paletteuse=dither=bayer",
        "-loop", "0", path.join(working, scene + ".gif")]);
      console.log(`PASS ${scene} · ${frameCount / fps} seconds`);
    }
  } finally {
    try {
      if (started) await evaluate(`(async () => {
        const state = globalThis.nmmDemo;
        if (!state || state.folder !== ${JSON.stringify(session)}) return;
        document.querySelector(".nmm-demo-hero")?.remove();
        try {
          state.cursor?.remove();
          state.restoreView?.();
          state.leaf?.detach();
          if (state.previous?.parent) app.workspace.setActiveLeaf(state.previous, { focus: false });
          for (const file of state.files) await app.vault.trash(file, false);
          const folder = app.vault.getAbstractFileByPath(state.folder);
          if (folder && !folder.children.length) await app.vault.trash(folder, false);
        } finally {
          app.vault.setConfig("showInlineTitle", state.inlineTitle);
          document.body.classList.toggle("theme-dark", state.dark);
          document.body.classList.toggle("theme-light", state.light);
          app.workspace.trigger("css-change");
          state.wc.setBackgroundThrottling(state.throttling);
          delete globalThis.nmmDemoScenes;
          delete globalThis.nmmDemo;
        }
      })()`);
    } finally {
      try { if (started) await send("Emulation.clearDeviceMetricsOverride"); }
      finally { close(); }
    }
  }

  for (let index = 0; index < selected.length; index++) {
    const scene = selected[index];
    const target = path.join(root, assets[index]);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(working, scene === "hero" ? "demo.png" : scene + ".gif"), target);
  }
  if (values.commit) {
    run("git", ["add", "--", ...assets]);
    if (run("git", ["diff", "--cached", "--name-only", "--", ...assets]).trim()) {
      process.stdout.write(run("git", ["commit", "-m", "Refresh NotMindmap README demos", "--", ...assets]));
    }
  }
}

record().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => fs.rmSync(working, { recursive: true, force: true }));
