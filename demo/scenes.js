// Runs in Obsidian. These scenarios use the same controls as the regression suite.
globalThis.nmmDemoScenes = (() => {
  const { center, clickContext, until, menuItem } = ui;
  const card = (view, id) => view.cards.get(view.doc.resolve(id));
  const button = (scope, label) => scope.querySelector(`[aria-label="${label}"]`);
  const expect = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  const editLabel = (selector, text, verify) => [
    [28, async (_view, _click, type) => {
      const input = await until(() => document.querySelector(selector), "Label editor did not open");
      type(input, text);
    }],
    [39, async (view, click) => {
      const input = document.querySelector(selector);
      await click(input.form.querySelector('button[type="submit"]'));
      await view.pending;
      await until(() => !input.isConnected, "Label editor stayed open");
      expect(verify(view, text), "The edited label did not render");
      expect((await app.vault.read(view.file)).includes(text), "The edited label was not saved in Markdown");
    }],
  ];

  return {
    markers: {
      frames: 50,
      height: 420,
      setup(view) {
        const style = view.contentEl.createEl("style");
        style.textContent = ".menu { z-index: 1000 !important; }";
      },
      steps: [
        [4, async (view, click) => {
          const node = card(view, "priority").querySelector(".nmm-title");
          clickContext(node, ...center(node));
          await click(await menuItem("Markers…"));
        }],
        [12, async (view, click) => {
          await click(button(document, "\uD83D\uDD34 Highest"));
          await view.pending;
          expect(card(view, "priority").querySelector(".nmm-node-markers button"), "Priority corner icon did not appear");
        }],
        [22, async (view, click) => {
          await click(card(view, "priority").querySelector(".nmm-node-markers button"));
          expect(document.querySelector('.nmm-marker-menu-choices button[aria-pressed="true"]'),
            "Current marker was not highlighted");
        }],
        [31, async (view, click) => {
          await click(button(document, "\uD83D\uDD35 Lowest"));
          await view.pending;
          expect(view.doc.resolve("priority").text.startsWith("\uD83D\uDD35"), "Replacement did not reach Markdown");
        }],
        [38, async (view, click) => {
          const node = card(view, "progress").querySelector(".nmm-title");
          clickContext(node, ...center(node));
          await click(await menuItem("Markers…"));
        }],
        [43, async (view, click) => {
          await click(button(document, "\uD83C\uDF13 Half complete"));
          await view.pending;
          expect(card(view, "progress").querySelector(".nmm-node-markers button"), "Progress corner icon did not appear");
        }],
      ],
    },

    "focus-selection": {
      frames: 50,
      setup(view) {
        view.setFoldDepth(Infinity);
        view.recenter();
        const style = view.contentEl.createEl("style");
        style.textContent = ".menu { z-index: 1000 !important; }";
      },
      steps: [
        [3, async (view, click) => click(button(view.toolbar, "Focus"))],
        [10, async (view, click) => {
          await click(await menuItem("Focus Selection"));
          expect(view.selectionFocus, "Focus Selection did not open");
        }],
        [17, async (view, click) => {
          await click(card(view, "first").querySelector(".nmm-title"));
          expect(view.focusLight.selection.paths.has(card(view, "first")), "The first selection path did not light up");
        }],
        [28, async (view, click) => {
          await click(card(view, "second").querySelector(".nmm-title"), { shiftKey: true });
          expect(view.selected.size === 2 && view.focusLight.selection.paths.has(card(view, "second")),
            "Adding a second selection did not light both paths");
        }],
        [42, async (view, click) => {
          await click(button(view.toolbar, "Exit Focus"));
          expect(!view.selectionFocus, "Focus Selection did not exit");
        }],
      ],
    },

    focus: {
      frames: 50,
      async setup(view) {
        button(view.toolbar, "Focus").click();
        (await menuItem("Focus Reading")).click();
        await until(() => view.nodeFocus?.node.id === "root", "Spotlight did not open");
      },
      steps: [
        [8, async (view, click) => {
          await click(button(view.focusNavigation, "First child"));
          expect(view.nodeFocus?.node.id === "child", "Spotlight did not move to the first child");
        }],
        [20, async (view, click) => {
          await click(button(view.focusNavigation, "First child"));
          expect(view.nodeFocus?.node.id === "ancestors", "Spotlight did not reveal the ancestor path");
        }],
        [32, async (view, click) => {
          await click(button(view.focusNavigation, "Next sibling"));
          expect(view.nodeFocus?.node.id === "navigate", "Spotlight did not move to the next sibling");
        }],
        [43, async (view, click) => {
          await click(card(view, "child").querySelector(".nmm-title"));
          expect(view.nodeFocus?.node.id === "child", "Clicking a lit ancestor did not return to it");
        }],
      ],
    },
    summaries: {
      frames: 30,
      setup(view) {
        card(view, "branch").dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
      },
      steps: [[12, async (view, click) => {
        await click(card(view, "branch").querySelector(".nmm-hover-fold"));
        expect(!card(view, "detail") &&
          view.svg.querySelector(".nmm-bracket") && card(view, "takeaway"),
        "The summary did not stay visible after folding");
      }]],
    },
    "cross-links": {
      frames: 50,
      async setup(view) {
        expect(!view.arrowPaths.size, "The clip must start without a cross-link");
      },
      steps: [
        [4, async (view) => {
          const source = card(view, "source").querySelector(".nmm-title");
          clickContext(source, ...center(source));
          await menuItem("Add arrow");
        }],
        [8, async (_view, click) => click(await menuItem("Add arrow"))],
        [14, async (view, click) => {
          await click(card(view, "target").querySelector(".nmm-title"));
          await view.pending;
          expect(view.arrowPaths.size === 1, "Creating the cross-link did not render one arrow");
          expect((await app.vault.read(view.file)).includes("source -> target"), "The cross-link was not saved in Markdown");
        }],
        [22, async (view, click) => {
          const { hit } = [...view.arrowPaths.values()][0];
          const at = hit.getPointAtLength(hit.getTotalLength() * .4).matrixTransform(hit.getScreenCTM());
          clickContext(hit, at.x, at.y);
          await click(await menuItem("Add label"));
          const input = await until(() => document.querySelector('[aria-label="Arrow label"]'), "Arrow label editor did not open");
          expect(view.canvas.contains(input), "Arrow labels must edit inside the map");
        }],
        ...editLabel('[aria-label="Arrow label"]', "Links across branches", (view, text) =>
          [...view.arrowPaths.values()][0].label?.textContent === text),
      ],
    },
    boundaries: {
      frames: 50,
      setup(view) {
        expect(!view.stage.querySelector(".nmm-boundary-frame"), "The clip must start without a boundary");
      },
      steps: [
        [4, async (view, click) => click(card(view, "first").querySelector(".nmm-title"))],
        [9, async (view) => {
          card(view, "second").querySelector(".nmm-title").dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
          expect(view.selected.size === 2, "The two boundary members were not selected");
        }],
        [13, async (view, click) => {
          const at = center(card(view, "second"));
          clickContext(view.canvas, ...at);
          await click(await menuItem("Add boundary"));
          await view.pending;
          const frame = view.stage.querySelector(".nmm-boundary-frame");
          expect(frame && getComputedStyle(frame).strokeDasharray !== "none", "Creating the dashed boundary failed");
          expect(!view.stage.querySelector(".nmm-boundary-label"), "A new boundary should start without a label");
          expect((await app.vault.read(view.file)).includes('members: ["first","second"]'), "The boundary members were not saved in Markdown");
        }],
        [21, async (view) => {
          view.stage.querySelector(".nmm-boundary-frame").dispatchEvent(new MouseEvent("click", { bubbles: true }));
        }],
        [24, async (view, click) => click(view.stage.querySelector(".nmm-boundary-edit:not([hidden])"))],
        ...editLabel('[aria-label="Boundary label"]', "Groups these two nodes", (view, text) =>
          view.stage.querySelector(".nmm-boundary-label")?.textContent === text),
      ],
    },
    tables: {
      frames: 30,
      steps: [[12, async (view, click) => {
        const table = view.canvas.querySelector(".nmm-table");
        const file = view.file;
        const before = await app.vault.read(file);
        await click(table.tHead.rows[0].cells[1].querySelector(".nmm-sort"));
        const values = [...table.tBodies[0].rows].map(row => row.cells[1].textContent.trim());
        expect(values.join(",") === "1,2,3" && await app.vault.read(file) === before,
          "Preview sort did not reorder the table while preserving Markdown");
      }]],
    },
    "reference-preview": {
      frames: 32,
      async setup(view) {
        const link = await until(() => card(view, "reference").querySelector("a.internal-link"),
          "Reference did not render");
        await until(() => app.metadataCache.getFirstLinkpathDest("Linked note", view.file.path),
          "Reference target was not indexed");
        expect(link.textContent === "Click to preview", "Unexpected reference link");
        view.setZoom(.8);
        view.recenter();
        view.pan.x -= 142;
        view.applyCamera();
      },
      height: 480,
      steps: [[12, async (view, click) => {
        await click(view.canvas.querySelector("a.internal-link"));
        await until(() => view.contentEl.querySelector(".nmm-reference-toc button"), "Reference preview did not open");
        expect(view.contentEl.querySelector(".nmm-reference-body").textContent.includes("Read a linked note while keeping the mind map open"),
          "The linked note did not render in the preview");
      }]],
    },
  };
})();
