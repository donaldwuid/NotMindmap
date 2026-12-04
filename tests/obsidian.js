/* global app */
(async () => {
  const { vault, workspace } = app;
  const plugin = app.plugins.plugins["pure-mark-map"];
  const previous = workspace.getMostRecentLeaf();
  const existingReference = workspace.getLeavesOfType("pure-mark-map-reference")[0];
  if (existingReference) throw new Error("Close the mind map reference pane before running UI tests.");
  const tab = workspace.getLeaf("tab");
  const prefix = "PureMarkMap test " + Date.now() + " ";
  const fixtures = [];
  let modal;
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const until = async (condition, message) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const value = condition();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(message);
  };
  const create = async (name, source) => {
    const file = await vault.create(prefix + name + ".md", source);
    fixtures.push(file);
    return file;
  };
  const open = async (name, source) => {
    const file = await create(name, source);
    await tab.setViewState({ type: "pure-mark-map", state: { file: file.path }, active: true });
    await workspace.revealLeaf(tab);
    return { file, view: tab.view, read: () => vault.read(file) };
  };
  const card = (view, id) => view.cards.get(view.doc.resolve(id));
  const title = (view, id) => card(view, id).querySelector(".pmm-title");
  const key = (el, value, options = {}) => el.dispatchEvent(
    new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...options }));
  const clickContext = (el, x, y) => el.dispatchEvent(
    new MouseEvent("contextmenu", { button: 2, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  const touch = (element, type, x, y, id = 1) => element.dispatchEvent(new PointerEvent(type, {
    pointerType: "touch", pointerId: id, clientX: x, clientY: y, bubbles: true, cancelable: true,
  }));
  const center = element => {
    const box = element.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const hold = async (element, label) => {
    const point = center(element);
    touch(element, "pointerdown", ...point);
    await until(() => tab.view.touchGesture?.held, "Touch did not reach the long-press threshold for " + label);
    touch(element, "pointerup", ...point);
    return menuItem(label);
  };
  const menuItem = text => until(() => [...document.querySelectorAll(".menu-item")]
    .find(el => el.textContent.trim() === text), "Missing menu item " + text);
  const drag = (handle, cell, axis, edge, view) => {
    const box = cell.getBoundingClientRect();
    const x = axis === "column" ? (edge === "before" ? box.left + 1 : box.right - 1) : box.left + box.width / 2;
    const y = axis === "row" ? (edge === "before" ? box.top + 1 : box.bottom - 1) : box.top + box.height / 2;
    const dataTransfer = new DataTransfer();
    const send = (target, type) => target.dispatchEvent(new DragEvent(type, {
      dataTransfer, clientX: x, clientY: y, bubbles: true, cancelable: true,
    }));
    send(handle, "dragstart");
    send(cell, "dragover");
    check(cell.classList.contains("pmm-table-drop-" + axis + "-" + edge), "Missing table insertion guide");
    send(cell, "drop");
    send(handle, "dragend");
    return view.pending;
  };
  const results = [];

  const cases = {
    async "Touch pan, pinch, and cancellation do not produce a long press"() {
      const { view, read } = await open("touch camera", "# Root\n\n- Node ^node\n");
      const canvas = view.canvas;
      check(canvas.dataset.ignoreSwipe === "true", "The canvas did not opt out of Obsidian swipe actions");
      const [x, y] = center(canvas);
      const before = { ...view.pan };
      touch(canvas, "pointerdown", x, y);
      touch(canvas, "pointermove", x + 40, y + 25);
      touch(canvas, "pointerup", x + 40, y + 25);
      check(view.pan.x === before.x + 40 && view.pan.y === before.y + 25, "Touch did not pan the canvas");
      const zoom = view.zoom;
      touch(canvas, "pointerdown", x, y);
      touch(canvas, "pointerdown", x + 50, y, 2);
      touch(canvas, "pointermove", x + 75, y, 2);
      touch(canvas, "pointerup", x + 75, y, 2);
      touch(canvas, "pointerup", x, y);
      check(Math.abs(view.zoom - zoom * 1.5) < .001, "Pinch did not zoom the canvas");
      touch(canvas, "pointerdown", x, y);
      touch(canvas, "pointercancel", x, y);
      await new Promise(resolve => setTimeout(resolve, 560));
      check(!document.querySelector(".menu-item") && await read() === "# Root\n\n- Node ^node\n",
        "A canceled touch opened a menu or changed the note");
      (await hold(canvas, "Recenter map")).click();
    },

    async "Hold, connect, move, and multi-select nodes on touch"() {
      const { view, read } = await open("touch branches", "# Root ^root\n\n- Start ^start\n- End ^end\n- Move ^move\n");
      (await hold(title(view, "start"), "Add arrow to another node")).click();
      check(!view.touchCancel.hidden && view.touchHint.textContent.includes("Tap another node"), "No arrow mode feedback");
      view.touchCancel.click();
      check(!view.arrowOrigin && !(await read()).includes("mindmap-arrows"), "Cancel wrote an arrow");
      (await hold(title(view, "start"), "Add arrow to another node")).click();
      const end = title(view, "end");
      touch(end, "pointerdown", ...center(end));
      touch(end, "pointerup", ...center(end));
      end.click();
      await view.pending;
      check((await read()).includes("start -> end") && view.touchCancel.hidden, "Target tap did not save the weak link");

      (await hold(title(view, "move"), "Move node")).click();
      const [x, y] = center(card(view, "end"));
      touch(view.canvas, "pointerdown", x - 45, y);
      touch(view.canvas, "pointermove", x, y);
      check(view.dropPreview?.placement === "child" && view.svg.querySelector(".pmm-drop-child"), "No touch drop guide");
      touch(view.canvas, "pointerup", x, y);
      await view.pending;
      check((await read()).includes("- End ^end\n  - Move ^move") && view.touchCancel.hidden, "Touch drop did not save the branch");

      (await hold(view.canvas, "Select multiple nodes")).click();
      title(view, "start").click();
      title(view, "end").click();
      check(view.selected.size >= 2, "Touch selection did not accumulate");
      (await hold(view.canvas, "Finish selecting")).click();
      check(view.touchCancel.hidden && view.selected.size >= 2, "Finishing lost the touch selection");
    },
    async "Copy and cut rich branches and paste them as children"() {
      const source = [
        "---", "mindmap-arrows:", '  - "branch -> leaf"', "---", "# Root", "",
        "- Branch ^branch", "  - Leaf ^leaf", "", "  | A |", "  | --- |", "  | Value |", "",
        "- Target ^target", "",
      ].join("\n");
      const { view, read } = await open("branch clipboard", source);
      const shortcut = (id, value) => {
        title(view, id).click();
        key(title(view, id), value, { ctrlKey: true });
      };
      shortcut("branch", "c");
      check(await read() === source, "Copy changed the source");
      shortcut("target", "v");
      await view.pending;
      const target = view.doc.resolve("target");
      const [copy] = target.children;
      check(copy?.text === "Branch" && copy.id !== "branch" && copy.children[0]?.id !== "leaf" &&
        copy.tables[0]?.rows[1][0] === "Value" &&
        view.doc.arrows.some(arrow => arrow.source === copy.id && arrow.target === copy.children[0].id),
      "Paste failed to copy the subtree, table, IDs, or internal arrow");
      const grip = title(view, copy.id);
      const bounds = card(view, "leaf").getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      const send = (element, type) => element.dispatchEvent(new DragEvent(type, {
        dataTransfer, clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2,
        bubbles: true, cancelable: true,
      }));
      send(grip, "dragstart");
      send(view.canvas, "dragover");
      check(view.dropPreview?.node.id === "leaf" && view.dropPreview.placement === "child",
        "A pasted branch could not be dragged directly onto another node");
      send(view.canvas, "drop");
      await view.pending;
      check(view.doc.resolve(copy.id)?.parent?.id === "leaf" &&
        view.doc.resolve(copy.id).tables[0]?.rows[1][0] === "Value", "Dragging the pasted branch did not save its new position");
      key(title(view, "target"), "z", { ctrlKey: true });
      await view.pending;
      key(title(view, "target"), "z", { ctrlKey: true });
      await view.pending;
      check(await read() === source, "Paste was not a single undo");
      shortcut("branch", "x");
      await view.pending;
      check(!view.doc.resolve("branch"), "Cut left the branch in its original place");
      const rect = title(view, "target").getBoundingClientRect();
      clickContext(title(view, "target"), rect.x, rect.y);
      (await menuItem("Paste as child")).click();
      await view.pending;
      check(view.doc.resolve("branch")?.parent === view.doc.resolve("target") &&
        view.doc.arrows.some(arrow => arrow.source === "branch" && arrow.target === "leaf"),
      "Pasting the cut branch did not restore its IDs and internal arrow");
    },

    async "Show fold on hover, add on selection, and only the count when collapsed"() {
      const source = "# Root\n\n- Branch ^branch\n  - Child ^child\n    - Grandchild\n- Other ^other\n";
      const { view, read } = await open("node actions", source);
      const branch = () => card(view, "branch");
      const button = label => branch().querySelector('.pmm-node-actions button[aria-label="' + label + '"]');
      check(button("Add child").hidden && button("Collapse branch").hidden, "Unselected node showed mouse actions");
      branch().dispatchEvent(new PointerEvent("pointerenter"));
      check(button("Add child").hidden && !button("Collapse branch").hidden, "Hover did not reveal only the fold control");
      branch().dispatchEvent(new PointerEvent("pointerleave"));
      title(view, "branch").click();
      check(!button("Add child").hidden && button("Collapse branch").hidden, "Selection without hover did not show only the plus");
      branch().dispatchEvent(new PointerEvent("pointerenter"));
      button("Collapse branch").click();
      const pill = button("Show 2 hidden nodes");
      const gap = pill?.getBoundingClientRect().left - branch().getBoundingClientRect().right;
      check(pill?.textContent === "2" && gap >= 0 && gap < 10 * view.zoom && !card(view, "child"),
        "The folded count was wrong or too far from the node");
      branch().dispatchEvent(new PointerEvent("pointerenter"));
      check(!pill.hidden && !button("Add child") && !button("Collapse branch"), "A collapsed node showed more than the count");
      title(view, "other").click();
      check(!pill.hidden, "The count should stay visible after deselection");
      pill.click();
      check(card(view, "child") && !button("Show 2 hidden nodes") && await read() === source,
        "Clicking the count did not restore the branch without editing Markdown");
      title(view, "branch").click();
      button("Add child").click();
      await view.pending;
      await until(() => document.activeElement?.matches(".pmm-inline-edit"), "The new child did not receive focus");
      check((await read()).includes("- Branch ^branch\n  - New node\n  - Child"), "The plus button did not add a child");
      key(document.activeElement, "Escape");
    },

    async "Select a summary and delete a marquee selection with a descendant count"() {
      const source = [
        "---", "mindmap-arrows:", '  - "leaf-0 -> keep"', "mindmap-summaries:", '  - "branch -> summary"', "---",
        "# Root ^root", "", "- Branch ^branch", ...Array.from({ length: 8 }, (_, i) => "  - Leaf " + i + " ^leaf-" + i),
        "  - Summary ^summary", "- Extra ^extra", "- Keep ^keep", "",
      ].join("\n");
      const { view, read } = await open("bulk delete", source);
      title(view, "summary").click();
      check(card(view, "summary").classList.contains("pmm-selected"), "The clicked summary was not highlighted");
      view.toggleFold(view.doc.resolve("branch"));
      check(card(view, "summary").classList.contains("pmm-selected"), "The summary lost selection on rerender");
      const marquee = (...ids) => {
        const bounds = ids.map(id => card(view, id).getBoundingClientRect());
        const left = Math.min(...bounds.map(box => box.left));
        const top = Math.min(...bounds.map(box => box.top));
        const bottom = Math.max(...bounds.map(box => box.bottom));
        const canvas = view.canvas;
        const capture = canvas.setPointerCapture;
        canvas.setPointerCapture = () => {};
        try {
          for (const [type, x, y] of [["pointerdown", left - 3, top - 3], ["pointerup", left + 8, bottom + 3]]) {
            canvas.dispatchEvent(new PointerEvent(type, {
              button: 0, pointerId: 9, clientX: x, clientY: y, bubbles: true, cancelable: true,
            }));
          }
        } finally { canvas.setPointerCapture = capture; }
        check(document.activeElement === canvas &&
          [...view.selected].map(node => node.id).join(",") === ids.join(","), "Marquee did not select exactly the intended nodes");
      };
      marquee("branch", "extra");
      key(document.activeElement, "Delete");
      modal = await until(() => [...document.querySelectorAll(".modal")]
        .find(el => el.querySelector(".modal-title")?.textContent === "Delete 11 nodes?"), "Hidden descendants were omitted from the count");
      [...modal.querySelectorAll("button")].find(button => button.textContent === "Cancel").click();
      check(await read() === source, "Cancel changed the note");
      const bounds = card(view, "branch").getBoundingClientRect();
      clickContext(title(view, "branch"), bounds.x, bounds.y);
      (await menuItem("Delete selected nodes (2)")).click();
      modal = await until(() => [...document.querySelectorAll(".modal")]
        .find(el => el.querySelector(".modal-title")?.textContent === "Delete 11 nodes?"), "Menu did not request batch confirmation");
      [...modal.querySelectorAll("button")].find(button => button.textContent === "Delete nodes").click();
      await view.pending;
      check(await read() === "---\n---\n# Root ^root\n\n- Keep ^keep\n", "Batch deletion removed the wrong ranges or left stale relations");
      key(title(view, "keep"), "z", { ctrlKey: true });
      await view.pending;
      check(await read() === source, "One undo did not restore the entire selection");

      if (!view.collapsed.has("branch")) view.toggleFold(view.doc.resolve("branch"));
      marquee("branch");
      key(document.activeElement, "Delete");
      await view.pending;
      check(await read() === "---\n---\n# Root ^root\n\n- Extra ^extra\n- Keep ^keep\n", "Deleting exactly ten nodes did not proceed directly");
    },

    async "Paste an Obsidian image link into a node and follow later Markdown edits"() {
      const source = "# Root\n\n- Picture ^picture\n- Other\n";
      const { file, view, read } = await open("paste image", source);
      const originalFiles = new Set(vault.getFiles());
      const dataTransfer = new DataTransfer();
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHioAAAAASUVORK5CYII=", "base64");
      dataTransfer.items.add(new File([png], "pixel.png", { type: "image/png" }));
      key(title(view, "picture"), "F2");
      const input = title(view, "picture").querySelector("textarea");
      input.value = "Updated picture";
      input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dataTransfer, bubbles: true, cancelable: true }));
      await until(() => !view.pasting, "Image paste did not finish");
      const saved = await read();
      const embed = /^  (!\[\[([^\]\n]+)\]\]|!\[([^\]\n]*)\]\(([^\n]+)\))$/m.exec(saved);
      check(embed, "Obsidian's image link was not stored in the node");
      const href = (embed[2] || decodeURIComponent(embed[4])).split("|")[0];
      const attachment = await until(() => app.metadataCache.getFirstLinkpathDest(href, file.path),
        "Obsidian did not index the pasted attachment");
      if (attachment && !originalFiles.has(attachment)) fixtures.push(attachment);
      check(saved === "# Root\n\n- Updated picture ^picture\n  " + embed[1] + "\n- Other\n",
        "Paste lost the node draft or changed unrelated Markdown");
      const image = await until(() => card(view, "picture").querySelector("img"), "The saved embed did not render");
      const resized = embed[2] ? "![[" + href + "|41]]" : "![" + (embed[3] || "") + "|41](" + embed[4] + ")";
      const externalEdit = saved.replace(embed[1], resized);
      await vault.modify(file, externalEdit);
      await until(() => {
        const rendered = card(view, "picture").querySelector("img");
        return rendered && rendered !== image && rendered.getAttribute("width") === "41";
      }, "The map did not render the externally edited embed");
      check(await read() === externalEdit, "Rendering rewrote the external edit");
    },

    async "Switch views at the cursor and restore the folded map after editing Markdown"() {
      const source = "# Root\n\n- Intro\n- Branch\n  - Hidden\n- Target\n";
      const file = await create("view switch", source);
      await tab.setViewState({ type: "markdown", state: { file: file.path, mode: "source" }, active: true });
      await workspace.revealLeaf(tab);
      tab.view.editor.setCursor({ line: 5, ch: 4 });
      await plugin.open(file);
      let view = tab.view;
      check([...view.selected][0]?.text === "Target", "Opening the map ignored the Markdown cursor");
      await until(() => !view.cameraPan, "Initial camera pan did not finish");
      const find = text => [...view.doc.nodes].find(node => node.text === text);
      view.toggleFold(find("Branch"));
      view.focusNode(find("Target"));
      view.setZoom(1.25);
      view.recenter();
      const camera = JSON.stringify([view.pan, view.zoom]);
      const switchToMarkdown = async line => {
        view.toolbar.querySelector(".pmm-markdown-button").click();
        return await until(() => tab.view.editor?.getCursor().line === line && tab.view.editor,
          "Markdown did not open at line " + line);
      };
      const editor = await switchToMarkdown(5);
      editor.replaceRange("- New\n", { line: 2, ch: 0 });
      editor.setCursor({ line: 6, ch: 4 });
      await plugin.open(file);
      view = tab.view;
      check([...view.selected][0]?.text === "Target" && !view.cards.has(find("Hidden")) &&
        JSON.stringify([view.pan, view.zoom]) === camera, "Returning lost the node, fold, or camera");
      const again = await switchToMarkdown(6);
      again.setCursor({ line: 3, ch: 4 });
      await plugin.open(file);
      view = tab.view;
      check([...view.selected][0]?.text === "Intro" && !view.cameraPan &&
        JSON.stringify([view.pan, view.zoom]) === camera, "Selecting a different visible node moved the camera");

      view.cameraAnchor = null;
      view.pan = { x: view.pan.x, y: view.canvas.clientHeight + 100 };
      view.applyCamera();
      const far = { ...view.pan };
      const editorAtIntro = await switchToMarkdown(3);
      editorAtIntro.setCursor({ line: 5, ch: 4 });
      await plugin.open(file);
      view = tab.view;
      check([...view.selected][0]?.text === "Hidden" && view.cards.has(find("Hidden")), "A new cursor position did not reveal its node");
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        check(view.cameraPan?.animation.effect.getKeyframes().length === 2, "An offscreen target did not start an animated pan");
      }
      await until(() => !view.cameraPan, "The return animation did not finish");
      const target = view.cards.get(find("Hidden")).getBoundingClientRect();
      const canvas = view.canvas.getBoundingClientRect();
      check(view.pan.y !== far.y && view.zoom === 1.25 && target.top >= canvas.top &&
        target.bottom <= canvas.bottom, "The camera did not bring the target into view at the original zoom");
    },

    async "Drag a branch with a table, callout, and code before, after, and into a node"() {
      const lines = ["- Move ^move", "  - Nested ^nested", "", "  | A |", "  | --- |", "  | A1 |",
        "", "  > [!note] Caption", "", "  ```js", "  const sample = 1;", "  ```"];
      const branch = lines.join("\n");
      const source = "# Root\n\n- First ^first\n\n- Target ^target\n\n" + branch + "\n\n- Last ^last\n";
      const { view, read } = await open("drag branch", source);
      for (const placement of ["before", "after", "child"]) {
        const grip = title(view, "move");
        const bounds = card(view, "target").getBoundingClientRect();
        const child = placement === "child";
        const x = child ? bounds.right + 19 * view.zoom : (bounds.left + bounds.right) / 2;
        const y = child ? (bounds.top + bounds.bottom) / 2 : placement === "before" ? bounds.top : bounds.bottom;
        const dataTransfer = new DataTransfer();
        const send = (element, type) => element.dispatchEvent(new DragEvent(type, {
          dataTransfer, clientX: x, clientY: y, bubbles: true, cancelable: true,
        }));
        send(grip, "dragstart");
        send(view.canvas, "dragover");
        check(view.dropPreview?.node.id === "target" && view.dropPreview.placement === placement &&
          view.svg.querySelector(child ? ".pmm-drop-child" : ".pmm-drop-sibling"), "Unexpected drop preview for " + placement);
        send(view.canvas, "drop");
        await view.pending;
        const moved = view.doc.resolve("move");
        const target = view.doc.resolve("target");
        check(moved.children[0]?.id === "nested" && moved.parent === (child ? target : target.parent) &&
          (child || (placement === "before" ? moved.line < target.line : moved.line > target.line)),
          "Saved branch has the wrong parent or order");
        const contents = child ? lines.map(line => line ? "  " + line : "").join("\n") : branch;
        check((await read()).includes(contents) && card(view, "move").querySelector("table"), "Branch lost content");
      }
    },

    async "Show a sibling guide and drop a list branch beside a demo-style heading"() {
      const source = ["---", "mindmap-arrows:", '  - "markdown -> map"', "---", "# Root", "",
        "## Markdown ^markdown", "", "- Move ^move", "  - Nested ^nested", "",
        "## Mind map ^map", "", "- Keep here ^keep", ""].join("\n");
      for (const [targetId, placement, order] of [
        ["markdown", "before", ["move", "markdown", "map"]],
        ["map", "after", ["markdown", "map", "move"]],
      ]) {
        const { view, read } = await open("drag beside heading " + placement, source);
        const grip = title(view, "move");
        const bounds = card(view, targetId).getBoundingClientRect();
        const dataTransfer = new DataTransfer();
        const send = (element, type) => element.dispatchEvent(new DragEvent(type, {
          dataTransfer, clientX: bounds.left + bounds.width / 2,
          clientY: placement === "before" ? bounds.top - 4 : bounds.bottom + 4, bubbles: true, cancelable: true,
        }));
        send(grip, "dragstart");
        send(view.canvas, "dragover");
        check(view.dropPreview?.node.id === targetId && view.dropPreview.placement === placement &&
          view.svg.querySelector(".pmm-drop-sibling"), "Missing sibling guide for " + placement);
        send(view.canvas, "drop");
        await view.pending;
        const moved = view.doc.resolve("move");
        check(view.doc.roots[0].children.map(node => node.id).join() === order.join() &&
          view.doc.resolve("nested").parent === moved && view.doc.resolve("keep").parent.id === "map",
          "The saved outline has the wrong heading order or children");
        const saved = await read();
        check(saved.includes("## Move ^move\n- Nested ^nested") && saved.includes('  - "markdown -> map"'),
          "The move lost branch content or changed the weak link");
      }
    },

    async "Edit and drag a plain paragraph between list nodes without adding a list marker"() {
      const source = "# Root ^root\n\nIntro.\n\n- First ^first\n\nMiddle **text**. ^body\n\n- Second ^second\n- Third ^third\n";
      const { view, read } = await open("move paragraph", source);
      await until(() => card(view, "body")?.querySelector("strong")?.textContent === "text", "Paragraph did not render");
      check(view.doc.resolve("root").children.map(node => node.text).join("/") ===
        "Intro./First/Middle **text**./Second/Third" && await read() === source, "Paragraph order or original Markdown changed");

      const grip = title(view, "body");
      const bounds = card(view, "third").getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      const send = (element, type) => element.dispatchEvent(new DragEvent(type, {
        dataTransfer, clientX: bounds.left + bounds.width / 2, clientY: bounds.top, bubbles: true, cancelable: true,
      }));
      send(grip, "dragstart");
      send(view.canvas, "dragover");
      check(view.dropPreview?.node.id === "third" && view.dropPreview.placement === "before" &&
        view.svg.querySelector(".pmm-drop-sibling"), "Missing paragraph sibling insertion guide");
      send(view.canvas, "drop");
      await view.pending;
      const moved = source.replace("Middle **text**. ^body\n\n", "")
        .replace("- Third", "\nMiddle **text**. ^body\n\n- Third");
      check(await read() === moved, "The paragraph did not split the list in Markdown");

      key(title(view, "body"), "F2");
      const input = title(view, "body").querySelector("textarea");
      input.value = "Updated paragraph.\nStill plain prose.";
      input.blur();
      await view.pending;
      check(await read() === moved.replace("Middle **text**.", "Updated paragraph.\nStill plain prose."),
        "Paragraph editing lost its original form or block ID");
    },

    async "Keep a node in place while editing and focus a new child"() {
      const { view, read } = await open("edit feedback", "# Root\n\n- A long title that makes the width visible ^work\n");
      const original = card(view, "work").getBoundingClientRect();
      key(title(view, "work"), "F2");
      const input = title(view, "work").querySelector("textarea");
      input.value = "Short title";
      input.dispatchEvent(new Event("input"));
      const edited = card(view, "work").getBoundingClientRect();
      check(["x", "y", "width"].every(key => Math.abs(original[key] - edited[key]) <= 1),
        "The card moved or resized in width while editing");
      key(input, "Tab");
      await view.pending;
      await until(() => document.activeElement?.matches(".pmm-inline-edit") &&
        document.activeElement.value === "New node", "A new child did not receive edit focus");
      check((await read()).includes("- Short title ^work\n  - New node"), "Tab lost the edit or inserted the child in the wrong place");
      key(document.activeElement, "Escape");
    },

    async "Open and edit a mixed Markdown note with explicit confirmation for hidden content"() {
      const source = [
        "---", "tags: [regression]", "---", "Overview", "========", "",
        "First paragraph with **bold** and $x^2$.", "", "Second paragraph.", "",
        "- Work ^work", "  1. Child", "", "  | Name |", "  | --- |", "  | Alpha |", "",
        "## Details ^details", "", "> [!note] Callout", "", "````markdown", "- ````",
        "# Example only", "````", "", "$$", "# Equation only", "$$", "", "## Keep ^keep", "",
      ].join("\n");
      const { view, read } = await open("mixed Markdown", source);
      const nodes = [...view.cards.keys()].map(node => node.text);
      check(nodes.join(",") === "Overview,First paragraph with **bold** and $x^2$.,Second paragraph.,Work,Child,Details,Keep",
        "Wrong nodes for mixed Markdown");
      await until(() => view.tree.querySelector("strong")?.textContent === "bold", "Inline Markdown did not render");
      check(view.tree.querySelector("tbody td")?.textContent.includes("Alpha") && await read() === source,
        "Table did not render or opening the map rewrote the note");
      key(title(view, "work"), "F2");
      const input = title(view, "work").querySelector("textarea");
      input.value = "Updated work";
      input.blur();
      await view.pending;
      const edited = source.replace("- Work ^work", "- Updated work ^work");
      check(await read() === edited, "Renaming overwrote surrounding Markdown");

      const requestDelete = async () => {
        title(view, "details").click();
        key(title(view, "details"), "Delete");
        modal = await until(() => [...document.querySelectorAll(".modal")]
          .find(el => el.querySelector(".modal-title")?.textContent === "Delete branch?"), "Missing confirmation for hidden content");
        return label => [...modal.querySelectorAll("button")].find(button => button.textContent === label);
      };
      (await requestDelete())("Cancel").click();
      check(await read() === edited && card(view, "details"), "Cancel changed the note");
      (await requestDelete())("Delete branch").click();
      await view.pending;
      check(await read() === edited.slice(0, edited.indexOf("## Details")) + "## Keep ^keep\n",
        "Confirmed deletion did not remove exactly the selected section");
      key(title(view, "keep"), "z", { ctrlKey: true });
      await view.pending;
      check(await read() === edited && card(view, "details"), "Undo did not restore the entire section");
    },

    async "Delete branch and restore its relations with keyboard undo and redo"() {
      const source = [
        "---", "mindmap-arrows:", '  - "child -> other"', "mindmap-summaries:", '  - "branch -> summary"',
        "---", "# Root", "", "- Branch ^branch", "  - Child ^child", "  - Summary ^summary", "- Other ^other", "",
      ].join("\n");
      const { view, read } = await open("deletion", source);
      title(view, "branch").click();
      key(title(view, "branch"), "Delete");
      await view.pending;
      const deleted = await read();
      check(!card(view, "branch") && card(view, "other"), "Delete removed the wrong nodes");
      check(!deleted.includes("mindmap-arrows:") && !deleted.includes("mindmap-summaries:"), "Stale relations after delete");
      key(title(view, "other"), "z", { ctrlKey: true });
      await view.pending;
      check(await read() === source && card(view, "branch") && card(view, "summary"), "Undo did not restore the branch and relations");
      key(title(view, "branch"), "Z", { ctrlKey: true, shiftKey: true });
      await view.pending;
      check(await read() === deleted, "Redo did not restore the delete result");
      const externalEdit = deleted + "\nExternal edit\n";
      await vault.modify(view.file, externalEdit);
      view.undoButton.click();
      await view.pending;
      check(await read() === externalEdit && view.undoButton.disabled, "Undo overwrote an external edit or retained stale history");
    },

    async "Sort and drag table rows and columns with byte-exact undo"() {
      const source = "# Root\n\n- Data\n\n  | Name | Score | Note |\n  | :--- | ---: | :---: |\n" +
        "  | C | 30 | x\\|y |\n  | A | 10 | red |\n  | B | 20 | blue |\n\n- Neighbor\n\n  | Other |\n  | --- |\n  | keep |\n";
      const { view, read } = await open("table", source);
      const grid = () => view.canvas.querySelector(".pmm-table");
      const names = () => [...grid().tBodies[0].rows].map(row => row.cells[0].textContent.trim()).join(",");
      const firstGrip = grid().querySelector(".pmm-table-grip-row");
      const bounds = firstGrip.getBoundingClientRect();
      check(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === firstGrip,
        "Row grip is covered or outside the canvas");
      grid().tHead.rows[0].cells[1].querySelector(".pmm-sort").click();
      check(names() === "A,B,C" && await read() === source, "View sort changed Markdown or failed to reorder DOM");
      const rows = grid().tBodies[0].rows;
      await drag(rows[0].querySelector(".pmm-table-grip-row"), rows[2].cells[0], "row", "after", view);
      const afterRow = source.replace("  | C | 30 | x\\|y |\n  | A | 10 | red |\n  | B | 20 | blue |",
        "  | B | 20 | blue |\n  | C | 30 | x\\|y |\n  | A | 10 | red |");
      check(names() === "B,C,A" && await read() === afterRow, "Row drop did not save displayed order");
      const header = grid().tHead.rows[0];
      await drag(header.cells[2].querySelector(".pmm-table-grip-column"), header.cells[0], "column", "before", view);
      const afterColumn = afterRow.replace("| Name | Score | Note |\n  | :--- | ---: | :---: |\n" +
        "  | B | 20 | blue |\n  | C | 30 | x\\|y |\n  | A | 10 | red |",
        "| Note | Name | Score |\n  | :---: | :--- | ---: |\n  | blue | B | 20 |\n  | x\\|y | C | 30 |\n  | red | A | 10 |");
      check([...grid().tHead.rows[0].cells].map(cell => cell.querySelector(".pmm-cell").textContent.trim()).join(",") === "Note,Name,Score",
        "Column drop did not reorder headers in the DOM");
      check(await read() === afterColumn, "Column drop changed alignment, cell content, or neighboring table");
      view.undoButton.click();
      await view.pending;
      check(await read() === afterRow, "Column undo changed Markdown");
      view.undoButton.click();
      await view.pending;
      check(await read() === source, "Row undo did not recover original bytes");
    },

    async "Insert an exact reference, save by clicking the canvas, and read it in the sidebar"() {
      const reference = await create("evidence", "# Evidence\n\n## Other section\n\nUnrelated text.\n\n## Target section\n\nEvidence text. ^proof\n");
      await until(() => app.metadataCache.getFileCache(reference)?.blocks?.proof, "Evidence was not indexed");
      const { view, read } = await open("reference", "# Root\n\n- Claim ^claim\n");
      title(view, "claim").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      const editor = view.canvas.querySelector(".pmm-inline-edit");
      check(editor, "Double-click did not open the node editor");
      editor.value = "Claim draft";
      editor.setSelectionRange(editor.value.length, editor.value.length);
      key(editor, "k", { ctrlKey: true });
      const search = await until(() => document.querySelector(".prompt input"), "Reference picker did not open");
      modal = search.closest(".modal-container");
      search.value = reference.basename + "#Target section";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      (await until(() => [...modal.querySelectorAll(".suggestion-item")]
        .find(item => item.textContent.includes("Target section")), "Heading missing from reference picker")).click();
      await until(() => document.activeElement === editor && editor.value.includes("Target"), "Picker lost the edit");
      key(editor, "k", { ctrlKey: true });
      const blockSearch = await until(() => document.querySelector(".prompt input"), "Block picker did not open");
      modal = blockSearch.closest(".modal-container");
      blockSearch.value = reference.basename + "#^proof";
      blockSearch.dispatchEvent(new Event("input", { bubbles: true }));
      (await until(() => [...modal.querySelectorAll(".suggestion-item")]
        .find(item => item.textContent.includes("^proof")), "Block missing from reference picker")).click();
      await until(() => document.activeElement === editor && editor.value.includes("proof"), "Block link was not inserted");
      // Synthetic pointers cannot be captured by Chromium. Stub only capture for this gesture.
      const canvas = view.canvas;
      const capture = canvas.setPointerCapture;
      canvas.setPointerCapture = () => {};
      try {
        for (const type of ["pointerdown", "pointerup"]) canvas.dispatchEvent(new PointerEvent(type, {
          button: 0, pointerId: 7, clientX: 12, clientY: 12, bubbles: true, cancelable: true,
        }));
      } finally { canvas.setPointerCapture = capture; }
      await view.pending;
      await until(() => !canvas.querySelector(".pmm-inline-edit"), "Canvas click did not end editing");
      const saved = await read();
      check(saved.includes("Claim draft") && saved.includes("Target") && saved.includes("proof"), "Draft or reference missing in Markdown");
      const links = await until(() => {
        const result = card(view, "claim").querySelectorAll("a.internal-link");
        return result.length === 2 && result;
      }, "Saved links did not render");
      const camera = { ...view.pan, zoom: view.zoom };
      links[0].click();
      const pane = await until(() => workspace.getLeavesOfType("pure-mark-map-reference")[0], "Reference pane did not open");
      const content = () => pane.view.contentEl.querySelector(".pmm-reference-body");
      await until(() => content()?.querySelector("h2")?.textContent === "Target section", "Sidebar did not render the target heading");
      check(!content().textContent.includes("Unrelated text.") && tab.view === view, "Sidebar showed unrelated text or replaced the map");
      check(view.zoom === camera.zoom && Math.abs(view.pan.x - camera.x) < 1 &&
        Math.abs(view.pan.y - camera.y) < 1,
        "Sidebar moved the map from " + JSON.stringify(camera) + " to " + JSON.stringify(view.pan));
      links[1].click();
      await until(() => content()?.textContent.trim() === "Evidence text.", "Sidebar did not render the target block");
      pane.detach();
    },

    async "Collapse all remembers every nested branch and Expand all restores the map"() {
      const source = [
        "---", "mindmap-arrows:", '  - "branch -> leaf"',
        "mindmap-summaries:", '  - "root -> summary"', "---", "# Root ^root", "",
        "- Branch ^branch", "  - Nested", "    - Leaf ^leaf", "- Summary ^summary", "  - Detail ^detail", "",
      ].join("\n");
      const { view, read } = await open("fold all", source);
      const visible = text => [...view.canvas.querySelectorAll(".pmm-title")].some(el => el.textContent === text);
      const fold = id => card(view, id)?.querySelector(".pmm-fold");
      const choose = async label => {
        const rect = view.canvas.getBoundingClientRect();
        clickContext(view.canvas, rect.x + 10, rect.y + 10);
        (await menuItem(label)).click();
      };

      await choose("Collapse all");
      check(fold("root")?.textContent === "3" && !visible("Branch") && !view.svg.querySelector(".pmm-arrow-hit"),
        "Collapsing all did not hide the root's ordinary descendants and weak arrow");
      check(visible("Summary") && view.svg.querySelector(".pmm-bracket") && fold("summary") && !visible("Detail"),
        "Collapsing all lost the summary or left its details open");
      fold("root").click();
      check(fold("branch")?.textContent === "2" && !visible("Nested"), "The child branch was not folded");
      fold("branch").click();
      check(visible("Nested") && !visible("Leaf") && view.canvas.querySelector('[aria-label="Show 1 hidden nodes"]'),
        "The nested node without a block ID was not folded");

      (await hold(view.canvas, "Expand all")).click();
      check(visible("Leaf") && visible("Detail") && !view.canvas.querySelector(".pmm-fold") &&
        view.svg.querySelector(".pmm-arrow-hit"), "Expanding all did not restore all branches and the weak arrow");
      check(await read() === source, "Bulk folding changed Markdown");
    },

    async "Fold and re-expand weak arrows in both layering modes"() {
      const source = [
        "---", "mindmap-arrows:", '  - "start -> leaf"', '  - {from: branch, to: leaf, label: Follow-up}',
        "mindmap-summaries:", '  - "branch -> summary"', "---", "# Root", "",
        "- Start ^start", "- Branch ^branch", "  - Leaf ^leaf", "  - Summary ^summary", "",
      ].join("\n");
      const { view, read } = await open("arrow layering", source);
      const label = () => view.canvas.querySelector(".pmm-arrow-label");
      const hits = () => view.canvas.querySelectorAll(".pmm-arrow-hit").length;
      const labeled = () => view.arrowPaths.get("branch leaf");
      const point = (element, type, relatedTarget = null) =>
        element.dispatchEvent(new PointerEvent(type, { relatedTarget }));
      const fold = async () => {
        const rect = title(view, "branch").getBoundingClientRect();
        clickContext(title(view, "branch"), rect.x, rect.y);
        (await menuItem("Collapse branch")).click();
        check(!card(view, "leaf") && hits() === 0 && !label(), "Folded endpoint still has an arrow");
        check(view.svg.querySelector(".pmm-bracket") && view.canvas.querySelector(".pmm-fold"), "Fold lost branch summary or count");
        view.canvas.querySelector(".pmm-fold").click();
        check(card(view, "leaf") && hits() === 2, "Expanding did not restore arrows");
      };
      check(hits() === 2 && getComputedStyle(label()).display === "none", "Unexpected default Arrow mode");
      point(labeled().hit, "pointerenter");
      check(labeled().label.hidden && labeled().topLine.style.visibility === "hidden", "The arrow rose before the hover delay");
      point(labeled().hit, "pointerleave");
      await new Promise(resolve => setTimeout(resolve, 270));
      check(labeled().label.hidden && labeled().topLine.style.visibility === "hidden", "A quick pass raised the arrow");
      point(labeled().hit, "pointerenter");
      await until(() => !labeled().label.hidden && labeled().line.style.visibility === "hidden" &&
        labeled().topLine.style.visibility !== "hidden", "Sustained hover did not raise the arrow and show the label");
      const { hit, line, label: preview } = labeled();
      point(hit, "pointerleave", preview);
      point(preview, "pointerenter", hit);
      check(!preview.hidden, "Moving onto the label cleared the preview");
      point(preview, "pointerleave");
      check(preview.hidden && line.style.visibility !== "hidden", "Leaving the arrow kept it above the nodes");
      title(view, "leaf").click();
      check(getComputedStyle(label()).display !== "none", "Endpoint click did not reveal label");
      await fold();
      const rect = view.canvas.getBoundingClientRect();
      clickContext(view.canvas, rect.x + 10, rect.y + 10);
      (await menuItem("Arrows: Top")).click();
      check(getComputedStyle(label()).display !== "none" && Number(getComputedStyle(view.arrowOverlay).zIndex) >
        Number(getComputedStyle(card(view, "branch")).zIndex), "Top mode did not raise the arrow layer");
      await fold();
      check(getComputedStyle(label()).display !== "none" && await read() === source, "Top view state was lost or written into Markdown");
    },
  };

  try {
    check(plugin, "PureMarkMap must be enabled in the test vault.");
    for (const [name, run] of Object.entries(cases)) {
      const start = performance.now();
      await run();
      results.push("PASS " + name + " (" + Math.round(performance.now() - start) + " ms)");
    }
    return results.join("\n") + "\nPUREMARKMAP_UI_PASS";
  } catch (error) {
    return [...results, "FAIL " + (error.stack || error.message)].join("\n");
  } finally {
    if (modal?.isConnected) key(modal, "Escape");
    workspace.getLeavesOfType("pure-mark-map-reference")[0]?.detach();
    tab.detach();
    if (previous?.parent) workspace.setActiveLeaf(previous, { focus: true });
    for (const file of fixtures) if (vault.getFileByPath(file.path) === file) await vault.trash(file, true);
  }
})()
