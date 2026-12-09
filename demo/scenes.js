// Runs in Obsidian. These scenarios use the same controls as the regression suite.
globalThis.nmmDemoScenes = (() => {
  const { center, clickContext, until, menuItem } = ui;
  const card = (view, id) => view.cards.get(view.doc.resolve(id));
  const button = (scope, label) => scope.querySelector(`[aria-label="${label}"]`);
  const expect = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  const editLabel = (selector, text, verify) => [
    [10, async (_view, _click, type) => {
      const input = await until(() => document.querySelector(selector), "Label editor did not open");
      type(input, text);
    }],
    [14, async (view, click) => {
      const input = document.querySelector(selector);
      await click(input.form.querySelector('button[type="submit"]'));
      await view.pending;
      await until(() => !input.isConnected, "Label editor stayed open");
      expect(verify(view, text), "The edited label did not render");
      expect((await app.vault.read(view.file)).includes(text), "The edited label was not saved in Markdown");
    }],
  ];

  return {
    focus: {
      async setup(view) {
        button(view.toolbar, "Focus").click();
        (await menuItem("Focus Node")).click();
        await until(() => view.nodeFocus?.node.id === "root", "Spotlight did not open");
      },
      steps: [[4, async (view, click) => {
        await click(button(view.focusNavigation, "First child"));
        expect(view.nodeFocus?.node.id === "child", "Spotlight did not move to the first child");
      }]],
    },
    summaries: {
      setup(view) {
        card(view, "branch").dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
      },
      steps: [[6, async (view, click) => {
        await click(card(view, "branch").querySelector(".nmm-hover-fold"));
        expect(!card(view, "detail") &&
          view.svg.querySelector(".nmm-bracket") && card(view, "takeaway"),
        "The summary did not stay visible after folding");
      }]],
    },
    "cross-links": {
      async setup(view) {
        expect(!view.arrowPaths.size, "The clip must start without a cross-link");
        const source = card(view, "source").querySelector(".nmm-title");
        clickContext(source, ...center(source));
        await menuItem("Add arrow");
      },
      steps: [
        [1, async (_view, click) => click(await menuItem("Add arrow"))],
        [4, async (view, click) => {
          await click(card(view, "target").querySelector(".nmm-title"));
          await view.pending;
          expect(view.arrowPaths.size === 1, "Creating the cross-link did not render one arrow");
          expect((await app.vault.read(view.file)).includes("source -> target"), "The cross-link was not saved in Markdown");
        }],
        [7, async (view, click) => {
          const { hit } = [...view.arrowPaths.values()][0];
          const at = hit.getPointAtLength(hit.getTotalLength() * .4).matrixTransform(hit.getScreenCTM());
          clickContext(hit, at.x, at.y);
          await click(await menuItem("Add label"));
          const input = await until(() => document.querySelector('[aria-label="Arrow label"]'), "Arrow label editor did not open");
          // Keep the real modal above the recorder's fixed capture surface.
          input.closest(".modal-container").style.zIndex = "2147483645";
        }],
        ...editLabel('[aria-label="Arrow label"]', "Links across branches", (view, text) =>
          [...view.arrowPaths.values()][0].label?.textContent === text),
      ],
    },
    boundaries: {
      setup(view) {
        expect(!view.stage.querySelector(".nmm-boundary-frame"), "The clip must start without a boundary");
      },
      steps: [
        [1, async (view, click) => {
          for (const id of ["first", "second"]) {
            card(view, id).querySelector(".nmm-title").dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
          }
          expect(view.selected.size === 2, "The two boundary members were not selected");
          const at = center(card(view, "second"));
          clickContext(view.canvas, ...at);
          await click(await menuItem("Add boundary"));
          await view.pending;
          const frame = view.stage.querySelector(".nmm-boundary-frame");
          expect(frame && getComputedStyle(frame).strokeDasharray !== "none", "Creating the dashed boundary failed");
          expect(!view.stage.querySelector(".nmm-boundary-label"), "A new boundary should start without a label");
          expect((await app.vault.read(view.file)).includes('members: ["first","second"]'), "The boundary members were not saved in Markdown");
        }],
        [6, async (view) => {
          view.stage.querySelector(".nmm-boundary-frame").dispatchEvent(new MouseEvent("click", { bubbles: true }));
        }],
        [7, async (view, click) => click(view.stage.querySelector(".nmm-boundary-edit:not([hidden])"))],
        ...editLabel('[aria-label="Boundary label"]', "Groups these two nodes", (view, text) =>
          view.stage.querySelector(".nmm-boundary-label")?.textContent === text),
      ],
    },
    tables: {
      steps: [[6, async (view, click) => {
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
      steps: [[6, async (view, click) => {
        await click(view.canvas.querySelector("a.internal-link"));
        await until(() => view.contentEl.querySelector(".nmm-reference-toc button"), "Reference preview did not open");
        expect(view.contentEl.querySelector(".nmm-reference-body").textContent.includes("Read a linked note while keeping the mind map open"),
          "The linked note did not render in the preview");
      }]],
    },
  };
})();
