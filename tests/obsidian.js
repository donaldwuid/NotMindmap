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
    async "Switch views at the cursor and restore the folded map after editing Markdown"() {
      const source = "# Root\n\n- Intro\n- Branch\n  - Hidden\n- Target\n";
      const file = await create("view switch", source);
      await tab.setViewState({ type: "markdown", state: { file: file.path, mode: "source" }, active: true });
      await workspace.revealLeaf(tab);
      tab.view.editor.setCursor({ line: 5, ch: 4 });
      await plugin.open(file);
      let view = tab.view;
      check([...view.selected][0]?.text === "Target", "Opening the map ignored the Markdown cursor");
      const find = text => [...view.doc.nodes].find(node => node.text === text);
      view.toggleFold(find("Branch"));
      view.focusNode(find("Target"));
      view.setZoom(1.25);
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
      again.setCursor({ line: 5, ch: 4 });
      await plugin.open(file);
      view = tab.view;
      check([...view.selected][0]?.text === "Hidden" && view.cards.has(find("Hidden")), "A new cursor position did not reveal its node");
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
          view.svg.querySelector(".pmm-drop-guide"), "Unexpected drop preview for " + placement);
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
      check(nodes.join(",") === "Overview,Work,Child,Details,Keep", "Wrong nodes for mixed Markdown");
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
      const camera = JSON.stringify([view.pan, view.zoom]);
      links[0].click();
      const pane = await until(() => workspace.getLeavesOfType("pure-mark-map-reference")[0], "Reference pane did not open");
      const content = () => pane.view.contentEl.querySelector(".pmm-reference-body");
      await until(() => content()?.querySelector("h2")?.textContent === "Target section", "Sidebar did not render the target heading");
      check(!content().textContent.includes("Unrelated text.") && tab.view === view &&
        JSON.stringify([view.pan, view.zoom]) === camera, "Sidebar showed unrelated text or moved the map");
      links[1].click();
      await until(() => content()?.textContent.trim() === "Evidence text.", "Sidebar did not render the target block");
      pane.detach();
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
