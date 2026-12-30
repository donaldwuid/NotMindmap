/* global app */
(async () => {
  const { vault, workspace } = app;
  const plugin = app.plugins.plugins["notmindmap"];
  const previous = workspace.getMostRecentLeaf();
  const tab = workspace.getLeaf("tab");
  const prefix = "NotMindmap test " + Date.now() + " ";
  const fixtures = [];
  let modal;
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const { center, clickContext, until, menuItem } = ui;
  const create = async (name, source) => {
    const file = await vault.create(prefix + name + ".md", source);
    fixtures.push(file);
    return file;
  };
  const open = async (name, source) => {
    const file = await create(name, source);
    await tab.setViewState({ type: "notmindmap", state: { file: file.path }, active: true });
    await workspace.revealLeaf(tab);
    return { file, view: tab.view, read: () => vault.read(file) };
  };
  const card = (view, id) => view.cards.get(view.doc.resolve(id));
  const title = (view, id) => card(view, id).querySelector(".nmm-title");
  const key = (el, value, options = {}) => el.dispatchEvent(
    new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...options }));
  const touch = (element, type, x, y, id = 1) => element.dispatchEvent(new PointerEvent(type, {
    pointerType: "touch", pointerId: id, clientX: x, clientY: y, bubbles: true, cancelable: true,
  }));
  const hold = async (element, label) => {
    const point = center(element);
    touch(element, "pointerdown", ...point);
    await until(() => tab.view.touchGesture?.held, "Touch did not reach the long-press threshold for " + label);
    touch(element, "pointerup", ...point);
    return menuItem(label);
  };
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
    check(cell.classList.contains("nmm-table-drop-" + axis + "-" + edge), "Missing table insertion guide");
    send(cell, "drop");
    send(handle, "dragend");
    return view.pending;
  };
  const results = [];

  const cases = {
    async "Open native context submenus and replace table menus with marker grids"() {
      const { view } = await open("native submenus", "# Root\n\n- \uD83D\uDD34 Item ^item\n\n  | Name |\n  | --- |\n  | B |\n  | A |\n");
      const item = title(view, "item");
      clickContext(item, ...center(item));
      const content = await menuItem("Add content");
      check(content.classList.contains("has-submenu") && content.querySelector(".mod-submenu"),
        "Content group did not show the native right arrow");
      content.click();
      await menuItem("Add table");
      const old = view.activeMapMenu;
      clickContext(card(view, "item").querySelector(".nmm-cell"));
      check(!old.dom.isConnected, "Table menu kept the previous node menu");
      check(!document.body.textContent.includes("Click a column header to sort"), "Instruction-only sort menu survived");
      await menuItem("Sort by column");
      const tableMenu = view.activeMapMenu;
      card(view, "item").querySelector(".nmm-node-markers button").click();
      check(!tableMenu.dom.isConnected && document.querySelectorAll(".nmm-marker-menu-row").length === 5,
        "Corner marker did not replace the table menu with all categories");
      const active = document.querySelector('.nmm-marker-menu-choices button[aria-pressed="true"]');
      check(active?.textContent === "\uD83D\uDD34" && getComputedStyle(active).outlineStyle !== "none",
        "Current marker did not have a visible selection border");
      view.activeMapMenu.hide();
    },

    async "Edit selected arrow and boundary labels with buttons or double-click"() {
      const source = ["---", "mindmap-arrows:", '  - "a -> b"', "mindmap-boundaries:",
        '  - {members: ["a", "b"], label: Group}', "---", "# Root", "", "- A ^a", "- B ^b", ""].join("\n");
      const { view } = await open("relation label entry", source);
      await until(() => view.arrowPaths.has("a b"), "Arrow did not finish rendering");
      let arrow = view.arrowPaths.get("a b");
      check(arrow.edit.hidden, "Unselected arrow displayed its edit button");
      arrow.hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      check(!arrow.edit.hidden, "Selected unlabeled arrow did not show a midpoint edit button");
      arrow.edit.click();
      check(view.arrowForm.querySelector(".nmm-arrow-label-input"), "Arrow pencil did not open label editing");
      [...view.arrowForm.querySelectorAll("button")].find(button => button.textContent === "Cancel").click();
      arrow = view.arrowPaths.get("a b");
      arrow.hit.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      check(view.arrowForm.querySelector(".nmm-arrow-label-input"), "Arrow double-click did not edit its label");
      [...view.arrowForm.querySelectorAll("button")].find(button => button.textContent === "Cancel").click();
      const boundary = view.stage.querySelector('[data-boundary="0"][role="button"]');
      boundary.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      check(view.boundaryForm.querySelector("input"), "Boundary double-click did not open label editing");
      [...view.boundaryForm.querySelectorAll("button")].find(button => button.textContent === "Cancel").click();
    },

    async "Delete an anchored branch without pinning its replacement to the old position"() {
      const { view } = await open("stable deletion", "# Root ^root\n\n- First ^first\n  - Child ^child\n- Second ^second\n");
      view.recenter();
      view.focusNode(view.doc.resolve("first"));
      check(Number(getComputedStyle(card(view, "first")).zIndex) > Number(getComputedStyle(card(view, "second")).zIndex),
        "Selected node did not rise above other cards");
      const before = card(view, "root").getBoundingClientRect();
      await view.deleteNodes(view.doc, [view.doc.resolve("first")]);
      const after = card(view, "root").getBoundingClientRect();
      check(Math.abs(before.left - after.left) < 2 && Math.abs(before.top - after.top) < 2,
        "Deletion shifted the surviving root camera anchor");
      check(!view.cameraPan && !view.doc.resolve("first"), "Visible deletion started unnecessary viewport recovery");
    },

    async "Click corner markers to replace and remove them independently of text edits"() {
      const source = "- [ ] \uD83D\uDD34 Read this ^task\n";
      const { view, read } = await open("interactive markers", source);
      const badge = () => card(view, "task").querySelector(".nmm-node-markers button");
      badge().click();
      document.querySelector('[aria-label="\uD83D\uDD35 Lowest"]').click();
      await view.pending;
      check(view.doc.resolve("task").text === "[ ] \uD83D\uDD35 Read this", "Direct marker click did not replace its category");
      view.editNode(title(view, "task"), view.doc.resolve("task"));
      check(view.nodeEditor.input.value === "Read this", "The map text editor included the marker prefix");
      view.nodeEditor.input.value = "Edited text";
      await view.nodeEditor.finish(true, undefined, true);
      check(view.doc.resolve("task").text === "[ ] \uD83D\uDD35 Edited text", "Text edit lost the task or marker");
      badge().click();
      document.querySelector('[aria-label="Remove priority"]').click();
      await view.pending;
      check(!badge() && (await read()).includes("- [ ] Edited text ^task"), "Direct removal lost text or kept the marker");
    },

    async "Select icon format tabs and replace a previous node context menu"() {
      const { view, read } = await open("node tabs and menus", "# Root\n\n- First ^first\n- Second ^second\n");
      title(view, "first").click();
      check(!view.canvas.querySelector(".nmm-format-choice"), "Ordinary selection displayed a format tab");
      clickContext(title(view, "first"));
      const firstMenu = [...document.querySelectorAll(".menu")].at(-1);
      clickContext(title(view, "second"));
      check(!firstMenu.isConnected && document.querySelectorAll(".menu").length === 1,
        "Opening a second context menu kept the previous one");
      check(![...document.querySelectorAll(".menu-item")].some(item => item.textContent.includes("Paragraph / List")),
        "Context menu still exposes the format-tab activation command");
      key(document.querySelector(".menu"), "Escape");
      check(!view.canvas.querySelector(".nmm-format-choice"), "Context selection displayed a format tab");
      check((await read()).includes("- First ^first\n- Second ^second"), "Selecting tabs changed Markdown");
    },

    async "Choose attached formats after toolbar insert and restore prose on mobile"() {
      const source = "# Root ^root\n\n## Section ^section\n\nBody **text**. ^body\n\n- Next ^next\n";
      const { view, read } = await open("attached formats", source);
      view.focusNode(view.doc.resolve("section"));
      await view.createChildNode(view.doc.resolve("section"));
      await until(() => view.nodeEditor?.input, "New paragraph editor did not open");
      let input = view.nodeEditor.input;
      check(view.nodeEditor.node.paragraphEnd && !view.canvas.querySelector(".nmm-format-choice"),
        "Ordinary heading child displayed an intrusive format control");
      input.value = "Typed paragraph";
      await view.nodeEditor.finish(true, undefined, true);
      check(!view.canvas.querySelector(".nmm-format-choice"), "Committing ordinary text displayed a format control");
      clickContext(view.cards.get(view.selected.values().next().value).querySelector(".nmm-title"));
      (await menuItem("Markdown format")).click();
      (await menuItem("List")).click();
      await view.pending;
      await until(() => view.nodeEditor?.node.text === "Typed paragraph", "Format conversion did not retain typed text");
      check(view.nodeEditor.node.marker === "-", "List format was not saved");
      await view.nodeEditor.finish(true, undefined, true);
      title(view, "next").click();
      check(!view.canvas.querySelector(".nmm-format-choice"), "Ordinary selection displayed a format control");
      view.touchUI = true;
      title(view, "body").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await until(() => view.nodeEditor?.input, "Body editor did not open");
      input = view.nodeEditor.input;
      input.value = "Edited body";
      const add = view.toolbar.querySelector('[aria-label="Add child"]');
      add.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true, cancelable: true }));
      input.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
      add.click();
      await view.pending;
      await until(() => view.nodeEditor?.node.parent?.id === "body", "Touch add lost the body parent");
      check(view.doc.resolve("body").text === "Edited body" && view.formatChoice?.restore,
        "Touch insertion lost saved text or restoration choice");
      input = view.nodeEditor.input;
      input.value = "Keep this child text";
      view.canvas.querySelector(".nmm-format-restore").dispatchEvent(new PointerEvent("pointerdown", {
        pointerType: "touch", bubbles: true, cancelable: true,
      }));
      view.canvas.querySelector(".nmm-format-restore").click();
      await until(() => view.nodeEditor?.node.paragraphEnd && view.nodeEditor.node.text === "Keep this child text",
        "Restoration did not retain the new child as prose");
      const body = view.doc.resolve("body");
      check(body.paragraphEnd && view.nodeEditor.node.parent === body.parent, "Restoration did not make paragraph siblings");
      await view.nodeEditor.finish(true, undefined, true);
      check((await read()).includes("Edited body ^body\n\nKeep this child text"), "Restored prose was not written to Markdown");
      await view.stepHistory(false);
      check(view.doc.resolve("body").marker === "-" && view.doc.resolve("body").children[0].text === "Keep this child text",
        "One undo did not recover the converted branch");
      view.touchUI = false;
    },

    async "Save a node with Enter before adding siblings with the keyboard"() {
      const source = "# Root ^root\n\n- First ^first\n- Middle ^middle\n- Last ^last\n";
      const { view, read } = await open("keyboard edit commit", source);
      const middle = () => title(view, "middle");
      const active = () => view.contentEl.ownerDocument.activeElement;
      key(middle(), "F2");
      const input = view.nodeEditor.input;
      check(card(view, "middle").classList.contains("nmm-selected") && active() === input,
        "Entering the editor did not select the edited node");
      input.value = "Edited middle";
      key(input, "Enter");
      await until(() => !view.nodeEditor && active() === middle(), "Enter did not return focus to the edited node");
      check(view.selected.size === 1 && view.selected.has(view.doc.resolve("middle")), "Enter lost the edited node selection");
      key(middle(), "Enter", { repeat: true });
      check(await read() === source.replace("Middle", "Edited middle"), "Saving the edit also inserted a sibling");

      key(middle(), "Enter", { shiftKey: true });
      await until(() => view.nodeEditor?.input, "Shift+Enter did not open the preceding sibling");
      view.nodeEditor.input.value = "Above";
      key(view.nodeEditor.input, "Enter");
      await until(() => !view.nodeEditor, "Enter did not save the preceding sibling");
      middle().focus();
      key(middle(), "Enter");
      await until(() => view.nodeEditor?.input, "Enter did not open the following sibling");
      view.nodeEditor.input.value = "Below";
      key(view.nodeEditor.input, "Enter");
      await until(() => !view.nodeEditor, "Enter did not save the following sibling");
      check(await read() === source.replace("- Middle ^middle", "- Above\n- Edited middle ^middle\n- Below"),
        "Keyboard shortcuts inserted siblings in the wrong Markdown positions");
    },

    async "Choose and replace emoji markers in the node menu and undo exact Markdown"() {
      const source = "# Root ^root\n\n- [ ] Read this node ^task\n  - Child ^child\n";
      const { view, read } = await open("emoji markers", source);
      const choose = async (category, label) => {
        clickContext(title(view, "task"));
        (await menuItem("Markers…")).click();
        const row = [...document.querySelectorAll(".nmm-marker-menu-row")].find(item =>
          item.querySelector(".menu-item-title")?.textContent === category);
        check(row?.querySelectorAll("button").length >= 6, "Marker category did not expose its icon choices");
        [...row.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === label).click();
        await view.pending;
      };
      await choose("Priority", "\uD83D\uDD34 Highest");
      await choose("Progress", "\uD83C\uDF13 Half complete");
      await choose("Priority", "\uD83D\uDD35 Lowest");
      check(await read() === source.replace("[ ] Read", "[ ] \uD83D\uDD35 \uD83C\uDF13 Read"), "Markers changed task syntax or neighboring content");
      await until(() => card(view, "task").querySelector(".nmm-node-markers")?.textContent.includes("\uD83D\uDD35"),
        "Saved marker did not render in the node corner");
      check(!title(view, "task").textContent.includes("\uD83D\uDD35"), "Marker was duplicated in node text");
      check(card(view, "task").querySelector(".nmm-task-checkbox") && view.selected.has(view.doc.resolve("task")),
        "Marker replacement lost the task checkbox or selection");
      await choose("Priority", "Remove priority");
      check(view.doc.resolve("task").text === "[ ] \uD83C\uDF13 Read this node", "Removal changed another category");
      for (let i = 0; i < 4; i++) await view.stepHistory(false);
      check(await read() === source, "Marker undo did not restore exact Markdown");
    },

    async "Create a native Callout and edit its quoted lines in place"() {
      const source = "# Root ^root\n\n- Parent ^parent\n- Next ^next\n";
      const { view, read } = await open("Callout editing", source);
      clickContext(title(view, "parent"));
      (await menuItem("Add content")).click();
      (await menuItem("Add Callout")).click();
      (await menuItem("Warning")).click();
      await view.pending;
      await until(() => view.nodeEditor?.input, "Callout did not open in place");
      const input = view.nodeEditor.input;
      check(input.getAttribute("aria-label") === "Callout", "Callout editor has no specific label");
      input.value = "> [!warning] Keep context\n> Read this branch";
      input.setSelectionRange(input.value.length, input.value.length);
      key(input, "Enter");
      input.setRangeText("before reorganizing it.", input.selectionStart, input.selectionEnd, "end");
      const text = input.value;
      key(input, "Enter", { ctrlKey: true });
      await view.pending;
      const node = view.doc.nodes.find(node => node.calloutEnd);
      check(node?.parent.id === "parent" && node.text === text && view.doc.nodes.length === 4,
        "Callout line breaks created nodes or changed its contents");
      const box = view.cards.get(node);
      await until(() => box.querySelector('.callout[data-callout="warning"]'), "Native Callout did not render");
      check((await read()).includes("  > Read this branch\n  > before reorganizing it."), "Quoted continuation was not stored");
      const addChild = view.toolbar.querySelector('[aria-label="Add child"]');
      check(addChild.disabled, "Callout allowed a structural child inside its quote");
      box.querySelector(".nmm-title").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await until(() => view.nodeEditor?.input, "Existing Callout did not reopen");
      view.nodeEditor.input.value = "> [!success] Cancelled edit";
      key(view.nodeEditor.input, "Escape");
      check(view.doc.nodes.find(node => node.calloutEnd).text === text, "Escape saved the Callout draft");
      await view.stepHistory(false);
      check(view.doc.nodes.find(node => node.calloutEnd)?.text === "> [!warning]\n> New note", "Undo did not restore original Callout content");
      await view.stepHistory(false);
      check(await read() === source, "Creation undo did not restore exact Markdown");
    },

    async "Toggle a task in the map and undo the exact Markdown change"() {
      const source = "# Root ^root\n\n- [ ] **Read this node** ^task\n  - Child ^child\n";
      const { view, read } = await open("tasks", source);
      await until(() => card(view, "task").querySelector("strong"), "Task Markdown did not render");
      const checkbox = card(view, "task").querySelector(".nmm-task-checkbox");
      check(!checkbox.checked && !title(view, "task").textContent.includes("[ ]"), "Task markup was not rendered as a checkbox");
      checkbox.click();
      await view.pending;
      check(await read() === source.replace("[ ]", "[x]"), "Checkbox did not update Markdown");
      check(card(view, "task").querySelector(".nmm-task-checkbox").checked, "Saved checkbox did not render checked");
      await view.stepHistory(false);
      check(await read() === source, "Task undo did not restore exact source");
      title(view, "task").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      const editor = view.nodeEditor.input;
      check(editor.value === "**Read this node**", "Task editor exposed checkbox markup as its title");
      editor.value = "Updated task";
      key(editor, "Tab");
      await view.pending;
      check(view.doc.resolve("task").text === "[ ] Updated task" && view.doc.resolve("task").children.length === 2,
        "Editing a task removed its checkbox or misplaced the child");
      key(view.nodeEditor.input, "Escape");
    },

    async "Create and edit a fenced code block in place with Enter and Tab"() {
      const source = "# Root ^root\n\n- Parent ^parent\n- Next ^next\n";
      const { view, read } = await open("code editing", source);
      clickContext(title(view, "parent"));
      (await menuItem("Add content")).click();
      (await menuItem("Add code block")).click();
      await view.pending;
      await until(() => view.nodeEditor?.input, "New code did not open in place");
      const input = view.nodeEditor.input;
      check(input.getAttribute("aria-label") === "Code block", "Code uses the ordinary title editor instructions");
      input.value = "```js\nconst x = 1;\n```";
      const position = input.value.indexOf("\n```");
      input.setSelectionRange(position, position);
      key(input, "Enter");
      key(input, "Tab");
      input.setRangeText("print(x)", input.selectionStart, input.selectionEnd, "end");
      const expected = input.value;
      key(input, "Enter", { ctrlKey: true });
      await view.pending;
      const code = view.doc.nodes.find(node => node.codeEnd);
      check(code?.parent === view.doc.resolve("parent") && view.doc.editorText(code) === expected,
        "Code whitespace or parent changed while editing");
      check(view.doc.nodes.length === 4 && (await read()).includes("    print(x)"), "Code keys created extra nodes or lost indentation");
      await until(() => view.cards.get(code)?.querySelector("pre code"), "Saved code did not render");
    },

    async "Apply theme heading styles and resize the card without editing Markdown"() {
      const source = "# Root ^root\n\n## **Child heading** ^child\n\nBody text. ^body\n";
      const { view, read } = await open("theme headings", source);
      const heading = title(view, "child");
      const prose = title(view, "body");
      await until(() => heading.querySelector("strong"), "Heading Markdown did not render");
      const box = card(view, "child");
      box.style.setProperty("--h2-size", "16px");
      const width = box.offsetWidth;
      const height = box.offsetHeight;
      const proseSize = getComputedStyle(prose).fontSize;
      card(view, "root").style.setProperty("--h1-size", "28px");
      box.style.setProperty("--h2-size", "42px");
      const theme = view.contentEl.createEl("style", { text: [
        ".nmm .markdown-preview-view h1 { color: rgb(189, 147, 249) !important; }",
        ".nmm .markdown-preview-view h2 { color: rgb(255, 184, 108) !important; }",
      ].join("\n") });
      try {
        view.updateThemeColors();
        check(getComputedStyle(title(view, "root")).fontSize === "28px" &&
          getComputedStyle(title(view, "root")).color === "rgb(189, 147, 249)" &&
          getComputedStyle(heading).fontSize === "42px" && getComputedStyle(heading).color === "rgb(255, 184, 108)",
        "The headings did not use the reading theme's typography and colors");
        check(box.offsetWidth > width && box.offsetHeight > height, "The card did not grow with the heading");
        check(getComputedStyle(prose).fontSize === proseSize && await read() === source, "Heading styling changed prose or Markdown");
      } finally {
        theme.remove();
        view.updateThemeColors();
      }
    },

    async "Select a prose node and add a child with its plus button"() {
      const source = "# Root ^root\n\nBody **text**. ^body\n\n- Sibling ^sibling\n";
      const { view, read } = await open("prose child", source);
      const plus = () => card(view, "body").querySelector('button[aria-label="Add child"]');
      check(plus()?.hidden && await read() === source, "Opening the note changed the prose or showed an inactive button");
      title(view, "body").click();
      check(!plus().hidden && await read() === source, "Selecting prose did not reveal its plus button");
      plus().click();
      await view.pending;
      check(view.doc.resolve("body").children[0]?.text === "New node" &&
        await read() === source.replace("Body **text**. ^body", "- Body **text**. ^body\n  - New node"),
      "The new node was not saved under its prose parent");
      check(view.tree.querySelector(".nmm-inline-edit") === document.activeElement, "The new child did not open for editing");
      key(document.activeElement, "Escape");
      await view.stepHistory(false);
      check(await read() === source, "Undo did not restore the original paragraph");
    },

    async "Right-drag from a node pans the canvas while a right-click opens its menu"() {
      const { view } = await open("right drag", "# Root\n\n- Start ^start\n");
      const node = title(view, "start");
      const [x, y] = center(node);
      const pointer = (type, dx = 0, dy = 0) => node.dispatchEvent(new PointerEvent(type, {
        button: type === "pointermove" ? -1 : 2, pointerId: 16, pointerType: "mouse",
        clientX: x + dx, clientY: y + dy, bubbles: true, cancelable: true,
      }));
      const initial = { ...view.pan };
      pointer("pointerdown");
      clickContext(node, x, y);
      check(!document.querySelector(".menu-item"), "A menu opened before the drag intent was known");
      pointer("pointermove", 30, 20);
      pointer("pointerup", 30, 20);
      clickContext(node, x + 30, y + 20);
      check(view.pan.x === initial.x + 30 && view.pan.y === initial.y + 20 &&
        !document.querySelector(".menu-item"), "Right-drag did not move the canvas or opened a menu");
      pointer("pointerdown", 30, 20);
      pointer("pointerup", 30, 20);
      clickContext(node, x + 30, y + 20);
      await menuItem("Edit");
      key(document.activeElement, "Escape");
      pointer("pointerdown", 30, 20);
      clickContext(node, x + 30, y + 20);
      pointer("pointerup", 30, 20);
      await menuItem("Edit");
      key(document.activeElement, "Escape");
    },

    async "Focus and restore a branch from the toolbar"() {
      const { view } = await open("toolbar focus", "# Root ^root\n\n- Branch ^branch\n  - Child ^child\n- Other ^other\n");
      const button = view.toolbar.querySelector('[aria-label="Focus"]');
      check(!button?.disabled, "Focus was unavailable without a selected node");
      button.click();
      (await menuItem("Focus Reading")).click();
      await until(() => view.nodeFocus?.node.id === "root", "Focus did not start at the root");
      button.click();
      check(!view.selected.size, "Root focus did not restore an empty selection");
      title(view, "branch").click();
      check(!button.disabled, "The toolbar could not focus the selected branch");
      button.click();
      const branch = await menuItem("Focus Branch");
      const modes = [...branch.closest(".menu").querySelectorAll(".menu-item")]
        .map(item => item.textContent.trim()).filter(label => label.startsWith("Focus "));
      check(modes.join(",") === "Focus Reading,Focus Selection,Focus Branch", "Focus menu order was incorrect");
      branch.click();
      check(button.getAttribute("aria-label") === "Exit Focus" && button.getAttribute("aria-pressed") === "true" &&
        card(view, "child") && !card(view, "other"), "The toolbar did not enter branch focus");
      button.click();
      check(button.getAttribute("aria-label") === "Focus" && button.getAttribute("aria-pressed") === "false" &&
        card(view, "other") && view.selected.has(view.doc.resolve("branch")), "The toolbar did not restore the previous view");
    },

    async "Focus a changing selection while keeping the entire map interactive"() {
      const source = "# Root ^root\n\n- Branch ^branch\n  - Child ^child\n- Other ^other\n";
      const { view, read } = await open("focus selection", source);
      const button = view.toolbar.querySelector('[aria-label="Focus"]');
      const light = view.focusLight;
      const canvas = view.canvas;
      button.click();
      (await menuItem("Focus Selection")).click();
      check(button.getAttribute("aria-pressed") === "true" && light.layer.hidden && view.focusNavigation.hidden,
        "Focus Selection shaded an empty selection or opened reading navigation");

      title(view, "branch").click();
      const branch = card(view, "branch");
      const child = card(view, "child");
      const other = card(view, "other");
      const root = card(view, "root");
      check(light.selection?.cards.has(branch), "Click did not add the branch to the light");
      await until(() => light.selection?.cards.get(branch)?.level === 1, "The selected branch did not light up");
      check(!other.inert && !child.inert && !light.layer.hidden, "Selection focus blocked access to other nodes");
      const alpha = element => {
        const [x, y] = center(element);
        const bounds = view.surface.getBoundingClientRect();
        return light.context.getImageData(
          Math.floor((x - bounds.x) * light.bitmap.width / bounds.width),
          Math.floor((y - bounds.y) * light.bitmap.height / bounds.height), 1, 1).data[3];
      };
      check(alpha(branch) === 0 && alpha(root) === 0 && alpha(other) > 0 && alpha(other) <= 153,
        "The selected branch or surrounding map had the wrong illumination");
      check(!view.selected.has(view.doc.resolve("root")) && light.selection.paths.get(branch)?.level === 1,
        "The ancestor route was not lit independently of selection");

      title(view, "child").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      await until(() => light.selection?.paths.get(child)?.level === 1, "The selected parent-child line did not light up");
      title(view, "branch").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      check(!view.selected.has(view.doc.resolve("branch")) && light.selection.cards.get(branch)?.level === 1 &&
        light.selection.paths.get(child)?.level === 1, "A selected child lost its ancestor route");
      title(view, "other").click();
      await until(() => !light.selection?.cards.has(branch) && !light.selection?.paths.has(child),
        "Changing branches left the previous route visible");

      const capture = canvas.setPointerCapture;
      const { left, top, bottom } = branch.getBoundingClientRect();
      const pointer = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
        button: 0, pointerId: 9, clientX: x, clientY: y, bubbles: true, cancelable: true,
      }));
      canvas.setPointerCapture = () => {};
      try {
        pointer("pointerdown", left - 3, top - 3);
        pointer("pointermove", left + 8, bottom + 3);
        check(view.selected.has(view.doc.resolve("branch")) && !light.selection.cards.has(branch),
          "Marquee did not preview selection without changing the light");
        pointer("pointerup", left + 8, bottom + 3);
        await until(() => light.selection?.cards.get(branch)?.level === 1, "Marquee release did not light the branch");
        pointer("pointerdown", left - 3, top - 3);
        pointer("pointerup", left - 3, top - 3);
        await until(() => light.layer.hidden, "Clearing the selection did not restore normal lighting");
      } finally {
        canvas.setPointerCapture = capture;
      }
      check(button.getAttribute("aria-pressed") === "true", "Clearing selection exited Focus Selection");
      button.click();
      check(button.getAttribute("aria-pressed") === "false" && await read() === source,
        "Exiting Focus Selection did not restore the toolbar or changed the note");
    },

    async "Read one node at a time, jump across folds, and keep the current view on exit"() {
      const source = "# Root ^root\n\n- Branch ^branch\n  - Child ^child\n    - Detail ^detail\n  - Peer ^peer\n- Other ^other\n";
      const { view, read } = await open("node focus", source);
      const click = label => view.focusNavigation.querySelector('button[aria-label="' + label + '"]').click();
      view.toggleFold(view.doc.resolve("branch"));
      title(view, "branch").click();
      const background = getComputedStyle(view.canvas).backgroundImage;
      const branchCard = card(view, "branch");
      const fill = getComputedStyle(branchCard).backgroundImage;
      const originalEdge = view.branchEdges.get(view.doc.resolve("branch"));
      const edgeStyle = edge => {
        const { stroke, strokeWidth, visibility, opacity } = getComputedStyle(edge);
        return [edge.getAttribute("class"), stroke, strokeWidth, visibility, opacity].join("|");
      };
      const normalEdgeStyle = edgeStyle(originalEdge);
      const normalCardClass = branchCard.className;
      clickContext(title(view, "branch"), ...center(title(view, "branch")));
      (await menuItem("Focus Reading")).click();
      await until(() => !view.focusNavigation.hidden, "Node focus did not open");
      const [up, left, down, right] = ["Up", "Parent", "Down", "Right"]
        .map(label => view.focusNavigation.querySelector('button[aria-label="' + label + '"]').getBoundingClientRect());
      check(up.top < down.top && Math.abs(up.x - down.x) < 1 &&
        Math.abs(left.y - down.y) < 1 && Math.abs(right.y - down.y) < 1 && left.x < down.x && down.x < right.x,
        "Desktop direction buttons did not match the keyboard layout");
      const lighting = view.focusLight;
      const { layer, bitmap } = lighting;
      const lightStyle = getComputedStyle(layer);
      check(layer.parentElement === view.canvas && !layer.hidden && lightStyle.mixBlendMode === "normal" &&
        lightStyle.opacity === "1" && lightStyle.pointerEvents === "none" &&
        bitmap.parentElement === layer && getComputedStyle(bitmap).mixBlendMode === "normal" &&
        lighting.context.getContextAttributes().alpha === true,
        "The shadow should composite with ordinary transparency");
      const sample = (x, y) => {
        const surface = view.surface.getBoundingClientRect();
        return [...lighting.context.getImageData(Math.floor(x * bitmap.width / surface.width),
          Math.floor(y * bitmap.height / surface.height), 1, 1).data];
      };
      await until(() => !lighting.fading && !view.cameraPan, "The light did not settle");
      const beam = lighting.bounds;
      const centerLight = sample(beam.x + beam.width / 2, beam.y + beam.height / 2);
      const cornerLight = sample(view.surface.clientWidth - 2, view.surface.clientHeight - 2);
      const ambientShade = pixel => pixel.slice(0, 3).every(channel => channel === 0) && Math.abs(pixel[3] - 230) <= 1;
      check(centerLight.join(",") === "0,0,0,0" && ambientShade(cornerLight),
        "The beam should expose the original scene and keep 10% ambient brightness outside it (" + centerLight + " / " + cornerLight + ")");
      const farX = view.surface.clientWidth - 2, farY = view.surface.clientHeight - 2;
      lighting.sync();
      lighting.sync();
      check(view.canvas.querySelectorAll(".nmm-focus-light").length === 1 &&
        ambientShade(sample(farX, farY)),
        "Redrawing should reuse one composite layer and keep the same ambient light");
      const surface = view.surface.getBoundingClientRect();
      const ancestorBeam = { getBoundingClientRect: () => ({
        left: surface.left + 55, top: surface.top + 75, width: 20, height: 20
      }) };
      const nextBeam = { x: 115, y: 75, width: 20, height: 20 };
      const offscreenBeam = { ...nextBeam, x: -1000 };
      const { ancestors, paths } = lighting;
      try {
        lighting.paths = [];
        lighting.ancestors = [ancestorBeam];
        lighting.paint(surface, offscreenBeam);
        const first = sample(95, 85)[3];
        lighting.ancestors = [];
        lighting.paint(surface, nextBeam);
        const second = sample(95, 85)[3];
        lighting.ancestors = [ancestorBeam];
        lighting.paint(surface, nextBeam);
        const overlap = sample(95, 85);
        check(Math.max(first, second) < cornerLight[3] && overlap[3] < Math.min(first, second) &&
          overlap[3] > 0 && overlap.slice(0, 3).every(channel => channel === 0),
          "Overlapping beams should smoothly clear more shade without adding color");
      } finally {
        lighting.ancestors = ancestors;
        lighting.paths = paths;
        lighting.sync();
      }
      check(card(view, "branch") === branchCard && !branchCard.inert && card(view, "other").inert &&
        getComputedStyle(view.surface).maskImage === "none" && getComputedStyle(view.canvas).backgroundImage === background &&
        getComputedStyle(branchCard).backgroundImage === fill && branchCard.className === normalCardClass &&
        edgeStyle(view.branchEdges.get(view.doc.resolve("branch"))) === normalEdgeStyle,
        "Focus changed source styles or left hidden nodes interactive");
      click("Right");
      check(view.nodeFocus.node.id === "child" && !card(view, "child").inert && !document.querySelector(".menu-item"),
        "First child did not open directly through its fold");
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const mask = view.focusLight;
        const flight = mask.flight;
        check(flight?.duration > 0, "The spotlight did not start moving");
        // Sample normalized travel independently of the renderer frame rate.
        const start = flight.start;
        const sampleTravel = time => {
          flight.start = performance.now() - flight.duration * time;
          mask.sync();
          const stage = view.stage.getBoundingClientRect();
          const originX = flight.from.x + stage.x - flight.from.stageX;
          const targetX = card(view, "child").getBoundingClientRect().left - view.surface.getBoundingClientRect().left;
          return (mask.bounds.x - originX) / (targetX - originX);
        };
        const early = sampleTravel(.05), middle = sampleTravel(.5), late = sampleTravel(.95);
        flight.start = start;
        mask.sync();
        check(early >= 0 && early < .02 && Math.abs(middle - .5) < .05 && late > .98 && late <= 1,
          "The spotlight should ease from rest and come smoothly to a stop");
      }
      key(title(view, "child"), "ArrowDown");
      check(view.nodeFocus.node.id === "peer" && card(view, "child").inert, "Down did not visit the next sibling");
      key(title(view, "peer"), "w");
      key(title(view, "child"), "D");
      check(view.nodeFocus.node.id === "detail", "W and D did not visit the previous sibling and first child");
      key(title(view, "detail"), "ArrowLeft");
      check(view.nodeFocus.node.id === "child", "Left did not visit the parent");
      const lit = id => view.focusAncestorCards.has(card(view, id)) && !card(view, id).inert;
      check(lighting.paths.length === 2 &&
        ["branch", "child", "peer"].every(id => edgeStyle(view.branchEdges.get(view.doc.resolve(id))) === normalEdgeStyle),
        "Only the original parent-child curves along the focus path should light up");
      check(lit("branch") && lit("root") && card(view, "peer").inert &&
        lighting.ancestors.length === 2 &&
        !view.focusNavigation.querySelector("[aria-label=\"Ancestor path\"]"),
        "Focus did not light exactly the clickable ancestors or still showed the path");
      title(view, "root").click();
      check(view.nodeFocus.node.id === "root" && card(view, "branch").inert && card(view, "child").inert &&
        !lighting.ancestors.length && !lighting.flight && !lighting.paths.length,
        "Clicking the root did not extinguish its descendants");
      click("Step Back");
      check(view.nodeFocus.node.id === "child" && lit("root") && lit("branch"),
        "Step Back did not return to the node visited before the ancestor click");
      click("Step Forward");
      check(view.nodeFocus.node.id === "root", "Step Forward did not replay the ancestor click");
      click("Find nodes");
      const search = await until(() => document.querySelector(".prompt input"), "Search did not open");
      search.value = "Detail";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      const result = await until(() => [...document.querySelectorAll(".suggestion-item")].find(el => el.textContent.startsWith("Detail")),
        "Search did not find the detail");
      result.click();
      check(view.nodeFocus.node.id === "detail", "Search did not move within focus");
      click("Step Back");
      check(view.nodeFocus.node.id === "root", "History did not restore the node visited before search");
      click("Step Forward");
      check(view.nodeFocus.node.id === "detail", "Forward did not revisit the detail");
      await until(() => !view.cameraPan, "The camera did not settle on the detail");
      const saved = view.captureView();
      const detail = card(view, "detail");
      const position = detail.getBoundingClientRect();
      click("Exit Focus");
      await until(() => layer.hidden, "Exit left the lighting active");
      const after = detail.getBoundingClientRect();
      check(view.focusNavigation.hidden && !card(view, "other").inert && !detail.inert &&
        detail === card(view, "detail") && !view.collapseAllButton.disabled &&
        view.pan.x === saved.pan.x && view.pan.y === saved.pan.y && view.zoom === saved.zoom &&
        Math.abs(after.x - position.x) < 1 && Math.abs(after.y - position.y) < 1 &&
        await read() === source, "Exit moved the camera, folded the current path, or changed Markdown");
    },

    async "Follow a Markdown link from a lit node in Focus Reading"() {
      const { view } = await open("focus links", "# Root ^root\n\n- [[Target|Reference]] and [Website](https://example.com/) ^child\n");
      await view.enterNodeFocus(view.doc.resolve("child"));
      const internal = await until(() => title(view, "child").querySelector("a.internal-link"), "Internal link did not render");
      const external = title(view, "child").querySelector("a.external-link");
      const owner = view.canvas.ownerDocument.defaultView;
      const openWindow = owner.open;
      const openReference = view.openReference;
      const opened = [];
      try {
        owner.open = url => { opened.push(url); };
        view.openReference = async target => { opened.push(target); };
        check(key(internal, "Enter"), "Focus Reading intercepted keyboard activation of a link");
        internal.click();
        external.click();
        check(opened.join(" ") === "Target https://example.com/" && view.nodeFocus.node.id === "child",
          "Links did not use their normal handlers during Focus Reading");
      } finally {
        owner.open = openWindow;
        view.openReference = openReference;
        view.exitFocus();
      }
    },

    async "Reveal an off-screen card on entering focus and after navigation"() {
      const { view } = await open("focus camera", "# Root ^root\n\n- Child ^child\n");
      view.pan = { x: view.canvas.clientWidth + 1600, y: view.canvas.clientHeight + 1500 };
      view.cameraAnchor = null;
      view.applyCamera();
      const inFrame = id => {
        const rect = card(view, id).getBoundingClientRect();
        const canvas = view.canvas.getBoundingClientRect();
        return rect.left >= canvas.left && rect.right <= canvas.right && rect.top >= canvas.top &&
          rect.bottom < view.focusNavigation.getBoundingClientRect().top;
      };
      await view.enterNodeFocus(view.doc.resolve("root"));
      await until(() => !view.cameraPan && inFrame("root"), "Entering focus did not reveal the root promptly");
      view.pan.x -= view.canvas.clientWidth;
      view.applyCamera();
      key(title(view, "root"), "d");
      await until(() => !view.cameraPan && inFrame("child"), "Directional navigation did not reveal the child");
      check(view.canvas.scrollLeft === 0 && view.canvas.scrollTop === 0, "Element focus scrolled the canvas independently of the camera");
      view.exitFocus();
    },

    async "Keep directional navigation available across branch edges"() {
      const source = "# Root ^root\n\n- A ^a\n  - A1 ^a1\n- B ^b\n  - B1 ^b1\n";
      const { view } = await open("focus direction fallback", source);
      await view.enterNodeFocus(view.doc.resolve("a1"));
      const button = label => view.focusNavigation.querySelector('button[aria-label="' + label + '"]');
      check(!button("Right").disabled && !button("Down").disabled, "A leaf lost both ways to continue");
      button("Down").click();
      check(view.nodeFocus.node.id === "b1" && button("Down").disabled, "Down did not cross to the next branch");
      key(title(view, "b1"), "w");
      check(view.nodeFocus.node.id === "a1", "Up did not cross back to the previous branch");
      key(title(view, "a1"), "ArrowRight");
      check(view.nodeFocus.node.id === "b",
        "Right did not continue in depth-first order after a leaf");
      key(title(view, "b"), "ArrowLeft");
      check(view.nodeFocus.node.id === "root" && button("Parent").disabled,
        "Left did not stop at the root");
      view.exitFocus();
    },

    async "Read depth-first and replay actual focus visits"() {
      const source = "# Root ^root\n\n- A ^a\n  - A1 ^a1\n    - A11 ^a11\n  - A2 ^a2\n- B ^b\n  - B1 ^b1\n";
      const { view, read } = await open("focus steps", source);
      await view.enterNodeFocus(view.doc.resolve("root"));
      const current = () => view.nodeFocus.node.id;
      const press = (keyName, options) => key(title(view, current()), keyName, options);
      const stepTo = (id, message) => {
        press(" ");
        check(current() === id, message);
      };
      check(view.stepBack.disabled, "There should be no previous visit on entry");
      stepTo("a", "Space did not visit the first child");
      const short = view.focusLight.flight?.duration;
      press("s");
      check(current() === "b", "Down did not jump to the next sibling");
      press(" ", { shiftKey: true });
      check(current() === "a", "Shift+Space did not retrace the actual visit");
      stepTo("b", "Forward did not replay the sibling visit");
      view.stepBack.click();
      press("d");
      check(current() === "a1", "Right did not open the first child");
      stepTo("a11", "A new route retained the abandoned forward history");
      stepTo("a2", "Space did not finish the branch before moving on");
      press("w");
      check(current() === "a1", "Up did not jump to the previous sibling");
      view.stepForward.click();
      check(current() === "a11", "Up changed the reading order");
      stepTo("a2", "Space did not continue to the next sibling subtree");
      stepTo("b", "Space did not move to the next branch");
      stepTo("b1", "Space did not finish the last branch");
      check(view.stepForward.disabled && await read() === source, "End of reading or Markdown was incorrect");
      if (short) {
        await until(() => !view.focusLight.flight, "The spotlight did not settle");
        const start = view.focusLight.position();
        const peer = card(view, "a11").getBoundingClientRect();
        const surface = view.surface.getBoundingClientRect();
        const distance = Math.hypot(peer.x - surface.x + peer.width / 2 - start.x - start.width / 2,
          peer.y - surface.y + peer.height / 2 - start.y - start.height / 2);
        view.visitFocusNode(view.doc.resolve("a11"));
        check(Math.abs(distance / view.focusLight.flight.duration - (.65 * 5 / 3)) < .02,
          "The spotlight's duration was not proportional to travel distance");
      }
      view.exitFocus();
    },

    async "Keep Focus Reading visits and folded branches across an external edit"() {
      const source = "# Root ^root\n\n- First ^first\n  - Detail ^detail\n- Other ^other\n  - Hidden ^hidden\n";
      const { view, file, read } = await open("focus document reload", source);
      await view.setFoldDepth(2);
      await view.enterNodeFocus(view.doc.resolve("first"));
      key(title(view, "first"), " ");
      check(view.nodeFocus.node.id === "detail" && !card(view, "hidden"), "The fixture did not open only the reading branch");
      const updated = source.replace("Detail ^detail", "Updated detail ^detail");
      await vault.modify(file, updated);
      await until(() => view.doc.source === updated, "Focus Reading did not reload the external edit");
      check(view.nodeFocus.node === view.doc.resolve("detail") && !card(view, "hidden"),
        "Reload lost the current focus or opened an unrelated folded branch");
      view.stepBack.click();
      check(view.nodeFocus.node === view.doc.resolve("first"), "Reload lost the previous visit");
      view.stepForward.click();
      check(view.nodeFocus.node === view.doc.resolve("detail"), "Reload lost the next visit");
      view.exitFocus();
      check(card(view, "detail") && !card(view, "hidden") && await read() === updated,
        "Exiting after reload changed the visible branch or rewrote the note");
    },

    async "Change interface language without reopening the map or losing draft text"() {
      const { view, file } = await open("live locale", "# Root ^root\n\n- Child ^child\n");
      const savedLanguage = plugin.settings.language;
      const persisted = await plugin.loadData();
      const command = () => app.commands.commands["notmindmap:open-mind-map"]?.name;
      const englishCommand = command();
      const settingsTab = app.setting.pluginTabs.find(tab => tab.id === "notmindmap");
      try {
        await view.reference.showReference(file, "");
        const reference = view.reference.panel.querySelector(".nmm-reference-label");
        settingsTab.display();
        const language = settingsTab.containerEl.querySelector(".setting-item:last-child select");
        language.value = "es";
        language.dispatchEvent(new Event("change", { bubbles: true }));
        await until(() => settingsTab.containerEl.textContent.includes("Idioma de la interfaz"),
          "The language picker needed a reload");
        check(tab.view === view && reference.isConnected && reference.textContent === "Vista previa de referencia" &&
          view.focusButton.getAttribute("aria-label") === "Enfoque" && command() !== englishCommand,
          "Visible map, reference or command did not switch language");
        view.closeReference();
        view.setZoom(.84);
        view.recenter();
        view.showNodeInViewport(view.doc.resolve("child"), false);
        const zoom = view.zoom;
        key(title(view, "child"), "F2");
        const input = title(view, "child").querySelector("textarea");
        try {
          input.value = "Keep this draft";
          await until(() => !view.cameraPan, "The editor camera did not settle");
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const pan = { ...view.pan };
          await plugin.updateSetting("language", "en");
          check(tab.view === view && input.isConnected && input.value === "Keep this draft" && view.zoom === zoom &&
            Math.abs(view.pan.x - pan.x) < 1 && Math.abs(view.pan.y - pan.y) < 1 &&
            input.getAttribute("aria-label") === "Node text" && view.focusButton.getAttribute("aria-label") === "Focus",
            "Switching language replaced the map or lost its draft or camera");
        } finally {
          if (input.isConnected) key(input, "Escape");
        }
      } finally {
        await plugin.updateSetting("language", savedLanguage);
        await plugin.saveData(persisted);
        settingsTab.display();
      }
    },

    async "Save default zoom and reading speed without changing the open map"() {
      const { view } = await open("map preferences", "# Root\n");
      const settings = { ...plugin.settings };
      const persisted = await plugin.loadData();
      const settingsTab = app.setting.pluginTabs.find(tab => tab.id === "notmindmap");
      try {
        settingsTab.display();
        const controls = [...settingsTab.containerEl.querySelectorAll(".setting-item")].map(row => row.querySelector("select"));
        check(controls.length === 3 && controls[0].querySelector('option[value="80"]') &&
          controls[1].querySelector('option[value="1.5"]'), "Settings did not put default zoom first and reading speed second");
        const zoom = view.zoom;
        for (const [control, value] of [[controls[0], "80"], [controls[1], "1.5"]]) {
          control.value = value;
          control.dispatchEvent(new Event("change", { bubbles: true }));
        }
        await plugin.settingsSave;
        const saved = await plugin.loadData();
        check(saved.defaultZoomPercent === 80 && saved.speechRate === 1.5 && view.zoom === zoom,
          "Saving both preferences lost a value or changed the open map zoom");
        view.zoomButton.click();
        check(view.zoomButton.textContent === "80%" && Math.abs(view.zoom - .392) < 1e-8 &&
          view.settings.speechRate === 1.5, "The open map did not use the saved preferences");
        const { view: fresh } = await open("map preferences next note", "# New root\n");
        check(fresh.zoomButton.textContent === "80%", "A new map ignored the configured default zoom");
      } finally {
        await plugin.settingsSave;
        await plugin.saveData(persisted);
        Object.assign(plugin.settings, settings);
        settingsTab.display();
      }
    },

    async "Read only the active focus node through an offline voice"() {
      const source = "# Root **text** ^root\n\n- Next [label](https://example.com) ^next\n";
      const { view, read } = await open("local focus speech", source);
      await view.enterNodeFocus(view.doc.resolve("root"));
      const button = view.focusSpeechButton;
      const owner = button.ownerDocument.defaultView;
      const descriptor = Object.getOwnPropertyDescriptor(owner, "speechSynthesis");
      const utteranceDescriptor = Object.getOwnPropertyDescriptor(owner, "SpeechSynthesisUtterance");
      const local = { name: "Offline (Enhanced)", lang: "en-US", localService: true };
      const standard = { name: "Standard", lang: "en-US", localService: true, default: true };
      const remote = { name: "Remote (Natural)", lang: "en-US", localService: false, default: true };
      let voices = [remote, standard, local], canceled = 0;
      const spoken = [];
      Object.defineProperty(owner, "speechSynthesis", { configurable: true, value: {
        getVoices: () => voices,
        speak: utterance => spoken.push(utterance),
        cancel: () => { canceled++; },
      } });
      Object.defineProperty(owner, "SpeechSynthesisUtterance", { configurable: true, value: class {
        constructor(text) { this.text = text; }
      } });
      try {
        check(button.getAttribute("aria-pressed") === "false" && !spoken.length, "Read aloud should start off");
        await until(() => !view.focusTextReady.has(title(view, "root").querySelector(".nmm-node-text")),
          "The focus text did not finish rendering");
        view.suppressTouchClick = true;
        touch(button, "pointerdown", ...center(button));
        button.dispatchEvent(new PointerEvent("click", { pointerType: "touch", bubbles: true, cancelable: true }));
        check(!view.suppressTouchClick && spoken.length === 1,
          "A fresh speaker tap should clear the long-press guard and start speech directly");
        check(spoken[0].voice === local && spoken[0].text === "Root text",
          "Speech did not prefer the enhanced offline voice or read Markdown formatting");
        check(spoken[0].rate === 1.2, "Read aloud did not use 1.2x speed");
        check(view.focusSpeechStatus.textContent.includes("Starting"), "Speech did not show its startup status");
        spoken[0].onstart();
        check(view.focusSpeechStatus.textContent.includes(local.name), "Speech did not report the active voice");
        view.stepForward.click();
        await until(() => spoken.length === 2, "Navigating did not read the next node");
        check(canceled === 1 && spoken[1].text === "Next label", "Navigation did not interrupt speech and read the link label");
        view.exitFocus();
        check(canceled === 2 && button.getAttribute("aria-pressed") === "false", "Exiting focus did not stop speech");
        await view.enterNodeFocus(view.doc.resolve("root"));
        voices = [remote];
        button.click();
        await until(() => button.getAttribute("aria-pressed") === "false", "Missing offline voice did not turn off speech");
        check(spoken.length === 2 && view.focusSpeechStatus.textContent.includes("offline system voice") &&
          await read() === source, "Speech used a remote voice, hid the diagnosis, or modified Markdown");
      } finally {
        view.stopFocusSpeech();
        if (descriptor) Object.defineProperty(owner, "speechSynthesis", descriptor);
        else delete owner.speechSynthesis;
        if (utteranceDescriptor) Object.defineProperty(owner, "SpeechSynthesisUtterance", utteranceDescriptor);
        else delete owner.SpeechSynthesisUtterance;
        view.exitFocus();
      }
    },

    async "Switch arrow layers directly and keep menus scoped"() {
      const source = "---\nmindmap-arrows:\n  - 'start -> end'\n---\n# Root ^root\n\n- Start ^start\n- End ^end\n";
      const { view } = await open("menu scope", source);
      const hasItem = label => [...document.querySelectorAll(".menu-item")].some(item => item.textContent.trim() === label);
      const context = id => clickContext(title(view, id), ...center(title(view, id)));
      const arrowLayer = view.toolbar.querySelector(".nmm-arrow-layer");
      const groups = [...view.toolbar.querySelectorAll(".nmm-tool-group")]
        .map(group => [...group.querySelectorAll("button:not([hidden])")].map(button => button.getAttribute("aria-label")));
      check(view.toolbar.firstElementChild.matches(".nmm-markdown-button") &&
        JSON.stringify(groups.slice(0, 8)) === JSON.stringify([
          ["Undo", "Redo"], ["Add child", "Add sibling below", "Add sibling above"], ["Collapse all", "Expand all", "Expand to level…"],
          ["Find nodes"], [arrowLayer.getAttribute("aria-label")],
          ["Focus"], ["Recenter map"], ["Zoom out", "Reset zoom", "Zoom in"],
        ]), "The toolbar controls were reordered or their groups changed");
      check(arrowLayer.getAttribute("aria-pressed") === "false", "The arrow toggle had the wrong initial state");
      arrowLayer.click();
      check(view.arrowMode === "top" && arrowLayer.getAttribute("aria-pressed") === "true" && !hasItem("Collapse all"),
        "The toolbar did not switch the arrow layer directly");
      clickContext(view.canvas, ...center(view.canvas));
      check(hasItem("Collapse all") && hasItem("Recenter map") && !hasItem("Add boundary"), "Canvas menu mixed map and selection actions");
      (await menuItem("Arrows below nodes")).click();
      check(view.arrowMode === "bottom" && arrowLayer.getAttribute("aria-pressed") === "false",
        "The canvas menu did not update the toolbar state");
      const markdown = view.toolbar.querySelector(".nmm-markdown-button");
      check(markdown.textContent === "← Markdown" && markdown.getAttribute("aria-label") === "Back to Markdown" &&
        !view.collapseAllButton.disabled && view.expandAllButton.disabled, "Toolbar labels or fold state were wrong");
      view.collapseAllButton.click();
      check(view.collapseAllButton.disabled && view.collapseAllButton.getAttribute("aria-pressed") === "true" &&
        !card(view, "start"), "Toolbar collapse did not update the map and button state");
      view.expandAllButton.click();
      context("start");
      check(card(view, "start").classList.contains("nmm-selected") &&
        hasItem("Edit") && hasItem("Cut") && hasItem("Copy") && !hasItem("Collapse all"), "Node menu mixed scopes or failed to select the node");
      (await menuItem("Connected arrows")).click();
      (await menuItem("Start → End")).click();
      check(hasItem("Change arrow start") && hasItem("Remove arrow"), "Connected arrow did not open its own actions");
      key(document.activeElement, "Escape");
      view.selected = new Set([view.doc.resolve("start"), view.doc.resolve("end")]);
      view.updateSelection();
      context("start");
      check(hasItem("Add boundary") && hasItem("Summarize selection") && !hasItem("Edit"), "Selection menu included single-node actions");
      key(document.activeElement, "Escape");
      context("root");
      check(view.selected.size === 1 && card(view, "root").classList.contains("nmm-selected"),
        "Right-clicking an unselected node did not replace the selection");
      key(document.activeElement, "Escape");
    },

    async "Use distinct relation colors in light and dark themes"() {
      const source = ["---", "mindmap-arrows:", '  - "branch -> other"',
        "mindmap-summaries:", '  - "branch -> summary"', "mindmap-boundaries:",
        '  - {members: [branch, other], label: Scope}', "---", "# Root ^root", "",
        "- Branch ^branch", "  - Child ^child", "  - Summary ^summary", "- Other ^other", ""].join("\n");
      const { view } = await open("relation colors", source);
      const style = selector => getComputedStyle(view.stage.querySelector(selector));
      const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const rgba = color => {
        pixel.clearRect(0, 0, 1, 1);
        pixel.fillStyle = color;
        pixel.fillRect(0, 0, 1, 1);
        return [...pixel.getImageData(0, 0, 1, 1).data];
      };
      const luminance = ([r, g, b]) => [r, g, b].map(channel => channel / 255)
        .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
      const body = view.canvas.ownerDocument.body;
      const wasDark = body.classList.contains("theme-dark");
      const wasLight = body.classList.contains("theme-light");
      try {
        for (const dark of [false, true]) {
          body.classList.toggle("theme-dark", dark);
          body.classList.toggle("theme-light", !dark);
          app.workspace.trigger("css-change");
          const frame = style(".nmm-boundary-frame");
          const fill = rgba(frame.fill);
          check(fill[3] > 0 && fill[3] < 64 && frame.pointerEvents === "none", "Boundary fill is opaque, absent or interactive");
          const colors = [style(".nmm-arrow").stroke, style(".nmm-bracket").stroke, frame.stroke].map(rgba);
          check(new Set(colors.map(color => color.join(","))).size === 3, "Relations shared a color");
          const background = rgba(getComputedStyle(view.canvas).backgroundColor);
          const tinted = background.map((channel, i) => channel + (fill[i] - channel) * fill[3] / 255);
          for (const color of colors) {
            const levels = [luminance(color), luminance(tinted)].sort((a, b) => a - b);
            check((levels[1] + .05) / (levels[0] + .05) >= 3, "Relation stroke had low contrast");
          }
          const root = getComputedStyle(card(view, "root"));
          const rootFill = rgba(root.backgroundColor);
          const rootText = rgba(getComputedStyle(title(view, "root")).color);
          check(rootFill[3] === 255 && rootFill.join() !== rgba(getComputedStyle(card(view, "other")).backgroundColor).join(),
            "The root card did not have its own fill");
          const rootLevels = [luminance(rootText), luminance(rootFill)].sort((a, b) => a - b);
          check((rootLevels[1] + .05) / (rootLevels[0] + .05) >= 4.5, "Root text had low contrast");
        }
        // One vivid color already passes on white. Another needs darkening to remain legible.
        view.canvas.style.backgroundColor = "white";
        view.contentEl.style.setProperty("--nmm-arrow-theme", "#a000ed");
        view.contentEl.style.setProperty("--nmm-summary-theme", "#ffc400");
        app.workspace.trigger("css-change");
        check(rgba(style(".nmm-arrow").stroke).join() === "160,0,237,255", "A legible theme color changed");
        const summary = rgba(style(".nmm-bracket").stroke);
        check(summary[0] > summary[1] && summary[1] > summary[2] && 1.05 / (luminance(summary) + .05) >= 3,
          "The low-contrast theme color was not corrected in its original hue");
        view.canvas.style.backgroundColor = "black";
        app.workspace.trigger("css-change");
        check(rgba(style(".nmm-bracket").stroke).join() === "255,196,0,255",
          "The adjustment persisted after the background became dark");
      } finally {
        view.canvas.style.removeProperty("background-color");
        view.contentEl.style.removeProperty("--nmm-arrow-theme");
        view.contentEl.style.removeProperty("--nmm-summary-theme");
        body.classList.toggle("theme-dark", wasDark);
        body.classList.toggle("theme-light", wasLight);
        app.workspace.trigger("css-change");
      }
    },

    async "Keep node positions fixed when adding and editing relations"() {
      const source = "# Root ^root\n\n- Above ^above\n- Middle ^middle\n- Below ^below\n";
      const { view } = await open("boundary spacing", source);
      const positions = () => JSON.stringify(["root", "above", "middle", "below"].map(id => {
        const { x, y, width, height } = card(view, id).getBoundingClientRect();
        return [x, y, width, height].map(value => Math.round(value * 10));
      }));
      const before = positions();
      const unchanged = action => {
        const after = positions();
        check(after === before, action + " moved or resized a node: " + before + " -> " + after);
      };
      await view.saveBoundary(view.doc, null, "", [view.doc.resolve("middle")]);
      const frame = view.stage.querySelector(".nmm-boundary-frame").getBoundingClientRect();
      const middle = card(view, "middle").getBoundingClientRect();
      const above = card(view, "above").getBoundingClientRect();
      const below = card(view, "below").getBoundingClientRect();
      check((frame.right - middle.right) / view.zoom >= 11, "Boundary was too close to an unobstructed edge");
      check(frame.top > above.bottom && frame.bottom < below.top, "Boundary reached a neighboring card");
      check(middle.top - frame.top < frame.right - middle.right, "Boundary did not tighten next to a neighboring card");
      unchanged("Creating a boundary");
      view.editBoundaryLabel(view.doc, 0);
      unchanged("Opening the boundary label editor");
      const input = view.boundaryForm.querySelector("input");
      input.value = "Scope";
      view.boundaryForm.requestSubmit();
      await view.pending;
      await until(() => view.boundaryForm.hidden, "Boundary label editor stayed open");
      unchanged("Saving a boundary label");
      view.startBoundaryEdit(view.doc, 0);
      unchanged("Editing boundary members");
      view.cancelBoundaryEdit();
      await view.saveBoundary(view.doc, 0, null);
      unchanged("Removing the boundary");
      view.setTouchMode("arrow", "Tap another node to connect it.");
      unchanged("Showing the touch arrow controls");
      view.resetTouchMode();
      await view.saveArrow(view.doc, view.doc.resolve("above"), view.doc.resolve("below"));
      check(view.stage.querySelector(".nmm-arrow"), "The weak arrow was not drawn");
      unchanged("Creating a weak arrow");
      await view.removeArrow(view.doc.arrows[0]);
      unchanged("Removing the weak arrow");
    },

    async "Delete the selected Boundary and undo from the canvas"() {
      const properties = 'mindmap-boundaries:\n  - members: ["left","right"]\n    label: "Delivery risks"\n';
      const content = "---\ntitle: Example\n---\n# Root ^root\n\n- Left ^left\n- Right ^right\n";
      const source = content.replace("title: Example\n", "title: Example\n" + properties);
      const { view, read } = await open("delete boundary", source);
      const frame = () => view.stage.querySelector(".nmm-boundary-frame");
      const target = view.stage.querySelector(".nmm-boundary-hit");
      const { x, y, height } = target.getBBox();
      const localPoint = offset => new DOMPoint(x + offset / view.zoom, y + height / 2);
      check(getComputedStyle(target).pointerEvents === "stroke" && target.isPointInStroke(localPoint(-4)),
        "Boundary did not accept clicks near the dashed edge");
      check(!target.isPointInStroke(localPoint(-15)), "Boundary intercepted the canvas outside its edge");
      target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      check(document.activeElement === target.parentElement, "Clicking the boundary did not give it keyboard focus");
      key(document.activeElement, "Delete");
      await view.pending;
      check(!frame() && card(view, "left") && card(view, "right") && await read() === content,
        "Delete left a boundary or changed its member nodes");
      key(document.activeElement, "z", { ctrlKey: true });
      await view.pending;
      check(frame() && view.stage.querySelector(".nmm-boundary-label")?.textContent === "Delivery risks" &&
        await read() === source, "Undo did not restore the deleted boundary");
    },

    async "Create, edit, fold, and remove a dashed boundary in Markdown"() {
      const source = "# Root ^root\n\n- Left ^left\n  - Child ^child\n- Right ^right\n  - Other ^other\n";
      const { view, read } = await open("boundaries", source);
      const frames = () => [...view.stage.querySelectorAll(".nmm-boundary-frame")];
      const labels = () => [...view.stage.querySelectorAll(".nmm-boundary-label")];
      const menu = (element, item) => {
        const bounds = view.canvas.getBoundingClientRect();
        const [x, y] = center(element);
        clickContext(element, Math.max(bounds.left + 4, Math.min(x, bounds.right - 4)),
          Math.max(bounds.top + 4, Math.min(y, bounds.bottom - 4)));
        return menuItem(item);
      };
      const marquee = (left, top, right, bottom) => {
        const canvas = view.canvas;
        const capture = canvas.setPointerCapture;
        canvas.setPointerCapture = () => {};
        try {
          for (const [type, x, y] of [["pointerdown", left, top], ["pointerup", right, bottom]]) {
            canvas.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 9, clientX: x, clientY: y,
              bubbles: true, cancelable: true }));
          }
        } finally { canvas.setPointerCapture = capture; }
      };
      const rootBox = card(view, "root").getBoundingClientRect();
      const rightBox = card(view, "right").getBoundingClientRect();
      const otherBox = card(view, "other").getBoundingClientRect();
      marquee(rootBox.right + 4, card(view, "child").getBoundingClientRect().top - 60,
        otherBox.right + 4, Math.max(rightBox.bottom, otherBox.bottom) + 4);
      check(view.selected.size === 4, "Marquee missed the intended boundary members");
      (await menu(view.canvas, "Add boundary")).click();
      await view.pending;
      check(frames().length === 1 && getComputedStyle(frames()[0]).strokeDasharray !== "none" &&
        !labels().length && view.boundaryForm.hidden && !view.stage.querySelector(".nmm-boundary-control:not([hidden])"),
      "Creation did not produce one unlabeled dashed frame immediately");
      const enterLabel = async (value, button) => {
        const input = await until(() => view.boundaryForm.querySelector("input[aria-label='Boundary label']"), "Missing boundary label input");
        input.value = value;
        [...input.form.querySelectorAll("button")].find(el => el.textContent === button).click();
        await view.pending;
        await until(() => !input.isConnected, "Boundary dialog did not close");
      };
      frames()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const edit = view.stage.querySelector(".nmm-boundary-edit:not([hidden])");
      check(edit && view.stage.querySelectorAll(".nmm-boundary-handle:not([hidden])").length === 4,
        "Selecting the frame did not reveal its pencil and four handles");
      edit.click();
      await enterLabel("Delivery risks", "Save label");
      const saved = await read();
      check(saved.includes('members: ["left","child","right","other"]') && saved.endsWith(source), "Boundary did not save cleanly");
      const height = Number(frames()[0].getAttribute("height"));
      view.toggleFold(view.doc.resolve("left"));
      check(frames().length === 1 && Number(frames()[0].getAttribute("height")) <= height,
        "Boundary did not follow folded members");
      view.toggleFold(view.doc.resolve("left"));
      labels()[0].click();
      check(frames().every(frame => frame.parentElement.classList.contains("nmm-boundary-active")) &&
        !card(view, "root").classList.contains("nmm-boundary-member"), "Boundary selection included a non-member");
      (await menu(labels()[0], "Edit members")).click();
      title(view, "left").click();
      title(view, "right").click();
      check(frames().length === 2 && labels().every(label => label.textContent === "Delivery risks") && await read() === saved,
        "Member edit did not preview separate frames under different parents");
      key(view.canvas, "Escape");
      check(frames().length === 1 && await read() === saved, "Escape saved a boundary draft");
      const handle = view.stage.querySelector('.nmm-boundary-handle[data-side="left"]:not([hidden])');
      const [x, y] = center(handle);
      const destinationX = card(view, "root").getBoundingClientRect().left - 10;
      const capture = view.canvas.setPointerCapture;
      view.canvas.setPointerCapture = () => {};
      const send = (target, type, clientX) => target.dispatchEvent(new PointerEvent(type, {
        button: 0, pointerId: 9, clientX, clientY: y, bubbles: true, cancelable: true,
      }));
      try {
        send(handle, "pointerdown", x);
        send(view.canvas, "pointermove", destinationX);
        check(view.stage.querySelector(".nmm-boundary-resize-preview") && await read() === saved,
          "Handle did not preview resizing before saving");
        check(card(view, "root").classList.contains("nmm-boundary-resize-member"), "The resize preview missed the root");
        send(view.canvas, "pointerup", destinationX);
      } finally { view.canvas.setPointerCapture = capture; }
      await view.pending;
      check(frames().length === 1 && (await read()).includes('members: ["root","left","child","right","other"]'),
        "Boundary members did not save");
      const openBoundaryMenu = view.boundaryMenu;
      let touchMenu;
      view.boundaryMenu = (index, event, touch) => { touchMenu = { index, touch }; };
      try {
        const label = labels()[0];
        const point = center(label);
        touch(label, "pointerdown", ...point);
        await until(() => view.touchGesture?.held, "Boundary long press missed its threshold");
        touch(view.canvas, "pointerup", ...point);
        await until(() => touchMenu?.index === 0 && touchMenu.touch, "Boundary long press did not request its menu");
      } finally { view.boundaryMenu = openBoundaryMenu; }
      (await menu(labels()[0], "Edit label")).click();
      await enterLabel("Reviewed", "Save label");
      check(labels()[0].textContent === "Reviewed", "Boundary rename was not rendered");
      await view.stepHistory(false);
      check(labels()[0].textContent === "Delivery risks", "Undo did not restore the boundary label");
      const snapshot = view.doc;
      const legacySource = snapshot.source.replace("mindmap-boundaries:", "mindmap-outlines:");
      const legacy = new snapshot.constructor(legacySource, snapshot.parseYaml);
      check(legacy.boundaries[0]?.label === "Delivery risks" && legacy.result() === legacySource,
        "Reading legacy boundaries changed the note or lost the label");
      legacy.setBoundaries(legacy.boundaries);
      const migrated = new snapshot.constructor(legacy.result(), snapshot.parseYaml);
      check(!migrated.source.includes("mindmap-outlines:") &&
        JSON.stringify(migrated.boundaries) === JSON.stringify(snapshot.boundaries),
      "Migrating a legacy boundary changed its label or members");
      const draft = new snapshot.constructor(snapshot.source, snapshot.parseYaml);
      const root = draft.resolve("root");
      const clipboard = draft.copyBranches(draft.deletionPlan([root]));
      draft.pasteBranches(root, clipboard);
      const pasted = new snapshot.constructor(draft.result(), snapshot.parseYaml);
      const copied = pasted.boundaries[1];
      check(copied?.members.length === 5 && copied.members.every(id =>
        !snapshot.resolve(id) && pasted.resolve(id)), "Copying the full boundary lost or reused member references");
      pasted.deleteBranch(pasted.resolve(copied.members[0]));
      const trimmed = new snapshot.constructor(pasted.result(), snapshot.parseYaml);
      check(trimmed.boundaries.length === 1 && trimmed.boundaries[0].label === "Delivery risks",
        "Deleting the copied branch left a dangling boundary");
      (await menu(labels()[0], "Remove boundary")).click();
      await view.pending;
      check(!frames().length && await read() === "---\n---\n" + source, "Removing the boundary changed its member nodes");
    },

    async "Edit arrow labels inside the map and discard stale drafts"() {
      const source = ["---", "mindmap-arrows:", '  - "left -> right"',
        "mindmap-summaries:", '  - "root -> summary"', "---", "# Root ^root", "",
        "- Left ^left", "- Right ^right", "- Summary ^summary", ""].join("\n");
      const { view, read, file } = await open("inline relation editors", source);
      const position = () => [...view.cards].map(([node, element]) => {
        const box = element.getBoundingClientRect();
        return [node.id, Math.round(box.left * 100) / 100, Math.round(box.top * 100) / 100];
      });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const before = JSON.stringify(position());
      const camera = JSON.stringify([view.pan, view.zoom]);
      const editArrow = async () => {
        const { hit } = [...view.arrowPaths.values()][0];
        const at = hit.getPointAtLength(hit.getTotalLength() / 2).matrixTransform(hit.getScreenCTM());
        clickContext(hit, at.x, at.y);
        (await menuItem(view.doc.arrows[0].label ? "Edit label" : "Add label")).click();
        const input = view.arrowForm.querySelector("input");
        check(input && view.canvas.contains(input) && !document.querySelector(".modal-container"),
          "Arrow editing opened outside the map");
        if (view.doc.source === source) check(JSON.stringify(position()) === before && JSON.stringify([view.pan, view.zoom]) === camera,
          "Opening a relation editor moved the map");
        return input;
      };
      let input = await editArrow();
      input.value = "Canceled label";
      key(input, "Escape");
      check(view.arrowForm.hidden && await read() === source, "Cancel saved the arrow draft");
      input = await editArrow();
      input.value = "Across branches";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      view.arrowForm.requestSubmit();
      await view.pending;
      check(view.arrowForm.hidden && view.doc.arrows[0].label === "Across branches" &&
        (await read()).includes("Across branches"), "The inline arrow label did not save");
      const saved = await read();
      input = await editArrow();
      input.value = "Unsaved";
      await vault.modify(file, saved + "\nExternal prose\n");
      await until(() => view.arrowForm.hidden, "External edits left an outdated arrow draft open");
      check(!(await read()).includes("Unsaved"), "External editing saved a stale draft");

      await editArrow();
      await view.openMarkdown();
      check(view.arrowForm.hidden, "Leaving the map kept a relation draft open");
    },

    async "Adjust summary coverage with two range handles and align its card to covered branches"() {
      const source = ["---", "mindmap-summaries:", '  - "b,c -> summary"', "---",
        "# Root ^root", "", "- A ^a", "  - A detail ^a-detail", "- B ^b", "  - B detail ^b-detail",
        "- C ^c", "- D ^d", "- Summary ^summary", "  - Summary detail ^summary-detail", ""].join("\n");
      const { view, read, file } = await open("summary range", source);
      const frame = () => view.summaryRanges.querySelector(".nmm-summary-range");
      const aligned = () => {
        view.draw();
        const group = view.groups.find(group => group.target.id === "summary");
        const bounds = view.summaryBounds(group);
        check(Math.abs(view.box(card(view, "summary")).y - (bounds.top + bounds.bottom) / 2) < 1,
          "The summary is not centered on its coverage");
      };
      aligned();
      check(!frame(), "An unselected summary showed range controls");
      title(view, "summary").click();
      check(frame() && frame().querySelectorAll("button").length === 2 &&
        !document.querySelector(".modal-container"), "Selecting the summary did not show exactly two handles");
      const pan = JSON.stringify([view.pan, view.zoom]);
      const positions = ["a", "b", "c", "d"].map(id => card(view, id).getBoundingClientRect().top);
      const dragRange = async (side, id, finish = "pointerup", pointerType = "mouse") => {
        const before = await read();
        const handle = frame().querySelector('[data-side="' + side + '"]');
        const [x, y] = center(handle);
        const destination = center(card(view, id))[1];
        const send = (element, type, cy) => element.dispatchEvent(new PointerEvent(type, {
          button: 0, pointerId: 18, pointerType, clientX: x, clientY: cy, bubbles: true, cancelable: true,
        }));
        send(handle, "pointerdown", y);
        send(view.canvas, "pointermove", destination);
        check(frame().classList.contains("nmm-summary-range-preview") && await read() === before,
          "Range dragging did not preview locally");
        if (finish === "Escape") key(view.canvas, "Escape");
        else send(view.canvas, finish, destination);
        await view.pending;
      };
      await dragRange("top", "a", "Escape");
      check(await read() === source, "Escape wrote summary members");
      await dragRange("top", "a");
      check(view.doc.summaries[0].members.join(",") === "a,b,c", "Top handle did not extend to A");
      aligned();
      await dragRange("bottom", "d", "pointerup", "touch");
      check(view.doc.summaries[0].members.join(",") === "a,b,c,d", "Touch did not extend the bottom range");
      aligned();
      check(JSON.stringify([view.pan, view.zoom]) === pan &&
        positions.every((top, i) => Math.abs(top - card(view, ["a", "b", "c", "d"][i]).getBoundingClientRect().top) < 1),
        "Editing a summary moved source branches or the camera");
      await view.stepHistory(false);
      check(view.doc.summaries[0].members.join(",") === "a,b,c", "Undo lost the previous range");
      await view.stepHistory(true);
      aligned();
      title(view, "a").click();
      check(!frame(), "Selecting another node kept summary controls visible");
      title(view, "summary").click();
      view.toggleFold(view.doc.resolve("root"));
      aligned();
      check(card(view, "summary") && frame() && !frame().querySelector("button"),
        "A folded source should retain the summary and range without invisible-node handles");
      view.toggleFold(view.doc.resolve("root"));
      title(view, "summary").click();
      const handle = frame().querySelector("button");
      const [x, y] = center(handle);
      handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 19, clientX: x, clientY: y, bubbles: true }));
      await vault.modify(file, (await read()) + "\nExternal paragraph\n");
      await until(() => !view.summaryResize, "External note changes kept the range drag active");
    },

    async "Enter at H2, reveal the cursor path, and restore prior folds on reopening"() {
      const source = "# Root ^root\n\n## First ^first\n\n- Branch ^branch\n  - Cursor node ^cursor\n    - Below cursor ^below\n\n## Second ^second\n\n- Other ^other\n";
      const file = await create("initial heading folds", source);
      await tab.setViewState({ type: "markdown", state: { file: file.path }, active: true });
      tab.view.editor.setCursor({ line: 0, ch: 0 });
      await plugin.open(file, tab);
      let view = tab.view;
      check(card(view, "first") && card(view, "second") && !card(view, "branch") && !card(view, "other"),
        "First entry did not stop at H2");
      await view.openMarkdown();
      tab.view.editor.setCursor({ line: 5, ch: 0 });
      await plugin.open(file, tab);
      view = tab.view;
      check(view.selected.has(view.doc.resolve("cursor")) && card(view, "cursor") && !card(view, "below") && !card(view, "other"),
        "Cursor restoration did not reveal only the required path");
      view.toggleFold(view.doc.resolve("second"));
      await view.openMarkdown();
      await tab.setViewState({ type: "empty", active: true });
      await tab.setViewState({ type: "markdown", state: { file: file.path }, active: true });
      tab.view.editor.setCursor({ line: 0, ch: 0 });
      await plugin.open(file, tab);
      view = tab.view;
      check(card(view, "other") && card(view, "cursor") && !card(view, "below"), "Reopening reset remembered folds");
      check(await vault.read(file) === source, "Opening added Markdown metadata");
    },

    async "Compact relation YAML preserves legacy readers, other properties, and exact undo"() {
      const source = ["---", "tags: [example]", "mindmap-boundaries:", '  - label: ""',
        '    members: ["left","right"]', "mindmap-summaries:", '  - "left, right -> summary"',
        "---", "# Root ^root", "", "- Left ^left", "- Right ^right", "- Summary ^summary", ""].join("\n");
      const { view, read } = await open("compact relation metadata", source);
      await view.saveBoundary(view.doc, 0, "Shared scope");
      const compact = await read();
      check(compact.includes('  - {label: "Shared scope", members: ["left","right"]}') &&
        compact.includes('  - "left, right -> summary"') && compact.includes("tags: [example]"),
        "Compacting a Boundary changed other properties");
      check(view.doc.boundaries[0].label === "Shared scope" && view.doc.boundaries[0].members.join() === "left,right",
        "The compact Boundary lost its label or members");
      await view.mutate(updated => updated.setRelations("mindmap-summaries", updated.summaries));
      check((await read()).includes('  - "left,right -> summary"') &&
        view.doc.summaries[0].members.join() === "left,right", "Compact summary IDs changed membership");
      await view.stepHistory(false);
      check(await read() === compact, "Undo did not restore exact compact YAML");
      await view.stepHistory(false);
      check(await read() === source, "Undo did not restore the original multiline metadata");
    },

    async "Put the mind map command next to the native Markdown modes"() {
      const file = await create("note menu", "# Menu\n");
      await tab.setViewState({ type: "markdown", state: { file: file.path }, active: true });
      await workspace.revealLeaf(tab);
      tab.containerEl.querySelector('.view-header [aria-label="More options"]').click();
      const entry = await menuItem("Mindmap Mode (by NotMindmap)");
      const items = [...entry.closest(".menu").querySelectorAll(".menu-item, .menu-separator")].map(el => el.textContent.trim());
      const index = items.indexOf(entry.textContent.trim());
      const reading = items.findIndex(label => label === "Read" || label === "Reading view");
      const source = items.findIndex(label => label === "Source" || label === "Source mode");
      check(reading >= 0 && source > reading && source < index - 1 &&
        items.slice(reading, index - 1).every(Boolean) && items[index - 1] === "" && items[index + 1] === "",
        "The mind map command is not in its own group below the native view modes: " + items.slice(0, 10).join(" | "));
      entry.click();
      await until(() => tab.view.getViewType() === "notmindmap" && tab.view.doc, "The view mode command did not open the map");
      tab.view.toolbar.querySelector(".nmm-markdown-button").click();
      await until(() => tab.view.getViewType() === "markdown", "The return button did not reopen Markdown");
    },

    async "Open the same cheat sheet from the final toolbar button and canvas menu item"() {
      const { view } = await open("cheat sheet", "# Root ^root\n");
      const help = view.toolbar.querySelector('button[aria-label="Cheat sheet"]');
      check(help === [...view.toolbar.querySelectorAll("button")].at(-1), "Help is not the final toolbar button");
      const sheet = () => document.querySelector(".modal .nmm-cheat-sheet");
      help.click();
      const toolbarSheet = await until(sheet, "The toolbar did not open the cheat sheet");
      const content = toolbarSheet.textContent;
      check(content.includes("Shift+Enter") && content.includes("WASD") && content.includes("Right-drag"),
        "The cheat sheet missed keyboard shortcuts or mouse gestures");
      toolbarSheet.closest(".modal").querySelector(".modal-close-button, .modal-header-button").click();
      clickContext(view.canvas, ...center(view.canvas));
      const entry = await menuItem("Cheat sheet");
      check(entry === [...entry.closest(".menu").querySelectorAll(".menu-item")].at(-1),
        "Help is not the final canvas menu item");
      entry.click();
      const canvasSheet = await until(sheet, "The canvas menu did not open the cheat sheet");
      check(canvasSheet.textContent === content, "The entries opened different cheat sheets");
      canvasSheet.closest(".modal").querySelector(".modal-close-button, .modal-header-button").click();
    },

    async "At phone width, add children and siblings, keep editing visible, and save on tap away"() {
      const win = tab.containerEl.ownerDocument.defaultView;
      const matchMedia = win.matchMedia;
      win.matchMedia = function (query) {
        return query === "(pointer: coarse)" ? { matches: true } : matchMedia.call(this, query);
      };
      const style = tab.containerEl.ownerDocument.head.createEl("style", { text:
        ".nmm.nmm-touch { flex: none; width: min(390px, 100%); height: 620px; }" });
      let nativeBar;
      try {
        await tab.setViewState({ type: "empty", active: true });
        const { view, read } = await open("mobile editing", "# Root ^root\n\n- Branch ^branch\n  - Existing child ^child\n- New node ^placeholder\n");
        const button = label => view.toolbar.querySelector('button[aria-label="' + label + '"]');
        const within = (el, frame) => {
          const box = el.getBoundingClientRect();
          const bounds = frame.getBoundingClientRect();
          return box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom;
        };
        const rootButton = view.toolbar.querySelector(".nmm-markdown-button");
        check(rootButton.textContent === "← M↓" && rootButton.getAttribute("aria-label") === "Back to Markdown",
          "Mobile did not use the compact Markdown label");
        check(view.selected.has(view.doc.resolve("root")) && within(card(view, "root"), view.canvas),
          "The mobile map did not open on the root");
        const canvasBox = view.canvas.getBoundingClientRect();
        nativeBar = view.canvas.ownerDocument.body.createDiv("mobile-navbar");
        Object.assign(nativeBar.style, { position: "fixed", inset: "auto", top: canvasBox.bottom - 64 + "px",
          left: canvasBox.left + "px", width: canvasBox.width + "px", height: "64px", opacity: "1" });
        const focusItem = await hold(title(view, "root"), "Focus Reading");
        focusItem.click();
        await until(() => !view.focusNavigation.hidden, "Phone-width focus did not open");
        await until(() => !view.focusLight.fading, "The phone-width spotlight did not settle");
        check(view.focusNavigation.getBoundingClientRect().bottom <= nativeBar.getBoundingClientRect().top - 11,
          "The focus controls overlap Obsidian’s bottom bar");
        const { bitmap, context, layer, bounds } = view.focusLight;
        const surface = view.surface.getBoundingClientRect();
        const centerX = Math.floor((bounds.x + bounds.width / 2) * bitmap.width / surface.width);
        const centerY = Math.floor((bounds.y + bounds.height / 2) * bitmap.height / surface.height);
        check(!layer.hidden && getComputedStyle(layer).mixBlendMode === "normal" &&
          context.getImageData(centerX, centerY, 1, 1).data.every(channel => channel === 0),
          "The first phone-width focus entry should expose the theme at the lit node");
        nativeBar.remove();
        const host = view.canvas.ownerDocument.body;
        const hadNativeChrome = host.classList.contains("has-native-chrome");
        const clearance = view.contentEl.style.getPropertyValue("--native-toolbar-clearance");
        const navBottom = () => view.focusNavigation.getBoundingClientRect().bottom;
        try {
          host.classList.add("has-native-chrome");
          const canvas = view.canvas.getBoundingClientRect();
          const viewportBottom = view.viewportFrame(canvas).bottom;
          const available = win.innerHeight - viewportBottom;
          view.contentEl.style.setProperty("--native-toolbar-clearance", available + 54 + "px");
          await until(() => Math.abs(navBottom() - (win.innerHeight - available - 54 - 12)) < 2,
            "Focus did not avoid native navigation without a DOM bar");
          view.contentEl.style.setProperty("--native-toolbar-clearance", available + 80 + "px");
          await until(() => Math.abs(navBottom() - (win.innerHeight - available - 80 - 12)) < 2,
            "Focus did not respond to a change in native navigation height");
          view.contentEl.style.setProperty("--native-toolbar-clearance", "0px");
          await until(() => Math.abs(navBottom() - (viewportBottom - 12)) < 2,
            "Focus reserved space that was already outside the canvas");
        } finally {
          host.classList.toggle("has-native-chrome", hadNativeChrome);
          if (clearance) view.contentEl.style.setProperty("--native-toolbar-clearance", clearance);
          else view.contentEl.style.removeProperty("--native-toolbar-clearance");
        }
        const focusControl = label => view.focusNavigation.querySelector('button[aria-label="' + label + '"]');
        const firstChild = focusControl("Right");
        check(firstChild.querySelector("svg") && within(firstChild, view.canvas) && within(focusControl("Exit Focus"), view.canvas),
          "Direction arrows did not fit the phone viewport");
        const [w, a, s, d] = ["Up", "Parent", "Down", "Right"]
          .map(label => focusControl(label).getBoundingClientRect());
        check(w.y < s.y && Math.abs(w.x - s.x) < 1 &&
          Math.abs(a.y - s.y) < 1 && Math.abs(d.y - s.y) < 1 && a.x < s.x && s.x < d.x,
          "Direction arrows did not match the keyboard layout");
        firstChild.click();
        check(view.nodeFocus.node.id === "branch" && !document.querySelector(".menu-item"),
          "The right arrow did not move directly to the first child");
        title(view, "root").click();
        check(view.nodeFocus.node.id === "root" && card(view, "branch").inert,
          "Tapping the lit ancestor did not return to the root");
        focusControl("Exit Focus").click();
        await until(() => view.focusLight.layer.hidden, "Phone-width focus did not exit");
        const passage = await create("preview bottom clearance", "# Passage\n\n" + "Text.\n\n".repeat(70) + "Last line.\n");
        const panel = view.reference.panel;
        try {
          host.classList.add("has-native-chrome");
          view.contentEl.style.setProperty("--native-toolbar-clearance", "0px");
          await view.reference.showReference(passage, "");
          const body = panel.querySelector(".nmm-reference-body");
          const lastLine = body.querySelector("p:last-child");
          check(lastLine?.textContent === "Last line.", "The test preview did not render its last line");
          const visibleBottom = view.viewportFrame(panel.getBoundingClientRect()).bottom;
          const barTop = visibleBottom - 70;
          const nativeClearance = win.innerHeight - barTop;
          view.contentEl.style.setProperty("--native-toolbar-clearance", nativeClearance + "px");
          await until(() => Math.abs(parseFloat(panel.style.getPropertyValue("--nmm-reference-bottom-inset")) -
            (panel.getBoundingClientRect().bottom - barTop)) < 2, "Reference Preview did not follow the native bottom inset");
          body.scrollTop = body.scrollHeight;
          check(lastLine.getBoundingClientRect().bottom <= barTop - 1, "The preview's last line was hidden by the native bottom bar");
          view.contentEl.style.setProperty("--native-toolbar-clearance", "0px");
          await until(() => parseFloat(panel.style.getPropertyValue("--nmm-reference-bottom-inset")) <=
            Math.max(0, panel.getBoundingClientRect().bottom - visibleBottom) + 2, "Reference Preview kept extra bottom padding after the bar cleared");
        } finally {
          view.closeReference();
          host.classList.toggle("has-native-chrome", hadNativeChrome);
          if (clearance) view.contentEl.style.setProperty("--native-toolbar-clearance", clearance);
          else view.contentEl.style.removeProperty("--native-toolbar-clearance");
        }
        view.showNodeInViewport(view.doc.resolve("branch"), false);
        title(view, "branch").click();
        const quickAdds = card(view, "branch").querySelectorAll(".nmm-selected-action:not([hidden])");
        const fold = card(view, "branch").querySelector(".nmm-hover-fold").getBoundingClientRect();
        check(quickAdds.length === 1 && quickAdds[0].getAttribute("aria-label") === "Add child" &&
          fold.left - card(view, "branch").getBoundingClientRect().right < 8 &&
          quickAdds[0].getBoundingClientRect().left - fold.right >= 0 &&
          quickAdds[0].getBoundingClientRect().left - fold.right < 8 &&
          document.elementFromPoint(...center(quickAdds[0])) === quickAdds[0], "The node does not have one usable add button");
        const controls = ["Back to Markdown", "Undo", "Redo", "Add child", "Add sibling below", "Add sibling above"].map(button);
        const more = button("More map controls");
        const help = button("Cheat sheet");
        const foldButton = button("Collapse all");
        const levelButton = button("Expand to level…");
        const searchButton = button("Find nodes");
        const inRow = el => el.getBoundingClientRect().width > 0 && within(el, view.toolbar);
        const width = view.contentEl.style.width;
        view.contentEl.style.width = "320px";
        await until(() => inRow(more) && !inRow(foldButton), "Folding should move to More at 320px");
        check([...controls, more, help].every(inRow), "Primary controls spilled outside the toolbar at 320px");
        for (const label of ["Undo", "Redo", "Find nodes"]) {
          const icons = button(label).querySelectorAll("svg");
          check(icons.length === 1 && icons[0].getAttribute("class") === "nmm-toolbar-glyph" &&
            getComputedStyle(icons[0]).width === "20px", label + " should use a single 20px toolbar glyph");
        }
        const canvasTop = view.canvas.getBoundingClientRect().top;
        more.click();
        check(foldButton.getBoundingClientRect().top > more.getBoundingClientRect().bottom &&
          view.canvas.getBoundingClientRect().top === canvasTop, "More controls did not open as an overlay");
        view.contentEl.style.width = "387px";
        await until(() => [foldButton, levelButton, button("Expand all")].every(inRow) && !inRow(searchButton),
          "Folding should fit before Search at 387px");
        check(searchButton.getBoundingClientRect().top > more.getBoundingClientRect().bottom,
          "Search did not stay in More while it was open");
        more.click();
        view.contentEl.style.width = "422px";
        await until(() => inRow(searchButton), "Search should use the available space at 422px");
        check([...controls, foldButton, levelButton, searchButton, more, help].every(inRow),
          "Inline controls or More spilled outside the toolbar at 422px");
        const undo = button("Undo").getBoundingClientRect();
        const redo = button("Redo").getBoundingClientRect();
        const last = help.getBoundingClientRect();
        const toolbar = view.toolbar.getBoundingClientRect();
        check(undo.width === 30 && undo.height === 36 && Math.abs(redo.left - undo.right - 2) < 1,
          "History controls should have a 2px gap and keep their touch targets");
        check(Math.abs(toolbar.right - last.right - 4) < 1,
          "The toolbar did not distribute the spare width before Help");
        view.contentEl.style.width = "720px";
        await until(() => more.hidden && inRow(button("Select multiple nodes")),
          "More did not disappear once all groups fit");
        view.contentEl.style.width = width;
        await until(() => inRow(more), "More did not return at phone width");
        const menuEntry = await hold(title(view, "branch"), "Move node");
        const labels = [...menuEntry.closest(".menu").querySelectorAll(".menu-item")].map(el => el.textContent.trim());
        const order = ["Move node", "Add child", "Add sibling", "Cut", "Copy"].map(label => labels.indexOf(label));
        check(order.every((index, i) => index >= 0 && (!i || index > order[i - 1])), "Node actions are out of order: " + labels.join(", "));
        key(document.activeElement, "Escape");
        for (const [action, text] of [["Add child", "Mobile child"], ["Add sibling above", "Above"], ["Add sibling below", "Below"]]) {
          title(view, "branch").click();
          key(title(view, "branch"), "F2");
          const previous = document.activeElement;
          check(previous.matches(".nmm-inline-edit"), "Could not open the origin editor");
          previous.value = "Branch " + text;
          const down = touch(button(action), "pointerdown", ...center(button(action)));
          check(down === false && document.activeElement === previous, "Toolbar pointer down blurred the origin editor");
          previous.blur();
          touch(button(action), "pointerup", ...center(button(action)));
          button(action).click();
          const input = await until(() => {
            const editor = view.tree.querySelector(".nmm-inline-edit");
            return editor !== previous && editor;
          }, "No new editor after " + action);
          check(input === document.activeElement && within(input, view.canvas) && !view.tree.querySelector(".nmm-touch-edit"),
            "The new editor is offscreen or has an extra toolbar");
          input.value = text;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const bounds = view.canvas.getBoundingClientRect();
          touch(view.canvas, "pointerdown", bounds.left + 4, bounds.top + 4);
          touch(view.canvas, "pointerup", bounds.left + 4, bounds.top + 4);
          await view.pending;
        }
        const source = await read();
        check(/- Above\r?\n- Branch Below \^branch\r?\n  - Mobile child\r?\n  - Existing child \^child\r?\n- Below/.test(source),
          "The toolbar did not save the edited text and add the child and siblings: " + source);
        const text = title(view, "branch").querySelector(".nmm-node-text");
        await until(() => text.textContent.trim() === "Branch Below", "Node text did not render");
        for (let tap = 0; tap < 2; tap++) {
          touch(text, "pointerdown", ...center(text));
          touch(text, "pointerup", ...center(text));
        }
        check(document.activeElement?.matches(".nmm-inline-edit"), "A double tap on text did not open the editor");
        document.activeElement.blur();
        const placeholder = title(view, "placeholder").querySelector(".nmm-node-text");
        await until(() => placeholder.textContent.trim() === "New node", "Placeholder did not render");
        const [x, y] = center(placeholder);
        const caretRangeFromPoint = document.caretRangeFromPoint;
        document.caretRangeFromPoint = () => ({ startContainer: placeholder.querySelector("p").firstChild, startOffset: 4 });
        try {
          for (let tap = 0; tap < 2; tap++) {
            touch(placeholder, "pointerdown", x, y);
            touch(placeholder, "pointerup", x, y);
          }
          const input = document.activeElement;
          check(input?.value === "New node" && input.selectionStart === 0 && input.selectionEnd === input.value.length,
            "Double tapping a placeholder did not select all its text");
          input.blur();
        } finally {
          document.caretRangeFromPoint = caretRangeFromPoint;
        }
      } finally {
        nativeBar?.remove();
        win.matchMedia = matchMedia;
        style.remove();
        await tab.setViewState({ type: "empty", active: true });
      }
    },

    async "Touch pan, pinch, and cancellation do not produce a long press"() {
      const { view, read } = await open("touch camera", "# Root\n\n- Node ^node\n");
      const canvas = view.canvas;
      check(canvas.dataset.ignoreSwipe === "true", "The canvas did not opt out of Obsidian swipe actions");
      const [x, y] = center(canvas);
      const before = { ...view.pan };
      touch(canvas, "pointerdown", x, y);
      const beforeTransform = view.stage.style.transform;
      touch(canvas, "pointermove", x + 20, y + 15);
      const frame = view.touchCameraFrame;
      touch(canvas, "pointermove", x + 40, y + 25);
      check(frame && view.touchCameraFrame === frame && view.stage.style.transform === beforeTransform,
        "Touch pan did not coalesce camera writes");
      touch(canvas, "pointerup", x + 40, y + 25);
      check(view.pan.x === before.x + 40 && view.pan.y === before.y + 25 &&
        view.stage.style.transform !== beforeTransform && !view.touchCameraFrame,
        "Touch pan did not apply the final position on release");
      const zoom = view.zoom;
      touch(canvas, "pointerdown", x, y);
      touch(canvas, "pointerdown", x + 50, y, 2);
      const nativeTouch = new Event("touchstart", { bubbles: true, cancelable: true });
      Object.defineProperty(nativeTouch, "touches", { value: [{ target: canvas }, { target: view.stage }] });
      check(!canvas.dispatchEvent(nativeTouch), "An active map pinch allowed native touch magnification");
      for (const type of ["gesturestart", "gesturechange"]) {
        const nativeGesture = new Event(type, { bubbles: true, cancelable: true });
        check(!canvas.dispatchEvent(nativeGesture), "An active map pinch allowed " + type);
      }
      touch(canvas, "pointermove", x + 75, y, 2);
      touch(canvas, "pointerup", x + 75, y, 2);
      touch(canvas, "pointerup", x, y);
      check(Math.abs(view.zoom - zoom * 1.5) < .001, "Pinch did not zoom the canvas");
      touch(canvas, "pointerdown", x, y);
      touch(canvas, "pointerdown", x + 50, y, 2);
      const camera = view.applyCamera;
      let updates = 0;
      view.applyCamera = function (...args) {
        updates++;
        return camera.apply(this, args);
      };
      try {
        touch(canvas, "pointermove", x, y, 2);
        const minimum = view.zoom;
        const frame = view.touchCameraFrame;
        check(minimum === .2 && frame && updates === 0 && [view.pan.x, view.pan.y].every(Number.isFinite),
          "Pinch at coincident touch points did not clamp and queue a camera update");
        touch(canvas, "pointermove", x, y, 2);
        check(view.zoom === minimum && view.touchCameraFrame === frame, "A stationary pinch changed the queued frame");
        touch(canvas, "pointermove", x + 5, y, 2);
        check(view.zoom > minimum && view.touchCameraFrame === frame && updates === 0,
          "Spreading coincident touches did not coalesce the new zoom into the queued frame");
      } finally {
        view.applyCamera = camera;
        touch(canvas, "pointerup", x + 5, y, 2);
        touch(canvas, "pointerup", x, y);
      }
      touch(canvas, "pointerdown", x, y);
      touch(canvas, "pointercancel", x, y);
      await new Promise(resolve => setTimeout(resolve, 560));
      check(!document.querySelector(".menu-item") && await read() === "# Root\n\n- Node ^node\n",
        "A canceled touch opened a menu or changed the note");
      (await hold(canvas, "Recenter map")).click();
    },

    async "Hold, connect, move, and multi-select nodes on touch"() {
      const { view, read } = await open("touch branches", "# Root ^root\n\n- Start ^start\n- End ^end\n- Move ^move\n");
      (await hold(title(view, "start"), "Add arrow")).click();
      check(!view.touchCancel.hidden && view.touchHint.textContent.includes("Tap another node"), "No arrow mode feedback");
      view.touchCancel.click();
      check(!view.arrowOrigin && !(await read()).includes("mindmap-arrows"), "Cancel wrote an arrow");
      (await hold(title(view, "start"), "Add arrow")).click();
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
      check(view.dropPreview?.placement === "child" && view.svg.querySelector(".nmm-drop-child"), "No touch drop guide");
      touch(view.canvas, "pointerup", x, y);
      await view.pending;
      check((await read()).includes("- End ^end\n  - Move ^move") && view.touchCancel.hidden, "Touch drop did not save the branch");

      (await hold(view.canvas, "Select multiple nodes")).click();
      title(view, "start").click();
      title(view, "end").click();
      check(view.selected.size >= 2, "Touch selection did not accumulate");
      check(!view.selectionActions.parentElement.hidden && view.selectionActions.textContent.includes("selected"),
        "Touch selection did not show its actions");
      view.selectionActions.click();
      check((await menuItem("Add boundary")).querySelector("svg") &&
        (await menuItem("Summarize selection")).querySelector("svg"), "Selection actions did not have relation icons");
      key(document.activeElement, "Escape");
      (await hold(view.canvas, "Finish selecting")).click();
      check(view.touchCancel.hidden && view.selected.size >= 2, "Finishing lost the touch selection");
    },
    async "Copy and cut only selected nodes and paste them as children"() {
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
      shortcut("target", "v");
      await view.pending;
      const single = view.doc.resolve("target").children[0];
      check(single.text === "Branch" && !single.children.length && single.tables[0]?.rows[1][0] === "Value",
        "Copy included an unselected child or omitted the selected node's table");
      key(title(view, "target"), "z", { ctrlKey: true });
      await view.pending;
      const selectBoth = () => {
        title(view, "branch").click();
        title(view, "leaf").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      };
      selectBoth();
      key(title(view, "leaf"), "c", { ctrlKey: true });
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
      check(!view.doc.resolve("branch") && view.doc.resolve("leaf")?.parent === view.doc.roots[0],
        "Cut removed or misplaced the unselected child");
      key(title(view, "target"), "z", { ctrlKey: true });
      await view.pending;
      check(await read() === source, "Undo did not restore the cut node and its relations");
      selectBoth();
      key(title(view, "leaf"), "x", { ctrlKey: true });
      await view.pending;
      check(!view.doc.resolve("branch") && !view.doc.resolve("leaf"), "Cut left one of the selected nodes");
      const rect = title(view, "target").getBoundingClientRect();
      clickContext(title(view, "target"), rect.x, rect.y);
      (await menuItem("Paste")).click();
      await view.pending;
      check(view.doc.resolve("branch")?.parent === view.doc.resolve("target") &&
        view.doc.arrows.some(arrow => arrow.source === "branch" && arrow.target === "leaf"),
      "Pasting the cut branch did not restore its IDs and internal arrow");
    },

    async "Show fold on hover, add on selection, and only the count when collapsed"() {
      const source = "# Root\n\n- Branch ^branch\n  - Child ^child\n    - Grandchild\n- Other ^other\n";
      const { view, read } = await open("node actions", source);
      const branch = () => card(view, "branch");
      const button = label => branch().querySelector('.nmm-node-actions button[aria-label="' + label + '"]');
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
      await until(() => document.activeElement?.matches(".nmm-inline-edit"), "The new child did not receive focus");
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
      check(card(view, "summary").classList.contains("nmm-selected"), "The clicked summary was not highlighted");
      view.toggleFold(view.doc.resolve("branch"));
      check(card(view, "summary").classList.contains("nmm-selected"), "The summary lost selection on rerender");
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

    async "Summarize selected branches with their descendants and a single brace"() {
      const source = "# Root ^root\n\n- A ^a\n  - A1\n    - A2\n- B ^b\n  - B1\n  - B2\n- Outside ^outside\n";
      const { view, read } = await open("summary branch coverage", source);
      view.selected = new Set([view.doc.resolve("a"), view.doc.resolve("b")]);
      view.updateSelection();
      clickContext(view.canvas, ...center(view.canvas));
      (await menuItem("Summarize selection")).click();
      await until(() => view.svg.querySelector(".nmm-bracket"), "The summary brace did not appear");
      const relation = view.doc.summaries[0];
      check(relation.members.join(",") === "a,b" && (await read()).includes("  - A1\n    - A2"),
        "The summary should store only selected branch roots");
      const leaf = view.doc.nodes.find(node => node.text === "A2");
      const leafBox = view.box(view.cards.get(leaf));
      const braces = view.svg.querySelectorAll(".nmm-bracket");
      const brace = braces[0].getBBox();
      check(braces.length === 1 && brace.x + brace.width >= leafBox.right + 12 &&
        !view.svg.querySelector(".nmm-summary-member"), "The brace omitted a descendant or drew extra member lines");
      const editor = view.canvas.querySelector(".nmm-inline-edit");
      if (editor) key(editor, "Escape");
      view.toggleFold(view.doc.resolve("a"));
      check(view.svg.querySelector(".nmm-bracket") && card(view, relation.target), "Folding a member branch hid the summary");
    },

    async "Select folded descendants with the pill for copy, cut, and summarize"() {
      const source = "# Root ^root\n\n- Branch ^branch\n  - First ^first\n    - Nested ^nested\n  - Second ^second\n- Destination ^destination\n";
      const { view, read } = await open("folded selection", source);
      view.toggleFold(view.doc.resolve("branch"));
      const branch = card(view, "branch");
      const pill = branch.querySelector(".nmm-fold");
      const canvas = view.canvas;
      const marquee = element => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const capture = canvas.setPointerCapture;
        canvas.setPointerCapture = () => {};
        try {
          for (const [type, x, y] of [["pointerdown", left + 1, top - 1], ["pointerup", right - 1, bottom + 1]]) {
            canvas.dispatchEvent(new PointerEvent(type, {
              button: 0, pointerId: 11, clientX: x, clientY: y, bubbles: true, cancelable: true,
            }));
          }
        } finally { canvas.setPointerCapture = capture; }
      };
      marquee(branch);
      check([...view.selected].map(node => node.id).join(",") === "branch" &&
        !pill.classList.contains("nmm-fold-selected"), "Selecting the card also selected its hidden descendants");
      marquee(pill);
      check([...view.selected].map(node => node.id).join(",") === "first,nested,second" &&
        pill.classList.contains("nmm-fold-selected") && !branch.classList.contains("nmm-selected"),
      "The pill did not independently select its hidden descendants");
      key(canvas, "c", { ctrlKey: true });
      await view.pasteNodes(view.doc, view.doc.resolve("destination"));
      check(view.doc.resolve("destination").children.map(node => node.text).join(",") === "First,Second" &&
        view.doc.resolve("destination").children[0].children[0]?.text === "Nested", "Copy lost folded nodes or their relationships");
      key(canvas, "z", { ctrlKey: true });
      await view.pending;
      if (!view.collapsed.has("branch")) view.toggleFold(view.doc.resolve("branch"));
      marquee(card(view, "branch").querySelector(".nmm-fold"));
      await view.summarizeSelection(view.doc, [...view.selected]);
      check(view.doc.summaries.some(entry => entry.members?.join(",") === "first,nested,second"),
        "The summary omitted folded members");
      // End title editing before undoing the summary.
      const editor = view.canvas.querySelector(".nmm-inline-edit");
      if (editor) key(editor, "Escape");
      key(canvas, "z", { ctrlKey: true });
      await view.pending;
      check(await read() === source, "Undo did not restore the fixture");
      if (!view.collapsed.has("branch")) view.toggleFold(view.doc.resolve("branch"));
      marquee(card(view, "branch").querySelector(".nmm-fold"));
      key(canvas, "x", { ctrlKey: true });
      await view.pending;
      check(view.doc.resolve("branch") && !view.doc.resolve("first") && !view.doc.resolve("second"),
        "Cut did not remove the folded selection alone");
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
      const href = (embed[2] || embed[4]).split("|")[0];
      const attachment = await until(() => app.metadataCache.getFirstLinkpathDest(href, file.path) ||
        app.metadataCache.getFirstLinkpathDest(decodeURIComponent(href), file.path),
        "Obsidian did not index the pasted attachment " + JSON.stringify({ href, created: vault.getFiles().filter(f => !originalFiles.has(f)).map(f => f.name) }));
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

    async "Preview, replace, and remove a single image among mixed embeds"() {
      const path = prefix + "mixed image";
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHioAAAAASUVORK5CYII=", "base64");
      const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
      const first = await vault.createBinary(path + " first.png", bytes);
      const second = await vault.createBinary(path + " second.png", bytes);
      fixtures.push(first, second);
      const embedded = await create("embedded text", "Embedded text.");
      const source = "# Root ^root\n\n- ![[" + embedded.basename + "]] ![[" + first.path + "|40]] ^picture\n  ![[" + second.path + "|60]]\n";
      const { view, read } = await open("mixed embeds", source);
      const images = () => [...card(view, "picture").querySelectorAll(".nmm-image-frame")];
      await until(() => images().length === 2 && images().every(frame => frame.querySelector(".nmm-image-menu")),
        "Mixed embeds did not get two independent image controls");
      const imageControls = () => images().map(frame => Boolean(frame.querySelector(".nmm-image-actions").getClientRects().length));
      const clickImage = index => images()[index].querySelector("img").click();
      card(view, "picture").querySelector(".nmm-title").click();
      check(imageControls().every(visible => !visible), "Selecting the node revealed image controls");
      clickImage(0);
      check(imageControls().join() === "true,false" &&
        images()[0].querySelector(".nmm-image-preview-button svg") &&
        images()[0].querySelector(".nmm-image-handle svg"), "The clicked image did not show its preview and resize icons");
      for (const button of images()[0].querySelectorAll("button")) {
        const box = button.getBoundingClientRect();
        const glyph = button.querySelector(".nmm-image-glyph")?.getBoundingClientRect();
        check(glyph?.width > 0 && glyph.left >= box.left && glyph.right <= box.right &&
          glyph.top >= box.top && glyph.bottom <= box.bottom &&
          Math.abs(glyph.left + glyph.right - box.left - box.right) < 1 &&
          Math.abs(glyph.top + glyph.bottom - box.top - box.bottom) < 1,
          button.title + " icon is not centered inside the button");
      }
      const frame = images()[0];
      const picture = frame.querySelector("img").getBoundingClientRect();
      const handle = frame.querySelector(".nmm-image-handle").getBoundingClientRect();
      const inset = 2 * view.zoom;
      check(Math.abs(picture.right - handle.right - inset) < 1 &&
        Math.abs(picture.bottom - handle.bottom - inset) < 1, "Image resize handle is not anchored to the bottom-right corner");
      clickImage(1);
      check(imageControls().join() === "false,true", "Clicking the second image left controls on the first image");
      card(view, "picture").querySelector(".nmm-title").click();
      check(imageControls().every(visible => !visible), "Clicking the node did not dismiss image controls");
      await view.enterNodeFocus(view.doc.resolve("picture"));
      await until(() => !view.cameraPan, "The presentation camera did not settle");
      const before = view.captureView();
      clickImage(0);
      check(imageControls().join() === "true,false" &&
        !images()[0].querySelector(".nmm-image-handle").getClientRects().length, "Focus did not limit the selected image to preview");
      images()[0].querySelector(".nmm-image-preview-button").click();
      const preview = await until(() => document.querySelector(".nmm-image-preview-modal"), "Focus blocked image preview");
      const image = preview.querySelector("img");
      await until(() => image.naturalWidth, "The preview did not load the image");
      const width = image.getBoundingClientRect().width;
      preview.querySelector('[aria-label="Zoom in"]').click();
      check(image.getBoundingClientRect().width > width, "The preview did not zoom");
      preview.querySelector(".modal-close-button, .modal-header-button").click();
      check(view.pan.x === before.pan.x && view.pan.y === before.pan.y && view.zoom === before.zoom &&
        await read() === source, "Preview changed the map or Markdown");
      view.exitFocus();
      clickImage(0);
      const resize = async (target, delta) => {
        const grip = target.querySelector(".nmm-image-handle");
        const [x, y] = center(grip);
        grip.setPointerCapture = () => {};
        for (const type of ["pointerdown", "pointermove", "pointerup"]) {
          grip.dispatchEvent(new PointerEvent(type, {
            button: 0, pointerId: 19, clientX: x + (type === "pointerdown" ? 0 : delta * view.zoom),
            clientY: y, bubbles: true, cancelable: true,
          }));
        }
        await view.pending;
        await until(() => !target.isConnected && images().length === 2, "Resizing did not render new image controls");
        check(imageControls().join() === "true,false", "Resizing did not keep the same image selected");
      };
      await resize(images()[0], 12);
      check((await read()).includes(first.path + "|52]]"), "First drag did not save the new size");
      await resize(images()[0], -12);
      check(await read() === source, "Second drag did not restore the original size");
      images()[0].querySelector(".nmm-image-menu").click();
      (await menuItem("Replace image")).click();
      const search = await until(() => document.querySelector(".prompt input"), "The replacement picker did not open");
      search.value = second.basename;
      search.dispatchEvent(new Event("input", { bubbles: true }));
      const choice = await until(() => [...document.querySelectorAll(".suggestion-item")]
        .find(el => el.textContent === second.path), "The replacement image was missing");
      choice.click();
      await view.pending;
      const embeds = () => view.doc.imageEmbeds(view.doc.resolve("picture")).slice(1);
      check(embeds().length === 2 && embeds()[0].label.endsWith("|40") &&
        app.metadataCache.getFirstLinkpathDest(decodeURIComponent(embeds()[0].target), view.file.path) === second &&
        embeds()[1].text === "![[" + second.path + "|60]]",
        "Replacing one image changed the other image or lost its width");
      await until(() => images().length === 2 && images().every(frame => frame.querySelector(".nmm-image-menu")),
        "The replaced images did not get new controls");
      clickImage(1);
      images()[1].querySelector(".nmm-image-menu").click();
      (await menuItem("Remove image")).click();
      await view.pending;
      check(!(await read()).includes("|60]]") && (await read()).includes("|40") &&
        vault.getFileByPath(second.path) === second, "Remove changed the wrong embed or removed the shared attachment");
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
      if (!view.collapsed.has(find("Branch").id ?? find("Branch").line)) view.toggleFold(find("Branch"));
      view.focusNode(find("Target"));
      await until(() => view.cards.get(find("Target")).querySelector(".nmm-node-text")?.textContent === "Target",
        "The target title did not finish rendering");
      // Fit the fixture even when the test vault has a wide native sidebar.
      const zoom = Math.min(1.25, (view.canvas.clientWidth - 150) / view.tree.offsetWidth);
      view.setZoom(zoom);
      view.recenter();
      const camera = JSON.stringify([view.pan, view.zoom]);
      const switchToMarkdown = async line => {
        view.toolbar.querySelector(".nmm-markdown-button").click();
        return await until(() => tab.view.editor?.getCursor().line === line && tab.view.editor,
          "Markdown did not open at line " + line);
      };
      const editor = await switchToMarkdown(5);
      editor.replaceRange("- New\n", { line: 2, ch: 0 });
      editor.setCursor({ line: 6, ch: 4 });
      await plugin.open(file);
      view = tab.view;
      check([...view.selected][0]?.text === "Target" && !view.cards.has(find("Hidden")) &&
        JSON.stringify([view.pan, view.zoom]) === camera, "Returning selected " + [...view.selected][0]?.text +
        ", hidden node visible: " + view.cards.has(find("Hidden")) + ", camera: " + JSON.stringify([view.pan, view.zoom]) + " vs " + camera);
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
      check(view.pan.y !== far.y && view.zoom === JSON.parse(camera)[1] && target.top >= canvas.top &&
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
          view.svg.querySelector(child ? ".nmm-drop-child" : ".nmm-drop-sibling"), "Unexpected drop preview for " + placement);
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

    async "Drag selected branches together as siblings and undo in one step"() {
      const source = "# Root ^root\n\n- A ^a\n  - A1 ^a1\n- Target ^target\n- B ^b\n";
      const { view, read } = await open("drag selected branches", source);
      title(view, "a").click();
      for (const id of ["a1", "b"]) {
        title(view, id).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      }
      const dataTransfer = new DataTransfer();
      const send = (element, type, clientX, clientY) => element.dispatchEvent(new DragEvent(type, {
        dataTransfer, clientX, clientY, bubbles: true, cancelable: true,
      }));
      const grip = title(view, "a1");
      send(grip, "dragstart", ...center(grip));
      send(view.canvas, "dragover", ...center(card(view, "b")));
      check(!view.dropPreview, "A moving branch was offered as a drop target");
      const target = card(view, "target").getBoundingClientRect();
      const x = (target.left + target.right) / 2;
      send(view.canvas, "dragover", x, target.bottom);
      check(view.dropPreview?.placement === "after" && view.svg.querySelector(".nmm-drop-sibling"),
        "The selection did not get the sibling drop guide");
      send(view.canvas, "drop", x, target.bottom);
      await view.pending;
      await until(() => [...view.selected].map(node => node.id).join() === "a,b", "Moved roots did not stay selected");
      check(view.doc.resolve("root").children.map(node => node.id).join() === "target,a,b" &&
        view.doc.resolve("a1").parent.id === "a" && view.undoStack.length === 1,
        "The selected branches were reordered, flattened, or saved individually");
      key(view.canvas, "z", { ctrlKey: true });
      await view.pending;
      check(await read() === source, "One undo did not restore the exact Markdown");
    },

    async "Move selected branches as children through the touch menu"() {
      const source = "# Root ^root\n\n- A ^a\n- B ^b\n- Target ^target\n";
      const { view, read } = await open("touch group drag", source);
      view.touchUI = true;
      title(view, "a").click();
      title(view, "b").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      (await hold(title(view, "a"), "Move selected branches")).click();
      const [x, y] = center(card(view, "target"));
      touch(view.canvas, "pointerdown", x - 45, y);
      touch(view.canvas, "pointermove", x, y);
      check(view.dropPreview?.placement === "child", "Touch selection did not get a child drop guide");
      touch(view.canvas, "pointerup", x, y);
      await view.pending;
      check((await read()).includes("- Target ^target\n  - A ^a\n  - B ^b") &&
        view.undoStack.length === 1 && view.touchCancel.hidden, "Touch drop did not move both branches in one edit");
      view.touchUI = false;
    },

    async "Return a desktop drag to its original node or cancel with Escape"() {
      const source = "# Root ^root\n\n- Move ^move\n- Target ^target\n";
      const { view, read } = await open("return desktop drag", source);
      const grip = title(view, "move");
      const origin = card(view, "move");
      const target = card(view, "target");
      const bounds = origin.getBoundingClientRect();
      const returnPoint = [bounds.right + 2, (bounds.top + bounds.bottom) / 2];
      const undoCount = view.undoStack.length;
      const dataTransfer = new DataTransfer();
      const send = (element, type, [clientX, clientY]) => element.dispatchEvent(new DragEvent(type, {
        dataTransfer, clientX, clientY, bubbles: true, cancelable: true,
      }));
      send(grip, "dragstart", center(grip));
      send(view.canvas, "dragover", center(target));
      check(view.dropPreview?.placement === "child" && !origin.classList.contains("nmm-drop-return"), "A normal target did not show a child drop");
      send(view.canvas, "dragover", returnPoint);
      check(view.dropPreview?.placement === "return" && origin.classList.contains("nmm-drop-return") &&
        !view.svg.querySelector(".nmm-drop-guide"),
        "Returning near the source did not replace the drop guide with a cancellation hint");
      send(view.canvas, "drop", returnPoint);
      check(!origin.classList.contains("nmm-drop-return") && !view.moving, "Drop left the dashed outline or a drag active");
      send(grip, "dragstart", center(grip));
      send(view.canvas, "dragover", center(target));
      key(grip, "Escape");
      send(view.canvas, "drop", center(target));
      await view.pending;
      check(!view.moving && !view.svg.querySelector(".nmm-drop-guide") &&
        view.undoStack.length === undoCount && await read() === source, "A canceled drag changed Markdown or edit history");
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
          view.svg.querySelector(".nmm-drop-sibling"), "Missing sibling guide for " + placement);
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
        view.svg.querySelector(".nmm-drop-sibling"), "Missing paragraph sibling insertion guide");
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
      await until(() => title(view, "work").textContent.includes("A long title"), "Title did not finish rendering");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const original = card(view, "work").getBoundingClientRect();
      key(title(view, "work"), "F2");
      const input = title(view, "work").querySelector("textarea");
      input.value = "Short title";
      input.dispatchEvent(new Event("input"));
      const edited = card(view, "work").getBoundingClientRect();
      check(["x", "y", "width"].every(key => Math.abs(original[key] - edited[key]) <= 1),
        "The card moved or resized in width while editing: " + JSON.stringify({ before: original.toJSON(), after: edited.toJSON() }));
      key(input, "Tab");
      await view.pending;
      await until(() => document.activeElement?.matches(".nmm-inline-edit") &&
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
      check(nodes.join(",") === "Overview,First paragraph with **bold** and $x^2$.,Second paragraph.,Work,Child,Details,> [!note] Callout,````markdown\n- ````\n# Example only\n````,Keep",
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

    async "Render a heading, prose, and standalone table as separate cards"() {
      const source = "# Heading ^heading\n\nBody. ^body\n\n| Name |\n| --- |\n| Alpha |\n";
      const { view, read } = await open("standalone table", source);
      const heading = card(view, "heading");
      const body = card(view, "body");
      const grid = view.tree.querySelector(".nmm-table");
      const table = grid?.closest(".nmm-card");
      check(table && table !== heading && table !== body, "The table was rendered inside another card");
      const branch = nodeCard => nodeCard.closest(".nmm-branch");
      check(branch(body).nextElementSibling === branch(table) &&
        branch(table).parentElement.closest(".nmm-branch") === branch(heading),
      "The prose and table are not ordered sibling nodes under the heading");
      check(await read() === source, "Opening the map rewrote the Markdown");

      clickContext(heading, ...center(heading));
      (await menuItem("Add content")).click();
      (await menuItem("Add table")).click();
      await view.pending;
      const current = view.doc.resolve("heading");
      const added = view.cards.get(current.children.at(-1));
      check(added?.querySelector(".nmm-table") && current.children.map(node => node.text).join(",") === "Body.,Table,Table",
        "The new table was not added after the existing content");
      check(added.contains(document.activeElement), "The new table did not receive edit focus");
    },

    async "Mobile overview reduces detail while keeping card and connector geometry"() {
      const source = "# Root ^root\n\n| Column |\n| --- |\n| Value |\n";
      const { view, read } = await open("mobile overview", source);
      const table = view.canvas.querySelector(".nmm-table-wrap");
      const cell = table.querySelector(".nmm-cell");
      const root = card(view, "root");
      const image = root.querySelector(".nmm-node-text").createEl("img", {
        attr: { width: "40", height: "30", alt: "" },
      });
      view.touchUI = true;
      view.setZoom(.31);
      const cardSize = [root.offsetWidth, root.offsetHeight, table.offsetWidth, table.offsetHeight];
      const paths = [...view.svg.querySelectorAll("path")].map(path => path.getAttribute("d"));
      check(paths.length > 1, "The fixture did not produce a connector");
      view.setZoom(.20);
      check(view.canvas.classList.contains("nmm-mobile-overview") &&
        [table, cell, image].every(element => getComputedStyle(element).visibility === "hidden"),
        "Mobile overview did not hide heavy content");
      check(JSON.stringify([root.offsetWidth, root.offsetHeight, table.offsetWidth, table.offsetHeight]) ===
        JSON.stringify(cardSize) && JSON.stringify([...view.svg.querySelectorAll("path")].map(path => path.getAttribute("d"))) ===
        JSON.stringify(paths), "Mobile overview changed layout or connector geometry");
      const bounds = root.getBoundingClientRect();
      const transform = view.stage.style.transform;
      const [x, y] = center(view.canvas);
      touch(view.canvas, "pointerdown", x, y);
      touch(view.canvas, "pointermove", x + 41, y + 27);
      touch(view.canvas, "pointerup", x + 41, y + 27);
      const moved = root.getBoundingClientRect();
      check(view.stage.style.transform === transform && Math.abs(moved.left - bounds.left - 41) < 1 &&
        Math.abs(moved.top - bounds.top - 27) < 1, "Overview pan changed the scale transform or moved by the wrong distance");
      view.setZoom(.31);
      check(view.stage.style.left === "0px" && view.stage.style.top === "0px",
        "Fixed overview offsets persisted after zooming in");
      check([table, cell, image].every(element => getComputedStyle(element).visibility === "visible"),
        "Zooming in did not restore full detail");
      view.touchUI = false;
      view.setZoom(.20);
      check(getComputedStyle(cell).visibility === "visible" && await read() === source,
        "Mobile overview affected desktop rendering or Markdown");
    },

    async "Open external Markdown links from nodes and table cells"() {
      const url = "https://example.com/mindmap";
      const { view } = await open("external links", "# Root\n\n- [Web page](" + url + ") ^web\n\n" +
        "| Link |\n| --- |\n| [Table link](" + url + "#table) |\n");
      const links = await until(() => {
        const items = [...view.canvas.querySelectorAll("a.external-link")];
        return items.length === 2 && items;
      }, "External links did not render");
      const owner = view.canvas.ownerDocument.defaultView;
      const openWindow = owner.open;
      const opened = [];
      try {
        owner.open = href => { opened.push(href); };
        for (const link of links) {
          const click = new MouseEvent("click", { bubbles: true, cancelable: true });
          link.dispatchEvent(click);
          check(click.defaultPrevented, "The external link was not handled by the map");
        }
        check(opened.join(" ") === url + " " + url + "#table", "The URLs were not passed to Obsidian's window opener");
      } finally {
        owner.open = openWindow;
      }
    },

    async "Keep a narrow table under a long node title from widening and shrinking"() {
      const text = "A long node title above a narrow table ".repeat(4).trim();
      const { view } = await open("stable narrow table", "# Root\n\n- " + text + "\n\n  | A | B |\n  | --- | --- |\n  | C | D |\n");
      const scroll = view.canvas.querySelector(".nmm-table-scroll");
      const grid = scroll.querySelector("table");
      const tableCard = scroll.closest(".nmm-card");
      await until(() => tableCard.querySelector(".nmm-node-text")?.textContent.includes(text), "The long title did not render");
      for (let frame = 0; frame < 8; frame++) {
        await new Promise(requestAnimationFrame);
        check(tableCard.offsetWidth === 550 && grid.offsetWidth === scroll.clientWidth,
          "The narrow table changed the card width even though it already fit");
      }
    },

    async "Fit a four-column table with a long horizontal scrollbar thumb"() {
      const { view } = await open("fit wide table", "# Root\n\n| One | Two | Three | Four |\n| --- | --- | --- | --- |\n| A | B | C | D |\n");
      const scroll = view.canvas.querySelector(".nmm-table-scroll");
      const grid = scroll.querySelector("table");
      const tableCard = scroll.closest(".nmm-card");
      grid.style.width = "575px";
      await until(() => tableCard.offsetWidth > 550 && scroll.scrollWidth === scroll.clientWidth,
        "A slightly wide table did not fit in its card");
      const fitted = tableCard.offsetWidth;
      view.setZoom(.5);
      check(tableCard.offsetWidth === fitted && scroll.scrollWidth === scroll.clientWidth,
        "Zoom changed the table layout or scrollbar");
      grid.style.width = "750px";
      await until(() => tableCard.offsetWidth === 550 && scroll.scrollWidth > scroll.clientWidth,
        "A much wider four-column table did not keep horizontal scrolling");
    },

    async "Fit a table with only a little vertical overflow"() {
      const { view } = await open("fit table", "# Root\n\n| Column |\n| --- |\n| Value |\n");
      const scroll = view.canvas.querySelector(".nmm-table-scroll");
      const grid = scroll.querySelector("table");
      const limit = scroll.ownerDocument.defaultView.innerHeight / 2;
      grid.style.height = limit * 1.18 + "px";
      await until(() => scroll.clientHeight > limit && scroll.scrollHeight === scroll.clientHeight,
        "A table just over half the window height did not fit in its card");
      grid.style.height = limit * 1.3 + "px";
      await until(() => Math.abs(scroll.clientHeight - limit) < 2 && scroll.scrollHeight > scroll.clientHeight,
        "A substantially taller table did not return to the scrolling height limit");
    },

    async "Preview a late-rendered diagram with independent inline zoom"() {
      const source = "# Root ^root\n\n- Diagram ^diagram\n";
      const { view, read } = await open("late embedded diagram", source);
      const rendered = card(view, "diagram").querySelector(".nmm-node-text");
      await until(() => !view.focusTextReady.has(rendered), "The node did not finish rendering");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 320 180");
      svg.setAttribute("width", "320");
      svg.setAttribute("height", "180");
      rendered.append(svg);
      const frame = await until(() => svg.closest(".nmm-embed-frame"), "The rendered diagram did not get its controls");
      const controls = frame.querySelector(".nmm-image-actions");
      check(!controls.getClientRects().length, "An unselected embed showed inline controls");
      svg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      check(controls.getClientRects().length > 0, "Clicking the embed did not reveal its controls");
      const width = svg.getBoundingClientRect().width;
      const mapZoom = view.zoom;
      controls.querySelector('[aria-label="Zoom in"]').click();
      check(svg.getBoundingClientRect().width > width && view.zoom === mapZoom, "Inline zoom affected the map or failed to scale the diagram");
      controls.querySelector('[aria-label="Zoom out"]').click();
      check(Math.abs(svg.getBoundingClientRect().width - width) < 1, "Zooming back changed the natural display size");
      controls.querySelector(".nmm-preview-button").click();
      try {
        check(view.contentPreview?.contentEl.querySelector(".nmm-preview-content > svg") &&
          frame.contains(svg), "Full-screen preview moved or failed to copy the rendered graphic");
      } finally {
        view.contentPreview?.close();
      }
      check(await read() === source, "Previewing the embed changed Markdown");
    },

    async "Open and zoom full-screen block previews without changing the map"() {
      const code = "```js\nconsole.log('Preview');\n```";
      const diagram = "```mermaid\ngraph LR\nA[Start] --> B[Finish]\n```";
      const headers = Array.from({ length: 16 }, (_, i) => "Column " + i);
      const row = cells => "| " + cells.join(" | ") + " |";
      const source = ["# Root", "", code, "", diagram, "", row(headers),
        row(headers.map(() => "---")),
        ...Array.from({ length: 35 }, (_, i) => row(headers.map((_, j) => "Value " + i + "-" + j))), ""].join("\n");
      const { view, read } = await open("full screen previews", source);
      const show = async (label, selector) => {
        const button = await until(() => view.canvas.querySelector('[aria-label="' + label + '"]'), "Missing " + label);
        const controls = button.parentElement;
        const content = controls.nextElementSibling;
        check(Math.abs(button.getBoundingClientRect().right - controls.getBoundingClientRect().right) < 1 &&
          controls.getBoundingClientRect().bottom <= content.getBoundingClientRect().top,
          label + " was not anchored above its content on the right");
        button.click();
        return await until(() => document.querySelector(".nmm-full-preview-modal " + selector), label + " did not render");
      };
      const close = async () => {
        const modal = document.querySelector(".nmm-full-preview-modal");
        modal.style.setProperty("--safe-area-inset-top", "52px");
        modal.style.setProperty("--safe-area-inset-right", "34px");
        const button = modal.querySelector('[aria-label="Close preview"]');
        await until(() => {
          const box = button.getBoundingClientRect(), bounds = modal.getBoundingClientRect();
          const [x, y] = center(button);
          return box.top >= bounds.top + 51 && box.right <= bounds.right - 33 &&
            box.width >= 43.5 && box.height >= 43.5 && button.contains(document.elementFromPoint(x, y));
        }, "The full-screen close button was not tappable inside the safe area");
        button.click();
        check(!modal.isConnected, "The full-screen close button did not dismiss the preview");
      };
      const zoomIn = () => document.querySelector('.nmm-full-preview-modal [aria-label="Zoom in"]').click();
      const codeBlock = await show("Full-screen code preview", "pre code");
      const before = codeBlock.getBoundingClientRect().height;
      zoomIn();
      check(codeBlock.getBoundingClientRect().height > before, "The code preview did not zoom");
      await close();
      const mermaidButton = await until(() =>
        view.canvas.querySelector('[aria-label="Full-screen mermaid diagram preview"]'), "Missing Mermaid preview button");
      const embedded = mermaidButton.closest(".nmm-card").querySelector(".mermaid");
      check(embedded?.querySelector("svg") && !embedded.querySelector("button") &&
        getComputedStyle(embedded.querySelector("svg")).touchAction === "auto", "Mermaid kept its own map controls or gesture restrictions");
      const diagramSvg = await show("Full-screen mermaid diagram preview", ".mermaid svg");
      const diagramViewport = diagramSvg.closest(".nmm-preview-viewport");
      diagramViewport.style.maxWidth = "145px";
      for (let i = 0; i < 3; i++) zoomIn();
      check(getComputedStyle(diagramSvg).touchAction === "auto" &&
        !diagramSvg.parentElement.querySelector("button") && diagramViewport.scrollWidth > diagramViewport.clientWidth,
        "Mermaid did not expose its full width to the shared scrolling viewport");
      diagramViewport.scrollLeft = diagramViewport.scrollWidth;
      check(diagramViewport.scrollLeft > 0, "The Mermaid viewport could not scroll horizontally");
      await close();

      const table = await show("Full-screen table preview", ".nmm-table");
      const viewport = table.closest(".nmm-preview-viewport");
      for (let i = 0; i < 4; i++) zoomIn();
      const corner = table.querySelector("thead th"), first = table.querySelector("tbody td");
      const x = viewport.getBoundingClientRect().left, y = viewport.getBoundingClientRect().top;
      viewport.scrollTo(0, 0);
      viewport.setPointerCapture = () => {};
      viewport.hasPointerCapture = () => true;
      viewport.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", pointerId: 1, button: 0 }));
      viewport.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", pointerId: 1, movementX: -100, movementY: -100 }));
      check(viewport.scrollLeft > 0 && viewport.scrollTop > 0 &&
        Math.abs(corner.getBoundingClientRect().top - y) < 3 &&
        Math.abs(first.getBoundingClientRect().left - x) < 3, "Full-screen table headers did not stay frozen while zoomed");
      await close();
      check(await read() === source, "A preview changed the source note");
    },

    async "Scroll a large table while keeping its first row and column frozen"() {
      const columns = Array.from({ length: 12 }, (_, i) => "Column " + (i + 1));
      const row = cells => "| " + cells.join(" | ") + " |";
      const source = ["# Root", "", row(columns), row(columns.map(() => "---")),
        ...Array.from({ length: 30 }, (_, i) => row(columns.map((_, j) => "Value " + i + "-" + j))), ""].join("\n");
      const { view, read } = await open("scroll table", source);
      const scroll = view.canvas.querySelector(".nmm-table-scroll");
      const header = scroll.querySelector("thead tr");
      const corner = header.cells[0];
      const first = scroll.querySelector("tbody tr").cells[0];
      const last = header.cells[header.cells.length - 1];
      await until(() => last.textContent.includes("Column 12"), "Table text did not render");
      const windowHeight = view.canvas.ownerDocument.defaultView.innerHeight;
      for (const row of scroll.querySelectorAll("tbody tr")) row.style.height = windowHeight / 10 + "px";
      await until(() => Math.abs(parseFloat(getComputedStyle(scroll).maxHeight) - windowHeight * .5) < 1,
        "A tall table did not use the default 50% height cap");
      check(scroll.scrollWidth > scroll.clientWidth && scroll.scrollHeight > scroll.clientHeight,
        "The table did not overflow in both directions");
      const start = scroll.getBoundingClientRect(), lastLeft = last.getBoundingClientRect().left;
      scroll.scrollTop = 90;
      scroll.scrollLeft = 100;
      check(Math.abs(corner.getBoundingClientRect().top - start.top) < 2 &&
        Math.abs(first.getBoundingClientRect().left - start.left) < 2 &&
        last.getBoundingClientRect().left < lastLeft, "The table did not keep the header row and first column frozen");
      const wheel = new WheelEvent("wheel", { deltaY: 25, bubbles: true, cancelable: true });
      first.dispatchEvent(wheel);
      check(!wheel.defaultPrevented && await read() === source, "The canvas intercepted table scrolling or scrolling changed Markdown");
      const toggle = await until(() => {
        const button = scroll.parentElement.querySelector(".nmm-table-size");
        return !button.hidden && button;
      }, "A table with substantial overflow did not offer expansion");
      const tableCard = scroll.closest(".nmm-card");
      const compact = tableCard.offsetWidth;
      check(compact === 550, "A substantially wider table did not use the common card width");
      toggle.click();
      check(tableCard.offsetWidth >= compact && Math.abs(parseFloat(getComputedStyle(scroll).maxHeight) - windowHeight * .86) < 1 &&
        toggle.getAttribute("aria-pressed") === "true", "Expanding did not give the table more space in its card");
      check(scroll.querySelector("thead th") === corner && getComputedStyle(corner).position === "sticky",
        "Expansion replaced or unfroze the table");
      toggle.click();
      check(tableCard.offsetWidth === compact && toggle.getAttribute("aria-pressed") === "false" &&
        await read() === source, "Restoring the table did not return to the original view or changed Markdown");

      const tableNode = [...view.cards].find(([, card]) => card === tableCard)[0];
      await view.enterNodeFocus(tableNode);
      check(!toggle.inert && tableCard.querySelector(".nmm-table-tools").inert,
        "Focus Reading did not leave only the table-size control available");
      toggle.click();
      check(view.nodeFocus.node === tableNode && toggle.getAttribute("aria-pressed") === "true" &&
        getComputedStyle(corner).position === "sticky", "Focus Reading blocked the expansion or lost the table");
      toggle.click();
      check(view.nodeFocus.node === tableNode && tableCard.offsetWidth === compact && await read() === source,
        "Restoring size left Focus Reading or changed Markdown");
      view.exitFocus();
    },

    async "Sort and drag table rows and columns with byte-exact undo"() {
      const source = "# Root\n\n- Data\n\n  | Name | Score | Note |\n  | :--- | ---: | :---: |\n" +
        "  | C | 30 | x\\|y |\n  | A | 10 | red |\n  | B | 20 | blue |\n\n- Neighbor\n\n  | Other |\n  | --- |\n  | keep |\n";
      const { view, read } = await open("table", source);
      const grid = () => view.canvas.querySelector(".nmm-table");
      const names = () => [...grid().tBodies[0].rows].map(row => row.cells[0].textContent.trim()).join(",");
      const firstGrip = grid().querySelector(".nmm-table-grip-row");
      const bounds = firstGrip.getBoundingClientRect();
      check(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === firstGrip,
        "Row grip is covered or outside the canvas");
      grid().tHead.rows[0].cells[1].querySelector(".nmm-sort").click();
      check(names() === "A,B,C" && await read() === source, "View sort changed Markdown or failed to reorder DOM");
      const rows = grid().tBodies[0].rows;
      await drag(rows[0].querySelector(".nmm-table-grip-row"), rows[2].cells[0], "row", "after", view);
      const afterRow = source.replace("  | C | 30 | x\\|y |\n  | A | 10 | red |\n  | B | 20 | blue |",
        "  | B | 20 | blue |\n  | C | 30 | x\\|y |\n  | A | 10 | red |");
      check(names() === "B,C,A" && await read() === afterRow, "Row drop did not save displayed order");
      const header = grid().tHead.rows[0];
      await drag(header.cells[2].querySelector(".nmm-table-grip-column"), header.cells[0], "column", "before", view);
      const afterColumn = afterRow.replace("| Name | Score | Note |\n  | :--- | ---: | :---: |\n" +
        "  | B | 20 | blue |\n  | C | 30 | x\\|y |\n  | A | 10 | red |",
        "| Note | Name | Score |\n  | :---: | :--- | ---: |\n  | blue | B | 20 |\n  | x\\|y | C | 30 |\n  | red | A | 10 |");
      check([...grid().tHead.rows[0].cells].map(cell => cell.querySelector(".nmm-cell").textContent.trim()).join(",") === "Note,Name,Score",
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
      const editor = view.canvas.querySelector(".nmm-inline-edit");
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
      await until(() => !canvas.querySelector(".nmm-inline-edit"), "Canvas click did not end editing");
      const saved = await read();
      check(saved.includes("Claim draft") && saved.includes("Target") && saved.includes("proof"), "Draft or reference missing in Markdown");
      const links = await until(() => {
        const result = card(view, "claim").querySelectorAll("a.internal-link");
        return result.length === 2 && result;
      }, "Saved links did not render");
      const camera = { ...view.pan, zoom: view.zoom };
      links[0].click();
      const pane = view.contentEl.querySelector(".nmm-reference");
      const content = () => pane.querySelector(".nmm-reference-body");
      await until(() => content()?.querySelector("h2")?.textContent === "Target section", "Sidebar did not render the target heading");
      check(!content().textContent.includes("Unrelated text.") && tab.view === view, "Sidebar showed unrelated text or replaced the map");
      const toc = pane.querySelector(".nmm-reference-toc");
      const headings = [...toc.querySelectorAll("button")];
      check(headings.map(button => button.textContent).join(",") === "Evidence,Other section,Target section" &&
        headings[2].getAttribute("aria-current") === "location", "The preview did not outline the referenced note");
      check(!pane.hidden && pane.parentElement === view.canvas.parentElement &&
        pane.querySelector(".nmm-reference-label")?.textContent === "Reference preview" &&
        !workspace.getLeavesOfType("notmindmap-reference").length, "The preview is not inside the mind map");
      headings[1].click();
      await until(() => content()?.querySelector("h2")?.textContent === "Other section" &&
        content().textContent.includes("Unrelated text."), "Clicking the reference outline did not show the selected section");
      check(view.zoom === camera.zoom && Math.abs(view.pan.x - camera.x) < 1 &&
        Math.abs(view.pan.y - camera.y) < 1,
        "Sidebar moved the map from " + JSON.stringify(camera) + " to " + JSON.stringify(view.pan));
      links[1].click();
      await until(() => content()?.textContent.trim() === "Evidence text.", "Sidebar did not render the target block");
      const header = pane.querySelector(".nmm-reference-header");
      const divider = header.nextElementSibling;
      check(divider.matches(".nmm-reference-divider") && divider.nextElementSibling === content() &&
        divider.offsetHeight > 0, "The preview regions are missing a visible divider");
      const height = header.offsetHeight + content().offsetHeight;
      check(height > 0 && Math.abs(header.offsetHeight / height - .3) < .02 &&
        getComputedStyle(header.querySelector(".nmm-reference-outline")).overflowY === "auto" && getComputedStyle(content()).overflowY === "auto",
      "The sidebar does not have independently scrollable 30/70 regions");
      const [x, y] = center(divider);
      divider.setPointerCapture = () => {};
      for (const [type, cy] of [["pointerdown", y], ["pointermove", y + height * .2], ["lostpointercapture", y]]) {
        divider.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 14, clientX: x, clientY: cy }));
      }
      check(divider.getAttribute("aria-valuenow") === "50" && Math.abs(header.offsetHeight / height - .5) < .02,
        "Dragging the divider did not resize the preview");
      const currentOutline = pane.querySelector(".nmm-reference-toc");
      const outlineEntries = [...currentOutline.children];
      for (let i = 0; i < 30; i++) currentOutline.append(...outlineEntries.map(entry => entry.cloneNode(true)));
      const outline = header.querySelector(".nmm-reference-outline");
      check(outline.scrollHeight > outline.clientHeight && Math.abs(header.offsetHeight / height - .5) < .02,
        "A long outline expanded the header instead of scrolling");
      const widthHandle = pane.querySelector(".nmm-reference-width-handle");
      if (widthHandle.offsetWidth) {
        const width = pane.parentElement.clientWidth;
        check(Math.abs(pane.offsetWidth / width - .46) < .02, "The preview did not start at 46% width");
        const [left, top] = center(widthHandle);
        widthHandle.setPointerCapture = () => {};
        for (const [type, cx] of [["pointerdown", left], ["pointermove", left - width * .1], ["lostpointercapture", left]]) {
          widthHandle.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 15, clientX: cx, clientY: top }));
        }
        check(Math.abs(pane.offsetWidth / width - .56) < .02, "Dragging the left handle did not widen the preview");
      }
      title(view, "claim").click();
      check(pane.hidden, "Clicking a node did not dismiss the preview");
      links[0].click();
      await until(() => !pane.hidden && content()?.querySelector("h2"), "The preview did not reopen");
      const secondTab = workspace.getLeaf("tab");
      try {
        const secondFile = await create("second map", "# Second\n\n- [[" + reference.basename + "#Other section]] ^second\n");
        await secondTab.setViewState({ type: "notmindmap", state: { file: secondFile.path }, active: true });
        await workspace.revealLeaf(secondTab);
        const second = secondTab.view;
        (await until(() => title(second, "second").querySelector("a.internal-link"), "Second map link did not render")).click();
        await until(() => second.contentEl.querySelector(".nmm-reference-body h2")?.textContent === "Other section",
          "The second map did not open its own reference");
        await workspace.revealLeaf(tab);
        check(!pane.hidden && content()?.querySelector("h2")?.textContent === "Target section" &&
          pane.querySelector(".nmm-reference-divider").getAttribute("aria-valuenow") === "50",
        "Switching maps lost the first map's reference or its split size");
      } finally {
        secondTab.detach();
      }
      await view.openMarkdown();
      check(tab.view.getViewType() === "markdown" && pane.hidden, "The reference pane stayed open after leaving the mind map");
    },

    async "Navigate from a reference preview to its node"() {
      const reference = await create("preview destination", "# Root\n\n## First\n\nA passage. ^proof\n\n## Second\n\nAnother passage.\n");
      await until(() => app.metadataCache.getFileCache(reference)?.blocks?.proof, "Reference destination was not indexed");
      const { view } = await open("preview navigation", "# Source\n");
      const panel = view.reference.panel;
      const actions = () => [...panel.querySelectorAll(".nmm-reference-actions button")];
      const original = new Set(workspace.getLeavesOfType("notmindmap"));
      try {
        await view.reference.showReference(reference, "#Missing");
        const [locate] = actions();
        check(actions().map(button => button.getAttribute("aria-label")).join(",") === "Go to node,Close preview" &&
          actions().every(button => button.querySelector("svg")) && locate.disabled,
          "Preview actions were misordered or a missing reference was still navigable");
        panel.querySelector(".nmm-reference-toc button:last-child").click();
        check(!locate.disabled, "Choosing a valid heading did not enable Go to node");
        locate.click();
        const destination = await until(() => workspace.getLeavesOfType("notmindmap")
          .find(leaf => leaf.view.file === reference && [...leaf.view.selected].some(node => node.text === "Second")),
          "Go to node did not select the heading shown in preview");
        await view.reference.showReference(reference, "#^proof");
        actions()[0].click();
        await until(() => destination.view.selected.has(destination.view.doc.resolve("proof")), "The exact block was not selected");
        check(workspace.getLeavesOfType("notmindmap").filter(leaf => leaf.view.file === reference).length === 1,
          "Go to node duplicated an existing mind map");
        await view.reference.showReference(reference, "");
        actions()[0].click();
        await until(() => destination.view.selected.has(destination.view.doc.roots[0]), "The note root was not selected");
      } finally {
        for (const leaf of workspace.getLeavesOfType("notmindmap")) if (!original.has(leaf)) leaf.detach();
      }
    },

    async "Collapse all remembers every nested branch and Expand all restores the map"() {
      const source = [
        "---", "mindmap-arrows:", '  - "branch -> leaf"',
        "mindmap-summaries:", '  - "root -> summary"', "---", "# Root ^root", "",
        "- Branch ^branch", "  - Nested", "    - Leaf ^leaf", "- Summary ^summary", "  - Detail ^detail", "",
      ].join("\n");
      const { view, read } = await open("fold all", source);
      const visible = text => [...view.canvas.querySelectorAll(".nmm-title")].some(el => el.textContent === text);
      const fold = id => card(view, id)?.querySelector(".nmm-fold");
      const choose = async label => {
        const rect = view.canvas.getBoundingClientRect();
        clickContext(view.canvas, rect.x + 10, rect.y + 10);
        (await menuItem(label)).click();
      };

      await choose("Collapse all");
      check(fold("root")?.textContent === "3" && !visible("Branch") && !view.svg.querySelector(".nmm-arrow-hit"),
        "Collapsing all did not hide the root's ordinary descendants and weak arrow");
      check(visible("Summary") && view.svg.querySelector(".nmm-bracket") && fold("summary") && !visible("Detail"),
        "Collapsing all lost the summary or left its details open");
      fold("root").click();
      check(fold("branch")?.textContent === "2" && !visible("Nested"), "The child branch was not folded");
      fold("branch").click();
      check(visible("Nested") && !visible("Leaf") && view.canvas.querySelector('[aria-label="Show 1 hidden nodes"]'),
        "The nested node without a block ID was not folded");

      (await hold(view.canvas, "Expand all")).click();
      check(visible("Leaf") && visible("Detail") && !view.canvas.querySelector(".nmm-fold") &&
        view.svg.querySelector(".nmm-arrow-hit"), "Expanding all did not restore all branches and the weak arrow");
      check(await read() === source, "Bulk folding changed Markdown");
    },

    async "Recover the map after folding or an external edit leaves the viewport empty"() {
      const source = "# Root ^root\n\n- Branch ^branch\n  - Leaf ^leaf\n";
      const { view, read, file } = await open("recover viewport", source);
      const intersects = id => {
        const rect = card(view, id)?.getBoundingClientRect();
        const canvas = view.canvas.getBoundingClientRect();
        return rect && rect.left < canvas.right && rect.right > canvas.left &&
          rect.top < canvas.bottom && rect.bottom > canvas.top;
      };
      const showAtLeftEdge = id => {
        view.stopCameraPan();
        view.cameraAnchor = null;
        const canvas = view.canvas.getBoundingClientRect();
        const rect = card(view, id).getBoundingClientRect();
        view.pan.x += canvas.left + 8 - rect.left;
        view.applyCamera();
      };

      const zoom = view.zoom;
      showAtLeftEdge("leaf");
      check(intersects("leaf") && !intersects("root"), "The fixture did not pan away from the root");
      title(view, "leaf").focus({ preventScroll: true });
      view.collapseAllButton.click();
      await until(() => !view.cameraPan && intersects("root"), "Collapse all left the map offscreen");
      check(!card(view, "leaf") && view.zoom === zoom && await read() === source,
        "Recovery changed the fold, zoom, or Markdown");

      const rootPosition = card(view, "root").getBoundingClientRect();
      view.expandAllButton.click();
      const expandedPosition = card(view, "root").getBoundingClientRect();
      check(!view.cameraPan && Math.abs(rootPosition.left - expandedPosition.left) < 1 &&
        Math.abs(rootPosition.top - expandedPosition.top) < 1, "Expanding a visible map displaced its anchor");

      showAtLeftEdge("leaf");
      title(view, "leaf").focus({ preventScroll: true });
      await vault.modify(file, "# Root ^root\n");
      await until(() => !card(view, "leaf") && !view.cameraPan && intersects("root"),
        "Removing the last visible node left the map offscreen");
    },

    async "Expand to a chosen level from the toolbar and canvas menu"() {
      const source = "# Root\n\n" + Array.from({ length: 6 }, (_, index) =>
        "  ".repeat(index) + "- Level " + (index + 2) + " ^depth-" + (index + 2)).join("\n") + "\n";
      const { view, read } = await open("expand to level", source);
      const choose = async level => {
        const option = await menuItem("Level " + level);
        const options = [...option.closest(".menu").querySelectorAll(".menu-item")].map(item => item.textContent.trim());
        check(JSON.stringify(options) === JSON.stringify(["Level 1", "Level 2", "Level 3", "Level 4", "Level 5", "Level 6"]),
          "The level menu did not offer levels 1 through 6");
        option.click();
      };

      view.expandLevelButton.click();
      await choose(3);
      check(card(view, "depth-3")?.querySelector(".nmm-fold") && !card(view, "depth-4"),
        "Choosing level 3 should fold level 3 and hide its descendants");
      clickContext(view.canvas, ...center(view.canvas));
      (await menuItem("Expand to level")).click();
      await choose(6);
      check(card(view, "depth-6")?.querySelector(".nmm-fold") && !card(view, "depth-7"),
        "Choosing level 6 should expand the earlier folds and stop at level 6");
      view.expandAllButton.click();
      check(card(view, "depth-7") && await read() === source, "Expand All should still open every level without editing Markdown");
    },

    async "Drag either weak arrow endpoint and cancel by dropping on the canvas"() {
      const source = ["---", "mindmap-arrows:", '  - {from: start, to: end, label: Follow-up}', "---", "# Root", "",
        "- Start ^start", "- End ^end", "- Other start ^other-start", "- Other end", ""].join("\n");
      const { view, read } = await open("arrow endpoints", source);
      const arrow = () => [...view.arrowPaths.values()][0];
      const dragEnd = async (endpoint, destination, pointerType) => {
        arrow().hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const handle = arrow().handles.find(el => el.dataset.endpoint === endpoint);
        check(getComputedStyle(handle).visibility === "visible", "Selecting the arrow did not show its endpoint handle");
        const [x, y] = center(handle);
        const hit = document.elementFromPoint(x, y);
        check(hit === handle, `Arrow handle at ${x}, ${y} hit ${hit?.getAttribute("class")}`);
        const send = (element, type, [clientX, clientY]) => element.dispatchEvent(new PointerEvent(type, {
          clientX, clientY, pointerType, pointerId: 1, bubbles: true, cancelable: true,
        }));
        send(handle, "pointerdown", [x, y]);
        send(view.canvas, "pointermove", destination);
        check(view.arrowOverlay.querySelector(".nmm-drag")?.getAttribute("d"), "Missing endpoint drag preview");
        send(view.canvas, "pointerup", destination);
        await view.pending;
        check(!view.arrowOverlay.querySelector(".nmm-drag"), "The drag preview survived release");
      };

      await dragEnd("source", center(title(view, "other-start")), "mouse");
      check(arrow().relation.source === "other-start" && arrow().relation.target === "end", "The start did not move");
      const otherEnd = view.doc.nodes.find(node => node.text === "Other end");
      await dragEnd("target", center(view.cards.get(otherEnd).querySelector(".nmm-title")), "touch");
      const { relation } = arrow();
      const saved = await read();
      check(relation.source === "other-start" && /^nmm-/.test(relation.target) && relation.label === "Follow-up" &&
        saved.includes("- Other end ^" + relation.target), "The end or label was not saved to Markdown");
      const { left, top } = view.canvas.getBoundingClientRect();
      await dragEnd("target", [left + 5, top + 5], "mouse");
      check(await read() === saved, "Releasing an endpoint on empty canvas changed the note");
    },

    async "Fold and re-expand weak arrows in both layering modes"() {
      const source = [
        "---", "mindmap-arrows:", '  - "start -> leaf"', '  - {from: branch, to: leaf, label: Follow-up}',
        "mindmap-summaries:", '  - "branch -> summary"', "---", "# Root", "",
        "- Start ^start", "- Branch ^branch", "  - Leaf ^leaf", "  - Summary ^summary", "",
      ].join("\n");
      const { view, read } = await open("arrow layering", source);
      const label = () => view.canvas.querySelector(".nmm-arrow-label");
      const hits = () => view.canvas.querySelectorAll(".nmm-arrow-hit").length;
      const labeled = () => view.arrowPaths.get("branch leaf");
      const point = (element, type, relatedTarget = null) =>
        element.dispatchEvent(new PointerEvent(type, { relatedTarget }));
      const fold = async () => {
        const rect = title(view, "branch").getBoundingClientRect();
        clickContext(title(view, "branch"), rect.x, rect.y);
        (await menuItem("Collapse branch")).click();
        check(!card(view, "leaf") && hits() === 0 && !label(), "Folded endpoint still has an arrow");
        check(view.svg.querySelector(".nmm-bracket") && view.canvas.querySelector(".nmm-fold"), "Fold lost branch summary or count");
        view.canvas.querySelector(".nmm-fold").click();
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
      (await menuItem("Arrows on top")).click();
      check(getComputedStyle(label()).display !== "none" && Number(getComputedStyle(view.arrowOverlay).zIndex) >
        Number(getComputedStyle(card(view, "branch")).zIndex), "Top mode did not raise the arrow layer");
      await fold();
      check(getComputedStyle(label()).display !== "none" && await read() === source, "Top view state was lost or written into Markdown");
    },
  };

  try {
    check(plugin, "NotMindmap must be enabled in the test vault.");
    for (const [name, run] of Object.entries(cases)) {
      const start = performance.now();
      await run();
      results.push("PASS " + name + " (" + Math.round(performance.now() - start) + " ms)");
    }
    return results.join("\n") + "\nNOTMINDMAP_UI_PASS";
  } catch (error) {
    return [...results, "FAIL " + (error.stack || error.message)].join("\n");
  } finally {
    if (modal?.isConnected) key(modal, "Escape");
    tab.detach();
    if (previous?.parent) workspace.setActiveLeaf(previous, { focus: true });
    for (const file of fixtures) if (vault.getFileByPath(file.path) === file) await vault.trash(file, true);
  }
})()
