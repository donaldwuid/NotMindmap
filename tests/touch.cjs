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
  const card = id => point(`pmmTouchTest.view.cards.get(pmmTouchTest.view.doc.resolve('${id}')).querySelector('.pmm-title')`);

  try {
    cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    cdp("Emulation.setDeviceMetricsOverride", { width: 430, height: 760, deviceScaleFactor: 1, mobile: false });
    assert.equal(evaluate(`(async () => {
      const previous = app.workspace.getMostRecentLeaf();
      const file = await app.vault.create('PureMarkMap touch test ' + Date.now() + '.md', '# Root ^root\\n\\n- Start ^start\\n- End ^end\\n');
      const tab = app.workspace.getLeaf('tab');
      window.pmmTouchTest = { previous, file, tab };
      await tab.setViewState({ type: 'pure-mark-map', state: { file: file.path }, active: true });
      await app.workspace.revealLeaf(tab);
      const view = pmmTouchTest.view = tab.view;
      const content = view.contentEl;
      pmmTouchTest.parent = content.parentNode;
      pmmTouchTest.next = content.nextSibling;
      document.body.append(content);
      Object.assign(content.style, { position: 'fixed', inset: '0', zIndex: '1' });
      view.setZoom(.8);
      view.recenter();
      return view.touchUI && view.contentEl.classList.contains('pmm-touch') && innerWidth === 430;
    })()`), true, "The touch UI did not open at phone width");
    const start = card("start");
    const hit = evaluate(`({text: document.elementFromPoint(${start.x}, ${start.y})?.closest('.pmm-title')?.textContent ?? null,
      element: String(document.elementFromPoint(${start.x}, ${start.y})?.className)})`);
    assert.equal(hit.text, "Start", `The start node is covered at ${JSON.stringify(start)} by ${hit.element}`);
    tap(start);
    assert.equal(evaluate("pmmTouchTest.view.selected.has(pmmTouchTest.view.doc.resolve('start'))"), true, "The first touch did not select its node");
    hold(start);
    assert.ok(evaluate(`({items:[...document.querySelectorAll('.menu-item')].map(el=>el.textContent.trim()), gesture:pmmTouchTest.view.touchGesture?.held ?? null})`).items.length,
      "No menu after the browser long press");
    tap(menu("Add arrow to another node"));
    assert.equal(evaluate("pmmTouchTest.view.arrowOrigin?.id === 'start'"), true, "Menu tap did not start the arrow");
    tap(card("end"));
    assert.equal(evaluate(`(async () => {
      await pmmTouchTest.view.pending;
      return (await app.vault.read(pmmTouchTest.file)).includes('start -> end');
    })()`), true, "A touch tap failed to complete the arrow");
    hold(card("start"));
    tap(menu("Edit node"));
    assert.equal(evaluate(`(() => {
      const input = document.activeElement;
      if (!input?.matches('.pmm-inline-edit')) return false;
      input.value = 'Touch edit\\nSecond line';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`), true, "The touch edit action did not focus the editor");
    tap(point("pmmTouchTest.view.canvas.querySelector('.pmm-touch-edit button:last-child')"));
    assert.equal(evaluate(`(async () => {
      await pmmTouchTest.view.pending;
      return (await app.vault.read(pmmTouchTest.file)).includes('- Touch edit ^start\\n  Second line');
    })()`), true, "The mobile Done action did not save the node");

    console.log("PASS Browser touch input at phone width opens menus, saves an arrow, and edits Markdown");
  } finally {
    try {
      evaluate(`(async () => {
        if (!window.pmmTouchTest) return true;
        const { previous, file, tab, view, parent, next } = pmmTouchTest;
        if (parent) parent.insertBefore(view.contentEl, next);
        tab.detach();
        if (previous?.parent) app.workspace.setActiveLeaf(previous, { focus: true });
        await app.vault.trash(file, true);
        delete window.pmmTouchTest;
        return true;
      })()`);
    } finally {
      try { cdp("Emulation.clearDeviceMetricsOverride", {}); }
      finally { cdp("Emulation.setTouchEmulationEnabled", { enabled: false }); }
    }
  }
}

module.exports = { testTouchInput };
