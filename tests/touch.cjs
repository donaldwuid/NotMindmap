"use strict";

const assert = require("node:assert/strict");

function testTouchInput(obsidian) {
  const evaluate = code => {
    const payload = Buffer.from(code).toString("base64");
    const output = obsidian("eval", `code=eval(Buffer.from('${payload}','base64').toString('utf8'))`).trim();
    if (!output.startsWith("=> ")) throw new Error(output);
    return JSON.parse(output.slice(3));
  };
  const cdp = (method, params) => {
    const output = obsidian("dev:cdp", `method=${method}`, `params=${JSON.stringify(params)}`).trim();
    assert.deepEqual(JSON.parse(output), {});
  };
  const send = (type, touchPoints = []) => cdp("Input.dispatchTouchEvent", { type, touchPoints });
  const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const point = code => evaluate(`(() => {
    const box = (${code})?.getBoundingClientRect();
    if (!box || !box.width || !box.height) throw Error('Touch target is missing or hidden');
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  const tap = at => { send("touchStart", [at]); send("touchEnd"); };
  const hold = at => {
    send("touchStart", [at]);
    pause(620);
    send("touchEnd");
  };
  const menu = text => point(`[...document.querySelectorAll('.menu-item')].find(el => el.textContent.trim() === ${JSON.stringify(text)})`);
  const card = id => point(`nmmTouchTest.view.cards.get(nmmTouchTest.view.doc.resolve('${id}')).querySelector('.nmm-title')`);

  try {
    cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    cdp("Emulation.setDeviceMetricsOverride", { width: 430, height: 760, deviceScaleFactor: 1, mobile: false });
    assert.equal(evaluate(`(async () => {
      const previous = app.workspace.getMostRecentLeaf();
      const file = await app.vault.create('NotMindmap touch test ' + Date.now() + '.md', '# Root ^root\\n\\n- Start ^start\\n- End ^end\\n');
      const tab = app.workspace.getLeaf('tab');
      window.nmmTouchTest = { previous, file, tab };
      await tab.setViewState({ type: 'notmindmap', state: { file: file.path }, active: true });
      await app.workspace.revealLeaf(tab);
      const view = nmmTouchTest.view = tab.view;
      const content = view.contentEl;
      nmmTouchTest.parent = content.parentNode;
      nmmTouchTest.next = content.nextSibling;
      document.body.append(content);
      const titlebar = document.querySelector(".titlebar-button-container.mod-right");
      const top = Math.max(0, titlebar?.getBoundingClientRect().bottom ?? 0);
      Object.assign(content.style, { position: 'fixed', inset: top + 'px 0 0', zIndex: '1' });
      view.setZoom(.8);
      view.recenter();
      return view.touchUI && view.contentEl.classList.contains('nmm-touch') && innerWidth === 430;
    })()`), true, "The touch UI did not open at phone width");
    const start = card("start");
    const hit = evaluate(`({text: document.elementFromPoint(${start.x}, ${start.y})?.closest('.nmm-title')?.textContent ?? null,
      element: String(document.elementFromPoint(${start.x}, ${start.y})?.className)})`);
    assert.equal(hit.text, "Start", `The start node is covered at ${JSON.stringify(start)} by ${hit.element}`);
    tap(start);
    assert.equal(evaluate(`(async () => {
      for (let i = 0; i < 20; i++) {
        if (nmmTouchTest.view.selected.has(nmmTouchTest.view.doc.resolve('start'))) return true;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return false;
    })()`), true, "The first touch did not select its node");
    hold(start);
    assert.ok(evaluate(`({items:[...document.querySelectorAll('.menu-item')].map(el=>el.textContent.trim()), gesture:nmmTouchTest.view.touchGesture?.held ?? null})`).items.length,
      "No menu after the browser long press");
    tap(menu("Add arrow"));
    assert.equal(evaluate("nmmTouchTest.view.arrowOrigin?.id === 'start'"), true, "Menu tap did not start the arrow");
    tap(card("end"));
    assert.equal(evaluate(`(async () => {
      await nmmTouchTest.view.pending;
      return (await app.vault.read(nmmTouchTest.file)).includes('start -> end');
    })()`), true, "A touch tap failed to complete the arrow");
    hold(card("start"));
    tap(menu("Edit"));
    assert.equal(evaluate(`(() => {
      const input = document.activeElement;
      if (!input?.matches('.nmm-inline-edit')) return false;
      input.value = 'Touch edit\\nSecond line';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`), true, "The touch edit action did not focus the editor");
    const canvasCorner = evaluate(`(() => {
      const box = nmmTouchTest.view.canvas.getBoundingClientRect();
      return { x: box.right - 5, y: box.bottom - 5 };
    })()`);
    tap(canvasCorner);
    assert.equal(evaluate(`(async () => {
      await nmmTouchTest.view.pending;
      return (await app.vault.read(nmmTouchTest.file)).includes('- Touch edit ^start\\n  Second line');
    })()`), true, "Tapping away did not save the node");

    assert.equal(evaluate(`(async () => {
      const { view, file } = nmmTouchTest;
      await view.openReference(file.path, false);
      const panel = view.reference.panel;
      return !panel.hidden && panel.offsetWidth === view.contentEl.clientWidth &&
        getComputedStyle(view.toolbar).display === 'none' &&
        getComputedStyle(panel.querySelector('.nmm-reference-width-handle')).display === 'none';
    })()`), true, "The mobile preview did not fill the mind map viewport");
    const divider = point("nmmTouchTest.view.reference.panel.querySelector('.nmm-reference-divider')");
    send("touchStart", [divider]);
    send("touchMove", [{ ...divider, y: divider.y + 80 }]);
    send("touchEnd");
    assert.ok(evaluate("nmmTouchTest.view.reference.headerSize >= 38"), "Touch drag did not resize the outline");
    const close = point("nmmTouchTest.view.reference.panel.querySelector('[aria-label=\"Close preview\"]')");
    assert.equal(evaluate(`document.elementFromPoint(${close.x}, ${close.y})?.closest('button')?.getAttribute('aria-label') === 'Close preview'`),
      true, "The mobile preview close button is covered");
    tap(close);
    pause(350);
    assert.equal(evaluate("nmmTouchTest.view.reference.panel.hidden && getComputedStyle(nmmTouchTest.view.toolbar).display !== 'none'"),
      true, "Closing the preview did not return to the map");

    assert.equal(evaluate(`(async () => {
      const { view } = nmmTouchTest;
      await view.enterNodeFocus(view.doc.resolve("start"));
      return view.nodeFocus?.node.id === "start";
    })()`), true, "Touch fixture did not enter node focus");
    pause(540);
    const ancestor = card("root");
    tap(ancestor);
    assert.equal(evaluate(`(() => {
      const { view } = nmmTouchTest;
      return view.nodeFocus.node.id === "root" && view.cards.get(view.doc.resolve("start")).inert;
    })()`), true, "A browser tap did not focus the lit ancestor");
    tap(point("nmmTouchTest.view.stepBack"));
    assert.equal(evaluate("nmmTouchTest.view.nodeFocus.node.id === 'start'"), true, "Touch history missed the previous node");

    console.log("PASS Browser touch input at phone width opens menus, edits Markdown, resizes previews, and navigates focus history");
  } finally {
    try {
      evaluate(`(async () => {
        if (!window.nmmTouchTest) return true;
        const { previous, file, tab, view, parent, next } = nmmTouchTest;
        if (parent) parent.insertBefore(view.contentEl, next);
        tab.detach();
        if (previous?.parent) app.workspace.setActiveLeaf(previous, { focus: true });
        await app.vault.trash(file, true);
        delete window.nmmTouchTest;
        return true;
      })()`);
    } finally {
      try { cdp("Emulation.clearDeviceMetricsOverride", {}); }
      finally { cdp("Emulation.setTouchEmulationEnabled", { enabled: false }); }
    }
  }
}

module.exports = { testTouchInput };
