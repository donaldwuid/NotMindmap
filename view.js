"use strict";

const { FileView, Notice, Plugin, PluginSettingTab, Setting, MarkdownRenderer, Component, Modal, SuggestModal, Menu, Platform, parseLinktext, parseYaml, resolveSubpath, addIcon, setIcon, getLanguage } = require("obsidian");

function openExternalMarkdownLink(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  const link = event.target.closest("a.external-link[href]");
  if (!link) return;
  const href = link.getAttribute("href");
  if (!/^(https?:|mailto:|tel:)/i.test(href)) return;
  event.preventDefault();
  event.stopPropagation();
  // Obsidian routes window.open from its WebView to the system link handler.
  link.ownerDocument.defaultView.open(href);
}
const { MARKERS, Document, ARROWS, SUMMARIES, cellText, commonAncestor, boundaryComponents, selectionRoots } = require("./markdown");

const { LOCALES, t, setLanguage, localize, refreshLanguage } = require("./i18n");
const easySpeech = require("./vendor/easy-speech.cjs");

const VIEW = "notmindmap";
const REFERENCE_VIEW = "notmindmap-reference";
const SVG = "http://www.w3.org/2000/svg";
const HOLD_MS = 500;
const TOUCH_SLOP = 9;
const MAP_ZOOM_BASE = .49;
const DEFAULT_ZOOM_PERCENT = 100;
const DEFAULT_SPEECH_RATE = 1.2;
const ZOOM_PERCENT_OPTIONS = [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150];
const SPEECH_RATE_OPTIONS = [.75, 1, 1.1, 1.2, 1.25, 1.5, 1.75, 2];
const MOBILE_OVERVIEW_ZOOM = .30;
const DOUBLE_TAP_MS = 320;
const FOCUS_KEYS = {
  arrowup: "previous", w: "previous",
  arrowleft: "parent", a: "parent",
  arrowdown: "next", s: "next",
  arrowright: "child", d: "child",
};
const FOCUS_SPEED = .65 * 5 / 3; // Average CSS pixels per millisecond at the current zoom.
const FOCUS_EASING = "cubic-bezier(.333333, 0, .666667, 1)";
const FOCUS_AMBIENT = .10;
const SELECTION_FOCUS_FADE = 150;
const SELECTION_FOCUS_SHADE = .60;
const FOCUS_BEAM_SCALE = .8;
const PREVIEW_TEXT = {
  Embed: { open: "Full-screen embedded content", title: "Embedded content", fit: "Fit embedded content" },
  Image: { title: "Image preview", fit: "Fit image" },
  Table: { open: "Full-screen table preview", title: "Table preview", fit: "Fit table" },
  Code: { open: "Full-screen code preview", title: "Code preview", fit: "Fit code" },
  "Mermaid diagram": { open: "Full-screen mermaid diagram preview", title: "Mermaid diagram preview", fit: "Fit mermaid diagram" },
};
const NEW_NODE_TEXT = "New node";
const ARROW_MODES = {
  bottom: "Arrows below nodes",
  top: "Arrows on top",
};
const markdownReturn = new WeakMap();
const markdownScroll = new WeakMap();
const mapReturn = new WeakMap();
let branchClipboard;
let nextView = 0;
let speechInitialization;
let speakingView;

// Keep the original storage key so captures from 0.8.9 remain exportable.
const DIAGNOSTICS_KEY = "notmindmap.zoom-diagnostics";

function installDiagnostics(plugin) {
  let trace = { enabled: false, events: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(DIAGNOSTICS_KEY));
    if (typeof saved?.enabled === "boolean" && Array.isArray(saved.events)) trace = saved;
  } catch {
    // Storage may be unavailable in this window.
  }
  const run = Date.now();
  const persist = () => {
    try {
      localStorage.setItem(DIAGNOSTICS_KEY, JSON.stringify(trace));
      return true;
    } catch {
      return false;
    }
  };
  const record = (event, details = {}) => {
    if (!trace.enabled) return false;
    trace.events.push({ time: new Date().toISOString(), run, event, ...details });
    if (trace.events.length > 160) trace.events.shift();
    return persist();
  };
  const environment = { version: plugin.manifest.version, mobile: Platform.isMobile };

  plugin.addLocalizedCommand({
    id: "start-diagnostics",
    name: "Start diagnostics",
    callback: () => {
      trace = { enabled: true, events: [] };
      if (record("capture-start", environment)) {
        plugin.app.workspace.getActiveViewOfType(MindMapView)?.traceMap("active-map");
        new Notice(t("NotMindmap diagnostics are recording."));
      } else {
        trace.enabled = false;
        new Notice(t("NotMindmap could not save diagnostics."));
      }
    },
  });
  plugin.addLocalizedCommand({
    id: "export-diagnostics",
    name: "Stop and export diagnostics",
    checkCallback: checking => {
      if (!trace.events.length) return false;
      if (!checking) void exportDiagnostics(plugin.app, trace, record, persist);
      return true;
    },
  });

  record("plugin-loaded", environment);
  plugin.register(() => record("plugin-unloaded"));
  plugin.registerDomEvent(document, "visibilitychange", () => record("visibility", { state: document.visibilityState }));
  plugin.registerDomEvent(window, "pagehide", event => record("page-hide", { persisted: event.persisted }));
  const recordError = (event, error, details, pluginOnly = false) => {
    if (!trace.enabled || !error) return;
    // Keep plugin line numbers only. Error strings and paths may contain note data.
    const site = String(error.stack || "").match(/(?:plugin:notmindmap:|[\\/]notmindmap[\\/]main\.js:)(\d+:\d+)/)?.[1];
    if (!site && pluginOnly) return;
    record(event, { ...details, site: site ?? null });
  };
  plugin.registerDomEvent(window, "error", event => recordError("script-error", event.error, undefined, true));
  plugin.registerDomEvent(window, "unhandledrejection", event => recordError("unhandled-rejection", event.reason, undefined, true));
  return { get enabled() { return trace.enabled; }, record, recordError };
}

async function exportDiagnostics(app, trace, record, persist) {
  if (trace.enabled) {
    record("capture-stop");
    trace.enabled = false;
    persist();
  }
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const events = trace.events.map(event => JSON.stringify(event)).join("\n");
    const fence = String.fromCharCode(96).repeat(3);
    const report = "# NotMindmap diagnostics\n\n" + fence + "\n" + events + "\n" + fence + "\n";
    const file = await app.vault.create("NotMindmap Diagnostics " + stamp + ".md", report);
    await app.workspace.getLeaf("tab").openFile(file);
  } catch {
    new Notice(t("NotMindmap could not open the diagnostics report. Try exporting again."));
  }
}

function preloadSystemVoices() {
  if (!speechInitialization) {
    speechInitialization = easySpeech.init().catch(() => { speechInitialization = null; });
  }
  return speechInitialization;
}

class MindMapView extends FileView {
  constructor(leaf, diagnostics, goToReference, settings) {
    super(leaf);
    this.diagnostics = diagnostics;
    this.goToReference = goToReference;
    this.settings = settings;
    this.navigation = true;
    this.markerId = "nmm-arrow-" + nextView++;
    this.collapsed = new Set();
    this.selected = new Set();
    this.tableSorts = new Map();
    this.expandedTables = new Map();
    this.cards = new Map();
    this.arrowMode = "bottom";
    this.arrowPaths = new Map();
    this.groups = [];
    this.version = 0;
    this.readSequence = 0;
    this.appliedRead = 0;
    this.zoom = this.defaultMapZoom();
    this.pan = { x: 0, y: 0 };
    this.pending = Promise.resolve();
    this.undoStack = [];
    this.redoStack = [];
    this.touchPoints = new Map();
  }

  getViewType() { return VIEW; }
  getDisplayText() { return this.file?.basename || "NotMindmap"; }
  getIcon() { return "git-fork"; }
  canAcceptExtension(extension) { return extension === "md"; }

  traceMap(event, details) {
    if (!this.diagnostics.enabled) return;
    this.diagnostics.record(event, {
      view: this.markerId,
      zoom: +this.zoom.toFixed(3),
      visibleNodes: this.cards.size,
      overview: Boolean(this.canvas?.classList.contains("nmm-mobile-overview")),
      totalNodes: this.doc?.nodes.length ?? 0,
      focus: this.nodeFocus ? "reading" : this.selectionFocus ? "selection" : this.branchFocus ? "branch" : "off",
      ...details,
    });
  }

  tracePan(event) {
    if (!this.diagnostics.enabled) return;
    const viewport = this.canvas.getBoundingClientRect();
    let viewportNodes = 0;
    for (const card of this.cards.values()) {
      const bounds = card.getBoundingClientRect();
      if (bounds.right > viewport.left && bounds.left < viewport.right &&
          bounds.bottom > viewport.top && bounds.top < viewport.bottom) viewportNodes++;
    }
    this.traceMap(event, { viewportNodes });
  }

  async onOpen() {
    this.traceMap("view-open");
    this.contentEl.addClass("nmm");
    this.touchUI = Platform.isMobile || this.contentEl.ownerDocument.defaultView.matchMedia("(pointer: coarse)").matches;
    this.contentEl.classList.toggle("nmm-touch", this.touchUI);
    this.toolbar = this.contentEl.createDiv("nmm-toolbar");
    const markdown = this.button(this.toolbar, this.touchUI ? "← M↓" : "← Markdown", () => this.openMarkdown(), "Back to Markdown");
    markdown.classList.add("nmm-markdown-button");

    const editing = localize(this.toolbar.createDiv({ cls: "nmm-tool-group nmm-history-tools", attr: { role: "group" } }), { "aria-label": "Edit history" });
    this.undoButton = this.toolbarIcon(editing, "undo-2", "Undo", () => this.stepHistory(false));
    this.redoButton = this.toolbarIcon(editing, "redo-2", "Redo", () => this.stepHistory(true));
    this.updateHistoryButtons();

    const nodes = localize(this.toolbar.createDiv({ cls: "nmm-tool-group", attr: { role: "group" } }), { "aria-label": "Add nodes" });
    this.addNodeButtons = [
      ["child", "nmm-add-child", "Add child"],
      ["below", "nmm-add-sibling", "Add sibling below"],
      ["above", "nmm-add-above", "Add sibling above"],
    ].map(([placement, icon, label]) => {
      const button = this.toolbarIcon(nodes, icon, label, () => this.addFromToolbar(placement));
      button.disabled = true;
      button.addEventListener("pointerdown", event => {
        const editor = this.nodeEditor;
        if (event.button !== 0 || !editor?.input.isConnected) return;
        event.preventDefault();
        editor.pendingAdd = true;
        const owner = button.ownerDocument.defaultView;
        const release = next => {
          if (next.pointerId !== event.pointerId) return;
          owner.removeEventListener("pointerup", release, true);
          owner.removeEventListener("pointercancel", release, true);
          // Mobile can deliver blur before its synthesized click.
          owner.setTimeout(() => {
            editor.pendingAdd = false;
            if (editor.input.isConnected && editor.input !== button.ownerDocument.activeElement &&
                !nodes.contains(button.ownerDocument.activeElement)) editor.finish(true);
          }, next.type === "pointercancel" ? 0 : 400);
        };
        owner.addEventListener("pointerup", release, true);
        owner.addEventListener("pointercancel", release, true);
      });
      return button;
    });
    nodes.addEventListener("focusout", event => {
      const editor = this.nodeEditor;
      if (editor?.input.isConnected && !editor.pendingAdd && event.relatedTarget !== editor.input &&
          !nodes.contains(event.relatedTarget)) void editor.finish(true);
    });

    const closeExtra = () => {
      extraToggle.setAttribute("aria-expanded", "false");
      extra.classList.remove("nmm-extra-open");
    };
    const extraToggle = this.toolbarIcon(this.toolbar, "ellipsis", "More map controls", () => {
      const expanded = extraToggle.getAttribute("aria-expanded") !== "true";
      extraToggle.setAttribute("aria-expanded", String(expanded));
      extra.classList.toggle("nmm-extra-open", expanded);
    });
    extraToggle.classList.add("nmm-more-tools");
    extraToggle.setAttribute("aria-expanded", "false");
    const extra = this.toolbar.createDiv("nmm-extra-tools");
    const folding = extra.createDiv({ cls: "nmm-tool-group", attr: { role: "group", "aria-label": t("Folding") } });
    this.collapseAllButton = this.toolbarIcon(folding, "chevrons-down-up", "Collapse all", () => this.setFoldDepth(1));
    const expand = folding.createDiv("nmm-expand-controls");
    this.expandAllButton = this.toolbarIcon(expand, "chevrons-up-down", "Expand all", () => this.setFoldDepth(Infinity));
    this.expandLevelButton = this.toolbarIcon(expand, "chevron-down", "Expand to level…", () =>
      this.showMenuAtButton(this.expandLevelMenu(), this.expandLevelButton));
    this.expandLevelButton.setAttribute("aria-haspopup", "menu");
    this.toolbar.insertBefore(extra, extraToggle);
    const secondary = extra.createDiv("nmm-secondary-tools");

    const search = secondary.createDiv({ cls: "nmm-tool-group", attr: { role: "group", "aria-label": t("Search") } });
    this.toolbarIcon(search, "search", "Find nodes", () => this.findNode());
    this.backButton = this.toolbarIcon(search, "arrow-left", "Back to previous view", () => this.returnFromSearch());
    this.backButton.hidden = true;

    const arrows = secondary.createDiv("nmm-tool-group");
    this.arrowLayerButton = this.toolbarIcon(arrows, "nmm-arrow", "Show arrows on top", () =>
      this.setArrowMode(this.arrowMode === "top" ? "bottom" : "top"));
    this.arrowLayerButton.classList.add("nmm-arrow-layer");
    this.updateArrowLayerButton();

    const focus = secondary.createDiv("nmm-tool-group");
    this.focusButton = this.toolbarIcon(focus, "scan", "Focus", () => {
      if (this.nodeFocus || this.branchReturn || this.selectionFocus) return this.exitFocus();
      const menu = new Menu();
      this.addFocusItems(menu, this.selected.size === 1 ? this.selected.values().next().value : null);
      this.showMenuAtButton(menu, this.focusButton);
    });
    this.updateFocusButton();

    const camera = secondary.createDiv("nmm-tool-group");
    this.toolbarIcon(camera, "locate-fixed", "Recenter map", () => this.recenter());
    const zoom = secondary.createDiv({ cls: "nmm-tool-group nmm-zoom-tools", attr: { role: "group", "aria-label": t("Zoom") } });
    this.button(zoom, "−", () => this.setZoom(this.zoom / 1.15), "Zoom out");
    this.zoomButton = this.button(zoom, "", () => this.setZoom(this.defaultMapZoom()), "Reset zoom");
    this.updateZoomLabel();
    this.button(zoom, "+", () => this.setZoom(this.zoom * 1.15), "Zoom in");
    const help = this.toolbarIcon(this.toolbar, "circle-help", "Cheat sheet", () => this.showCheatSheet());
    help.setAttribute("aria-haspopup", "dialog");
    if (this.touchUI) {
      const selection = secondary.createDiv("nmm-tool-group");
      this.selectModeButton = this.toolbarIcon(selection, "square-dashed", "Select multiple nodes", () => this.toggleTouchSelection());
      this.selectModeButton.setAttribute("aria-pressed", "false");
      secondary.prepend(folding);
      const groups = [...secondary.children];
      const fitToolbar = () => {
        const width = this.toolbar.clientWidth;
        if (!width) return;
        const style = this.toolbar.ownerDocument.defaultView.getComputedStyle(this.toolbar);
        const gap = parseFloat(style.columnGap);
        const available = width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const required = [markdown, editing, nodes, help].reduce((sum, el) => sum + el.getBoundingClientRect().width, 3 * gap);
        const groupWidths = groups.map(el => el.getBoundingClientRect().width + gap);
        const allFit = required + groupWidths.reduce((sum, w) => sum + w, 0) <= available;
        extraToggle.hidden = allFit;
        if (allFit) closeExtra();
        let used = required + (allFit ? 0 : extraToggle.getBoundingClientRect().width + gap);
        let count = 0;
        // Keep the longest prefix of groups that fits beside the primary controls.
        while (count < groups.length && used + groupWidths[count] <= available) {
          used += groupWidths[count++];
        }
        for (let i = groups.length - 1; i >= count; i--) {
          if (groups[i].parentElement !== secondary) secondary.prepend(groups[i]);
        }
        for (let i = 0; i < count; i++) {
          if (groups[i].parentElement !== this.toolbar) this.toolbar.insertBefore(groups[i], extra);
        }
      };
      const toolbarObserver = new ResizeObserver(fitToolbar);
      for (const el of [this.toolbar, markdown, editing, nodes, help, ...groups]) toolbarObserver.observe(el);
      this.register(() => toolbarObserver.disconnect());
      fitToolbar();
    }
    this.status = this.toolbar.createSpan("nmm-status");
    this.status.setAttribute("role", "status");
    const layout = this.contentEl.createDiv("nmm-map-layout");
    this.canvas = layout.createDiv({ cls: "nmm-canvas", attr: { "data-ignore-swipe": "true" } });
    const reference = layout.createEl("aside", { cls: "nmm-reference", attr: { hidden: true, "aria-label": t("NotMindmap Side Panel") } });
    this.reference = this.addChild(new ReferencePreview(this.app, reference,
      (file, line) => this.goToReference(file, line, this.leaf), () => this.updateReferenceInset()));
    const dismissReference = event => {
      if (reference.contains(event.target)) return;
      const link = event.target.closest("a.internal-link");
      if (!link || !this.canvas.contains(link)) this.closeReference();
    };
    this.contentEl.addEventListener("pointerdown", dismissReference, true);
    this.contentEl.addEventListener("click", dismissReference, true);
    this.contentEl.addEventListener("pointerdown", event => {
      if (!extra.contains(event.target) && !extraToggle.contains(event.target) && extra.classList.contains("nmm-extra-open")) {
        closeExtra();
      }
    });
    this.updateThemeColors();
    this.registerEvent(this.app.workspace.on("css-change", () => this.updateThemeColors()));
    this.canvas.tabIndex = -1;
    this.canvas.addEventListener("pointerdown", event => {
      this.panDragged = false;
      this.lastCanvasPointer = event.pointerType;
      if (event.pointerType === "touch") this.startTouch(event);
      else this.startCanvasGesture(event);
    });
    this.canvas.addEventListener("pointermove", event => this.moveTouch(event));
    this.canvas.addEventListener("pointerup", event => this.endTouch(event));
    this.canvas.addEventListener("pointercancel", event => this.endTouch(event, true));
    this.canvas.addEventListener("lostpointercapture", event => this.endTouch(event, true));
    this.canvas.addEventListener("touchstart", event => {
      if (!this.touchGesture || Array.from(event.touches).filter(touch => this.canvas.contains(touch.target)).length < 2) return;
      // WebKit can dispatch a native magnification gesture alongside pointer events.
      if (event.cancelable) event.preventDefault();
      clearTimeout(this.touchHold);
      if (!this.touchGesture.pinched) this.traceMap("pinch-start");
      this.touchGesture.pinched = true;
      this.touchGesture.held = false;
    }, { passive: false });
    const preventNativePinch = event => {
      if (!this.touchGesture?.pinched || !event.cancelable) return;
      event.preventDefault();
      if (event.type === "gesturestart") this.traceMap("native-pinch-prevented");
    };
    this.canvas.addEventListener("gesturestart", preventNativePinch);
    this.canvas.addEventListener("gesturechange", preventNativePinch);
    this.canvas.addEventListener("click", event => {
      if (this.suppressTouchClick && (event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents)) {
        this.suppressTouchClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.canvas.addEventListener("contextmenu", event => {
      if (event.button === 2 && (this.deferPanMenu || this.panDragged)) {
        this.deferPanMenu?.(event);
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!event.isTrusted || event.target.closest("input, textarea, [contenteditable]")) return;
      if (event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents ||
          this.lastCanvasPointer === "touch") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.canvas.addEventListener("contextmenu", event => {
      if (event.defaultPrevented || event.target.closest(".nmm-card")) return;
      event.preventDefault();
      if (!this.panDragged) this.canvasMenu(event);
    });
    this.canvas.addEventListener("wheel", event => this.onCanvasWheel(event), { passive: false });
    this.canvas.addEventListener("dragover", event => this.previewDrop(event));
    this.canvas.addEventListener("drop", event => this.commitDrop(event));
    this.canvas.addEventListener("dragleave", event => {
      if (this.moving && (!event.relatedTarget || !this.canvas.contains(event.relatedTarget))) {
        this.dropPreview = null;
        this.drawDrop();
      }
    });
    this.surface = this.canvas.createDiv("nmm-surface");
    this.stage = this.surface.createDiv("nmm-stage");
    const lightLayer = this.canvas.createDiv({ cls: "nmm-focus-light", attr: { hidden: true, "aria-hidden": "true" } });
    this.focusLight = new NodeFocusLight(this.surface, this.stage, lightLayer);
    const owner = this.canvas.ownerDocument;
    this.registerDomEvent(owner, "visibilitychange", () => {
      if (owner.visibilityState === "visible" && (this.nodeFocus || this.selectionFocus)) {
        this.syncFocusLight();
        if (this.touchUI && this.nodeFocus) this.showNodeInViewport(this.nodeFocus.node, false);
      }
      if (owner.visibilityState === "hidden") this.stopFocusSpeech();
    });
    this.registerDomEvent(this.focusLight.bitmap, "contextlost", () => this.traceMap("focus-canvas-lost"));
    this.registerDomEvent(this.focusLight.bitmap, "contextrestored", () => {
      this.traceMap("focus-canvas-restored");
      this.syncFocusLight();
    });
    this.createFocusNavigation();
    this.focusTextReady = new WeakMap();
    this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
      if (leaf && leaf !== this.leaf) this.stopFocusSpeech();
    }));
    const overlay = this.canvas.createDiv("nmm-canvas-tools");
    overlay.addEventListener("pointerdown", event => event.stopPropagation());
    const touchPrompt = overlay.createDiv("nmm-relation-tools");
    this.touchHint = touchPrompt.createSpan({ cls: "nmm-touch-hint", attr: { role: "status" } });
    this.touchCancel = this.button(touchPrompt, "Cancel", () => this.resetTouchMode());
    this.touchCancel.hidden = true;
    const selectionTools = overlay.createDiv({ cls: "nmm-relation-tools nmm-selection-tools", attr: { hidden: true } });
    this.selectionActions = this.button(selectionTools, "Actions", () => {
      const menu = new Menu();
      if (this.addSelectionItems(menu)) this.showMenuAtButton(menu, this.selectionActions);
    });
    this.selectionActions.setAttribute("aria-haspopup", "menu");
    this.boundaryTools = overlay.createDiv({ cls: "nmm-relation-tools", attr: { hidden: true } });
    this.boundaryTools.createSpan("nmm-boundary-hint");
    this.boundaryDone = this.button(this.boundaryTools, "Done", () => this.saveBoundaryMembers());
    this.button(this.boundaryTools, "Cancel", () => this.cancelBoundaryEdit());
    this.boundaryForm = overlay.createEl("form", { cls: "nmm-relation-tools", attr: { hidden: true } });
    this.arrowForm = overlay.createEl("form", { cls: "nmm-relation-tools", attr: { hidden: true } });
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.classList.add("nmm-lines");
    this.stage.append(this.svg);
    this.tree = this.stage.createDiv("nmm-tree");
    this.boundaryBorders = document.createElementNS(SVG, "svg");
    this.boundaryBorders.classList.add("nmm-lines", "nmm-boundary-borders");
    this.stage.insertBefore(this.boundaryBorders, this.svg);
    this.boundaryLabels = this.stage.createDiv("nmm-boundary-labels");
    this.summaryRanges = this.stage.createDiv("nmm-summary-ranges");
    this.arrowOverlay = document.createElementNS(SVG, "svg");
    this.arrowOverlay.classList.add("nmm-lines", "nmm-arrow-overlay");
    this.stage.append(this.arrowOverlay);
    this.arrowLabels = this.stage.createDiv("nmm-arrow-labels");
    this.arrowHandles = document.createElementNS(SVG, "svg");
    this.arrowHandles.classList.add("nmm-lines", "nmm-arrow-handles");
    this.stage.append(this.arrowHandles);
    this.focusRelations = [this.svg, this.boundaryBorders, this.boundaryLabels, this.arrowOverlay, this.arrowLabels, this.arrowHandles];
    this.canvas.addEventListener("click", event => {
      const card = event.target.closest(".nmm-card");
      const current = this.nodeFocus && card === this.cards.get(this.nodeFocus.node);
      const lit = this.nodeFocus && (current || this.focusAncestorCards.has(card));
      const image = event.target.closest(".nmm-image-frame > img");
      const embed = event.target.closest(".nmm-embed-scroll");
      const imageControl = event.target.closest(".nmm-image-actions button, .nmm-image-handle");
      if (!imageControl) {
        const frame = image?.parentElement ?? embed?.parentElement;
        const canSelect = frame && card && (this.nodeFocus ? lit :
          !this.touchMode && !this.arrowOrigin && !this.boundaryDraft &&
          !event.shiftKey && !event.ctrlKey && !event.metaKey);
        this.selectImageFrame(canSelect ? frame : null);
      }
      if (!this.nodeFocus || !this.tree.contains(event.target)) return;
      if (current && event.target.closest(".nmm-table-size")) return;
      if (lit && (image || embed || event.target.closest("a[href], a.internal-link, .nmm-preview-button, .nmm-embed-frame > .nmm-image-actions button"))) return;
      event.preventDefault();
      event.stopPropagation();
      if (card) this.visitFocusNode(this.focusAncestorCards.get(card));
    }, true);
    for (const type of ["dblclick", "dragstart", "paste"]) {
      this.canvas.addEventListener(type, event => {
        if (!this.nodeFocus || !this.tree.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
      }, true);
    }
    this.registerDomEvent(this.tree.ownerDocument.defaultView, "keydown", event => {
      if (this.nodeFocus && event.target.closest?.(".nmm") === this.contentEl) {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.exitFocus();
        } else if (!event.defaultPrevented && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey &&
            !event.target.closest("input, textarea, [contenteditable]")) {
          const readingButton = event.target.closest(".nmm-table-size, .nmm-preview-button, .nmm-embed-frame > .nmm-image-actions button");
          if (readingButton && (event.key === "Enter" || (event.key === " " && !event.shiftKey))) return;
          if (event.key === "Enter" && this.tree.contains(event.target) &&
              event.target.closest("a[href], a.internal-link")) return;
          const direction = FOCUS_KEYS[event.key.toLowerCase()];
          if (direction || event.key === " ") {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!event.repeat) {
              if (direction) this.navigateFocus(direction);
              else this.stepFocus(event.shiftKey);
            }
          } else if (event.key === "Enter" && this.tree.contains(event.target)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            const card = event.target.closest(".nmm-card");
            if (card) this.visitFocusNode(this.focusAncestorCards.get(card));
          }
        }
        return;
      }
      if (event.key === "Escape" && this.moving?.desktop) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.clearDrop();
        return;
      }
      if (event.key === "Escape" && this.cancelBoundaryResize) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.cancelBoundaryResize();
        return;
      }
      if (this.boundaryDraft && event.target.closest?.(".nmm") === this.contentEl &&
          !event.target.closest("input, textarea, [contenteditable]")) {
        const title = event.target.closest?.(".nmm-title");
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.cancelBoundaryEdit();
        } else if (title === event.target && (event.key === " " || event.key === "Enter")) {
          event.preventDefault();
          event.stopImmediatePropagation();
          title.click();
        } else if (event.key === "Delete" || (event.ctrlKey || event.metaKey) &&
            ["c", "x", "v", "z", "y"].includes(event.key.toLowerCase())) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      const shortcut = event.key.toLowerCase();
      const onNode = event.target.matches?.(".nmm-title") && this.tree.contains(event.target);
      if ((onNode || event.target === this.canvas) && this.selected.size && (event.ctrlKey || event.metaKey) &&
          !event.altKey && !event.shiftKey && !event.isComposing && ["c", "x", "v"].includes(shortcut)) {
        if (shortcut === "v" && !branchClipboard) return;
        if (shortcut === "c" && !this.tree.ownerDocument.getSelection()?.isCollapsed) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        const nodes = [...this.selected];
        if (shortcut === "v") {
          if (nodes.length === 1) void this.pasteNodes(this.doc, nodes[0]);
          else new Notice("NotMindmap · " + t("Select one node to paste into."));
        } else if (shortcut === "x") void this.cutNodes(this.doc, nodes);
        else this.copyNodes(this.doc, nodes);
        return;
      }
      const boundaryControl = event.key === "Delete" && event.target.closest?.("[data-boundary]");
      const onBoundary = boundaryControl && this.canvas.contains(boundaryControl) &&
        boundaryControl.dataset.boundary === String(this.activeBoundary);
      if (event.key === "Delete" && this.doc?.boundaries[this.activeBoundary] && (event.target === this.canvas || onBoundary) &&
          !this.cancelBoundaryResize && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) {
          this.canvas.focus({ preventScroll: true });
          void this.saveBoundary(this.doc, this.activeBoundary, null);
        }
        return;
      }
      if (event.key === "Delete" && event.target === this.canvas && this.selected.size &&
          !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void this.deleteNodes(this.doc, [...this.selected]);
        return;
      }
      if (event.target.closest?.(".nmm") === this.contentEl && !event.target.closest("input, textarea, [contenteditable]") &&
          (event.ctrlKey || event.metaKey) && !event.altKey && ["z", "y"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void this.stepHistory(event.shiftKey || event.key.toLowerCase() === "y");
        return;
      }
      if (event.key === "Enter" && event.target.matches?.(".nmm-cell") && this.tree.contains(event.target)) {
        event.stopImmediatePropagation();
        event.preventDefault();
        event.target.dispatchEvent(new Event("notmindmap-edit"));
        return;
      }
      const title = event.target.closest?.(".nmm-title");
      if (title !== event.target || !this.tree.contains(title)) return;
      const node = [...this.cards].find(([, card]) => card === title.closest(".nmm-card"))?.[0];
      if (node) this.handleNodeKey(event, title, node);
    }, true);
    this.observer = new ResizeObserver(entries => {
      this.updateReferenceInset();
      this.updateViewportAfterResize(entries.some(entry => entry.target === this.canvas || entry.target === this.mobileBottomClearance));
      this.requestDraw();
    });
    this.observer.observe(this.tree);
    this.observer.observe(this.canvas);
    this.cardObserver = new ResizeObserver(() => this.requestDraw());
    if (this.touchUI) {
      this.mobileBottomClearance = layout.createDiv({
        cls: "nmm-mobile-bottom-clearance", attr: { "aria-hidden": "true" },
      });
      this.observer.observe(this.mobileBottomClearance);
      this.observer.observe(reference);
      const viewport = this.canvas.ownerDocument.defaultView.visualViewport;
      const showEditor = () => {
        this.updateReferenceInset();
        if (this.nodeFocus) return this.showNodeInViewport(this.nodeFocus.node, false);
        const input = this.canvas.ownerDocument.activeElement;
        if (!input?.matches(".nmm-inline-edit") || !this.tree.contains(input)) return;
        const node = [...this.cards].find(([, card]) => card.contains(input))?.[0];
        if (node) this.showNodeInViewport(node, false);
      };
      viewport?.addEventListener("resize", showEditor);
      viewport?.addEventListener("scroll", showEditor);
      this.register(() => {
        viewport?.removeEventListener("resize", showEditor);
        viewport?.removeEventListener("scroll", showEditor);
      });
    }
    this.register(() => this.observer.disconnect());
    this.register(() => this.cardObserver.disconnect());
    this.registerEvent(this.app.vault.on("modify", file => {
      if (file === this.file) void this.reload();
    }));
  }

  async onLoadFile(file) {
    this.collapsed.clear();
    this.selected.clear();
    this.tableSorts.clear();
    this.expandedTables.clear();
    this.zoom = this.defaultMapZoom();
    this.updateZoomLabel();
    this.pan = { x: 0, y: 0 };
    await this.reload(file);
    if (this.touchUI && this.file === file) this.placeInitialRoot();
    this.traceMap("note-loaded");
  }

  updateThemeColors() {
    const document = this.canvas.ownerDocument;
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!context) return;
    const probe = this.canvas.createSpan({ attr: { hidden: true } });
    const readColor = (value, element = probe) => {
      if (value) element.style.color = value;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = document.defaultView.getComputedStyle(element).color;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data;
    };
    try {
      const accent = readColor("var(--nmm-line)");
      const rootFill = readColor("var(--nmm-root-fill)");
      const rgb = color => "rgb(" + [...color].slice(0, 3).map(Math.round).join(" ") + ")";
      this.contentEl.style.setProperty("--nmm-root-text", rgb(contrastingColor(accent, [luminance(rootFill)], 4.5)));
      const base = readColor("var(--background-primary)");
      const headings = this.canvas.createDiv({ cls: "markdown-preview-view markdown-rendered", attr: { hidden: true } });
      const section = headings.createDiv("markdown-preview-section");
      try {
        for (let level = 1; level <= 6; level++) {
          const heading = section.createEl("h" + level);
          const color = readColor(null, heading);
          const title = "--nmm-h" + level;
          this.contentEl.style.setProperty(title + "-color", rgb(color));
          const tint = mixColor(base, color, .25);
          const background = contrastingColor(tint, [luminance(color)], 4.5);
          this.contentEl.style.setProperty(title + "-root-fill", rgb(background));
        }
      } finally {
        headings.remove();
      }
      const canvas = readColor(document.defaultView.getComputedStyle(this.canvas).backgroundColor);
      const fill = readColor("var(--nmm-boundary-fill)");
      const tinted = mixColor(canvas, fill, fill[3] / 255);
      const backgrounds = [luminance(canvas), luminance(tinted)];
      for (const role of ["arrow", "summary", "boundary"]) {
        const color = readColor("var(--nmm-" + role + "-theme)");
        const adjusted = contrastingColor(color, backgrounds);
        const property = "--nmm-" + role;
        if (adjusted === color && color[3] === 255) this.contentEl.style.removeProperty(property);
        else this.contentEl.style.setProperty(property, rgb(adjusted));
      }
    } finally {
      probe.remove();
    }
  }

  rememberMap() {
    if (!this.file || !this.doc) return;
    const saved = { file: this.file, view: this.nodeFocus?.returnView ?? this.captureView(),
      nodes: this.doc.nodes, branchReturn: this.branchReturn, searchReturn: this.searchReturn };
    mapReturn.set(this.file, saved);
    return saved;
  }

  async onUnloadFile() {
    this.contentPreview?.close();
    this.traceMap("note-unload");
    this.formatChoice = null;
    this.activeMapMenu?.hide();
    this.activeMapMenu = null;
    this.rememberMap();
    this.stopFocusSpeech();
    this.closeReference();
    this.cancelBoundaryResize?.();
    this.stopCameraPan();
    this.clearArrowHover();
    this.version++;
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearTouch();
    this.clearRenderers();
    this.cancelSummaryResize?.();
    this.doc = null;
    this.closeRelationEditors();
    this.summaryRanges.empty();
    this.cancelBoundaryEdit(false);
    this.activeBoundary = null;
    this.undoStack.length = this.redoStack.length = 0;
    this.updateHistoryButtons();
    this.branchFocus = this.branchReturn = this.searchReturn = this.cameraAnchor = null;
    this.initialRootPending = false;
    this.nodeFocus = null;
    this.selectionFocus = false;
    this.setFocusCard(null);
    this.focusLight.clear();
    this.updateFocusNavigation();
    this.updateSearchBack();
    this.updateFocusButton();
    this.selectedArrow = null;
    this.arrowEndpoint = null;
    this.arrowPaths.clear();
    this.cardObserver.disconnect();
    this.tree?.empty();
    this.svg?.replaceChildren();
    this.arrowOverlay?.replaceChildren();
    this.arrowHandles?.replaceChildren();
    this.arrowLabels?.empty();
    this.boundaryBorders?.replaceChildren();
    this.boundaryLabels?.empty();
  }

  async onClose() {
    this.traceMap("view-close");
    this.contentPreview?.close();
    this.activeMapMenu?.hide();
    this.activeMapMenu = null;
    this.rememberMap();
    this.cancelSummaryResize?.();
    this.closeRelationEditors();
    this.stopFocusSpeech();
    this.selectionFocus = false;
    this.focusLight.clear();
    this.closeReference();
    this.stopCameraPan();
    this.clearArrowHover();
    this.version++;
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearTouch();
    this.clearRenderers();
    if (this.drawFrame) cancelAnimationFrame(this.drawFrame);
  }

  clearRenderers() {
    if (this.renderers) this.removeChild(this.renderers);
    this.renderers = null;
  }

  async openMarkdown() {
    const file = this.file;
    const active = this.tree.ownerDocument.activeElement;
    if (this.tree.contains(active) && active.matches("input, textarea")) active.blur();
    await this.pending;
    if (!file || this.file !== file || !this.doc) return;
    const node = this.resolveNode(this.historyFocus(this.doc)) || this.branchFocus;
    const line = node?.line;
    const saved = {
      file, view: this.nodeFocus?.returnView ?? this.captureView(), node: node && (node.id ?? node.line),
      nodes: this.doc.nodes, branchReturn: this.branchReturn, searchReturn: this.searchReturn,
    };
    mapReturn.set(file, saved);
    markdownReturn.set(this.leaf, saved);
    this.traceMap("switch-to-markdown");
    await this.leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "source" }, active: true });
    const editor = this.leaf.view.editor;
    const scroll = markdownScroll.get(this.leaf);
    if (editor && scroll?.file === file) editor.scrollTo(scroll.left, scroll.top);
    if (editor && Number.isInteger(line)) {
      const position = { line: Math.min(line, editor.lastLine()), ch: 0 };
      editor.setCursor(position);
      editor.scrollIntoView({ from: position, to: position });
      editor.focus();
    }
  }

  nodeAtLine(line) {
    return this.doc.nodes.findLast(node => node.line <= line);
  }

  revealReference(line) {
    if (!this.doc) return;
    const node = line === undefined ? this.doc.roots[0] : this.nodeAtLine(line);
    if (!node) return;
    this.closeReference();
    if (this.nodeFocus) this.visitFocusNode(node);
    else this.revealNode(node, true);
  }

  returnFromMarkdown(saved, line) {
    if (!this.doc) return;
    const atCursor = () => Number.isInteger(line) && this.nodeAtLine(line);
    if (!saved) {
      const hasHeadings = this.doc.nodes.some(node => node.heading);
      this.collapsed = new Set(this.foldableNodes().filter(node => {
        if (!hasHeadings) return Boolean(node.parent);
        if (node.heading) return node.level >= 2;
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (parent.heading) return true;
        }
        return Boolean(node.parent);
      }).map(node => node.id ?? node.line));
      this.render(this.doc, { preservePosition: false, recover: false });
      const node = atCursor();
      if (node) {
        this.unfoldPathTo(node, new Set());
        this.render(this.doc, { preservePosition: false, recover: false });
        this.revealNode(node, true);
      } else this.placeInitialRoot();
      return;
    }
    const remap = key => {
      if (typeof key === "string" || saved.view.source === this.doc.source) return this.resolveNode(key);
      const original = saved.nodes.find(node => node.line === key);
      if (!original) return;
      const candidates = this.doc.nodes.filter(node => node.heading === original.heading && node.text === original.text);
      if (candidates.length === 1) return candidates[0];
    };
    const restore = snapshot => snapshot && ({
      ...snapshot, source: this.doc.source, branch: remap(snapshot.branch)?.line,
      selected: snapshot.selected.map(key => remap(key)?.line).filter(Number.isInteger),
      collapsed: snapshot.collapsed.map(key => {
        const node = remap(key);
        return node && (node.id ?? node.line);
      }).filter(key => key !== undefined),
    });
    this.branchReturn = restore(saved.branchReturn);
    if (this.branchReturn) this.branchReturn.searchReturn = restore(saved.branchReturn.searchReturn);
    this.searchReturn = restore(saved.searchReturn);
    this.markdownView = restore(saved.view);
    this.restoreView("markdownView", false);
    this.initialRootPending = false;
    const node = atCursor() || remap(saved.node);
    if (node) {
      this.unfoldPathTo(node, new Set());
      this.render(this.doc, { preservePosition: false, recover: false });
      this.revealNode(node, true);
    }
    else this.recoverMapInViewport();
  }

  startTouch(event) {
    if (event.button !== 0) return;
    this.suppressTouchClick = false;
    const target = event.target;
    const handle = target.closest(".nmm-table-grip, .nmm-image-handle, .nmm-boundary-handle");
    if (handle || target.closest("input, textarea, [contenteditable]")) return;
    const tableScroll = target.closest(".nmm-table-scroll, .nmm-embed-scroll");
    if (!this.touchPoints.size && tableScroll &&
        (tableScroll.scrollHeight > tableScroll.clientHeight || tableScroll.scrollWidth > tableScroll.clientWidth)) return;
    if (!this.touchPoints.size && target.closest("button, a") &&
        !target.closest(".nmm-arrow-label, .nmm-boundary-label")) return;

    this.stopCameraPan();
    const point = { x: event.clientX, y: event.clientY };
    this.touchPoints.set(event.pointerId, point);
    if (this.touchPoints.size > 1) {
      clearTimeout(this.touchHold);
      this.suppressTouchClick = true;
      if (this.touchPoints.size === 2 && !this.touchGesture.pinched) this.traceMap("pinch-start");
      this.touchGesture.pinched = true;
      this.touchGesture.held = false;
      this.dropPreview = null;
      this.drawDrop();
      return;
    }
    const card = target.closest(".nmm-card");
    const node = [...this.cards].find(([, element]) => element === card)?.[0];
    const onArrow = target.closest(".nmm-arrow-hit, .nmm-arrow-label");
    const onBoundary = target.closest("[data-boundary]");
    const boundaryDoc = onBoundary && this.doc;
    const gesture = this.touchGesture = { start: point, target, dragged: false };
    if (this.nodeFocus || this.arrowOrigin || this.touchMode === "move" || this.boundaryDraft || target.closest(".nmm-table-wrap")) return;
    gesture.openMenu = () => {
      const position = { clientX: point.x, clientY: point.y };
      if (onBoundary) {
        if (this.doc === boundaryDoc) this.boundaryMenu(Number(onBoundary.dataset.boundary), position, true);
        return;
      }
      if (!target.isConnected) return;
      if (onArrow) {
        const arrow = [...this.arrowPaths.values()].find(({ hit, label }) => onArrow === hit || onArrow === label);
        if (arrow) this.arrowMenu(arrow.relation, position, true);
      } else if (node) {
        if (!this.selected.has(node)) {
          if (this.touchMode === "select") this.selected.add(node);
          else this.selected = new Set([node]);
          this.updateSelection();
        }
        this.nodeMenu(node, position, true);
      } else this.canvasMenu(position, true);
    };
    this.touchHold = setTimeout(() => {
      gesture.held = true;
      this.suppressTouchClick = true;
    }, HOLD_MS);
  }

  moveTouch(event) {
    const previous = this.touchPoints.get(event.pointerId);
    if (!previous) return;
    const point = { x: event.clientX, y: event.clientY };
    this.touchPoints.set(event.pointerId, point);
    const gesture = this.touchGesture;
    if (gesture.held && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < TOUCH_SLOP) return;
    gesture.held = false;
    if (gesture.pinched) {
      const other = [...this.touchPoints].find(([id]) => id !== event.pointerId)?.[1];
      if (!other || this.touchPoints.size !== 2) return;
      const from = Math.max(1, Math.hypot(previous.x - other.x, previous.y - other.y));
      const to = Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
      gesture.dragged = true;
      this.setZoom(this.zoom * to / from,
        { clientX: (previous.x + other.x) / 2, clientY: (previous.y + other.y) / 2 },
        { x: (point.x - previous.x) / 2, y: (point.y - previous.y) / 2 });
      return;
    }
    if (!gesture.dragged && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < TOUCH_SLOP) return;
    clearTimeout(this.touchHold);
    this.suppressTouchClick = true;
    if (this.touchMode === "move") {
      gesture.dragged = true;
      this.previewDrop(event);
      return;
    }
    const origin = gesture.dragged ? previous : gesture.start;
    if (!gesture.panning) {
      gesture.panning = true;
      this.tracePan("pan-start");
    }
    gesture.dragged = true;
    this.cameraAnchor = null;
    this.pan.x += point.x - origin.x;
    this.pan.y += point.y - origin.y;
    this.requestTouchCamera();
  }

  endTouch(event, canceled = false) {
    if (!this.touchPoints.delete(event.pointerId)) return;
    if (canceled) {
      this.touchGesture.canceled = true;
      clearTimeout(this.touchHold);
    }
    if (this.touchPoints.size) return;
    clearTimeout(this.touchHold);
    const gesture = this.touchGesture;
    this.touchGesture = null;
    if (gesture.pinched) this.traceMap(gesture.canceled ? "pinch-cancel" : "pinch-end");
    if (this.touchCameraFrame) this.applyCamera(true);
    if (gesture.panning) this.tracePan(gesture.canceled ? "pan-cancel" : "pan-end");
    const lastTap = this.lastNodeTap;
    this.lastNodeTap = null;
    if (gesture.canceled || gesture.pinched || gesture.held) {
      this.suppressTouchClick = true;
      if (this.dropPreview) {
        this.dropPreview = null;
        this.drawDrop();
      }
      if (!gesture.canceled && !gesture.pinched && gesture.held) {
        // Let the browser finish dispatching the touch-generated click before opening Obsidian's menu.
        this.touchMenu = setTimeout(() => gesture.openMenu?.(), 0);
      }
      return;
    }
    if (this.touchMode === "move" && gesture.dragged) {
      if (this.dropAt(event.clientX, event.clientY)) {
        this.commitDrop(event);
        this.resetTouchMode();
      } else {
        this.dropPreview = null;
        this.drawDrop();
      }
      return;
    }
    if (gesture.dragged || this.nodeFocus) return;
    const text = gesture.target.closest(".nmm-node-text");
    if (text && !this.touchMode && !this.boundaryDraft && !this.arrowOrigin &&
        !gesture.target.closest("a, .nmm-image-frame, .nmm-embed-frame")) {
      const now = performance.now();
      if (lastTap?.text === text && now - lastTap.time <= DOUBLE_TAP_MS &&
          Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <= 24) {
        this.suppressTouchClick = true;
        text.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: event.clientX, clientY: event.clientY }));
        return;
      }
      this.lastNodeTap = { text, time: now, x: event.clientX, y: event.clientY };
    }
    if (!gesture.target.closest(".nmm-card, .nmm-arrow-hit, .nmm-arrow-label, [data-boundary]")) {
      const editor = this.canvas.ownerDocument.activeElement;
      if (editor?.matches("input, textarea") && this.canvas.contains(editor)) editor.blur();
      if (!this.touchMode && !this.boundaryDraft) {
        this.selectBoundary(null);
        this.selected.clear();
        this.selectedArrow = this.arrowEndpoint = null;
        this.updateSelection();
        this.updateArrowHighlights();
      }
    }
  }

  clearTouch() {
    this.cancelTouchCamera();
    clearTimeout(this.touchHold);
    clearTimeout(this.touchMenu);
    this.touchPoints.clear();
    this.touchGesture = null;
    this.lastNodeTap = null;
    this.resetTouchMode();
  }

  setTouchMode(mode, hint) {
    this.touchMode = mode;
    this.selectModeButton?.setAttribute("aria-pressed", String(mode === "select"));
    localize(this.touchHint, { text: hint });
    this.touchCancel.hidden = false;
    if (this.doc) this.updateSelection();
  }

  resetTouchMode() {
    const wasActive = this.touchMode;
    if (this.touchMode === "move") this.clearDrop();
    this.touchMode = null;
    this.selectModeButton?.setAttribute("aria-pressed", "false");
    localize(this.touchHint, { text: "" });
    this.touchCancel.hidden = true;
    this.cancelDrag?.();
    if (wasActive && this.doc) this.updateSelection();
  }

  startTouchMove(doc, nodes) {
    if (doc !== this.doc) return;
    this.resetTouchMode();
    const roots = selectionRoots(nodes);
    this.moving = { node: roots[0], doc, roots };
    this.setTouchMode("move", roots.length === 1 ? "Drag to place this node. Pinch to adjust the view." :
      "Drag to place the selected branches. Pinch to adjust the view.");
  }

  toggleTouchSelection() {
    if (this.boundaryDraft) return;
    if (this.touchMode === "select") this.resetTouchMode();
    else {
      this.resetTouchMode();
      this.setTouchMode("select", "Tap nodes to select them.");
    }
  }

  startCanvasGesture(event) {
    const pan = event.button === 2;
    if (pan && event.target.closest("input, textarea, [contenteditable]")) return;
    const onArrow = event.target.closest(".nmm-arrow-hit, .nmm-arrow-label");
    const onBoundary = event.target.closest("[data-boundary]");
    if (onBoundary && event.button !== 2) return;
    if (event.button === 0 && !this.boundaryDraft) this.selectBoundary(null);
    if (event.button === 0 && !onArrow && (this.selectedArrow || this.arrowEndpoint)) {
      this.selectedArrow = null;
      this.arrowEndpoint = null;
      this.svg.querySelector(".nmm-arrow-hit:focus")?.blur();
      this.updateArrowHighlights();
    }
    if (!pan && (this.nodeFocus || event.button !== 0 || event.target.closest(".nmm-card, .nmm-fold") || onArrow || this.arrowOrigin)) return;
    this.stopCameraPan();
    this.cancelCanvasGesture?.();
    const canvas = this.canvas;
    const pointerEvents = pan ? canvas.ownerDocument : canvas;
    const origin = { x: event.clientX, y: event.clientY, left: this.pan.x, top: this.pan.y };
    const rect = pan ? null : this.surface.createDiv("nmm-marquee");
    let dragged = false;
    let pendingMenu;
    if (pan) this.deferPanMenu = menu => { pendingMenu = menu; };
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    if (!pan && !this.boundaryDraft && !additive) this.selected.clear();
    const move = next => {
      if (next.pointerId !== event.pointerId) return;
      if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) > 3) dragged = true;
      if (pan) {
        if (!dragged) return;
        if (!this.panDragged) {
          this.panDragged = true;
          if (next.type === "pointermove" && next.isTrusted) canvas.setPointerCapture(event.pointerId);
          canvas.classList.add("nmm-panning");
        }
        this.cameraAnchor = null;
        const dx = next.clientX - origin.x;
        const dy = next.clientY - origin.y;
        this.pan = { x: origin.left + dx, y: origin.top + dy };
        this.applyCamera();
        return;
      }
      const left = Math.min(origin.x, next.clientX);
      const right = Math.max(origin.x, next.clientX);
      const top = Math.min(origin.y, next.clientY);
      const bottom = Math.max(origin.y, next.clientY);
      const surface = this.surface.getBoundingClientRect();
      Object.assign(rect.style, { left: left - surface.left + "px", top: top - surface.top + "px",
        width: right - left + "px", height: bottom - top + "px" });
      const intersects = element => {
        const box = element.getBoundingClientRect();
        return box.left < right && box.right > left && box.top < bottom && box.bottom > top;
      };
      const picked = [];
      for (const [node, card] of this.cards) {
        if (intersects(card)) picked.push(node);
        const pill = card.querySelector(":scope > .nmm-node-actions > .nmm-fold");
        if (!draft && dragged && pill && intersects(pill)) picked.push(...this.foldedMembers(node));
      }
      if (draft) {
        if (dragged && this.boundaryDraft === draft) this.updateBoundaryDraft(new Set([...initial, ...picked]));
      } else {
        this.selected = new Set([...initial, ...picked]);
        this.updateSelection();
      }
    };
    const draft = this.boundaryDraft;
    const initial = draft ? (additive ? [...draft.members] : []) : [...this.selected];
    const cancel = () => {
      canvas.classList.remove("nmm-panning", "nmm-selecting");
      pointerEvents.removeEventListener("pointermove", move);
      canvas.removeEventListener("lostpointercapture", cancel);
      pointerEvents.removeEventListener("pointerup", stop);
      pointerEvents.removeEventListener("pointercancel", cancel);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      rect?.remove();
      this.cancelCanvasGesture = null;
      if (pan) this.deferPanMenu = null;
      else this.updateSelectionLight();
    };
    const stop = next => {
      if (next.pointerId !== event.pointerId) return;
      move(next);
      cancel();
      if (pan && !dragged && pendingMenu?.target.isConnected) {
        pendingMenu.target.dispatchEvent(new MouseEvent("contextmenu", pendingMenu));
      }
      const editor = canvas.ownerDocument.activeElement;
      if (!pan && !dragged && editor?.matches(".nmm-inline-edit") && canvas.contains(editor)) {
        editor.blur();
      }
      if (!pan && dragged) canvas.focus({ preventScroll: true });
    };
    event.preventDefault();
    if (!pan) {
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add("nmm-selecting");
    }
    pointerEvents.addEventListener("pointermove", move);
    canvas.addEventListener("lostpointercapture", cancel);
    pointerEvents.addEventListener("pointerup", stop);
    pointerEvents.addEventListener("pointercancel", cancel);
    this.cancelCanvasGesture = cancel;
    this.updateSelection();
  }

  onCanvasWheel(event) {
    if (!event.ctrlKey) {
      if (event.target.closest("textarea")) return;
      const tableScroll = event.target.closest(".nmm-table-scroll, .nmm-embed-scroll");
      if (tableScroll && (event.shiftKey
        ? tableScroll.scrollWidth > tableScroll.clientWidth
        : (event.deltaX && tableScroll.scrollWidth > tableScroll.clientWidth) ||
          (event.deltaY && tableScroll.scrollHeight > tableScroll.clientHeight))) return;
    }
    this.stopCameraPan();
    event.preventDefault();
    this.cameraAnchor = null;
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.canvas.clientHeight : 1;
    if (event.ctrlKey) this.setZoom(this.zoom * Math.exp(-event.deltaY * scale / 420), event);
    else {
      this.pan.x -= event.deltaX * scale;
      this.pan.y -= event.deltaY * scale;
      this.applyCamera();
    }
  }

  canvasMenu(event, touch = false) {
    const menu = new Menu();
    if (this.nodeFocus) this.addFocusItems(menu);
    else {
      if (this.addSelectionItems(menu)) menu.addSeparator();
      this.addViewItems(menu, event, touch);
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle(t("Cheat sheet")).setIcon("circle-help").onClick(() => this.showCheatSheet()));
    this.showMapMenu(menu, event, touch);
  }

  showCheatSheet() {
    this.activeMapMenu?.hide();
    this.toolbar.querySelector(".nmm-more-tools[aria-expanded='true']")?.click();
    const modal = new Modal(this.app);
    modal.setTitle(t("NotMindmap cheat sheet"));
    modal.contentEl.addClass("nmm-cheat-sheet");
    const section = (heading, entries) => {
      modal.contentEl.createEl("h3", { text: heading });
      const list = modal.contentEl.createEl("dl");
      for (const [input, action] of entries) {
        list.createEl("dt", { text: input });
        list.createEl("dd", { text: action });
      }
    };
    section(t("Keyboard"), [
      ["F2", t("Edit the selected node.")],
      ["Enter / Shift+Enter", t("With a node selected, add a sibling below or above.")],
      ["Tab", t("Add a child to a text node. While editing, save the text first.")],
      ["Enter / Esc", this.touchUI ? t("While editing text, press Esc to cancel. On touch, tap away to save.") :
        t("While editing node text, press Enter to save or Esc to cancel.")],
      ["Ctrl/Cmd+Enter", t("Insert a line break in ordinary node text. Save a code block or callout.")],
      ["Ctrl/Cmd+K", t("Insert a note link while editing.")],
      ["Ctrl/Cmd+C, X, V", t("Copy or cut selected branches. Paste into one selected node.")],
      ["Ctrl/Cmd+Z / Shift+Z", t("Undo or redo a map edit.")],
      ["Delete", t("Delete the selected nodes.")],
    ]);
    section(this.touchUI ? t("Touch gestures") : t("Mouse gestures"), this.touchUI ? [
      [t("Double-tap node text"), t("Edit the node.")],
      [t("Touch and hold"), t("Open the node or canvas menu.")],
      [t("Select multiple nodes"), t("Start from the canvas menu, then tap nodes to add or remove them.")],
      [t("Drag the canvas / Pinch"), t("Pan or zoom.")],
    ] : [
      [t("Shift or Ctrl/Cmd + click"), t("Add or remove a node from the selection.")],
      [t("Drag empty canvas"), t("Draw a selection box.")],
      [t("Right-drag / Ctrl+scroll"), t("Pan or zoom.")],
    ]);
    section(t("Focus Reading"), [
      [t("Arrow keys / WASD"), t("Move through the tree.")],
      ["Space / Shift+Space", t("Continue reading or return to the last visit.")],
      [this.touchUI ? t("Tap a lit ancestor") : t("Click a lit ancestor"), t("Jump directly back to that node.")],
      ["Esc", t("Exit at the current map position.")],
    ]);
    modal.open();
  }

  addViewItems(menu, zoomAnchor, touch) {
    if (touch && !this.boundaryDraft) menu.addItem(item => item.setTitle(this.touchMode === "select" ? t("Finish selecting") : t("Select multiple nodes"))
      .onClick(() => this.toggleTouchSelection()));
    menu.addItem(item => item.setTitle(t("Collapse all")).setIcon("chevrons-down-up").onClick(() => this.setFoldDepth(1)));
    menu.addItem(item => item.setTitle(t("Expand all")).setIcon("chevrons-up-down").onClick(() => this.setFoldDepth(Infinity)));
    menu.addItem(item => {
      item.setTitle(t("Expand to level")).setIcon("layers").setDisabled(!this.foldableNodes().length);
      const levels = item.setSubmenu();
      for (let level = 1; level <= 6; level++) levels.addItem(entry => entry
        .setTitle(t("Level {n}", { n: level })).onClick(() => this.setFoldDepth(level)));
    });
    menu.addSeparator();
    this.addArrowModeItems(menu);
    if (this.selectionFocus || this.branchReturn || (!this.boundaryDraft && this.doc?.roots.length && !this.selected.size)) this.addFocusItems(menu);
    if (this.searchReturn) menu.addItem(item => item.setTitle(t("Back to previous view")).onClick(() => this.returnFromSearch()));
    menu.addSeparator();
    menu.addItem(item => item.setTitle(t("Recenter map")).setIcon("locate-fixed").onClick(() => this.recenter()));
    menu.addItem(item => item.setTitle(t("Zoom in")).onClick(() => this.setZoom(this.zoom * 1.15, zoomAnchor)));
    menu.addItem(item => item.setTitle(t("Zoom out")).onClick(() => this.setZoom(this.zoom / 1.15, zoomAnchor)));
    menu.addItem(item => item.setTitle(t("Reset zoom")).onClick(() => this.setZoom(this.defaultMapZoom())));
  }

  showMapMenu(menu, event, touch) {
    this.activeMapMenu?.hide();
    this.activeMapMenu = menu;
    if (touch) menu.showAtPosition({ x: event.clientX, y: event.clientY });
    else menu.showAtMouseEvent(event);
  }

  showMenuAtButton(menu, button) {
    this.activeMapMenu?.hide();
    this.activeMapMenu = menu;
    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }

  expandLevelMenu() {
    const menu = new Menu();
    for (let level = 1; level <= 6; level++) {
      menu.addItem(item => item.setTitle(t("Level {n}", { n: level })).onClick(() => this.setFoldDepth(level)));
    }
    return menu;
  }

  addArrowModeItems(menu) {
    for (const [mode, label] of Object.entries(ARROW_MODES)) {
      menu.addItem(item => item.setTitle(t(label)).setChecked(this.arrowMode === mode).onClick(() => this.setArrowMode(mode)));
    }
  }

  setArrowMode(mode) {
    if (this.arrowMode === mode) return;
    this.arrowMode = mode;
    this.updateArrowLayerButton();
    this.draw();
  }

  updateArrowLayerButton() {
    const top = this.arrowMode === "top";
    this.arrowLayerButton.setAttribute("aria-pressed", String(top));
    const label = top ? t("Show arrows below nodes") : t("Show arrows on top");
    this.arrowLayerButton.title = label;
    this.arrowLayerButton.setAttribute("aria-label", label);
  }

  toolbarIcon(parent, icon, label, action) {
    const button = this.button(parent, "", action, label);
    button.classList.add("nmm-icon-button");
    setIcon(button, icon);
    if (this.touchUI && this.toolbar.contains(button)) {
      // Keep Obsidian's shared icon styles out of the mobile toolbar.
      const glyph = button.querySelector("svg");
      glyph?.setAttribute("class", "nmm-toolbar-glyph");
      glyph?.setAttribute("aria-hidden", "true");
    }
    return button;
  }

  recenter() {
    this.stopCameraPan();
    this.cameraAnchor = null;
    if (this.nodeFocus) return this.showNodeInViewport(this.nodeFocus.node);
    const root = this.cards.get(this.branchFocus) || this.doc?.roots.map(node => this.cards.get(node)).find(Boolean);
    if (!root) return;
    const box = this.box(root);
    const all = [...this.cards.values()].map(card => this.box(card));
    const center = (low, high, available, anchor) => {
      if ((high - low) * this.zoom <= available - 48) return available / 2 - (low + high) * this.zoom / 2;
      return available / 2 - anchor * this.zoom;
    };
    this.pan.x = center(Math.min(...all.map(item => item.left)), Math.max(...all.map(item => item.right)),
      this.canvas.clientWidth, box.x);
    this.pan.y = center(Math.min(...all.map(item => item.top)), Math.max(...all.map(item => item.bottom)),
      this.canvas.clientHeight, box.y);
    this.applyCamera();
  }

  placeInitialRoot() {
    const node = this.doc?.roots.find(root => this.cards.has(root));
    this.initialRootPending = Boolean(node && (!this.canvas.clientWidth || !this.canvas.clientHeight));
    if (!node || this.initialRootPending) return;
    this.recenter();
    this.focusNode(node, false);
    this.showNodeInViewport(node, false);
  }

  updateFocusButton() {
    const focused = Boolean(this.branchReturn || this.nodeFocus || this.selectionFocus);
    const label = focused ? t("Exit Focus") : t("Focus");
    if (focused) this.focusButton.removeAttribute("aria-haspopup");
    else this.focusButton.setAttribute("aria-haspopup", "menu");
    this.focusButton.title = label;
    this.focusButton.setAttribute("aria-label", label);
    this.focusButton.setAttribute("aria-pressed", String(focused));
    this.focusButton.disabled = !focused && (!this.doc?.roots.length || Boolean(this.boundaryDraft));
  }

  updateSelection() {
    this.updateFormatChoice();
    this.updateFocusButton();
    this.updateAddNodeButtons();
    this.drawSummaryRanges();
    const actionsVisible = !this.boundaryDraft &&
      (this.selected.size > 1 || [...this.selected].some(node => !this.cards.has(node)));
    this.selectionActions.parentElement.hidden = !actionsVisible;
    localize(this.selectionActions, { text: () => actionsVisible ? t("Actions · {n} selected", { n: this.selected.size }) : t("Actions") });
    const boundary = this.doc?.boundaries[this.activeBoundary];
    const members = this.boundaryDraft?.members ?? new Set(boundary?.members.map(id => this.doc.resolve(id)));
    for (const [node, card] of this.cards) {
      const selected = !this.boundaryDraft && this.selected.has(node);
      card.classList.toggle("nmm-selected", selected);
      card.classList.toggle("nmm-boundary-member", members.has(node));
      const pill = card.querySelector(":scope > .nmm-node-actions > .nmm-fold");
      if (pill) pill.classList.toggle("nmm-fold-selected",
        !this.boundaryDraft && [...this.foldedMembers(node)].some(member => this.selected.has(member)));
      for (const button of card.querySelectorAll(":scope > .nmm-node-actions > .nmm-selected-action")) {
        button.hidden = !selected || (this.touchUI && (this.selected.size !== 1 || Boolean(this.touchMode)));
      }
    }
    if (!this.canvas.classList.contains("nmm-selecting")) this.updateSelectionLight();
  }

  updateSelectionLight() {
    if (!this.selectionFocus) return;
    const route = new Set();
    if (!this.boundaryDraft) {
      for (const node of this.selected) {
        for (let item = node; item && !route.has(item); item = this.focusParent(item)) route.add(item);
      }
    }
    const cards = [...route].map(node => this.cards.get(node)).filter(Boolean);
    this.focusLight.setSelection(cards, this.branchEdges, this.cards, Boolean(this.cameraPan));
  }

  addSelectionItems(menu) {
    const nodes = [...this.selected];
    if (this.boundaryDraft || !nodes.length || (nodes.length === 1 && this.cards.has(nodes[0]))) return false;
    const doc = this.doc;
    const members = nodes.filter(node => !this.summaryTargets.has(node));
    if (this.touchUI && members.length === nodes.length) {
      menu.addItem(item => item.setTitle(t("Move selected branches")).setIcon("move")
        .onClick(() => this.startTouchMove(doc, members)));
    }
    menu.addItem(item => item.setTitle(t("Add boundary")).setIcon("nmm-boundary").onClick(() => this.saveBoundary(doc, null, "", nodes)));
    if (members.length > 1 || (nodes.length === 1 && members[0]?.children.length)) {
      menu.addItem(item => item.setTitle(t("Summarize selection")).setIcon("nmm-summary")
        .onClick(() => this.summarizeSelection(doc, members)));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle(t("Cut")).setIcon("scissors").onClick(() => this.cutNodes(doc, nodes)));
    menu.addItem(item => item.setTitle(t("Copy")).setIcon("copy").onClick(() => this.copyNodes(doc, nodes)));
    menu.addItem(item => item.setTitle(t("Delete selected nodes ({n})", { n: nodes.length }))
      .onClick(() => this.deleteNodes(doc, nodes)));
    return true;
  }

  async summarizeSelection(doc, nodes) {
    const added = await this.mutate(updated => updated.addSelectionSummary(
      nodes.map(node => this.nodeIn(updated, doc, node)), "Node summary"));
    const title = this.cards.get(added)?.querySelector(".nmm-title");
    if (title) this.editNode(title, added);
  }

  selectBoundary(index) {
    if (this.activeBoundary === index && index === null) return;
    this.activeBoundary = index;
    if (index !== null) this.selected.clear();
    this.updateSelection();
    for (const element of this.stage.querySelectorAll("[data-boundary]")) {
      const active = Number(element.dataset.boundary) === index;
      element.classList.toggle("nmm-boundary-active", active);
      if (element.matches(".nmm-boundary-control")) element.hidden = !active;
      if (element.matches(".nmm-boundary-label")) element.setAttribute("aria-pressed", String(active));
    }
  }

  boundaryMenu(index, event, touch = false) {
    if (this.boundaryDraft || !this.doc?.boundaries[index]) return;
    const doc = this.doc;
    this.selectBoundary(index);
    const menu = new Menu();
    menu.addItem(item => item.setTitle(t("Edit label")).onClick(() => this.editBoundaryLabel(doc, index)));
    menu.addItem(item => item.setTitle(t("Edit members")).onClick(() => this.startBoundaryEdit(doc, index)));
    menu.addItem(item => item.setTitle(t("Remove boundary")).onClick(() => this.saveBoundary(doc, index, null)));
    this.showMapMenu(menu, event, touch);
  }

  closeRelationEditors() {
    for (const form of [this.boundaryForm, this.arrowForm]) {
      if (!form) continue;
      form.hidden = true;
      form.empty();
      form.onsubmit = form.onkeydown = null;
    }
  }

  openRelationEditor(form) {
    this.closeRelationEditors();
    form.hidden = false;
    const close = () => {
      form.hidden = true;
      form.empty();
      form.onsubmit = form.onkeydown = null;
      this.canvas.focus({ preventScroll: true });
    };
    form.onkeydown = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    return close;
  }

  editBoundaryLabel(doc, index) {
    if (this.doc !== doc) return;
    const form = this.boundaryForm;
    const close = this.openRelationEditor(form);
    const input = localize(form.createEl("input", { attr: { type: "text" } }),
      { placeholder: "Optional label", "aria-label": "Boundary label" });
    input.value = doc.boundaries[index].label;
    this.button(form, "Cancel", close);
    const save = form.createEl("button", { text: t("Save label"), attr: { type: "submit" } });
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      if (await this.saveBoundary(doc, index, input.value.trim())) close();
      else save.disabled = false;
    };
    input.focus({ preventScroll: true });
    input.select();
  }

  async saveBoundary(doc, index, label, nodes) {
    if (this.doc !== doc) {
      this.showError(new Error(t("The note has changed. Open the boundary again.")));
      return false;
    }
    const saved = await this.mutate(updated => {
      if (updated.source !== doc.source) throw new Error(t("The note changed while editing the boundary."));
      const boundaries = [...updated.boundaries];
      if (label === null) boundaries.splice(index, 1);
      else {
        const members = nodes ? [...nodes].sort((a, b) => a.line - b.line)
          .map(node => updated.ensureId(this.nodeIn(updated, doc, node))) : boundaries[index].members;
        boundaries[index ?? boundaries.length] = { label, members };
      }
      updated.setBoundaries(boundaries);
    });
    if (saved && this.doc) {
      if (index === null) {
        this.selected.clear();
        this.updateSelection();
      }
      this.selectBoundary(label === null ? null : index);
    }
    return saved;
  }

  startBoundaryEdit(doc, index) {
    if (this.doc !== doc) return;
    this.closeRelationEditors();
    this.resetTouchMode();
    this.boundaryDraft = { doc, index, members: new Set(doc.boundaries[index].members.map(id => doc.resolve(id)).filter(Boolean)) };
    this.boundaryTools.hidden = false;
    this.canvas.classList.add("nmm-editing-boundary");
    this.updateBoundaryDraft(this.boundaryDraft.members);
    this.canvas.focus({ preventScroll: true });
  }

  updateBoundaryDraft(members) {
    this.boundaryDraft.members = members;
    this.boundaryDone.disabled = !members.size;
    localize(this.boundaryTools.firstElementChild, { text: () => t("Edit boundary · {n} selected", { n: members.size }) });
    this.updateSelection();
    this.drawBoundaries();
  }

  cancelBoundaryEdit(redraw = true) {
    this.boundaryDraft = null;
    this.boundaryTools.hidden = true;
    this.canvas.classList.remove("nmm-editing-boundary");
    if (redraw) {
      this.updateSelection();
      this.drawBoundaries();
      this.canvas.focus({ preventScroll: true });
    }
  }

  async saveBoundaryMembers() {
    const draft = this.boundaryDraft;
    if (!draft?.members.size || this.boundaryDone.disabled) return;
    this.boundaryDone.disabled = true;
    if (await this.saveBoundary(draft.doc, draft.index, draft.doc.boundaries[draft.index].label, draft.members)) {
      if (this.boundaryDraft === draft) this.cancelBoundaryEdit();
    } else if (this.boundaryDraft === draft) this.boundaryDone.disabled = !draft.members.size;
  }

  focusNode(node, moveFocus = true) {
    const title = this.cards.get(node)?.querySelector(".nmm-title");
    if (!title) return;
    this.selectBoundary(null);
    this.selected = new Set([node]);
    this.updateSelection();
    if (moveFocus) title.focus({ preventScroll: true });
    return title;
  }

  async reload(file = this.file) {
    if (!file || !this.tree) return;
    const version = this.version;
    const sequence = ++this.readSequence;
    try {
      const source = await this.app.vault.read(file);
      if (version !== this.version || sequence < this.appliedRead || file !== this.file) return;
      this.appliedRead = sequence;
      if (this.doc?.source === source) return;
      this.traceMap("render-start");
      this.render(new Document(source, parseYaml));
      this.traceMap("render-complete");
    } catch (error) {
      if (version === this.version && sequence >= this.appliedRead) this.showError(error, "reload");
    }
  }

  updateHistoryButtons() {
    this.undoButton.disabled = Boolean(this.nodeFocus) || !this.undoStack.length;
    this.redoButton.disabled = Boolean(this.nodeFocus) || !this.redoStack.length;
  }

  historyFocus(doc) {
    const active = this.tree.ownerDocument.activeElement;
    const node = [...this.cards].find(([, card]) => card.contains(active))?.[0] || [...this.selected][0];
    return node && doc === this.doc ? node.id ?? node.line : undefined;
  }

  recordHistory(before, after, beforeFocus, afterFocus) {
    if (before === after) return;
    if (this.undoStack.at(-1)?.after !== before) this.undoStack.length = 0;
    this.undoStack.push({ before, after, beforeFocus, afterFocus });
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack.length = 0;
    this.updateHistoryButtons();
  }

  stepHistory(redo) {
    const file = this.file;
    const version = this.version;
    const from = redo ? this.redoStack : this.undoStack;
    const to = redo ? this.undoStack : this.redoStack;
    this.pending = this.pending.then(async () => {
      if (!file || this.file !== file || this.version !== version || !from.length) return;
      const entry = from.at(-1);
      const expected = redo ? entry.before : entry.after;
      const source = redo ? entry.after : entry.before;
      let conflict = false;
      this.traceMap("history-start", { redo });
      await this.app.vault.process(file, current => {
        if (current === expected) return source;
        conflict = true;
        return current;
      });
      if (this.file !== file || this.version !== version) return;
      this.traceMap("history-complete", { redo, conflict });
      if (conflict) {
        this.undoStack.length = this.redoStack.length = 0;
        new Notice("NotMindmap · " + t("The note changed outside the mind map. Editing history was cleared."));
      } else {
        to.push(from.pop());
      }
      this.updateHistoryButtons();
      await this.reload(file);
      if (!conflict && this.doc?.source === source) this.revealNode(this.resolveNode(redo ? entry.afterFocus : entry.beforeFocus));
    }).catch(error => this.showError(error, redo ? "redo" : "undo"));
    return this.pending;
  }

  mutate(apply, anchor) {
    const file = this.file;
    const version = this.version;
    const next = this.pending.then(async () => {
      if (!file || file !== this.file || version !== this.version) throw new Error(t("The active note has changed."));
      const displayed = this.doc;
      const beforeFocus = this.historyFocus(displayed);
      const position = anchor && this.cards.get(anchor)?.getBoundingClientRect();
      let before;
      let focus;
      let written;
      this.traceMap("save-start");
      await this.app.vault.process(file, current => {
        before = current;
        const updated = new Document(current, parseYaml);
        focus = apply(updated);
        written = updated.result();
        return written;
      });
      this.traceMap("save-complete", { changed: before !== written });
      if (file !== this.file || version !== this.version) return false;
      const originalFocus = before === displayed?.source ? anchor?.id ?? anchor?.line ?? beforeFocus : undefined;
      const afterFocus = typeof originalFocus === "number" && before !== written && focus === undefined ?
        undefined : focus ?? originalFocus;
      this.recordHistory(before, written, originalFocus, afterFocus);
      await this.reload(file);
      const focused = typeof focus === "string" ? this.doc?.resolve(focus) :
        Number.isInteger(focus) && this.doc?.source === written ? this.doc.nodes.find(node => node.line === focus) : undefined;
      if (focused) this.cards.get(focused)?.querySelector(".nmm-title")?.focus({ preventScroll: true });
      if (position && focused) this.keepPosition(focused, position);
      return focused || true;
    }).catch(error => {
      this.showError(error, "save");
      return false;
    });
    this.pending = next;
    return next;
  }

  resolveNode(key) {
    return typeof key === "string" ? this.doc?.resolve(key) : this.doc?.nodes.find(node => node.line === key);
  }

  captureView() {
    return { source: this.doc.source, pan: { ...this.pan }, zoom: this.zoom,
      collapsed: [...this.collapsed], branch: this.branchFocus?.id ?? this.branchFocus?.line,
      selected: [...this.selected].map(node => node.id ?? node.line) };
  }

  restoreView(slot, recover = true) {
    const saved = this[slot];
    if (!saved || !this.doc) return;
    this[slot] = null;
    if (slot === "branchReturn") this.searchReturn = saved.searchReturn ?? null;
    this.restoreViewState(saved, recover);
  }

  restoreViewState(saved, recover = true) {
    this.stopCameraPan();
    this.cameraAnchor = null;
    const valid = key => typeof key === "string" || saved.source === this.doc.source;
    this.collapsed = new Set(saved.collapsed.filter(valid));
    this.branchFocus = valid(saved.branch) ? this.resolveNode(saved.branch) : null;
    this.selected = new Set(saved.selected.filter(valid).map(key => this.resolveNode(key)).filter(Boolean));
    this.zoom = saved.zoom;
    this.pan = saved.pan;
    this.updateZoomLabel();
    this.updateSearchBack();
    this.render(this.doc, { preservePosition: false, recover });
  }

  focusBranch(node) {
    if (!this.doc || !this.cards.has(node)) return;
    this.stopCameraPan();
    this.branchReturn ??= { ...this.captureView(), searchReturn: this.searchReturn };
    this.searchReturn = null;
    this.updateSearchBack();
    this.branchFocus = node;
    this.traceMap("focus-enter");
    this.cameraAnchor = null;
    this.collapsed.delete(node.id ?? node.line);
    this.render(this.doc, { preservePosition: false, recover: false });
    this.recenter();
    this.focusNode(node);
  }

  addFocusItems(menu, node) {
    if (this.nodeFocus || this.branchReturn || this.selectionFocus) {
      menu.addItem(item => item.setTitle(t("Exit Focus")).setIcon("scan").onClick(() => this.exitFocus()));
      return;
    }
    const start = this.cards.has(node) ? node : this.doc?.roots.find(root => this.cards.has(root));
    if (start) menu.addItem(item => item.setTitle(t("Focus Reading")).setIcon("focus").onClick(() => this.enterNodeFocus(start)));
    if (start) menu.addItem(item => item.setTitle(t("Focus Selection")).setIcon("scan").onClick(() => {
      this.focusLight.clear();
      this.selectionFocus = true;
      this.traceMap("focus-enter");
      this.updateFocusButton();
      this.updateSelectionLight();
    }));
    if (this.cards.has(node)) {
      menu.addItem(item => item.setTitle(t("Focus Branch")).setIcon("scan").onClick(() => this.focusBranch(node)));
    }
  }

  exitFocus() {
    this.traceMap("focus-exit");
    if (this.selectionFocus) {
      this.selectionFocus = false;
      this.focusLight.setSelection([], this.branchEdges, this.cards, Boolean(this.cameraPan));
      this.updateFocusButton();
      return;
    }
    if (!this.nodeFocus) {
      this.restoreView("branchReturn");
      return;
    }
    this.stopCameraPan();
    this.cameraAnchor = null;
    const current = this.cards.get(this.nodeFocus.node);
    this.nodeFocus = null;
    this.setFocusCard(null);
    this.stopFocusSpeech();
    this.focusLight.reveal();
    this.applyCamera();
    this.updateFocusNavigation();
    this.updateFoldButtons();
    this.updateSelection();
    (current?.querySelector(".nmm-title") || this.canvas).focus({ preventScroll: true });
  }

  createFocusNavigation() {
    const nav = this.focusNavigation = this.canvas.createEl("nav", {
      cls: "nmm-focus-nav", attr: { hidden: true },
    });
    localize(nav, { "aria-label": "Focus Reading navigation" });
    nav.addEventListener("pointerdown", event => {
      this.suppressTouchClick = false;
      event.stopPropagation();
    });
    const controls = nav.createDiv("nmm-focus-buttons");
    const directions = localize(controls.createDiv({ cls: "nmm-focus-group nmm-focus-directions", attr: { role: "group" } }), { "aria-label": "Node directions" });
    this.focusDirections = [
      ["previous", "chevron-up", "Up", "W", "ArrowUp"],
      ["parent", "chevron-left", "Parent", "A", "ArrowLeft"],
      ["next", "chevron-down", "Down", "S", "ArrowDown"],
      ["child", "chevron-right", "Right", "D", "ArrowRight"],
    ].map(([direction, icon, label, letter, arrow]) => {
      const go = () => this.navigateFocus(direction);
      const button = this.toolbarIcon(directions, icon, label, go);
      localize(button, { title: () => t(label) + " · " + letter + " / " + arrow });
      button.setAttribute("aria-keyshortcuts", letter + " " + arrow);
      button.style.gridArea = direction;
      return { direction, button, shortcut: letter + " / " + arrow };
    });
    const steps = localize(controls.createDiv({ cls: "nmm-focus-group", attr: { role: "group" } }), { "aria-label": "Reading steps" });
    this.stepBack = this.toolbarIcon(steps, "skip-back", "Step Back", () => this.stepFocus(true));
    this.stepForward = this.toolbarIcon(steps, "skip-forward", "Step Forward", () => this.stepFocus(false));
    localize(this.stepBack, { title: () => t("Step Back") + " · Shift+Space" });
    localize(this.stepForward, { title: () => t("Step Forward") + " · Space" });
    this.stepBack.setAttribute("aria-keyshortcuts", "Shift+Space");
    this.stepForward.setAttribute("aria-keyshortcuts", "Space");
    const tools = localize(controls.createDiv({ cls: "nmm-focus-group", attr: { role: "group" } }), { "aria-label": "Read aloud, search, and exit" });
    this.focusSpeechButton = this.toolbarIcon(tools, "volume-2", "Read aloud", () => {
      if (this.focusSpeechEnabled) return this.stopFocusSpeech();
      this.setFocusSpeechEnabled(true);
      void this.speakFocusNode();
    });
    this.focusSpeechButton.classList.add("nmm-focus-speech-button");
    this.setFocusSpeechEnabled(false);
    this.focusSearch = this.toolbarIcon(tools, "search", "Find nodes", () => this.findNode());
    this.toolbarIcon(tools, "x", "Exit Focus", () => this.exitFocus());
    this.focusSpeechStatus = nav.createSpan({ cls: "nmm-focus-order nmm-speech-status", attr: { role: "status", hidden: true } });
  }

  showFocusSpeechStatus(message = "") {
    localize(this.focusSpeechStatus, { text: message });
    this.focusSpeechStatus.hidden = !message;
  }

  setFocusSpeechEnabled(enabled) {
    this.focusSpeechEnabled = enabled;
    this.focusSpeechButton.setAttribute("aria-pressed", String(enabled));
    setIcon(this.focusSpeechButton, enabled ? "volume-2" : "volume-x");
  }

  cancelFocusSpeech() {
    clearTimeout(this.focusSpeechStartTimer);
    if (speakingView !== this) return;
    speakingView = null;
    this.focusSpeechUtterance = null;
    this.focusSpeechSynthesis?.cancel();
  }

  stopFocusSpeech() {
    this.showFocusSpeechStatus();
    if (!this.focusSpeechEnabled) return;
    this.focusSpeechRequest = null;
    this.setFocusSpeechEnabled(false);
    this.cancelFocusSpeech();
  }

  async speakFocusNode() {
    if (!this.focusSpeechEnabled) return;
    const node = this.nodeFocus?.node;
    const request = this.focusSpeechRequest = {};
    this.cancelFocusSpeech();
    const owner = this.canvas.ownerDocument.defaultView;
    const synth = owner.speechSynthesis;
    const fail = message => {
      if (this.focusSpeechRequest !== request) return;
      this.stopFocusSpeech();
      this.showFocusSpeechStatus(message);
    };
    if (!synth || !owner.SpeechSynthesisUtterance) {
      return fail(t("System speech is unavailable in this version of Obsidian."));
    }
    if (!node || node.tableEnd) return this.showFocusSpeechStatus("No text to read in this node.");
    const content = this.cards.get(node)?.querySelector(".nmm-node-text");
    if (!content) return;
    const ready = this.focusTextReady.get(content);
    if (ready) {
      // WebKit needs the first speak() call in the user gesture.
      if (Platform.isIos) return fail(t("This node is still loading. Tap Read aloud again."));
      await ready;
    }
    if (this.focusSpeechRequest !== request) return;
    const plain = content.cloneNode(true);
    for (const ignored of plain.querySelectorAll("pre, code, table, .math, mjx-container, .internal-embed, img, audio, video")) {
      ignored.replaceWith(" ");
    }
    for (const block of plain.querySelectorAll("br, p, li, blockquote, h1, h2, h3, h4, h5, h6")) block.after(" ");
    const text = plain.textContent.replace(/\s+/g, " ").trim();
    if (!text || !(node.text || node.detail.some(Boolean))) {
      return this.showFocusSpeechStatus("No text to read in this node.");
    }
    this.showFocusSpeechStatus("Starting system speech…");
    let voices = synth.getVoices();
    if (!voices.length) {
      const loading = preloadSystemVoices();
      if (Platform.isIos) return fail(t("System voices are still loading or unavailable. Check your device voice settings and try again."));
      await loading;
      if (this.focusSpeechRequest !== request) return;
      voices = synth.getVoices();
    }
    const local = voices.filter(voice => voice.localService === true);
    const chinese = (text.match(/\p{Script=Han}/gu) || []).length;
    const english = (text.match(/[a-z]+/gi) || []).length;
    const language = chinese && chinese >= english ? "zh" : english ? "en" : owner.navigator.language?.split("-")[0];
    const matches = local.filter(voice => voice.lang.toLowerCase().split(/[-_]/)[0] === language);
    const candidates = language === "zh" || language === "en" || matches.length ? matches : local;
    const quality = voice => {
      const label = voice.name || "";
      if (/\b(natural|premium|neural)\b/i.test(label)) return 3;
      if (/\b(enhanced|high quality)\b/i.test(label)) return 2;
      return voice.default ? 1 : 0;
    };
    const voice = candidates.sort((a, b) => quality(b) - quality(a))[0];
    if (!voice) return fail(t("No matching offline system voice is available. Install one in your device settings."));
    speakingView?.stopFocusSpeech();
    this.focusSpeechSynthesis = synth;
    speakingView = this;
    const utterance = new owner.SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = this.settings.speechRate;
    const clearStartTimer = () => {
      if (this.focusSpeechRequest === request) clearTimeout(this.focusSpeechStartTimer);
    };
    const voiceName = voice.name || voice.lang;
    utterance.onstart = () => {
      clearStartTimer();
      if (this.focusSpeechRequest === request) this.showFocusSpeechStatus(() => t("Reading · {voice}", { voice: voiceName }));
    };
    utterance.onend = () => {
      clearStartTimer();
      if (this.focusSpeechRequest !== request || speakingView !== this) return;
      speakingView = null;
      this.focusSpeechUtterance = null;
      this.showFocusSpeechStatus(() => t("System playback ended · {voice}", { voice: voiceName }));
    };
    utterance.onerror = event => {
      if (event.error === "interrupted" || event.error === "canceled") utterance.onend();
      else if (event.error === "not-allowed") fail(t("Obsidian needs a tap to start speech. Tap Read aloud again."));
      else fail(t("Obsidian could not play this offline system voice.") + (event.error ? " (" + event.error + ")" : ""));
    };
    this.focusSpeechStartTimer = setTimeout(() => {
      fail(t("System speech did not start. Check the device voice settings and tap Read aloud again."));
    }, 5000);
    try {
      this.focusSpeechUtterance = utterance;
      synth.speak(utterance);
    } catch {
      fail(t("Obsidian could not play this offline system voice."));
    }
  }

  focusParent(node) {
    const summary = this.summaryTargets.has(node) && this.doc.summaries.find(entry => entry.target === node.id);
    return summary?.members ? commonAncestor(summary.members.map(id => this.doc.resolve(id)).filter(Boolean))
      : summary ? this.doc.resolve(summary.source) : node.parent;
  }

  focusAncestors() {
    const result = [];
    const visited = new Set([this.nodeFocus.node]);
    for (let node = this.focusParent(this.nodeFocus.node); node && !visited.has(node); node = this.focusParent(node)) {
      visited.add(node);
      result.unshift(node);
    }
    return result;
  }

  focusNeighbor(direction) {
    const node = this.nodeFocus.node;
    const parent = this.focusParent(node);
    if (direction === "parent") return parent;
    if (direction === "child") {
      return this.focusChildren(node)[0] ?? this.focusOrder(true).next.get(node);
    }
    const previous = direction === "previous";
    const siblings = this.focusChildren(parent);
    const index = siblings.indexOf(node);
    return (index >= 0 ? siblings[index + (previous ? -1 : 1)] : undefined) ??
      this.focusOrder(false)[previous ? "previous" : "next"].get(node);
  }

  navigateFocus(direction) {
    const node = this.focusNeighbor(direction);
    if (!node) return;
    this.visitFocusNode(node);
  }

  focusChildren(node) {
    return [
      ...(node?.children ?? this.doc.roots).filter(child => !this.summaryTargets.has(child)),
      ...(this.summaryByNode.get(node ?? null) ?? []).map(group => group.target),
    ];
  }

  focusOrder(depthFirst) {
    const state = this.nodeFocus;
    if (state.orders?.doc !== this.doc) state.orders = { doc: this.doc };
    const key = depthFirst ? "depth" : "breadth";
    if (state.orders[key]) return state.orders[key];
    const queue = this.focusChildren(null);
    if (depthFirst) queue.reverse();
    const seen = new Set();
    const previous = new Map();
    const next = new Map();
    let prior;
    for (let index = 0; depthFirst ? queue.length : index < queue.length; index++) {
      const node = depthFirst ? queue.pop() : queue[index];
      if (seen.has(node)) continue;
      seen.add(node);
      if (prior) {
        next.set(prior, node);
        previous.set(node, prior);
      }
      prior = node;
      const children = this.focusChildren(node);
      for (const child of depthFirst ? children.reverse() : children) queue.push(child);
    }
    return state.orders[key] = { previous, next };
  }

  nextFocusStep() {
    const state = this.nodeFocus;
    return state.history[state.index + 1] ?? this.focusOrder(true).next.get(state.node);
  }

  stepFocus(back) {
    const state = this.nodeFocus;
    const node = back ? state.history[state.index - 1] : this.nextFocusStep();
    if (!node) return;
    const index = state.index + (back ? -1 : 1);
    this.visitFocusNode(node, index < state.history.length ? index : undefined);
  }

  updateFocusNavigation() {
    const active = Boolean(this.nodeFocus);
    this.focusNavigation.hidden = !active;
    if (this.selectModeButton) this.selectModeButton.disabled = active;
    this.updateHistoryButtons();
    this.updateSearchBack();
    if (!active) return;
    for (const { direction, button, shortcut } of this.focusDirections) {
      const target = this.focusNeighbor(direction);
      button.disabled = !target;
      const label = button.getAttribute("aria-label");
      const destination = target?.text?.trim().slice(0, 48);
      button.title = (destination ? label + " → " + destination : label) + " · " + shortcut;
    }
    this.stepBack.disabled = this.nodeFocus.index === 0;
    this.stepForward.disabled = !this.nextFocusStep();
    const activeButton = this.canvas.ownerDocument.activeElement;
    if (this.focusNavigation.contains(activeButton) && activeButton.disabled) {
      this.cards.get(this.nodeFocus.node)?.querySelector(".nmm-title")?.focus({ preventScroll: true });
    }
  }

  updateSearchBack() {
    this.backButton.hidden = Boolean(this.nodeFocus) || !this.searchReturn;
  }

  returnFromSearch() {
    return this.restoreView("searchReturn");
  }

  async enterNodeFocus(node) {
    const file = this.file;
    const key = node.id ?? node.line;
    const source = this.doc.source;
    const active = this.canvas.ownerDocument.activeElement;
    if (this.tree.contains(active) && active.matches("input, textarea, [contenteditable]")) active.blur();
    await this.pending;
    if (this.file !== file || !this.doc || this.nodeFocus || this.branchReturn ||
        (!node.id && this.doc.source !== source && this.resolveNode(key)?.text !== node.text) ||
        !this.cards.has(this.resolveNode(key))) return;
    node = this.resolveNode(key);
    this.stopCameraPan();
    this.resetTouchMode();
    this.closeReference();
    this.clearArrowHover();
    this.selectedArrow = this.arrowEndpoint = null;
    this.nodeFocus = {
      node, returnView: this.captureView(), unfolded: new Set(),
      history: [node], index: 0,
    };
    this.traceMap("focus-enter");
    this.setFocusCard(this.cards.get(node));
    this.showFocusSpeechStatus();
    this.focusLight.enter(this.cards.get(node));
    if (this.canvas.ownerDocument.defaultView.speechSynthesis) void preloadSystemVoices();
    this.cards.get(node).querySelector(".nmm-title").focus({ preventScroll: true });
    this.updateFocusNavigation();
    this.updateFoldButtons();
    this.updateArrowHighlights();
    this.showNodeInViewport(node, true, 0);
  }

  visitFocusNode(node, historyIndex) {
    const state = this.nodeFocus;
    if (!state || !node || !this.doc.nodes.includes(node) || node === state.node) return;
    const returningToAncestor = this.focusAncestorCards.has(this.cards.get(node));
    this.stopCameraPan();
    this.closeReference();
    const prior = state.node;
    const previous = this.cards.get(prior);
    const from = this.focusLight.position();
    if (historyIndex === undefined) {
      state.history.splice(state.index + 1, state.history.length, node);
      state.index++;
    } else state.index = historyIndex;
    state.node = node;
    if (!this.cards.has(node)) {
      const position = previous?.getBoundingClientRect();
      this.unfoldPathTo(node, state.unfolded);
      this.render(this.doc, { preservePosition: false, recover: false });
      this.keepPosition(prior, position);
    }
    const card = this.cards.get(node);
    this.setFocusCard(card);
    const duration = this.focusLight.move(card, returningToAncestor ? null : from);
    if (!this.focusNavigation.contains(this.canvas.ownerDocument.activeElement)) {
      card.querySelector(".nmm-title").focus({ preventScroll: true });
    }
    this.updateFocusNavigation();
    this.showNodeInViewport(node, true, duration);
    void this.speakFocusNode();
  }

  setFocusCard(active) {
    this.selectImageFrame(null);
    this.focusAncestorCards = new Map();
    if (active) {
      for (const node of this.focusAncestors()) {
        const card = this.cards.get(node);
        if (card && card !== active) this.focusAncestorCards.set(card, node);
      }
    }
    this.focusLight.ancestors = [...this.focusAncestorCards.keys()];
    this.updateFocusRoute();
    for (const card of this.cards.values()) {
      const ancestor = this.focusAncestorCards.has(card);
      card.inert = Boolean(active && card !== active && !ancestor);
      for (const control of card.querySelectorAll(".nmm-node-actions, .nmm-table-grip, .nmm-image-handle, .nmm-image-menu, .nmm-sort, .nmm-table-tools")) {
        control.inert = Boolean(active);
      }
      for (const button of card.querySelectorAll(".nmm-table-size")) {
        button.inert = Boolean(active && card !== active);
      }
    }
    for (const layer of this.focusRelations) layer.toggleAttribute("inert", Boolean(active));
    if (active) this.cardObserver.observe(active);
  }

  updateFocusRoute() {
    const routeNodes = new Set(this.focusAncestorCards.values());
    if (this.nodeFocus) routeNodes.add(this.nodeFocus.node);
    this.focusLight.paths = [];
    const Path = this.canvas.ownerDocument.defaultView.Path2D;
    for (const [node, edge] of this.branchEdges ?? []) {
      if (routeNodes.has(node) && routeNodes.has(node.parent)) {
        this.focusLight.paths.push(new Path(edge.getAttribute("d")));
      }
    }
  }

  syncFocusLight() {
    this.focusLight.zoom = this.zoom;
    this.focusLight.sync(Boolean(this.cameraPan));
  }

  unfoldPathTo(node, unfolded) {
    const visited = new Set();
    for (let item = node; item && !visited.has(item); item = this.focusParent(item)) {
      visited.add(item);
      if (unfolded && item === node) continue;
      const key = item.id ?? item.line;
      if (this.collapsed.delete(key)) unfolded?.add(key);
    }
  }

  findNode() {
    if (!this.doc) return;
    const view = this;
    const doc = this.doc;
    const searchText = new Map(doc.nodes.map(node => [node, [
      doc.editorText(node), ...node.tables.flatMap(table => table.rows.flat())
    ].join(" ").toLocaleLowerCase()]));
    const picker = new class extends SuggestModal {
      getSuggestions(query) {
        const words = query.toLocaleLowerCase().trim().split(/\s+/);
        return doc.nodes.filter(node => words.every(word => searchText.get(node).includes(word))).slice(0, 100);
      }
      renderSuggestion(node, el) {
        el.createDiv({ text: node.text || t("Empty node") });
        const trail = [];
        for (let item = node.parent; item; item = item.parent) trail.unshift(item.text);
        if (trail.length) el.createDiv({ cls: "nmm-search-trail", text: trail.join(" / ") });
      }
      onChooseSuggestion(node) {
        if (doc !== view.doc) return;
        if (view.nodeFocus) {
          view.visitFocusNode(node);
        } else {
          view.searchReturn ??= view.captureView();
          view.updateSearchBack();
          view.revealNode(node);
        }
      }
    }(this.app);
    picker.setPlaceholder(t("Search nodes and tables"));
    picker.open();
  }

  revealNode(node, keepCamera = false) {
    if (!node) return;
    this.stopCameraPan();
    this.cameraAnchor = null;
    if (!this.cards.has(node)) {
      this.unfoldPathTo(node);
      this.render(this.doc, { preservePosition: false, recover: false });
      if (!this.cards.has(node) && this.branchFocus) {
        this.branchFocus = null;
        this.render(this.doc, { preservePosition: false, recover: false });
      }
    }
    const card = this.cards.get(node);
    if (!card) return;
    if (keepCamera) {
      this.showNodeInViewport(node);
    } else {
      const box = this.box(card);
      this.pan = { x: this.canvas.clientWidth / 2 - box.x * this.zoom,
        y: this.canvas.clientHeight / 2 - box.y * this.zoom };
      this.applyCamera();
    }
    this.focusNode(node);
    this.highlightNode(node);
  }

  viewportFrame(canvas) {
    const viewport = this.touchUI && this.canvas.ownerDocument.defaultView.visualViewport;
    return {
      left: Math.max(canvas.left, viewport?.offsetLeft ?? canvas.left),
      top: Math.max(canvas.top, viewport?.offsetTop ?? canvas.top),
      right: Math.min(canvas.right, viewport ? viewport.offsetLeft + viewport.width : canvas.right),
      bottom: Math.min(canvas.bottom, viewport ? viewport.offsetTop + viewport.height : canvas.bottom),
    };
  }

  mobileOverlayFrame(bounds) {
    const frame = this.viewportFrame(bounds);
    const owner = this.canvas.ownerDocument;
    const win = owner.defaultView;
    const clearance = this.mobileBottomClearance.getBoundingClientRect().height;
    frame.bottom = Math.min(frame.bottom, win.innerHeight - clearance);
    for (const bar of owner.querySelectorAll(".mobile-navbar, .mobile-toolbar")) {
      const box = bar.getBoundingClientRect();
      if (!box.height || box.top < frame.top || box.top >= frame.bottom ||
          box.right <= frame.left || box.left >= frame.right) continue;
      const style = win.getComputedStyle(bar);
      if (style.visibility === "visible" && Number(style.opacity) > 0) frame.bottom = box.top;
    }
    return frame;
  }

  updateReferenceInset() {
    if (!this.mobileBottomClearance || this.reference.panel.hidden) return;
    const panel = this.reference.panel;
    const bounds = panel.getBoundingClientRect();
    panel.style.setProperty("--nmm-reference-bottom-inset", Math.max(0, bounds.bottom - this.mobileOverlayFrame(bounds).bottom) + "px");
  }

  updateViewportAfterResize(canvasResized) {
    if (this.initialRootPending) this.placeInitialRoot();
    if (this.nodeFocus && canvasResized) {
      this.showNodeInViewport(this.nodeFocus.node, false);
    } else if (this.doc && !this.cameraPan && !this.touchPoints.size && !this.cancelCanvasGesture && !this.moving) {
      this.applyCamera();
      this.recoverMapInViewport();
    }
  }

  recoverMapInViewport(preferred, animate = true) {
    const frame = this.viewportFrame(this.canvas.getBoundingClientRect());
    if (frame.left >= frame.right || frame.top >= frame.bottom) return;
    const visible = card => {
      if (!card?.isConnected) return false;
      const box = card.getBoundingClientRect();
      return Math.min(box.right, frame.right) > Math.max(box.left, frame.left) &&
        Math.min(box.bottom, frame.bottom) > Math.max(box.top, frame.top);
    };

    if (this.nodeFocus) {
      const node = this.nodeFocus.node;
      if (!visible(this.cards.get(node))) this.showNodeInViewport(node, animate);
      return;
    }
    for (const card of this.cards.values()) {
      if (visible(card)) return;
    }
    if (!this.cards.size) {
      const empty = this.tree.querySelector(".nmm-empty");
      if (empty && !visible(empty)) {
        this.stopCameraPan();
        this.cameraAnchor = null;
        if (animate) this.panCameraTo({ x: 0, y: 0 }, 200);
        else {
          this.pan = { x: 0, y: 0 };
          this.applyCamera();
        }
      }
      return;
    }

    let target = preferred || this.selected.values().next().value;
    while (target && !this.cards.has(target)) target = target.parent;
    target ??= this.cards.has(this.branchFocus) ? this.branchFocus :
      this.doc.roots.find(node => this.cards.has(node)) || this.cards.keys().next().value;
    this.showNodeInViewport(target, animate);
  }

  showNodeInViewport(node, animate = true, duration) {
    const card = this.cards.get(node);
    if (!card) return;
    this.stopCameraPan();
    this.cameraAnchor = null;
    const canvas = this.canvas.getBoundingClientRect();
    const frame = this.nodeFocus && this.touchUI ? this.mobileOverlayFrame(canvas) : this.viewportFrame(canvas);
    if (this.nodeFocus && this.touchUI) {
      this.focusNavigation.style.setProperty("--nmm-focus-bottom-inset", Math.max(0, canvas.bottom - frame.bottom) + "px");
    }
    if (this.nodeFocus && this.focusNavigation.offsetHeight) {
      const navTop = canvas.top + this.focusNavigation.offsetTop - 6;
      if (navTop > frame.top) frame.bottom = Math.min(frame.bottom, navTop);
    }
    if (frame.left >= frame.right || frame.top >= frame.bottom) return;
    const rect = card.getBoundingClientRect();
    if (this.touchUI && !this.nodeFocus && !card.querySelector(".nmm-inline-edit")) {
      const actions = card.querySelector(".nmm-node-actions").getBoundingClientRect();
      if (actions.right - rect.left <= frame.right - frame.left - 24) frame.right -= actions.right - rect.right;
    }
    const shift = (start, end, low, high) => {
      const margin = Math.min(72, (high - low) * .12);
      low += margin;
      high -= margin;
      if (end - start > high - low) return this.nodeFocus || start < low || start > high ? low - start : 0;
      return Math.max(low - start, 0) + Math.min(high - end, 0);
    };
    let dx = shift(rect.left, rect.right, frame.left, frame.right);
    let dy = shift(rect.top, rect.bottom, frame.top, frame.bottom);
    if (this.nodeFocus) {
      let left = rect.left, right = rect.right, top = rect.top, bottom = rect.bottom;
      for (const ancestor of [...this.focusAncestorCards.keys()].reverse()) {
        const box = ancestor.getBoundingClientRect();
        const nextLeft = Math.min(left, box.left), nextRight = Math.max(right, box.right);
        const nextTop = Math.min(top, box.top), nextBottom = Math.max(bottom, box.bottom);
        if (nextRight - nextLeft > (frame.right - frame.left) * .76 ||
            nextBottom - nextTop > (frame.bottom - frame.top) * .76) break;
        left = nextLeft;
        right = nextRight;
        top = nextTop;
        bottom = nextBottom;
      }
      dx = shift(left, right, frame.left, frame.right);
      dy = shift(top, bottom, frame.top, frame.bottom);
    }
    const target = { x: this.pan.x + dx, y: this.pan.y + dy };
    if (animate) {
      const distance = Math.hypot(target.x - this.pan.x, target.y - this.pan.y);
      const travel = distance / FOCUS_SPEED;
      const cameraDuration = this.nodeFocus ? (duration ? Math.max(duration, travel) : Math.min(travel, 480)) : 200;
      this.panCameraTo(target, cameraDuration, this.nodeFocus ? FOCUS_EASING : undefined);
    }
    else {
      this.pan = target;
      this.applyCamera();
    }
  }

  stopCameraPan() {
    if (!this.cameraPan) return;
    const { animation, timer } = this.cameraPan;
    const style = this.stage.ownerDocument.defaultView.getComputedStyle(this.stage);
    const matrix = new DOMMatrix(style.transform);
    this.pan = { x: matrix.e + (parseFloat(style.left) || 0), y: matrix.f + (parseFloat(style.top) || 0) };
    clearTimeout(timer);
    animation.cancel();
    this.cameraPan = null;
    this.applyCamera();
  }

  panCameraTo(target, duration, easing = "cubic-bezier(.22,.61,.36,1)") {
    if (target.x === this.pan.x && target.y === this.pan.y) return;
    const owner = this.canvas.ownerDocument.defaultView;
    const position = () => ({
      left: this.stage.style.left, top: this.stage.style.top, transform: this.stage.style.transform,
    });
    const from = position();
    this.pan = target;
    this.applyCamera();
    if (owner.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = this.stage.animate([from, position()],
      { duration, easing });
    const timer = setTimeout(() => {
      animation.cancel();
      this.cameraPan = null;
      this.syncFocusLight();
    }, duration + 25);
    this.cameraPan = { animation, timer };
    this.syncFocusLight();
  }

  animateFeedback(element, frames, duration) {
    if (element && !element.ownerDocument.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      element.animate(frames, { duration, easing: "ease-out" });
    }
  }

  highlightNode(node) {
    this.animateFeedback(this.cards.get(node), [
      { outline: "2px solid var(--nmm-line)", outlineOffset: "2px" },
      { outline: "2px solid transparent", outlineOffset: "5px" },
    ], 280);
    this.animateFeedback(this.branchEdges.get(node), [
      { stroke: "var(--nmm-line)", strokeWidth: 2.4 },
      { stroke: "var(--nmm-branch-stroke)", strokeWidth: "var(--nmm-branch-width)" },
    ], 280);
  }

  keepPosition(node, rect) {
    if (!rect || !this.cards.has(node)) return;
    this.stopCameraPan();
    const canvas = this.canvas.getBoundingClientRect();
    this.cameraAnchor = { node, x: rect.left - canvas.left, y: rect.top - canvas.top };
    this.applyCamera();
  }

  nodeIn(updated, displayed, node) {
    const found = node.id ? updated.resolve(node.id) : updated.source === displayed.source
      ? updated.nodes.find(item => item.line === node.line)
      : null;
    if (!found || updated.editorText(found) !== displayed.editorText(node)) throw new Error(t("The node has changed. Try again."));
    return found;
  }

  showError(error, operation = "map") {
    this.diagnostics.recordError("operation-error", error, { operation, view: this.markerId });
    const message = error?.message || String(error);
    console.error("NotMindmap: " + (error?.stack || message));
    new Notice("NotMindmap · " + message);
  }

  button(parent, label, action, title = label) {
    const button = parent.createEl("button", { attr: { type: "button" } });
    localize(button, { ...(title && { title }), "aria-label": title, ...(label && { text: label }) });
    button.addEventListener("click", action);
    return button;
  }

  matchRenderedNode(previous, doc, node) {
    if (doc === previous) return node;
    if (node.id) return doc.resolve(node.id);
    const original = previous.lines[node.line];
    const candidates = doc.nodes.filter(candidate => doc.lines[candidate.line] === original);
    return candidates.length === 1 ? candidates[0] : candidates.find(candidate => candidate.line === node.line);
  }

  captureRenderViewport(preferred, preservePosition, follow) {
    const active = this.tree.ownerDocument.activeElement;
    const focused = [...this.cards].find(([, card]) => card.contains(active))?.[0];
    let anchor = preferred || this.nodeFocus?.node || focused || [...this.selected][0] || this.branchFocus || this.doc?.roots[0];
    const summaryAnchor = this.groups.find(group => group.target === anchor);
    if (summaryAnchor && !this.nodeFocus) {
      anchor = (summaryAnchor.members || summaryAnchor.source?.children || []).find(node => this.cards.has(node)) ||
        summaryAnchor.source || this.doc?.roots.find(node => !this.summaryTargets.has(node));
    }
    let position = preservePosition && this.cards.get(anchor)?.getBoundingClientRect();
    if (position && anchor && !follow(anchor)) {
      let survivor = anchor.parent;
      while (survivor && !follow(survivor)) survivor = survivor.parent;
      survivor ??= [...this.cards.keys()].find(node => follow(node));
      anchor = survivor;
      position = survivor && this.cards.get(survivor)?.getBoundingClientRect();
    }
    return { anchor, position, focused };
  }

  prepareRelationEditorsForRender(doc) {
    if (!this.doc || this.doc === doc) return;
    this.cancelSummaryResize?.();
    this.closeRelationEditors();
    if (this.boundaryDraft) this.cancelBoundaryEdit(false);
    if (this.activeBoundary != null) {
      const previous = JSON.stringify(this.doc.boundaries[this.activeBoundary]);
      const same = doc.boundaries.findIndex(boundary => JSON.stringify(boundary) === previous);
      this.activeBoundary = same < 0 ? null : same;
    }
  }

  rebindRenderedState(doc, follow) {
    const documentChanged = this.doc && this.doc !== doc;
    if (documentChanged) {
      this.expandedTables = new Map([...this.expandedTables].flatMap(([node, tables]) => {
        const next = follow(node);
        return next ? [[next, tables]] : [];
      }));
    }
    if (this.formatChoice && documentChanged) {
      const state = this.formatChoice;
      const next = follow(state.node) || (this.nodeEditor?.node === state.node || this.changingFormat ?
        doc.nodes.find(item => item.line === state.node.line) : undefined);
      this.formatChoice = next ? { ...state, node: next } : null;
    }
    this.selected = new Set([...this.selected].map(follow).filter(Boolean));
    if (this.branchFocus) this.branchFocus = follow(this.branchFocus);
    if (!documentChanged) return;

    const remap = key => {
      const node = this.resolveNode(key);
      const next = node && follow(node);
      return next && (next.id ?? next.line);
    };
    if (this.nodeFocus) this.rebindReadingState(doc, follow, remap);
    this.collapsed = new Set([...this.collapsed].map(remap).filter(key => key !== undefined));
  }

  rebindReadingState(doc, follow, remap) {
    const state = this.nodeFocus;
    const unfolded = state.unfolded;
    state.node = follow(state.node);
    const history = [];
    let historyIndex;
    for (const [index, prior] of state.history.entries()) {
      const next = index === state.index ? state.node : follow(prior);
      if (next && history.at(-1) !== next) history.push(next);
      if (index === state.index) historyIndex = history.length - 1;
    }
    state.history = history;
    state.index = historyIndex;
    state.unfolded = new Set([...unfolded].map(remap).filter(key => key !== undefined));
    state.returnView.collapsed = state.returnView.collapsed.map(remap).filter(key => key !== undefined);
    state.returnView.selected = state.returnView.selected.map(remap).filter(key => key !== undefined);
    state.returnView.source = doc.source;
    if (!state.node) {
      this.nodeFocus = null;
      this.stopFocusSpeech();
      this.setFocusCard(null);
      this.focusLight.clear();
      for (const key of unfolded) this.collapsed.add(key);
      this.pan = { ...state.returnView.pan };
      this.zoom = state.returnView.zoom;
      this.updateZoomLabel();
    }
  }

  restoreRenderViewport({ anchor, position }, follow, recover) {
    const nextAnchor = anchor && follow(anchor);
    if (position) this.keepPosition(nextAnchor, position);
    this.draw();
    if (recover) {
      let ancestor = anchor;
      let target = nextAnchor;
      while (!this.cards.has(target) && ancestor?.parent) {
        ancestor = ancestor.parent;
        target = follow(ancestor);
      }
      this.recoverMapInViewport(target ?? nextAnchor);
    }
  }

  render(doc, { preservePosition = true, anchor: preferred, recover = true } = {}) {
    this.stopCameraPan();
    this.cancelBoundaryResize?.();
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearTouch();
    this.clearDrop();
    this.prepareRelationEditorsForRender(doc);
    const previous = this.doc;
    const follow = node => this.matchRenderedNode(previous, doc, node);
    const viewport = this.captureRenderViewport(preferred, preservePosition, follow);
    this.cameraAnchor = null;
    this.rebindRenderedState(doc, follow);
    this.clearRenderers();
    this.renderers = this.addChild(new Component());
    this.doc = doc;
    this.cardObserver.disconnect();
    this.cards.clear();
    this.groups = [];
    this.tree.empty();
    this.count = 0;
    const summaryByNode = new Map();
    const summaryTargets = new Set();
    let broken = 0;
    for (const entry of doc.summaries) {
      const target = doc.resolve(entry.target);
      const members = (entry.members || [entry.source]).map(id => doc.resolve(id));
      const source = members.every(Boolean) && (entry.members ? commonAncestor(members) : members[0]);
      if (!target || members.some(node => !node || node === target) ||
          summaryTargets.has(target) || (!entry.members && target.parent !== source)) {
        broken++;
        continue;
      }
      const group = { source, members: entry.members ? members : null, target };
      const groups = summaryByNode.get(source || null) || [];
      groups.push(group);
      summaryByNode.set(source || null, groups);
      summaryTargets.add(target);
    }
    this.summaryByNode = summaryByNode;
    this.summaryTargets = summaryTargets;
    if (this.nodeFocus) this.unfoldPathTo(this.nodeFocus.node, this.nodeFocus.unfolded);
    this.updateFoldButtons();
    const ignored = doc.arrows.filter(entry => !doc.resolve(entry.source) || !doc.resolve(entry.target)).length +
      doc.boundaries.filter(entry => entry.members.some(id => !doc.resolve(id))).length;
    this.status.setText(doc.frontmatterError?.message ||
      (broken + ignored ? t("{n} relations refer to missing or invalid nodes.", { n: broken + ignored }) : ""));
    if (!doc.roots.length) localize(this.tree.createDiv("nmm-empty"), { text: "Add a heading or list item in Markdown." });
    for (const root of this.branchFocus ? [this.branchFocus] : doc.roots) {
      if (summaryTargets.has(root)) {
        if (!this.branchFocus) continue;
        const group = [...summaryByNode.values()].flat().find(entry => entry.target === root);
        this.renderSummary(this.tree, group, null);
      } else {
        this.renderBranch(this.tree, root);
      }
    }
    if (!this.branchFocus) for (const group of summaryByNode.get(null) || []) this.renderSummary(this.tree, group);
    for (const [node, card] of this.cards) {
      if (node.heading || doc.boundaries.length || doc.summaries.length || this.nodeFocus?.node === node) this.cardObserver.observe(card);
    }
    const represented = new Set(this.cards.keys());
    for (const [node, card] of this.cards) {
      if (card.querySelector(":scope > .nmm-node-actions > .nmm-fold")) {
        for (const member of this.foldedMembers(node)) represented.add(member);
      }
    }
    this.selected = new Set([...this.selected].filter(node => represented.has(node)));
    this.updateFocusNavigation();
    this.updateSelection();
    if (this.nodeFocus) {
      const activeCard = this.cards.get(this.nodeFocus.node);
      this.setFocusCard(activeCard);
      this.focusLight.setCard(activeCard);
    }
    this.restoreRenderViewport(viewport, follow, recover);
    if (viewport.focused) {
      const focused = this.nodeFocus?.node || follow(viewport.focused);
      this.cards.get(focused)?.querySelector(".nmm-title")?.focus({ preventScroll: true });
    }
  }

  renderBranch(parent, node) {
    if (this.cards.has(node)) return;
    const branch = parent.createDiv("nmm-branch");
    const card = this.renderCard(branch, node, false);
    const children = node.children.filter(child => !this.summaryTargets.has(child));
    const summaries = this.summaryByNode.get(node) || [];
    const key = node.id || node.line;
    const collapsed = this.collapsed.has(key);
    let column;
    if (children.length && !collapsed) {
      column = branch.createDiv("nmm-children");
      for (const child of children) this.renderBranch(column, child);
    }
    if (summaries.length) {
      const list = branch.createDiv("nmm-summary-list");
      for (const group of summaries) this.renderSummary(list, group,
        column || card.querySelector(".nmm-fold") || card);
    }
  }

  renderSummary(parent, group, fallback) {
    if (this.cards.has(group.target)) return;
    const branch = parent.createDiv("nmm-branch nmm-summary-branch");
    const summaryCard = this.renderCard(branch, group.target, true);
    this.groups.push({ ...group, fallback, summaryCard });
    const children = group.target.children.filter(child => !this.summaryTargets.has(child));
    if (children.length && !this.collapsed.has(group.target.id ?? group.target.line)) {
      const detail = branch.createDiv("nmm-children");
      for (const child of children) this.renderBranch(detail, child);
    }
  }

  summaryBounds(group, members = group.members) {
    const covered = new Set();
    const branches = [...(members || group.source?.children || [])];
    while (branches.length) {
      const node = branches.pop();
      if (covered.has(node) || this.summaryTargets.has(node)) continue;
      covered.add(node);
      if (this.cards.has(node) && !this.collapsed.has(node.id ?? node.line)) {
        branches.push(...node.children);
      }
    }
    const visible = new Set();
    for (const node of covered) {
      if (this.cards.has(node)) visible.add(this.cards.get(node));
      else for (let parent = node.parent; parent; parent = parent.parent) {
        const card = this.cards.get(parent);
        if (!card) continue;
        const pill = card.querySelector(":scope > .nmm-node-actions > .nmm-fold");
        if (pill) visible.add(pill);
        break;
      }
    }
    if (!visible.size && group.fallback) visible.add(group.fallback);
    if (!visible.size) return;
    const boxes = [...visible].map(card => this.box(card));
    return { left: Math.min(...boxes.map(box => box.left)), right: Math.max(...boxes.map(box => box.right)),
      top: Math.min(...boxes.map(box => box.top)), bottom: Math.max(...boxes.map(box => box.bottom)) };
  }

  summarySiblings(group) {
    const members = (group.members || group.source?.children || []).filter(node => !this.summaryTargets.has(node));
    if (!members.length) return;
    let parent = commonAncestor(members);
    if (members.includes(parent)) parent = parent.parent;
    const roots = members.map(node => {
      while (node.parent && node.parent !== parent) node = node.parent;
      return node;
    });
    const candidates = (parent?.children || this.doc.roots).filter(node =>
      !this.summaryTargets.has(node));
    const indices = roots.map(node => candidates.indexOf(node));
    if (indices.some(index => index < 0)) return;
    return { candidates, first: Math.min(...indices), last: Math.max(...indices) };
  }

  drawSummaryRanges() {
    if (!this.summaryRanges || this.summaryResize) return;
    this.summaryRanges.empty();
    if (this.nodeFocus || this.selected.size !== 1) return;
    const target = this.selected.values().next().value;
    const group = this.groups.find(group => group.target === target);
    const bounds = group && this.summaryBounds(group);
    if (!bounds) return;
    const frame = this.summaryRanges.createDiv("nmm-summary-range");
    this.placeSummaryRange(frame, bounds);
    const siblings = this.summarySiblings(group);
    if (!siblings || !siblings.candidates.some(node => this.cards.has(node))) return;
    for (const side of ["top", "bottom"]) {
      const handle = frame.createEl("button", { cls: "nmm-summary-handle", attr: {
        type: "button", "aria-label": side === "top" ? t("Adjust summary top edge") : t("Adjust summary bottom edge"), title: side === "top" ? t("Adjust summary top edge") : t("Adjust summary bottom edge"),
      } });
      handle.dataset.side = side;
      handle.addEventListener("pointerdown", event => this.resizeSummary(event, group, siblings, frame, side));
    }
  }

  placeSummaryRange(frame, bounds) {
    Object.assign(frame.style, { left: bounds.left - 12 + "px", top: bounds.top - 7 + "px",
      width: bounds.right - bounds.left + 24 + "px", height: bounds.bottom - bounds.top + 14 + "px" });
  }

  resizeSummary(event, group, range, frame, side) {
    if (event.button !== 0 || this.summaryResize) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeRelationEditors();
    this.stopCameraPan();
    this.cameraAnchor = null;
    this.cancelCanvasGesture?.();
    const doc = this.doc;
    const relation = doc.summaries.find(entry => entry.target === group.target.id);
    const canvas = this.canvas;
    const owner = canvas.ownerDocument;
    const state = this.summaryResize = { members: null };
    const choices = range.candidates.map((node, index) => ({ node, index, card: this.cards.get(node) }))
      .filter(choice => choice.card).map(choice => ({ ...choice, y: this.box(choice.card).y }));
    const start = event.clientY;
    let moved = false;
    const move = next => {
      if (next.pointerId !== event.pointerId) return;
      if (!moved && Math.abs(next.clientY - start) < 3) return;
      moved = true;
      const origin = this.stage.getBoundingClientRect();
      const y = (next.clientY - origin.top) / this.zoom;
      const nearest = choices.reduce((best, choice) => Math.abs(choice.y - y) < Math.abs(best.y - y) ? choice : best);
      const first = side === "top" ? Math.min(nearest.index, range.last) : range.first;
      const last = side === "bottom" ? Math.max(nearest.index, range.first) : range.last;
      state.members = range.candidates.slice(first, last + 1);
      const bounds = this.summaryBounds(group, state.members);
      if (bounds) this.placeSummaryRange(frame, bounds);
      frame.classList.add("nmm-summary-range-preview");
    };
    const cancel = next => {
      if (next && next.pointerId !== event.pointerId) return;
      owner.removeEventListener("pointermove", move, true);
      owner.removeEventListener("pointerup", finish, true);
      owner.removeEventListener("pointercancel", cancel, true);
      owner.removeEventListener("keydown", escape, true);
      canvas.removeEventListener("lostpointercapture", cancel);
      this.summaryResize = null;
      this.cancelSummaryResize = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      this.drawSummaryRanges();
    };
    const finish = next => {
      if (next.pointerId !== event.pointerId) return;
      move(next);
      const members = state.members;
      cancel();
      if (!members || doc !== this.doc) return;
      const oldMembers = group.members || group.source.children.filter(node => !this.summaryTargets.has(node));
      if (members.length === oldMembers.length && members.every((node, index) => node === oldMembers[index])) return;
      void this.mutate(updated => {
        const current = updated.summaries.find(entry => entry.target === group.target.id);
        if (JSON.stringify(current) !== JSON.stringify(relation)) throw new Error(t("The summary has changed."));
        const ids = members.map(node => updated.ensureId(this.nodeIn(updated, doc, node)));
        updated.setRelations(SUMMARIES, updated.summaries.map(entry => entry === current ?
          { members: ids, target: group.target.id } : entry));
        return group.target.id;
      });
    };
    const escape = next => {
      if (next.key !== "Escape") return;
      next.preventDefault();
      next.stopImmediatePropagation();
      cancel();
    };
    owner.addEventListener("pointermove", move, true);
    owner.addEventListener("pointerup", finish, true);
    owner.addEventListener("pointercancel", cancel, true);
    owner.addEventListener("keydown", escape, true);
    canvas.addEventListener("lostpointercapture", cancel);
    if (event.isTrusted) canvas.setPointerCapture(event.pointerId);
    this.cancelSummaryResize = cancel;
  }

  hiddenCount(node) {
    return node.children.reduce((count, child) => this.summaryTargets.has(child) ? count :
      count + 1 + this.hiddenCount(child), 0);
  }

  *foldedMembers(node) {
    for (const child of node.children) {
      if (this.summaryTargets.has(child)) continue;
      if (!this.cards.has(child)) yield child;
      yield* this.foldedMembers(child);
    }
  }

  updateFoldButtons() {
    const foldable = this.foldableNodes();
    this.collapseAllButton.disabled = Boolean(this.nodeFocus) || foldable.every(node => this.collapsed.has(node.id ?? node.line));
    this.expandAllButton.disabled = Boolean(this.nodeFocus) || foldable.every(node => !this.collapsed.has(node.id ?? node.line));
    this.expandLevelButton.disabled = Boolean(this.nodeFocus) || !foldable.length;
    this.collapseAllButton.setAttribute("aria-pressed", String(foldable.length > 0 && this.collapseAllButton.disabled));
    this.expandAllButton.setAttribute("aria-pressed", String(foldable.length > 0 && this.expandAllButton.disabled));
  }

  foldableNodes() {
    return this.doc?.nodes.filter(node => node.children.some(child => !this.summaryTargets.has(child))) ?? [];
  }

  setFoldDepth(level) {
    if (!this.doc || this.nodeFocus) return;
    const keys = level === Infinity ? [] : this.foldableNodes().filter(node => {
      let depth = 1;
      for (let parent = node.parent; parent && depth < level; parent = parent.parent) depth++;
      return depth >= level;
    }).map(node => node.id ?? node.line);
    this.collapsed = new Set(keys);
    for (const saved of [this.branchReturn, this.searchReturn]) {
      if (saved) saved.collapsed = keys;
    }
    this.render(this.doc);
  }

  toggleFold(node) {
    const key = node.id || node.line;
    const expanded = this.collapsed.has(key);
    if (expanded) this.collapsed.delete(key);
    else this.collapsed.add(key);
    this.render(this.doc, { anchor: node });
    const card = this.cards.get(node);
    card?.querySelector(".nmm-title")?.focus({ preventScroll: true });
    const changed = expanded ? card?.parentElement.querySelector(":scope > .nmm-children") : card?.querySelector(".nmm-fold");
    this.animateFeedback(changed, [{ opacity: .35 }, { opacity: 1 }], 145);
    if (expanded) for (const child of node.children) {
      this.animateFeedback(this.branchEdges.get(child), [{ opacity: .35 }, { opacity: 1 }], 145);
    }
  }

  renderCard(parent, node, summary) {
    const doc = this.doc;
    const leafBlock = node.paragraphEnd || node.tableEnd || node.codeEnd || node.calloutEnd;
    const card = parent.createDiv({ cls: "nmm-card" + (summary ? " nmm-summary" : "") });
    if (!node.parent && !summary) card.classList.add("nmm-root");
    card.dataset.node = String(this.count++);
    this.cards.set(node, card);
    const actions = card.createDiv("nmm-node-actions");
    const count = this.hiddenCount(node);
    const collapsed = this.collapsed.has(node.id ?? node.line);
    if (count) {
      const fold = this.button(actions, collapsed ? String(count) : "‹", () => this.toggleFold(node),
        collapsed ? t("Show {n} hidden nodes", { n: count }) : t("Collapse branch"));
      fold.classList.add(collapsed ? "nmm-fold" : "nmm-hover-fold");
      fold.setAttribute("aria-expanded", String(!collapsed));
      if (collapsed) fold.addEventListener("contextmenu", event => {
        if (!fold.classList.contains("nmm-fold-selected")) return;
        event.preventDefault();
        event.stopPropagation();
        const menu = new Menu();
        if (this.addSelectionItems(menu)) this.showMapMenu(menu, event);
      });
      if (!collapsed && !this.touchUI) {
        fold.hidden = true;
        card.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") fold.hidden = false; });
        card.addEventListener("pointerleave", event => { if (event.pointerType !== "touch") fold.hidden = true; });
      }
    }
    if (!collapsed && !node.tableEnd && !node.codeEnd && !node.calloutEnd) {
      this.button(actions, "+", () => this.createChildNode(node), "Add child")
        .classList.add("nmm-selected-action", "nmm-add-child");
    }
    actions.addEventListener("contextmenu", event => event.stopPropagation());
    const row = card.createDiv("nmm-node-row");
    const task = !node.heading && node.marker && !node.codeEnd && /^\[([ xX])\][ \t]+/.exec(node.text);
    if (task) {
      const checkbox = row.createEl("input", { cls: "nmm-task-checkbox", attr: {
        type: "checkbox", "aria-label": t("Mark task complete"), tabindex: "0",
      } });
      checkbox.checked = task[1] !== " ";
      checkbox.disabled = Boolean(this.nodeFocus);
      checkbox.addEventListener("pointerdown", event => event.stopPropagation());
      checkbox.addEventListener("click", event => event.stopPropagation());
      checkbox.addEventListener("change", () => {
        checkbox.disabled = true;
        void this.mutate(updated => {
          const current = this.nodeIn(updated, doc, node);
          updated.toggleTask(current);
          return current.id ?? current.line;
        }, node).then(changed => {
          if (!changed && checkbox.isConnected) {
            checkbox.checked = task[1] !== " ";
            checkbox.disabled = false;
          }
        });
      });
    }
    if (node.codeEnd) card.classList.add("nmm-code-card");
    if (node.calloutEnd) card.classList.add("nmm-callout-card");
    const title = row.createDiv({
      cls: "nmm-title",
      attr: { tabindex: "0", role: "button" },
    });
    localize(title, { title: () => [
      t(node.tableEnd ? "Select table" : "Double-click or F2 to edit"),
      !node.tableEnd && t("Tab for child"),
      !summary && t("Enter for next sibling · Shift+Enter for previous sibling"),
    ].filter(Boolean).join(" · ") });
    if (node.heading) {
      title.classList.add("nmm-heading-title");
      title.style.setProperty("--nmm-heading-color", "var(--nmm-h" + node.level + "-color)");
      card.style.setProperty("--nmm-heading-root-fill", "var(--nmm-h" + node.level + "-root-fill)");
      for (const property of ["font", "size", "weight", "style", "variant", "line-height"]) {
        title.style.setProperty("--nmm-heading-" + property, "var(--h" + node.level + "-" + property + ")");
      }
    }
    const rendered = title.createDiv("nmm-node-text");
    const markers = node.tableEnd || node.codeEnd || node.calloutEnd ? null : doc.markerContent(node);
    if (markers?.symbols.length) {
      const badges = card.createDiv("nmm-node-markers");
      for (const { symbol, label } of markers.symbols) {
        const group = MARKERS.find(entry => entry.options.some(([value]) =>
          value.replace(/[\uFE0E\uFE0F]/g, "") === symbol.replace(/[\uFE0E\uFE0F]/g, "")));
        const button = this.button(badges, symbol, async event => {
          event.stopPropagation();
          if (this.nodeFocus) return;
          if (this.nodeEditor?.input.isConnected) await this.nodeEditor.finish(true, undefined, true);
          const current = node.id ? this.doc.resolve(node.id) : this.doc.nodes.find(item => item.line === node.line);
          if (!current || !group) return;
          this.focusNode(current, false);
          this.showMenuAtButton(this.markerMenu([current]), this.cards.get(current).querySelector(".nmm-node-markers"));
        }, () => t("Change or remove {label} · {value}", { label: t(group.title).toLocaleLowerCase(), value: t(label) }));
        button.addEventListener("pointerdown", event => {
          event.stopPropagation();
          event.preventDefault();
        });
        button.addEventListener("dblclick", event => event.stopPropagation());
        button.addEventListener("contextmenu", event => event.stopPropagation());
      }
    }
    const formatted = node.codeEnd || node.calloutEnd ? doc.editorText(node) :
      [markers ? markers.text : task ? node.text.slice(task[0].length) : node.text, ...node.detail].join("  \n");
    const embeds = doc.imageEmbeds(node);
    if (node.tableEnd) localize(rendered, { text: "Table" });
    else {
      const ready = this.renderMarkdown(formatted || t("Empty node"), rendered);
      this.focusTextReady.set(rendered, ready);
      void ready.then(() => {
        this.focusTextReady.delete(rendered);
        if (this.doc !== doc || !rendered.isConnected) return;
        const hasEmbed = this.watchEmbeddedContent(rendered);
        this.renderImageControls(rendered, embeds, doc, node);
        if (node.codeEnd && !hasEmbed) {
          const kind = /^(?:`{3,}|~{3,})[ \t]*mermaid\b/i.test(formatted) ? "Mermaid diagram" : "Code";
          const actions = card.createDiv("nmm-block-view-controls nmm-code-view-controls");
          this.contentPreviewButton(actions, kind, () =>
            this.showContentPreview(kind, (content, renderer) => this.renderMarkdown(formatted, content, renderer)));
          card.prepend(actions);
        }
      });
    }
    title.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch" && this.arrowOrigin === node && event.button === 0 && !event.target.closest("input, textarea, a")) {
        event.preventDefault();
        title.setPointerCapture(event.pointerId);
        const finish = next => {
          if (next.pointerId !== event.pointerId) return;
          const hit = title.ownerDocument.elementFromPoint(next.clientX, next.clientY)?.closest(".nmm-card");
          const target = [...this.cards].find(([candidate, element]) => candidate !== node && element === hit)?.[0];
          if (target) {
            this.finishArrow(doc, node, target);
          }
        };
        title.addEventListener("pointerup", finish, { once: true });
      }
    });
    title.addEventListener("dblclick", event => {
      if (event.target.closest("a, input, textarea, .nmm-image-frame, .nmm-embed-frame") || this.touchMode || this.arrowOrigin) return;
      const caret = title.ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY);
      // Plain titles share their offsets with the textarea. Markdown markup can change them.
      const offset = !node.detail.length && rendered.textContent === node.text &&
        rendered.contains(caret?.startContainer) && caret.startContainer.nodeType === Node.TEXT_NODE
        ? caret.startOffset : undefined;
      this.editNode(title, node, false, offset);
    });
    card.addEventListener("click", event => {
      if (event.target.closest("table, button, input, textarea, a, .nmm-table-wrap")) return;
      if (this.boundaryDraft) {
        const members = new Set(this.boundaryDraft.members);
        if (members.has(node)) members.delete(node);
        else members.add(node);
        this.updateBoundaryDraft(members);
        title.focus({ preventScroll: true });
        return;
      }
      this.selectBoundary(null);
      if (this.arrowOrigin) {
        const origin = this.arrowOrigin;
        if (origin !== node) this.finishArrow(doc, origin, node);
        return;
      }
      this.selectedArrow = null;
      this.arrowEndpoint = node.id;
      this.updateArrowHighlights();
      if (this.touchMode === "move") return;
      if (this.touchMode === "select" || event.shiftKey || event.ctrlKey || event.metaKey) {
        if (this.selected.has(node)) this.selected.delete(node);
        else this.selected.add(node);
      } else if (this.selected.size < 2 || !this.selected.has(node)) {
        this.selected = new Set([node]);
      }
      this.updateSelection();
      title.focus({ preventScroll: true });
    });
    card.addEventListener("click", event => {
      if (!this.arrowOrigin || this.touchMode !== "arrow") return;
      event.preventDefault();
      event.stopPropagation();
      if (this.arrowOrigin !== node) void this.finishArrow(doc, this.arrowOrigin, node);
    }, true);
    title.addEventListener("paste", event => {
      if (!node.tableEnd && !node.codeEnd && !node.calloutEnd && !event.defaultPrevented && isImagePaste(event)) this.pasteImages(event, node);
    });
    card.addEventListener("contextmenu", event => {
      if (event.target.closest("textarea, input, a, .nmm-table-wrap")) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.boundaryDraft) return;
      this.nodeMenu(node, event);
    });
    if (!summary) {
      title.draggable = !this.touchUI;
      title.addEventListener("dragstart", event => {
        if (this.boundaryDraft || this.arrowOrigin || event.target !== title || !event.dataTransfer) { event.preventDefault(); return; }
        const nodes = this.selected.has(node) ? [...this.selected] : [node];
        if (nodes.some(item => this.summaryTargets.has(item))) { event.preventDefault(); return; }
        this.moving = { node, doc, roots: selectionRoots(nodes), desktop: true };
        event.dataTransfer.setData("text/plain", node.text);
        event.dataTransfer.effectAllowed = "move";
      });
      title.addEventListener("dragend", () => this.clearDrop());
    }
    for (const table of node.tables) this.renderTable(card, node, table);
    return card;
  }

  renderMarkdown(text, parent, renderer = this.renderers) {
    const done = MarkdownRenderer.render(this.app, text, parent, this.file.path, renderer).catch(error => {
      if (!parent.isConnected || error?.name === "AbortError") return;
      parent.setText(text);
      console.error("NotMindmap Markdown: " + (error?.stack || error?.message || String(error)));
    }).then(() => {
      if (parent.isConnected) this.useMermaidGraphics(parent);
    });
    this.bindMarkdownLinks(parent);
    return done;
  }

  useMermaidGraphics(parent) {
    // Obsidian attaches its own zoom and touch handlers to the Mermaid wrapper.
    // A fresh wrapper and graphic let the map or preview own those gestures.
    for (const wrapper of parent.querySelectorAll(".mermaid")) {
      const svg = wrapper.querySelector(":scope > svg");
      if (!svg) continue;
      const graphic = svg.cloneNode(true);
      for (const property of ["touch-action", "cursor", "user-select", "outline", "max-width", "margin-right"]) {
        graphic.style.removeProperty(property);
      }
      graphic.removeAttribute("tabindex");
      const diagram = parent.ownerDocument.createElement("div");
      diagram.className = "mermaid";
      diagram.append(graphic);
      wrapper.replaceWith(diagram);
    }
  }

  bindMarkdownLinks(parent) {
    parent.addEventListener("click", event => {
      const link = event.target.closest("a.internal-link");
      if (link) {
        event.preventDefault();
        const target = link.dataset.href || link.getAttribute("href");
        void this.openReference(target, event.ctrlKey || event.metaKey).catch(error => this.showError(error));
      } else {
        openExternalMarkdownLink(event);
      }
    });
  }

  async openReference(link, newTab) {
    const sourceFile = this.file;
    const sourcePath = sourceFile.path;
    const { workspace, metadataCache } = this.app;
    const { path, subpath } = parseLinktext(link);
    const file = path ? metadataCache.getFirstLinkpathDest(path, sourcePath) : this.file;
    if (newTab || file?.extension !== "md") {
      this.closeReference();
      await workspace.openLinkText(link, sourcePath, true);
      return;
    }
    await this.reference.showReference(file, subpath);
  }

  closeReference() {
    this.reference?.close();
  }

  pickReference(onPick, onClose) {
    const { vault, metadataCache } = this.app;
    const files = vault.getMarkdownFiles();
    const picker = new class extends SuggestModal {
      getSuggestions(query) {
        const [name, ...fragments] = query.trim().toLocaleLowerCase().split("#");
        const matches = files.filter(file => file.path.toLocaleLowerCase().includes(name.trim()));
        if (!fragments.length) return matches.slice(0, 80).map(file => ({ file, text: file.basename }));
        const fragment = fragments.join("#").trim();
        const results = [];
        for (const file of matches) {
          const cache = metadataCache.getFileCache(file);
          for (const heading of cache?.headings || []) {
            if (heading.heading.toLocaleLowerCase().includes(fragment)) {
              results.push({ file, text: heading.heading, subpath: "#" + heading.heading });
            }
          }
          for (const id of Object.keys(cache?.blocks || {})) {
            if (("^" + id.toLocaleLowerCase()).includes(fragment)) {
              results.push({ file, text: "^" + id, subpath: "#^" + id });
            }
          }
          if (results.length >= 80) break;
        }
        return results.slice(0, 80);
      }
      renderSuggestion(result, element) {
        element.createDiv({ text: result.text });
        element.createDiv({ cls: "nmm-search-trail", text: result.file.path });
      }
      onChooseSuggestion(result) { onPick(result); }
      onClose() { super.onClose(); queueMicrotask(onClose); }
    }(this.app);
    picker.setPlaceholder(t("Find a note · use # for headings or #^ for block IDs"));
    picker.open();
  }

  renderImageControls(rendered, embeds, doc, node) {
    const { metadataCache, vault } = this.app;
    const sourcePath = this.file.path;
    const urlKey = (url, preserveQuery = true) => {
      try {
        const parsed = new URL(url, rendered.ownerDocument.baseURI);
        if (!preserveQuery) parsed.search = "";
        parsed.hash = "";
        return parsed.href;
      } catch {
        return "";
      }
    };
    const resources = new Map();
    embeds.forEach(({ target }, index) => {
      const external = /^https?:\/\//i.test(target);
      const path = external ? "" : parseLinktext(target.replace(/(?:%[\da-f]{2})+/gi, value => {
        try { return decodeURIComponent(value); } catch { return value; }
      })).path;
      const file = !external && metadataCache.getFirstLinkpathDest(path, sourcePath);
      const key = external ? urlKey(target) : file ? urlKey(vault.getResourcePath(file), false) : "";
      if (!key) return;
      const indices = resources.get(key) ?? [];
      indices.push(index);
      resources.set(key, indices);
    });
    for (const image of rendered.querySelectorAll("img")) {
      if (image.closest(".markdown-embed, .nmm-embed-frame")) continue;
      const source = image.currentSrc || image.src;
      const external = /^https?:\/\//i.test(source);
      const index = resources.get(urlKey(source, external))?.shift();
      this.addImageControls(image, index, doc, node);
    }
  }

  watchEmbeddedContent(rendered) {
    const renderedEmbed = ".drawio-embed, .drawio-codeblock, .drawio-dualformat-embed, iframe, canvas, svg[viewBox]";
    const attach = () => {
      for (const embed of rendered.querySelectorAll(renderedEmbed)) {
        if (embed.closest(".nmm-embed-frame, .mermaid, .markdown-embed, button, .svg-icon, .math, mjx-container") ||
            embed.parentElement.closest(renderedEmbed)) continue;
        if (embed.matches("svg") && (embed.viewBox.baseVal.width <= 24 && embed.viewBox.baseVal.height <= 24)) continue;
        if (embed.matches(".drawio-embed, .drawio-codeblock, .drawio-dualformat-embed") && !embed.querySelector("svg")) continue;
        this.addEmbeddedControls(embed);
      }
      return Boolean(rendered.querySelector(".nmm-embed-frame"));
    };
    const renderer = this.renderers;
    const observer = new MutationObserver(() => {
      if (renderer !== this.renderers || !rendered.isConnected) return;
      if (attach()) rendered.closest(".nmm-card").querySelector(".nmm-code-view-controls")?.remove();
    });
    observer.observe(rendered, { childList: true, subtree: true });
    renderer.register(() => observer.disconnect());
    return attach();
  }

  addEmbeddedControls(embed) {
    const frame = embed.ownerDocument.createElement("div");
    frame.className = "nmm-embed-frame";
    frame.classList.toggle("nmm-embed-iframe", embed.matches("iframe"));
    embed.before(frame);
    const scroll = frame.createDiv("nmm-embed-scroll");
    const content = scroll.createDiv("nmm-embed-content");
    content.append(embed);
    const actions = frame.createDiv("nmm-image-actions");
    let scale = 1;
    let width;
    const adjust = factor => {
      if (scale === 1) width = scroll.clientWidth;
      scale = Math.max(.5, Math.min(4, Number((scale * factor).toFixed(5))));
      content.style.width = scale === 1 ? "" : width + "px";
      content.style.zoom = scale === 1 ? "" : String(scale);
      zoomOut.disabled = scale === .5;
      zoomIn.disabled = scale === 4;
      this.requestDraw();
    };
    const zoomOut = this.toolbarIcon(actions, "minus", "Zoom out", () => adjust(1 / 1.25));
    const zoomIn = this.toolbarIcon(actions, "plus", "Zoom in", () => adjust(1.25));
    const preview = this.contentPreviewButton(actions, "Embed", () => this.showEmbeddedPreview(embed));
    for (const button of [zoomOut, zoomIn, preview]) this.setImageGlyph(button);
    actions.addEventListener("dblclick", event => event.stopPropagation());
  }

  showEmbeddedPreview(embed) {
    this.showContentPreview("Embed", content => {
      const graphic = embed.querySelector(".drawio-preview > svg") ?? embed;
      const copy = graphic.cloneNode(true);
      if (graphic.matches("svg")) {
        const { width, height } = graphic.viewBox.baseVal;
        if (width && height) {
          copy.style.width = width + "px";
          copy.style.height = "auto";
          copy.style.maxWidth = "none";
          copy.setAttribute("width", width);
          copy.setAttribute("height", height);
        }
      } else if (graphic.matches("canvas")) {
        copy.getContext("2d")?.drawImage(graphic, 0, 0);
      } else if (graphic.matches("iframe")) {
        const bounds = graphic.getBoundingClientRect();
        copy.style.width = bounds.width / this.zoom + "px";
        copy.style.height = bounds.height / this.zoom + "px";
      }
      content.append(copy);
      this.bindMarkdownLinks(content);
    });
  }

  selectImageFrame(frame) {
    this.resizedImageSelection = null;
    const previous = this.tree.querySelector(".nmm-image-selected");
    if (frame === previous) return;
    previous?.classList.remove("nmm-image-selected");
    frame?.classList.add("nmm-image-selected");
  }

  setImageGlyph(button) {
    const glyph = button.querySelector("svg");
    glyph?.setAttribute("class", "nmm-image-glyph");
    glyph?.setAttribute("aria-hidden", "true");
  }

  addImageControls(image, index, doc, node) {
    const frame = image.ownerDocument.createElement("span");
    frame.className = "nmm-image-frame";
    image.before(frame);
    frame.append(image);
    const actions = frame.createSpan("nmm-image-actions");
    const preview = this.toolbarIcon(actions, "eye", "Preview image", () => this.showImagePreview(image));
    this.setImageGlyph(preview);
    preview.classList.add("nmm-image-preview-button", "nmm-preview-button");
    preview.setAttribute("aria-haspopup", "dialog");
    if (index === undefined) return;
    const selection = this.resizedImageSelection;
    if (selection?.source === doc.source && selection.line === node.line && selection.index === index) {
      this.selectImageFrame(frame);
    }
    const options = this.toolbarIcon(actions, "ellipsis", "Image options", () => {
      const menu = new Menu();
      menu.addItem(item => item.setTitle(t("Replace image")).setIcon("image").onClick(() => this.pickReplacementImage(doc, node, index)));
      menu.addItem(item => item.setTitle(t("Remove image")).setIcon("trash-2").onClick(() => this.changeImage(doc, node, index)));
      this.showMenuAtButton(menu, options);
    });
    this.setImageGlyph(options);
    options.classList.add("nmm-image-menu");
    options.setAttribute("aria-haspopup", "menu");
    actions.prepend(options);
    options.inert = Boolean(this.nodeFocus);
    const handle = frame.createEl("button", { cls: "nmm-image-handle", attr: {
      type: "button", tabindex: "-1",
    } });
    localize(handle, { title: "Drag to resize image", "aria-label": "Drag to resize image" });
    setIcon(handle, "move-diagonal-2");
    this.setImageGlyph(handle);
    handle.inert = Boolean(this.nodeFocus);
    handle.addEventListener("dragstart", event => event.preventDefault());
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || this.arrowOrigin) return;
      event.preventDefault();
      event.stopPropagation();
      const original = image.getBoundingClientRect().width / this.zoom;
      if (!original) return;
      const initialStyle = image.getAttribute("style");
      const zoom = this.zoom;
      const cardStyle = getComputedStyle(image.closest(".nmm-card"));
      const limit = parseFloat(cardStyle.maxWidth) -
        (cardStyle.boxSizing === "border-box" ? parseFloat(cardStyle.paddingLeft) +
          parseFloat(cardStyle.paddingRight) + parseFloat(cardStyle.borderLeftWidth) +
          parseFloat(cardStyle.borderRightWidth) : 0);
      let width = Math.round(original);
      let moved = false;
      handle.setPointerCapture(event.pointerId);
      const move = next => {
        if (next.pointerId !== event.pointerId) return;
        const delta = (next.clientX - event.clientX) / zoom;
        if (!moved && Math.abs(delta) < 2) return;
        moved = true;
        width = Math.round(Math.min(limit, Math.max(32, original + delta)));
        image.style.width = width + "px";
        image.style.height = "auto";
        this.requestDraw();
      };
      const finish = next => {
        if (next.pointerId !== event.pointerId) return;
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("lostpointercapture", finish);
        if (initialStyle === null) image.removeAttribute("style");
        else image.setAttribute("style", initialStyle);
        this.requestDraw();
        if (next.type === "pointerup" && moved && width !== Math.round(original)) {
          let selection;
          void this.mutate(updated => {
            const current = this.nodeIn(updated, doc, node);
            updated.resizeImage(current, index, width);
            if (this.tree.contains(frame) && frame.classList.contains("nmm-image-selected")) {
              selection = { source: updated.result(), line: current.line, index };
              this.resizedImageSelection = selection;
            }
          }).then(async () => {
            if (!selection || this.resizedImageSelection !== selection) return;
            const rendered = this.cards.get(this.resolveNode(selection.line))?.querySelector(".nmm-node-text");
            await this.focusTextReady.get(rendered);
            if (this.resizedImageSelection === selection) this.resizedImageSelection = null;
          });
        }
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", finish);
      handle.addEventListener("lostpointercapture", finish);
    });
  }

  changeImage(doc, node, index, replacement) {
    if (this.nodeFocus || this.doc !== doc) return;
    return this.mutate(updated => updated.replaceImage(this.nodeIn(updated, doc, node), index, replacement), node);
  }

  pickReplacementImage(doc, node, index) {
    const sourcePath = this.file.path;
    const { vault, fileManager } = this.app;
    const files = vault.getFiles().filter(file => /^(avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(file.extension));
    const choose = file => this.changeImage(doc, node, index, "!" + fileManager.generateMarkdownLink(file, sourcePath));
    const picker = new class extends SuggestModal {
      getSuggestions(query) {
        const term = query.trim().toLowerCase();
        return files.filter(file => file.path.toLowerCase().includes(term)).slice(0, 80);
      }
      renderSuggestion(file, element) { element.setText(file.path); }
      onChooseSuggestion(file) { void choose(file); }
    }(this.app);
    picker.setPlaceholder(t("Find a replacement image in this vault"));
    picker.open();
  }

  contentPreviewButton(parent, kind, open) {
    const button = this.toolbarIcon(parent, "eye", PREVIEW_TEXT[kind].open, open);
    button.classList.add("nmm-preview-button");
    button.setAttribute("aria-haspopup", "dialog");
    return button;
  }

  showImagePreview(source) {
    if (!source.src) return;
    this.showContentPreview("Image", content => {
      return content.createEl("img", { attr: {
        src: source.currentSrc || source.src, alt: source.alt, draggable: "false",
      } });
    }, { image: true });
  }

  showTablePreview(grid) {
    this.showContentPreview("Table", content => {
      const table = grid.cloneNode(true);
      for (const input of table.querySelectorAll("input")) {
        input.parentElement.querySelector(".nmm-cell").hidden = false;
        input.remove();
      }
      for (const control of table.querySelectorAll(".nmm-sort, .nmm-table-grip")) control.remove();
      for (const cell of table.querySelectorAll(".nmm-cell")) {
        cell.removeAttribute("tabindex");
        cell.removeAttribute("role");
        cell.removeAttribute("title");
      }
      content.append(table);
      this.bindMarkdownLinks(content);
    }, { table: true });
  }

  showContentPreview(kind, populate, { image = false, table = false } = {}) {
    this.contentPreview?.close();
    const modal = this.contentPreview = new Modal(this.app);
    const title = PREVIEW_TEXT[kind].title;
    localize(modal.titleEl, { text: title });
    modal.modalEl.classList.add("nmm-content-preview-modal", image ? "nmm-image-preview-modal" : "nmm-full-preview-modal");
    modal.contentEl.classList.add("nmm-preview-body");
    if (!image) {
      const header = modal.contentEl.createDiv("nmm-preview-header");
      localize(header.createDiv("nmm-preview-title"), { text: title });
      this.toolbarIcon(header, "x", "Close preview", () => modal.close());
    }
    const viewport = modal.contentEl.createDiv({
      cls: "nmm-preview-viewport" + (image ? " nmm-image-preview-viewport" : ""),
      attr: { tabindex: "0", role: "region" },
    });
    localize(viewport, { "aria-label": "Preview canvas" });
    if (table) viewport.classList.add("nmm-table-preview-viewport");
    viewport.classList.add("markdown-rendered");
    const content = viewport.createDiv("nmm-preview-content");
    const controls = modal.contentEl.createDiv("nmm-preview-controls");
    const renderer = this.addChild(new Component());
    let scale = 1;
    let picture;
    const resize = () => {
      if (image) {
        if (!picture?.naturalWidth) return;
        content.style.width = Math.min(picture.naturalWidth, viewport.clientWidth,
          picture.naturalWidth * viewport.clientHeight / picture.naturalHeight) + "px";
      }
      content.style.zoom = String(scale);
    };
    const zoom = (value, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) => {
      const before = content.getBoundingClientRect();
      if (!before.width || !before.height) return;
      const frame = viewport.getBoundingClientRect();
      const pointX = (frame.left + x - before.left) / before.width;
      const pointY = (frame.top + y - before.top) / before.height;
      scale = Math.max(image ? 1 : .35, Math.min(12, value));
      resize();
      const after = content.getBoundingClientRect();
      viewport.scrollLeft += after.left + pointX * after.width - frame.left - x;
      viewport.scrollTop += after.top + pointY * after.height - frame.top - y;
    };
    const fit = () => {
      zoom(image ? 1 : Math.min(1, scale * viewport.clientWidth / content.getBoundingClientRect().width,
        scale * viewport.clientHeight / content.getBoundingClientRect().height));
      viewport.scrollTo(0, 0);
    };
    this.toolbarIcon(controls, "minus", "Zoom out", () => zoom(scale / 1.4));
    this.button(controls, "Fit", fit, PREVIEW_TEXT[kind].fit);
    this.toolbarIcon(controls, "plus", "Zoom in", () => zoom(scale * 1.4));
    viewport.addEventListener("wheel", event => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      zoom(scale * Math.exp(-event.deltaY / 120), event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });
    viewport.addEventListener("pointerdown", event => {
      if (event.pointerType !== "mouse" || event.button !== 0 || event.target.closest("a, button, input, textarea")) return;
      event.preventDefault();
      viewport.setPointerCapture(event.pointerId);
    });
    viewport.addEventListener("pointermove", event => {
      if (!viewport.hasPointerCapture(event.pointerId)) return;
      viewport.scrollLeft -= event.movementX;
      viewport.scrollTop -= event.movementY;
    });
    let pinch;
    viewport.addEventListener("touchmove", event => {
      if (event.touches.length !== 2) return;
      event.preventDefault();
      const [a, b] = event.touches;
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const rect = viewport.getBoundingClientRect();
      if (pinch && distance) zoom(scale * distance / pinch,
        (a.clientX + b.clientX) / 2 - rect.left, (a.clientY + b.clientY) / 2 - rect.top);
      pinch = distance;
    }, { passive: false });
    for (const type of ["touchend", "touchcancel"]) viewport.addEventListener(type, () => { pinch = undefined; });
    viewport.addEventListener("dragstart", event => event.preventDefault());
    const observer = new ResizeObserver(resize);
    modal.onClose = () => {
      observer.disconnect();
      this.removeChild(renderer);
      if (this.contentPreview === modal) this.contentPreview = null;
    };
    modal.open();
    const ready = populate(content, renderer);
    if (image) {
      picture = ready;
      picture.addEventListener("load", resize, { once: true });
      observer.observe(viewport);
      resize();
    } else {
      void Promise.resolve(ready).then(() => {
        if (!content.isConnected) return;
        const svg = content.querySelector(".mermaid svg");
        if (svg?.viewBox.baseVal.width) svg.style.width = svg.viewBox.baseVal.width + "px";
      });
    }
  }

  dropAt(x, y) {
    const move = this.moving;
    if (!move) return;
    const roots = new Set(move.roots);
    if (move.desktop) {
      const origin = this.cards.get(move.node)?.getBoundingClientRect();
      const margin = Math.min(8, 6 * this.zoom);
      if (origin && x >= origin.left - margin && x <= origin.right + margin &&
          y >= origin.top - margin && y <= origin.bottom + margin) {
        return { node: move.node, placement: "return" };
      }
    }
    let best;
    let previous;
    const gap = (point, low, high) => Math.max(low - point, 0, point - high);
    const offer = (node, placement, score) => {
      if (score > 90 * this.zoom) return;
      const candidate = { node, placement, score };
      if (node === this.dropPreview?.node && placement === this.dropPreview.placement) {
        previous = candidate;
      }
      if (best && score >= best.score) return;
      best = candidate;
    };
    const hasHeading = move.roots.some(node => node.heading);
    const hasStandalone = move.roots.some(node => node.paragraphEnd || node.tableEnd || node.codeEnd || node.calloutEnd);
    for (const [node, card] of this.cards) {
      const b = card.getBoundingClientRect();
      let ancestor = node;
      while (ancestor && !roots.has(ancestor)) ancestor = ancestor.parent;
      if (ancestor) {
        if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return;
        continue;
      }
      if (hasHeading && !node.heading) continue;
      const cy = (b.top + b.bottom) / 2;
      const step = 19 * this.zoom;
      const canHaveChild = !node.paragraphEnd && !node.tableEnd && !node.codeEnd && !node.calloutEnd && (!hasHeading || node.level < 6);
      // The middle of a card is a direct child target. Its upper and lower
      // edges still serve as sibling insertion points.
      if (canHaveChild && x >= b.left && x <= b.right && Math.abs(y - cy) < b.height / 4) {
        return { node, placement: "child", score: 0 };
      }
      if (!this.summaryTargets.has(node) && !(hasStandalone && node.heading)) {
        const before = y < cy;
        const edge = before ? b.top : b.bottom;
        offer(node, before ? "before" : "after", Math.hypot(y - edge, gap(x, b.left, b.right) * 1.5));
      }
      if (!canHaveChild) continue;
      const outward = x - b.right;
      const score = Math.hypot(Math.abs(outward - step) + Math.max(0, -outward) * 0.75,
        gap(y, b.top, b.bottom) * 1.3 + Math.abs(y - cy) * 0.18);
      offer(node, "child", score);
    }
    return previous && previous.score <= best.score + 6 * this.zoom ? previous : best;
  }

  previewDrop(event) {
    if (!this.moving) return;
    if (event.cancelable) event.preventDefault();
    this.dropPreview = this.dropAt(event.clientX, event.clientY);
    if (event.dataTransfer) event.dataTransfer.dropEffect = this.dropPreview ? "move" : "none";
    this.drawDrop();
  }

  drawDrop() {
    this.svg.querySelector(".nmm-drop-guide")?.remove();
    const card = this.cards.get(this.dropPreview?.node);
    const returnCard = this.dropPreview?.placement === "return" ? card : undefined;
    if (this.dropReturnCard !== returnCard) {
      this.dropReturnCard?.classList.remove("nmm-drop-return");
      this.dropReturnCard = returnCard;
      returnCard?.classList.add("nmm-drop-return");
    }
    if (!card || returnCard) return;
    const { placement } = this.dropPreview;
    const a = this.box(card);
    if (placement === "child") {
      const x = a.right + 19;
      this.path("nmm-drop-guide nmm-drop-child", "M " + a.right + " " + a.y + " H " + x +
        " M " + x + " " + (a.y - 6) + " v 12");
    } else {
      const y = placement === "before" ? a.top - 6 : a.bottom + 6;
      this.path("nmm-drop-guide nmm-drop-sibling", "M " + (a.left + 4) + " " + y + " H " + (a.right - 4));
    }
  }

  clearDrop() {
    this.moving = null;
    this.dropPreview = null;
    if (this.svg) this.drawDrop();
  }

  commitDrop(event) {
    if (!this.moving) return;
    event.preventDefault();
    const move = this.moving;
    const drop = this.dropAt(event.clientX, event.clientY);
    this.clearDrop();
    if (!drop || drop.placement === "return") return;
    let lines;
    let written;
    const anchor = move.roots.find(root => {
      for (let node = move.node; node; node = node.parent) {
        if (node === root) return true;
      }
      return false;
    }) ?? move.roots[0];
    const anchorIndex = move.roots.indexOf(anchor);
    void this.mutate(updated => {
      lines = updated.moveSelection(move.roots.map(node => this.nodeIn(updated, move.doc, node)),
        this.nodeIn(updated, move.doc, drop.node), drop.placement);
      if (lines.length > 1) written = updated.result();
      return lines[anchorIndex];
    }, anchor).then(node => {
      if (!node) return;
      if (written !== undefined && this.doc?.source === written) {
        this.selected = new Set(lines.map(line => this.resolveNode(line))
          .filter(item => this.cards.has(item)));
        this.updateSelection();
      }
      this.highlightNode(node);
    });
  }

  handleNodeKey(event, title, node) {
    if (event.key === "Escape" && this.formatChoice) {
      this.formatDismissed = node;
      this.formatChoice = null;
      this.updateFormatChoice();
    }
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key !== "Delete" && event.key !== "Enter" && event.key !== "F2" &&
        (event.key !== "Tab" || event.shiftKey || node.tableEnd || node.codeEnd || node.calloutEnd)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.key === "Delete") {
      if (!event.repeat) void this.deleteNodes(this.doc, this.selected.has(node) ? [...this.selected] : [node]);
    } else if (event.key === "F2") this.editNode(title, node);
    else if (event.key === "Tab") void this.createChildNode(node);
    else if (!event.repeat) void this.addSibling(node, event.shiftKey);
  }

  copyNodes(doc, nodes) {
    try {
      branchClipboard = doc.copySelection(nodes);
      new Notice("NotMindmap · " + t(nodes.length === 1 ? "Copied {n} node." : "Copied {n} nodes.", { n: nodes.length }));
    } catch (error) {
      this.showError(error);
    }
  }

  async pasteNodes(doc, target) {
    const clipboard = branchClipboard;
    if (!clipboard) return;
    const added = await this.mutate(updated => updated.pasteBranches(this.nodeIn(updated, doc, target), clipboard));
    if (added && clipboard.cut && branchClipboard === clipboard) branchClipboard = { ...clipboard, cut: false };
    if (added && added !== true) this.revealNode(added, true);
  }

  async cutNodes(doc, nodes) {
    const clipboard = doc.copySelection(nodes);
    const result = await this.mutate(updated => {
      if (updated.source !== doc.source) throw new Error(t("The note has changed. Try again."));
      return updated.cutSelection(nodes.map(node => this.nodeIn(updated, doc, node)));
    }, nodes[0]);
    if (!result) return;
    branchClipboard = { ...clipboard, cut: true };
    this.selected.clear();
    this.updateSelection();
    if (result === true) this.canvas.focus({ preventScroll: true });
    else this.focusNode(result);
  }

  deleteNodes(doc, nodes) {
    let plan;
    try {
      plan = doc.deletionPlan(nodes);
    } catch (error) {
      this.showError(error);
      return;
    }
    const remove = async () => {
      const result = await this.mutate(updated => {
        if (updated.source !== doc.source) throw new Error(t("The note has changed. Try again."));
        updated.deleteBranches(plan);
        const draft = new Document(updated.result(), parseYaml);
        return draft.nodes.findLast(item => item.line < plan.ranges[0][0])?.line ?? draft.nodes[0]?.line;
      });
      if (result) {
        this.selected.clear();
        this.updateSelection();
        if (result === true) this.canvas.focus({ preventScroll: true });
      }
    };
    const count = plan.removed.length;
    if (count <= 10 && !plan.hidden) return remove();
    const modal = new Modal(this.app);
    modal.setTitle(count > 10 ? t("Delete {n} nodes?", { n: count }) : t("Delete branch?"));
    const message = count > 10 ? t("This will remove {n} nodes from the note, including their descendants.", { n: count }) : "";
    const hidden = plan.hidden ? t("Markdown hidden in the mind map will also be removed from the note.") : "";
    modal.contentEl.createEl("p", { text: [message, hidden].filter(Boolean).join(" ") });
    const controls = modal.contentEl.createDiv("modal-button-container");
    const cancel = this.button(controls, "Cancel", () => modal.close());
    const confirm = this.button(controls, nodes.length > 1 ? t("Delete nodes") : t("Delete branch"), () => {
      modal.close();
      void remove();
    });
    confirm.addClass("mod-warning");
    modal.open();
    cancel.focus();
  }

  editNode(title, node, insertReference = false, caret) {
    if (this.boundaryDraft) return;
    if (node.tableEnd) {
      const cell = this.cards.get(node)?.querySelector(".nmm-cell");
      cell?.focus();
      cell?.dispatchEvent(new Event("notmindmap-edit"));
      return;
    }
    if (title.querySelector("textarea")) return;
    this.traceMap("edit-start");
    if (!this.selected.has(node)) this.focusNode(node, false);
    if (this.formatChoice && this.formatChoice.node !== node) this.formatChoice = null;
    const doc = this.doc;
    const original = title.firstElementChild;
    const card = this.cards.get(node);
    const rect = card.getBoundingClientRect();
    card.style.width = card.offsetWidth + "px";
    original.hidden = true;
    const taskPrefix = !node.heading && !node.codeEnd && node.marker && /^\[[ xX]\][ \t]+/.exec(node.text)?.[0] || "";
    const markers = node.tableEnd || node.codeEnd || node.calloutEnd ? null : doc.markerContent(node);
    const markerPrefix = markers?.prefix || "";
    const previous = doc.editorText(node).slice(taskPrefix.length + markerPrefix.length);
    const input = localize(title.createEl("textarea"), {
      "aria-label": node.calloutEnd ? "Callout" : node.codeEnd ? "Code block" : "Node text",
      title: node.calloutEnd ? "Enter for a quoted line · Ctrl/Cmd+Enter to save · Esc to cancel" :
        node.codeEnd ? "Enter for a line break · Tab for indentation · Ctrl/Cmd+Enter to save · Esc to cancel" :
          "Tab for child · Enter to save · Ctrl/Cmd+K for a note link · Ctrl/Cmd+Enter or Shift+Enter for a line break · Esc to cancel",
    });
    input.classList.add("nmm-inline-edit");
    input.value = previous;
    const resize = () => {
      input.style.height = "0px";
      input.style.height = input.scrollHeight + "px";
      if (this.touchUI && input === input.ownerDocument.activeElement) this.showNodeInViewport(node, false);
      else if (this.cameraAnchor?.node === node) this.applyCamera();
    };
    input.rows = 1;
    resize();
    input.addEventListener("input", resize);
    this.keepPosition(node, rect);
    let finished = false;
    let pickingReference = false;
    const owner = input.ownerDocument.defaultView;
    const release = () => {
      owner.removeEventListener("keydown", onKey, true);
      if (this.nodeEditor?.input === input) {
        this.nodeEditor = null;
        this.updateAddNodeButtons();
      }
    };
    const finish = async (save, placement, restoreFocus = false) => {
      if (finished) return;
      finished = true;
      this.traceMap(save ? "edit-submit" : "edit-cancel");
      const choice = this.formatChoice?.node === node ? this.formatChoice : null;
      let changed;
      if (save && (input.value !== previous || placement)) {
        if (placement === "child") this.collapsed.delete(node.id || node.line);
        changed = await this.mutate(updated => {
          const current = this.nodeIn(updated, doc, node);
          if (input.value !== previous) updated.rename(current, taskPrefix + markerPrefix + input.value);
          if (!placement) return current.id ?? current.line;
          // Reparse the draft before finding insertion points for the new node.
          const draft = new Document(updated.result(), parseYaml);
          const origin = current.id ? draft.resolve(current.id) : draft.nodes.find(item => item.line === current.line);
          if (!origin) throw new Error(t("Could not locate the edited node."));
          const line = draft.insertNode(origin, placement, NEW_NODE_TEXT);
          updated.replaceWith(draft.result());
          return line;
        }, placement ? undefined : node);
        if (!changed && title.isConnected) {
          finished = false;
          if (restoreFocus) input.focus();
          return;
        }
      }
      if (!save) this.formatChoice = null;
      release();
      input.remove();
      original.hidden = false;
      card.style.removeProperty("width");
      const savedChoice = save && changed && changed !== true && !placement && choice &&
        (!this.selected.size || this.selected.size === 1 && (this.selected.has(node) || this.selected.has(changed)));
      if (savedChoice) {
        this.focusNode(changed, false);
        this.formatChoice = { ...choice, node: changed };
      }
      this.updateFormatChoice();
      if (restoreFocus && this.doc) {
        const updated = changed && changed !== true ? changed :
          node.id ? this.doc.resolve(node.id) : this.doc.nodes.find(item => item.line === node.line);
        const next = this.focusNode(updated);
        if (next && placement) {
          this.offerFormatChoice(updated, placement === "child" && Boolean(node.paragraphEnd));
          this.editNode(next, updated);
          this.highlightNode(updated);
        }
        else next?.focus({ preventScroll: true });
      }
    };
    const insertLink = () => {
      if (pickingReference || finished) return;
      pickingReference = true;
      const { selectionStart: start, selectionEnd: end } = input;
      const sourcePath = this.file.path;
      this.pickReference(({ file, subpath }) => {
        if (!input.isConnected) return;
        const link = this.app.fileManager.generateMarkdownLink(file, sourcePath, subpath);
        const prefix = start === end && start > 0 && /\S/.test(input.value[start - 1]) ? " " : "";
        const suffix = start === end && /\S/.test(input.value[end] || "") ? " " : "";
        input.setRangeText(prefix + link + suffix, start, end, "end");
        resize();
      }, () => {
        pickingReference = false;
        if (input.isConnected) input.focus({ preventScroll: true });
      });
    };
    const onKey = event => {
      if (event.target !== input) {
        if (!input.isConnected) release();
        return;
      }
      if (event.isComposing || event.keyCode === 229) return;
      if (node.calloutEnd && event.key === "Enter") {
        event.stopImmediatePropagation();
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) void finish(true, undefined, true);
        else {
          const line = input.value.slice(0, input.selectionStart).split("\n").at(-1);
          const prefix = /^((?: {0,3}>[ \t]?)+)/.exec(line)?.[1] || "> ";
          input.setRangeText("\n" + prefix, input.selectionStart, input.selectionEnd, "end");
          resize();
        }
        return;
      }
      if (node.codeEnd && (event.key === "Enter" || event.key === "Tab")) {
        event.stopImmediatePropagation();
        event.preventDefault();
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void finish(true, undefined, true);
        else {
          input.setRangeText(event.key === "Tab" ? "  " : "\n", input.selectionStart, input.selectionEnd, "end");
          resize();
        }
        return;
      }
      if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.stopImmediatePropagation();
        event.preventDefault();
        if (!event.repeat) insertLink();
        return;
      }
      if (event.key !== "Enter" && event.key !== "Escape" && event.key !== "Tab") return;
      if (event.key === "Enter" && this.touchUI && !event.ctrlKey && !event.metaKey) return;
      event.stopImmediatePropagation();
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        event.preventDefault();
        input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
        resize();
      } else {
        event.preventDefault();
        if (event.key === "Enter" && event.repeat) return;
        const placement = event.key === "Tab" && !event.shiftKey && !node.calloutEnd ? "child" : undefined;
        void finish(event.key !== "Escape", placement, true);
      }
    };
    owner.addEventListener("keydown", onKey, true);
    const editor = { node, input, finish, pendingAdd: false };
    input.addEventListener("blur", event => {
      if (!pickingReference && !editor.pendingAdd && !this.addNodeButtons.includes(event.relatedTarget)) void finish(true);
    });
    input.addEventListener("paste", event => {
      if (node.codeEnd || !isImagePaste(event)) return;
      if (!input.value.trim()) return;
      finished = true;
      const draft = taskPrefix + markerPrefix + input.value;
      release();
      input.remove();
      original.hidden = false;
      card.style.removeProperty("width");
      this.pasteImages(event, node, draft);
    });
    this.nodeEditor = editor;
    this.updateAddNodeButtons();
    if (this.touchUI) this.showNodeInViewport(node, false);
    input.focus({ preventScroll: true });
    if (insertReference) {
      input.setSelectionRange(input.value.length, input.value.length);
      insertLink();
    } else if (previous !== NEW_NODE_TEXT && Number.isInteger(caret)) input.setSelectionRange(caret, caret);
    else input.select();
  }

  addNodeTarget() {
    if (!this.doc || this.nodeFocus || this.boundaryDraft || this.touchMode || this.arrowOrigin) return;
    if (this.nodeEditor?.input.isConnected) return this.nodeEditor.node;
    const node = this.selected.size === 1 && this.selected.values().next().value;
    if (this.cards.has(node)) return node;
  }

  updateAddNodeButtons() {
    const node = this.addNodeTarget();
    for (const [index, button] of this.addNodeButtons.entries()) {
      button.disabled = !node || (index === 0 ? Boolean(node.tableEnd || node.codeEnd || node.calloutEnd) : this.summaryTargets.has(node));
    }
  }

  addFromToolbar(placement) {
    const node = this.addNodeTarget();
    if (!node || (placement === "child" ? node.tableEnd || node.codeEnd || node.calloutEnd : this.summaryTargets.has(node))) return;
    if (this.nodeEditor?.input.isConnected) return this.nodeEditor.finish(true, placement, true);
    if (placement === "child") return this.createChildNode(node);
    return this.addSibling(node, placement === "above");
  }

  offerFormatChoice(node, restore = false, headings = true) {
    this.formatDismissed = null;
    this.formatChoice = restore ? { node, restore, headings } : null;
    this.updateFormatChoice();
  }

  updateFormatChoice() {
    this.tree.querySelectorAll(".nmm-format-choice").forEach(element => element.remove());
    const selected = this.selected.size === 1 && this.selected.values().next().value;
    if (selected !== this.formatDismissed) this.formatDismissed = null;
    const state = this.formatChoice;
    if (!state) return;
    const { node } = state;
    const card = this.cards.get(node);
    if ((this.changingFormat || this.nodeEditor?.node === node) && !this.selected.has(node)) return;
    if (!card || selected !== node || this.nodeFocus || this.boundaryDraft ||
        this.summaryTargets.has(node) || node.children.length) {
      this.formatChoice = null;
      if (selected && selected !== node) this.updateFormatChoice();
      return;
    }
    if (!state.restore) return;
    const control = card.createDiv("nmm-format-choice");
    const iconButton = (icon, hint, action, cls) => {
      const button = this.button(control, "", action, "");
      localize(button, { "aria-label": hint });
      button.classList.add(cls);
      setIcon(button, icon);
      button.addEventListener("pointerdown", event => event.preventDefault());
      return button;
    };
    if (state.restore) iconButton("undo-2",
      "Restore the parent to a Markdown paragraph and place this node below it as a sibling",
      () => this.changeNodeFormat("restore"), "nmm-format-restore");
  }

  async changeNodeFormat(format, target) {
    const state = target ? { node: target, restore: false, headings: false } : this.formatChoice;
    if (!state) return;
    if (this.nodeEditor?.input.isConnected) {
      await this.nodeEditor.finish(true, undefined, true);
      if (!target && !this.formatChoice) return;
    }
    const doc = this.doc;
    const node = target ? (target.id ? doc.resolve(target.id) : doc.nodes.find(item => item.line === target.line)) : this.formatChoice.node;
    this.changingFormat = true;
    const added = await this.mutate(updated => {
      const current = this.nodeIn(updated, doc, node);
      return format === "restore" ? updated.restoreParagraph(current) : updated.convertFormat(current, format);
    }, node);
    this.changingFormat = false;
    if (added && added !== true) {
      const title = this.focusNode(added);
      this.offerFormatChoice(added, format === "restore" ? false : state.restore, state.headings);
      if (title) this.editNode(title, added);
    }
  }

  async createChildNode(node) {
    const doc = this.doc;
    this.collapsed.delete(node.id || node.line);
    const added = await this.mutate(updated => updated.insertNode(this.nodeIn(updated, doc, node), "child", NEW_NODE_TEXT));
    const title = this.focusNode(added);
    if (title) {
      this.offerFormatChoice(added, Boolean(node.paragraphEnd));
      this.editNode(title, added);
      this.highlightNode(added);
    }
  }

  async addSibling(node, before) {
    if (this.summaryTargets.has(node)) return;
    const doc = this.doc;
    const added = await this.mutate(updated => updated.insertNode(this.nodeIn(updated, doc, node), before ? "above" : "below", NEW_NODE_TEXT));
    const title = this.focusNode(added);
    if (title) {
      this.offerFormatChoice(added);
      this.editNode(title, added);
      this.highlightNode(added);
    }
  }

  pasteImages(event, node, draft) {
    event.preventDefault();
    event.stopPropagation();
    if (this.pasting) return;
    const images = [...event.clipboardData.files].filter(file => file.type.startsWith("image/"));
    if (typeof DataTransfer !== "function" || typeof ClipboardEvent !== "function") {
      new Notice("NotMindmap · " + t("Paste the image in Markdown, then reopen the mind map."));
      return;
    }
    const data = new DataTransfer();
    for (const file of images) data.items.add(file);
    if (!images.length) return;
    this.pasting = true;
    void this.pasteInMarkdown(data, node, draft).catch(error => this.showError(error)).finally(() => {
      this.pasting = false;
    });
  }

  async pasteInMarkdown(data, node, draft) {
    await this.pending;
    const file = this.file;
    const doc = this.doc;
    const workspace = this.app.workspace;
    if (!file || !doc?.nodes.includes(node)) throw new Error(t("The node has changed. Paste again."));
    if (draft !== undefined) docCheckDraft(doc, node, draft);
    const vault = this.app.vault;
    const leaf = workspace.getLeaf("tab");
    let view;
    let editor;
    let baseline;
    let resumeSaving;
    let staging = false;
    try {
      await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "source" }, active: true });
      view = leaf.view;
      editor = view.editor;
      if (!editor || view.file !== file) throw new Error(t("Could not open the Markdown editor for this note."));
      baseline = editor.getValue();
      if (baseline.replace(/\r\n?/g, "\n") !== doc.source.replace(/\r\n?/g, "\n")) {
        throw new Error(t("The note has changed. Paste again."));
      }
      const marker = "notmindmap-clipboard-" + crypto.randomUUID();
      const end = editor.offsetToPos(baseline.length);
      // Keep the staging text in the editor until native paste inserts its Markdown.
      const requestSave = view.requestSave;
      view.requestSave = () => {};
      resumeSaving = () => { view.requestSave = requestSave; };
      editor.replaceRange("\n\n" + marker + "\n", end);
      editor.setCursor(editor.offsetToPos(editor.getValue().length));
      staging = true;
      const target = view.contentEl.querySelector(".cm-content");
      if (!target) throw new Error(t("Obsidian's Markdown paste target is unavailable."));
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      const offset = baseline.length + marker.length + 3;
      const readLinks = () => editor.getValue().slice(offset).match(/!\[\[[^\r\n]+?\]\]|!\[[^\r\n]*?\]\([^\r\n]+?\)(?=\s|$)/g) || [];
      const expires = Date.now() + 5000;
      while (readLinks().length < data.files.length && Date.now() < expires) await tick();
      if (readLinks().length < data.files.length) throw new Error(t("Obsidian did not return all image links."));
      if (await vault.read(file) !== doc.source || this.file !== file ||
          !editor.getValue().startsWith(baseline + "\n\n" + marker + "\n")) {
        throw new Error(t("The note changed during paste. Check the image links in Markdown."));
      }
      const links = readLinks();
      if (links.length < data.files.length) throw new Error(t("Obsidian did not return all image links."));
      const updated = new Document(doc.source, parseYaml);
      updated.addEmbeds(this.nodeIn(updated, doc, node), links, draft);
      editor.setValue(updated.result());
      staging = false;
      resumeSaving();
      await view.save();
      if (this.file === file && await vault.read(file) === updated.result()) {
        const key = node.id ?? node.line;
        this.recordHistory(doc.source, updated.result(), key, key);
      }
      await this.reload(file);
    } finally {
      if (staging && editor?.getValue().startsWith(baseline + "\n\nnotmindmap-clipboard-")) {
        editor.setValue(baseline);
      }
      resumeSaving?.();
      leaf.detach();
      if (this.file === file) {
        workspace.setActiveLeaf(this.leaf, { focus: true });
        const current = node.id ? this.doc?.resolve(node.id) : this.doc?.nodes.find(item => item.line === node.line);
        this.cards.get(current)?.querySelector(".nmm-title")?.focus({ preventScroll: true });
      }
    }
  }

  markerMenu(nodes, group) {
    const doc = this.doc;
    const menu = new Menu();
    const groups = group ? [group] : MARKERS;
    for (const category of groups) menu.addItem(item => {
      item.setTitle(t(category.title));
      item.dom.classList.add("nmm-marker-menu-row");
      const choices = item.dom.createDiv("nmm-marker-menu-choices");
      const apply = symbol => {
        menu.hide();
        return this.mutate(updated => {
          const current = nodes.map(node => this.nodeIn(updated, doc, node));
          for (const node of current) updated.setMarker(node, category.key, symbol);
          return current.length === 1 ? current[0].id ?? current[0].line : undefined;
        }, nodes[0]);
      };
      const current = nodes.length === 1 ? doc.markerContent(nodes[0]).symbols.map(entry =>
        entry.symbol.replace(/[\uFE0E\uFE0F]/g, "")) : [];
      for (const [symbol, label] of category.options) {
        const button = this.button(choices, symbol, event => {
          event.stopPropagation();
          void apply(symbol);
        }, symbol + " " + t(label));
        const active = current.includes(symbol.replace(/[\uFE0E\uFE0F]/g, ""));
        button.setAttribute("aria-pressed", String(active));
      }
      const remove = this.button(choices, "", event => {
        event.stopPropagation();
        void apply(null);
      }, () => t("Remove {label}", { label: t(category.title).toLocaleLowerCase() }));
      setIcon(remove, "x");
      for (const button of choices.children) button.addEventListener("pointerdown", event => {
        event.stopPropagation();
        event.preventDefault();
      });
    });
    return menu;
  }

  addMarkerItems(menu, nodes, show) {
    const eligible = nodes.filter(node => !node.tableEnd && !node.codeEnd && !node.calloutEnd);
    if (!eligible.length || eligible.length !== nodes.length) return;
    menu.addItem(item => item.setTitle(t("Markers…")).setIcon("smile")
      .onClick(() => show(this.markerMenu(nodes))));
  }

  nodeMenu(node, event, touch = false) {
    const doc = this.doc;
    const menu = new Menu();
    const card = this.cards.get(node);
    if (this.nodeFocus) {
      this.addFocusItems(menu);
      if (event) this.showMapMenu(menu, event, touch);
      else this.showMenuAtButton(menu, card);
      return;
    }
    if (!this.selected.has(node)) {
      this.selectBoundary(null);
      this.selected = new Set([node]);
      this.selectedArrow = null;
      this.arrowEndpoint = node.id;
      this.updateSelection();
      this.updateArrowHighlights();
    }
    const show = current => {
      if (event) this.showMapMenu(current, event, touch);
      else this.showMenuAtButton(current, card);
    };
    if (this.selected.has(node) && this.addSelectionItems(menu)) {
      show(menu);
      return;
    }
    const leafBlock = node.paragraphEnd || node.tableEnd || node.codeEnd || node.calloutEnd;
    menu.addItem(item => item.setTitle(node.tableEnd ? t("Edit table") : t("Edit")).setIcon("pencil")
      .onClick(() => this.editNode(card.querySelector(".nmm-title"), node)));
    const formats = this.summaryTargets.has(node) ? [] : doc.formatOptions(node, Boolean(node.heading));
    if (formats.length > 1) menu.addItem(item => {
      item.setTitle(t("Markdown format")).setIcon("pilcrow");
      const options = item.setSubmenu();
      for (const format of formats) options.addItem(entry => entry
        .setTitle(format === "paragraph" ? t("Paragraph") : format === "list" ? t("List") : format.toUpperCase())
        .setChecked(format === doc.nodeFormat(node)).onClick(() => this.changeNodeFormat(format, node)));
    });
    this.addMarkerItems(menu, [node], show);
    const insertTable = async () => {
      this.collapsed.delete(node.id ?? node.line);
      const current = await this.mutate(updated => updated.addTable(this.nodeIn(updated, doc, node)));
      const tables = this.cards.get(current)?.querySelectorAll(".nmm-table");
      const cell = tables?.[tables.length - 1]?.querySelector(".nmm-cell");
      cell?.focus({ preventScroll: true });
      cell?.dispatchEvent(new Event("notmindmap-edit"));
    };
    if (!node.tableEnd && !node.codeEnd && !node.calloutEnd) menu.addItem(item => {
      item.setTitle(t("Add content")).setIcon("file-plus");
      const options = item.setSubmenu();
      options.addItem(option => option.setTitle(t("Add note link")).setIcon("link")
        .onClick(() => this.editNode(card.querySelector(".nmm-title"), node, true)));
      if (!leafBlock) options.addItem(option => option.setTitle(t("Add table")).setIcon("table").onClick(insertTable));
      options.addItem(option => {
        option.setTitle(t("Add Callout")).setIcon("message-square");
        const types = option.setSubmenu();
        for (const [type, label, icon] of [
          ["note", t("Note"), "sticky-note"], ["tip", t("Tip"), "lightbulb"], ["info", t("Info"), "info"],
          ["question", t("Question"), "circle-help"], ["warning", t("Warning"), "triangle-alert"],
          ["success", t("Success"), "check"], ["failure", t("Failure"), "x"], ["example", t("Example"), "list"],
        ]) types.addItem(entry => entry.setTitle(label).setIcon(icon).onClick(async () => {
          this.collapsed.delete(node.id ?? node.line);
          const added = await this.mutate(updated => updated.addCallout(this.nodeIn(updated, doc, node), type));
          const next = this.focusNode(added);
          if (next) this.editNode(next, added);
        }));
      });
      options.addItem(option => option.setTitle(t("Add task")).setIcon("list-checks").onClick(async () => {
        this.collapsed.delete(node.id ?? node.line);
        const added = await this.mutate(updated => {
          const current = this.nodeIn(updated, doc, node);
          return current.paragraphEnd ? updated.addSibling(current, false, "[ ] " + NEW_NODE_TEXT) :
            updated.addChild(current, "[ ] " + NEW_NODE_TEXT);
        });
        const next = this.focusNode(added);
        if (next) this.editNode(next, added);
      }));
      options.addItem(option => option.setTitle(t("Add code block")).setIcon("code").onClick(async () => {
        this.collapsed.delete(node.id ?? node.line);
        const added = await this.mutate(updated => updated.addCode(this.nodeIn(updated, doc, node)));
        const next = this.focusNode(added);
        if (next) this.editNode(next, added);
      }));
      if (!node.heading && node.marker) options.addItem(option => option.setTitle((/^\[[ xX]\][ \t]+/.test(node.text) ? t("Remove task checkbox") : t("Add task checkbox"))).setIcon("list-checks")
        .onClick(() => this.mutate(updated => {
          const current = this.nodeIn(updated, doc, node);
          updated.setTask(current, !/^\[[ xX]\][ \t]+/.test(current.text));
          return current.id ?? current.line;
        }, node)));
    });
    const summary = this.summaryTargets.has(node);
    if (!node.tableEnd || !summary) menu.addSeparator();
    if (touch && !summary) menu.addItem(item => item.setTitle(t("Move node")).setIcon("move").onClick(() => {
      this.startTouchMove(doc, [node]);
    }));
    if (!node.tableEnd && !node.codeEnd && !node.calloutEnd) menu.addItem(item => item.setTitle(t("Add child")).setIcon("nmm-add-child").onClick(() => this.createChildNode(node)));
    if (!summary) {
      menu.addItem(item => {
        item.setTitle(t("Add sibling")).setIcon("nmm-add-sibling");
        const options = item.setSubmenu();
        options.addItem(option => option.setTitle(t("Add sibling above")).setIcon("arrow-up").onClick(() => this.addSibling(node, true)));
        options.addItem(option => option.setTitle(t("Add sibling below")).setIcon("arrow-down").onClick(() => this.addSibling(node, false)));
      });
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle(t("Cut")).setIcon("scissors").onClick(() => this.cutNodes(doc, [node])));
    menu.addItem(item => item.setTitle(t("Copy")).setIcon("copy").onClick(() => this.copyNodes(doc, [node])));
    if (!leafBlock) menu.addItem(item => item.setTitle(t("Paste")).setIcon("clipboard")
      .setDisabled(!branchClipboard).onClick(() => this.pasteNodes(doc, node)));
    menu.addItem(item => item.setTitle(t("Delete")).setIcon("trash-2").onClick(() => this.deleteNodes(doc, [node])));
    menu.addSeparator();
    menu.addItem(item => item.setTitle(t("Add arrow")).setIcon("nmm-arrow").onClick(() => this.chooseArrowTarget(node, undefined, touch)));
    const existing = node.id && doc.summaries.find(entry => entry.source === node.id);
    if (this.summaryTargets.has(node)) {
      menu.addItem(item => item.setTitle(t("Remove summary")).onClick(() => this.mutate(updated => {
        this.nodeIn(updated, doc, node);
        updated.setRelations(SUMMARIES, updated.summaries.filter(entry => entry.target !== node.id));
      })));
    } else {
      if (existing) {
        menu.addItem(item => item.setTitle(t("Remove summary")).onClick(() => this.mutate(updated => {
          this.nodeIn(updated, doc, node);
          updated.setRelations(SUMMARIES, updated.summaries.filter(entry =>
            entry.source !== existing.source || entry.target !== existing.target));
        })));
      } else if (this.selected.size < 2 && !leafBlock) {
        menu.addItem(item => item.setTitle(t("Summarize")).setIcon("nmm-summary").onClick(async () => {
          this.collapsed.delete(node.id || node.line);
          const added = await this.mutate(updated => updated.addSummary(this.nodeIn(updated, doc, node), "Branch summary"));
          const title = this.cards.get(added)?.querySelector(".nmm-title");
          if (title) this.editNode(title, added);
        }));
      }
    }
    const connected = doc.arrows.filter(entry => entry.source === node.id || entry.target === node.id);
    if (connected.length) menu.addItem(item => {
      item.setTitle(t("Connected arrows")).setIcon("nmm-arrow");
      const options = item.setSubmenu();
      for (const relation of connected) {
        const source = doc.resolve(relation.source)?.text || relation.source;
        const target = doc.resolve(relation.target)?.text || relation.target;
        options.addItem(option => option.setTitle(source + " → " + target + (relation.label ? " · " + relation.label : ""))
          .onClick(() => {
            this.selectedArrow = relation.source + " " + relation.target;
            this.arrowEndpoint = null;
            this.updateArrowHighlights();
            const box = card.getBoundingClientRect();
            this.arrowMenu(relation, event || { clientX: box.left, clientY: box.bottom }, touch || !event);
          }));
      }
    });
    menu.addSeparator();
    if (this.hiddenCount(node)) {
      const folded = this.collapsed.has(node.id ?? node.line);
      menu.addItem(item => item.setTitle(folded ? t("Expand branch") : t("Collapse branch")).onClick(() => this.toggleFold(node)));
    }
    this.addFocusItems(menu, node);
    show(menu);
  }

  removeArrow(relation) {
    return this.mutate(updated => updated.setRelations(ARROWS, updated.arrows.filter(entry =>
      entry.source !== relation.source || entry.target !== relation.target)));
  }

  chooseArrowTarget(node, replacement, touch = false) {
    if (touch) {
      this.resetTouchMode();
      this.setTouchMode("arrow", "Tap another node to connect it.");
    } else this.cancelDrag?.();
    this.arrowOrigin = node;
    this.arrowReplacement = replacement;
    this.canvas.classList.add("nmm-connecting");
    const surface = this.canvas;
    const card = this.cards.get(node);
    card.classList.add("nmm-target");
    let target;
    let drag;
    let x, y;
    const update = () => {
      if (x === undefined) return;
      if (!drag?.isConnected) {
        drag = this.path("nmm-drag", "", true);
        if (this.draggedArrow) this.arrowOverlay.append(drag);
      }
      const origin = this.box(card);
      const bounds = this.stage.getBoundingClientRect();
      const cursorX = (x - bounds.left) / this.zoom;
      const cursorY = (y - bounds.top) / this.zoom;
      const destination = target ? this.box(this.cards.get(target)) : {
        x: cursorX, y: cursorY, left: cursorX, right: cursorX, top: cursorY, bottom: cursorY,
      };
      drag.setAttribute("d", replacement?.endpoint === "source" ? route(destination, origin) : route(origin, destination));
    };
    const move = event => {
      x = event.clientX;
      y = event.clientY;
      const next = this.arrowDropNode(x, y, node);
      if (this.draggedArrow) {
        this.cards.get(target)?.classList.remove("nmm-target");
        this.cards.get(next)?.classList.add("nmm-target");
      }
      target = next;
      update();
    };
    const escape = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.cancelDrag?.();
      }
    };
    const clear = event => {
      if (!event.target.closest(".nmm-card")) this.cancelDrag?.();
    };
    surface.addEventListener("pointermove", move);
    surface.addEventListener("click", clear);
    surface.ownerDocument.addEventListener("keydown", escape, true);
    this.drawDrag = update;
    this.cancelDrag = () => {
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("click", clear);
      surface.ownerDocument.removeEventListener("keydown", escape, true);
      surface.classList.remove("nmm-connecting");
      card.classList.remove("nmm-target");
      this.cards.get(target)?.classList.remove("nmm-target");
      drag?.remove();
      this.arrowOrigin = null;
      this.arrowReplacement = null;
      this.cancelDrag = null;
      this.drawDrag = null;
      if (this.touchMode === "arrow") this.resetTouchMode();
    };
  }

  arrowDropNode(x, y, fixed) {
    const hit = this.canvas.ownerDocument.elementFromPoint(x, y)?.closest(".nmm-card");
    return [...this.cards].find(([node, card]) => node !== fixed && card === hit)?.[0];
  }

  dragArrowEnd(event, key, relation, endpoint) {
    if (event.button !== 0 || this.draggedArrow) return;
    event.preventDefault();
    event.stopPropagation();
    const doc = this.doc;
    const fixed = doc.resolve(endpoint === "source" ? relation.target : relation.source);
    const canvas = this.canvas;
    const owner = canvas.ownerDocument;
    const id = event.pointerId;
    this.chooseArrowTarget(fixed, { endpoint, relation });
    const cancel = this.cancelDrag;
    this.draggedArrow = key;
    const end = next => {
      if (next.pointerId !== id || (next.type === "lostpointercapture" && next.target !== canvas)) return;
      const picked = next.type === "pointerup" && this.arrowDropNode(next.clientX, next.clientY, fixed);
      if (picked) void this.finishArrow(doc, fixed, picked);
      else this.cancelDrag?.();
    };
    this.cancelDrag = () => {
      owner.removeEventListener("pointerup", end, true);
      owner.removeEventListener("pointercancel", end, true);
      canvas.removeEventListener("lostpointercapture", end);
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      this.draggedArrow = null;
      cancel();
      this.updateArrowHighlights();
    };
    owner.addEventListener("pointerup", end, true);
    owner.addEventListener("pointercancel", end, true);
    canvas.addEventListener("lostpointercapture", end);
    if (event.isTrusted) canvas.setPointerCapture(id);
    this.updateArrowHighlights();
  }

  finishArrow(doc, fixed, picked) {
    const replacement = this.arrowReplacement;
    this.cancelDrag?.();
    return replacement?.endpoint === "source" ? this.saveArrow(doc, picked, fixed, replacement.relation) :
      this.saveArrow(doc, fixed, picked, replacement?.relation);
  }

  saveArrow(doc, origin, destination, replaced) {
    return this.mutate(updated => {
      const source = updated.ensureId(this.nodeIn(updated, doc, origin));
      const target = updated.ensureId(this.nodeIn(updated, doc, destination));
      if (source === target) return;
      const same = (entry, other) => entry.source === other.source && entry.target === other.target;
      if (replaced) {
        if (!updated.arrows.some(entry => same(entry, replaced))) throw new Error(t("The arrow has changed."));
        if (same(replaced, { source, target })) return;
        if (updated.arrows.some(entry => same(entry, { source, target }))) throw new Error(t("That arrow already exists."));
        updated.setRelations(ARROWS, updated.arrows.map(entry => same(entry, replaced) ? { ...entry, source, target } : entry));
      } else if (!updated.arrows.some(entry => same(entry, { source, target }))) {
        updated.setRelations(ARROWS, [...updated.arrows, { source, target }]);
      }
    });
  }

  arrowMenu(relation, event, touch = false) {
    const menu = new Menu();
    menu.addItem(item => item.setTitle(relation.label ? t("Edit label") : t("Add label"))
      .onClick(() => this.editArrowLabel(relation)));
    if (relation.label) menu.addItem(item => item.setTitle(t("Remove label"))
      .onClick(() => this.setArrowLabel(relation, "")));
    menu.addSeparator();
    for (const [endpoint, fixed] of [["source", relation.target], ["target", relation.source]]) {
      const node = this.doc.resolve(fixed);
      menu.addItem(item => item.setTitle(endpoint === "source" ? t("Change arrow start") : t("Change arrow end"))
        .onClick(() => {
          if (!this.cards.has(node)) this.revealNode(node);
          if (!this.cards.has(node)) return;
          this.chooseArrowTarget(node, { endpoint, relation }, touch);
        }));
    }
    menu.addItem(item => item.setTitle(t("Remove arrow")).onClick(() => this.removeArrow(relation)));
    this.showMapMenu(menu, event, touch);
  }

  setArrowLabel(relation, value) {
    this.selectedArrow = relation.source + " " + relation.target;
    this.arrowEndpoint = null;
    return this.mutate(updated => {
      const current = updated.arrows.find(entry => entry.source === relation.source && entry.target === relation.target);
      if (!current || current.label !== relation.label) throw new Error(t("The arrow has changed."));
      const { source, target } = current;
      const replacement = value ? { source, target, label: value } : { source, target };
      updated.setRelations(ARROWS, updated.arrows.map(entry => entry === current ? replacement : entry));
    });
  }

  editArrowLabel(relation) {
    const form = this.arrowForm;
    const close = this.openRelationEditor(form);
    this.selectedArrow = relation.source + " " + relation.target;
    this.updateArrowHighlights();
    const input = form.createEl("input", { cls: "nmm-arrow-label-input", attr: {
      type: "text", placeholder: t("Arrow label"), "aria-label": t("Arrow label"),
    } });
    input.value = relation.label || "";
    this.button(form, "Cancel", close);
    const save = form.createEl("button", { text: t("Save label"), attr: { type: "submit" } });
    save.disabled = !input.value.trim();
    input.addEventListener("input", () => { save.disabled = !input.value.trim(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      if (await this.setArrowLabel(relation, input.value.trim())) close();
      else save.disabled = !input.value.trim();
    };
    input.focus({ preventScroll: true });
    input.select();
  }

  renderTable(card, node, table) {
    const doc = this.doc;
    const wrapper = card.createDiv("nmm-table-wrap");
    const scroll = wrapper.createDiv("nmm-table-scroll");
    const grid = scroll.createEl("table", { cls: "nmm-table" });
    const headers = grid.createEl("thead");
    const body = grid.createEl("tbody");
    const selected = { row: 0, col: 0 };
    const controls = wrapper.createDiv("nmm-table-tools");
    const sortKey = JSON.stringify([node.id ?? node.line, node.tables.indexOf(table), table.rows[0]]);
    const sort = () => this.tableSorts.get(sortKey);
    const sourceOrder = table.rows.slice(1).map((_, index) => index + 1);
    let order = sourceOrder;
    let editing = false;
    let tableDrag;
    let dropTarget;
    let dropClass;
    const edit = (operation, reorder = false) => this.mutate(updated => {
      const original = doc.lines.slice(table.start, table.end);
      const current = this.nodeIn(updated, doc, node).tables.filter(candidate =>
        JSON.stringify(updated.lines.slice(candidate.start, candidate.end)) === JSON.stringify(original));
      const candidate = updated.source === doc.source ? current.find(item => item.start === table.start) :
        (current.length === 1 ? current[0] : null);
      if (!candidate) throw new Error(t("The table has changed. Try again."));
      if (reorder) {
        updated.reorderTableRows(candidate, operation);
        return;
      }
      const rows = candidate.rows.map(row => [...row]);
      const rules = [...candidate.rules];
      operation(rows, rules);
      updated.writeTable(candidate, rows, rules);
    });
    const focus = (r, c, startEditing = false) => {
      const focusCard = [...this.cards].find(([item]) => node.id ? item.id === node.id : item.line === node.line)?.[1];
      const focusTable = focusCard?.querySelectorAll(".nmm-table")[node.tables.indexOf(table)];
      const cell = focusTable?.querySelector('tr[data-source-row="' + r + '"]')?.cells[c]?.firstElementChild;
      cell?.focus();
      if (cell && startEditing) cell.dispatchEvent(new Event("notmindmap-edit"));
    };
    const change = (r, c, value) => edit(rows => { rows[r][c] = cellText(value); });
    const rowElements = [];
    const sortButtons = [];
    const updateSort = () => {
      const rule = sort();
      order = rule ? [...sourceOrder].sort((a, b) => {
        const left = table.rows[a][rule.col] || "", right = table.rows[b][rule.col] || "";
        if (!left || !right) return Number(!left) - Number(!right);
        return compareCells(left, right) * rule.direction;
      }) : sourceOrder;
      for (const index of order) body.append(rowElements[index]);
      for (const [col, button] of sortButtons.entries()) {
        const direction = rule?.col === col ? rule.direction : 0;
        button.setText(direction === 1 ? "↑" : direction === -1 ? "↓" : "↕");
        button.parentElement.setAttribute("aria-sort", direction === 1 ? "ascending" : direction === -1 ? "descending" : "none");
      }
    };
    const changeSort = col => {
      if (editing || tableDrag) return;
      const current = sort();
      if (current?.col === col && current.direction === -1) this.tableSorts.delete(sortKey);
      else this.tableSorts.set(sortKey, { col, direction: current?.col === col ? -1 : 1 });
      updateSort();
    };
    const clearTableDrop = () => {
      if (dropClass) grid.querySelectorAll("." + dropClass).forEach(el => el.classList.remove(dropClass));
      dropClass = null;
      dropTarget = null;
    };
    const finishTableDrag = () => {
      clearTableDrop();
      tableDrag = null;
      grid.classList.remove("nmm-table-dragging");
    };
    const dragHandle = (cell, axis, index) => {
      const title = axis === "row" ? t("Drag to move row") : t("Drag to move column");
      const handle = cell.createSpan({ cls: "nmm-table-grip nmm-table-grip-" + axis,
        attr: { draggable: String(!this.touchUI), title, "aria-label": title } });
      setIcon(handle, axis === "row" ? "grip-vertical" : "grip-horizontal");
      handle.addEventListener("dragstart", event => {
        event.stopPropagation();
        if (editing || !event.dataTransfer) { event.preventDefault(); return; }
        tableDrag = { axis, index };
        grid.classList.add("nmm-table-dragging");
        event.dataTransfer.setData("text/plain", title);
        event.dataTransfer.effectAllowed = "move";
      });
      handle.addEventListener("dragend", finishTableDrag);
      handle.addEventListener("pointerdown", event => {
        if (event.pointerType !== "touch" || editing || tableDrag) return;
        event.preventDefault();
        tableDrag = { axis, index };
        grid.classList.add("nmm-table-dragging");
        if (event.isTrusted) handle.setPointerCapture(event.pointerId);
        const preview = next => {
          if (next.pointerId !== event.pointerId) return;
          const target = handle.ownerDocument.elementFromPoint(next.clientX, next.clientY);
          previewTableDrop(target, next);
        };
        const finish = next => {
          if (next.pointerId !== event.pointerId) return;
          handle.removeEventListener("pointermove", preview);
          handle.removeEventListener("pointerup", finish);
          handle.removeEventListener("pointercancel", finish);
          handle.removeEventListener("lostpointercapture", finish);
          if (next.type === "pointerup") {
            preview(next);
            void commitTableDrop();
          } else finishTableDrag();
        };
        handle.addEventListener("pointermove", preview);
        handle.addEventListener("pointerup", finish);
        handle.addEventListener("pointercancel", finish);
        handle.addEventListener("lostpointercapture", finish);
      });
      handle.addEventListener("click", event => event.stopPropagation());
    };
    const previewTableDrop = (target, event) => {
      if (!tableDrag) return;
      event.stopPropagation();
      clearTableDrop();
      const cell = target?.closest("td, th");
      if (!cell || cell.closest("table") !== grid) return;
      const row = cell.parentElement;
      const byRow = tableDrag.axis === "row";
      const index = byRow ? Number(row.dataset.sourceRow) : cell.cellIndex;
      if ((byRow && index === 0) || index === tableDrag.index) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const box = (byRow ? row : cell).getBoundingClientRect();
      const before = byRow ? event.clientY < box.top + box.height / 2 : event.clientX < box.left + box.width / 2;
      dropTarget = { index, before };
      dropClass = "nmm-table-drop-" + tableDrag.axis + (before ? "-before" : "-after");
      const markers = byRow ? [...row.cells] : rowElements.map(element => element.cells[index]);
      for (const marker of markers) marker.classList.add(dropClass);
    };
    grid.addEventListener("dragover", event => previewTableDrop(event.target, event));
    grid.addEventListener("dragleave", event => {
      if (!grid.contains(event.relatedTarget)) clearTableDrop();
    });
    const commitTableDrop = async () => {
      if (!tableDrag) return;
      const { axis, index } = tableDrag;
      const destination = dropTarget;
      finishTableDrag();
      if (!destination) return;
      const original = axis === "row" ? order : table.rules.map((_, col) => col);
      const next = original.filter(item => item !== index);
      next.splice(next.indexOf(destination.index) + (destination.before ? 0 : 1), 0, index);
      if (next.every((item, position) => item === original[position])) return;
      const previousSort = sort();
      this.tableSorts.delete(sortKey);
      const saved = axis === "row" ? await edit(next, true) : await edit((rows, rules) => {
        const reorder = values => {
          const previous = values.slice();
          next.forEach((col, position) => { values[position] = previous[col]; });
        };
        reorder(rules);
        rows.forEach(reorder);
      });
      if (!saved && previousSort && wrapper.isConnected) {
        this.tableSorts.set(sortKey, previousSort);
        updateSort();
      }
    };
    grid.addEventListener("drop", event => {
      if (!tableDrag) return;
      event.preventDefault();
      previewTableDrop(event.target, event);
      void commitTableDrop();
    });
    const showTableMenu = event => {
      if (editing) return;
      const menu = new Menu();
      const current = sort();
      if (current) {
        menu.addItem(item => item.setTitle(t("Apply sort to Markdown")).onClick(() => edit([...order], true)));
        menu.addItem(item => item.setTitle(t("Restore Markdown order")).onClick(() => {
          this.tableSorts.delete(sortKey);
          updateSort();
        }));
      } else {
        menu.addItem(item => {
          item.setTitle(t("Sort by column")).setIcon("arrow-down-wide-narrow");
          const columns = item.setSubmenu();
          for (let col = 0; col < table.rules.length; col++) columns.addItem(entry => entry
            .setTitle(table.rows[0][col] || t("Column {n}", { n: col + 1 })).onClick(() => {
              this.tableSorts.set(sortKey, { col, direction: 1 });
              updateSort();
            }));
        });
      }
      if (event.type === "contextmenu") this.showMapMenu(menu, event, this.touchUI);
      else this.showMenuAtButton(menu, event.currentTarget);
    };
    wrapper.addEventListener("contextmenu", event => {
      if (editing || event.target.closest("input, a")) return;
      event.preventDefault();
      event.stopPropagation();
      showTableMenu(event);
    });
    wrapper.addEventListener("focusin", () => wrapper.classList.add("nmm-table-active"));
    wrapper.addEventListener("focusout", event => {
      if (!wrapper.contains(event.relatedTarget)) wrapper.classList.remove("nmm-table-active");
    });
    const cellRenders = [];
    table.rows.forEach((row, r) => {
      const tr = (r === 0 ? headers : body).createEl("tr");
      tr.dataset.sourceRow = String(r);
      rowElements[r] = tr;
      row.slice(0, table.rules.length).forEach((value, c) => {
        const td = tr.createEl(r === 0 ? "th" : "td");
        const cell = td.createDiv({ cls: "nmm-cell", attr: { tabindex: "0", role: "button" } });
        localize(cell, { title: "Double-click or press Enter to edit" });
        if (value) cellRenders.push(this.renderMarkdown(value.replace(/\\\|/g, "|"), cell));
        cell.addEventListener("focusin", () => Object.assign(selected, { row: r, col: c }));
        const begin = () => {
          if (editing) return;
          editing = true;
          const input = td.createEl("input", { value });
          localize(input, { "aria-label": () => t("Row {r}, column {c}", { r: r + 1, c: c + 1 }) });
          cell.hidden = true;
          let done = false;
          const owner = input.ownerDocument.defaultView;
          const release = () => owner.removeEventListener("keydown", onKey, true);
          const finish = async (save, next) => {
            if (done) return;
            done = true;
            release();
            if (save && input.value !== value) await change(r, c, input.value);
            cell.hidden = false;
            input.remove();
            editing = false;
            if (next) focus(...next);
          };
          input.addEventListener("blur", () => void finish(true));
          const onKey = event => {
            if (event.target !== input) {
              if (!input.isConnected) release();
              return;
            }
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" || event.key === "Enter") {
              event.stopImmediatePropagation();
              event.preventDefault();
              void finish(event.key === "Enter", [r, c]);
            }
            if (event.key === "Tab") {
              const displayed = [0, ...order];
              const index = displayed.indexOf(r) * table.rules.length + c + (event.shiftKey ? -1 : 1);
              if (index < 0 || index >= table.rows.length * table.rules.length) return;
              event.stopImmediatePropagation();
              event.preventDefault();
              void finish(true, [displayed[Math.floor(index / table.rules.length)], index % table.rules.length, true]);
            }
          };
          owner.addEventListener("keydown", onKey, true);
          input.focus();
          input.select();
        };
        cell.addEventListener("dblclick", event => { if (!event.target.closest("a")) begin(); });
        if (this.touchUI) cell.addEventListener("click", event => {
          if (!event.target.closest("a")) {
            Object.assign(selected, { row: r, col: c });
            begin();
          }
        });
        cell.addEventListener("notmindmap-edit", begin);
        if (r === 0) {
          if (!this.touchUI) cell.addEventListener("click", event => {
            if (event.detail === 1 && !event.target.closest("a")) changeSort(c);
          });
          sortButtons[c] = this.button(td, "↕", () => changeSort(c), () => t("Sort by column {n}", { n: c + 1 }));
          sortButtons[c].classList.add("nmm-sort");
        }
        if (r === 0 || c === 0) dragHandle(td, r === 0 ? "column" : "row", r === 0 ? c : r);
      });
    });
    wrapper.addEventListener("paste", event => {
      const text = event.clipboardData?.getData("text/plain");
      if (!text || (!text.includes("\t") && !text.includes("\n") && event.target.tagName === "INPUT")) return;
      event.preventDefault();
      const values = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").map(line => line.split("\t"));
      const { row, col } = selected;
      const displayed = [0, ...order];
      const from = displayed.indexOf(row);
      void edit((rows, rules) => {
        const cols = Math.max(rules.length, ...values.map(line => col + line.length));
        while (rules.length < cols) rules.push("---");
        while (displayed.length < from + values.length) displayed.push(rows.push([]) - 1);
        for (const line of rows) while (line.length < cols) line.push("");
        values.forEach((line, y) => line.forEach((value, x) => { rows[displayed[from + y]][col + x] = cellText(value); }));
      });
    });
    this.button(controls, "+ Row", () => edit((rows, rules) => rows.splice(selected.row + 1, 0, rules.map(() => ""))), "Insert row below");
    this.button(controls, "− Row", () => {
      if (selected.row > 0) void edit(rows => rows.splice(selected.row, 1));
    }, "Delete selected data row");
    this.button(controls, "+ Column", () => edit((rows, rules) => {
      rules.splice(selected.col + 1, 0, "---");
      for (const row of rows) row.splice(selected.col + 1, 0, "");
    }), "Insert column after selection");
    this.button(controls, "− Column", () => {
      if (table.rules.length < 2) return;
      void edit((rows, rules) => {
        rules.splice(selected.col, 1);
        for (const row of rows) row.splice(selected.col, 1);
      });
    }, "Delete selected column");
    this.button(controls, "⋯", showTableMenu, "Table menu");
    const index = node.tables.indexOf(table);
    let expanded = this.expandedTables.get(node)?.has(index) ?? false;
    const toggleSize = this.toolbarIcon(wrapper, "maximize-2", "Expand table", () => {
      const position = card.getBoundingClientRect();
      expanded = !expanded;
      const tables = this.expandedTables.get(node) || new Set();
      if (expanded) tables.add(index);
      else tables.delete(index);
      if (tables.size) this.expandedTables.set(node, tables);
      else this.expandedTables.delete(node);
      updateSize();
      this.keepPosition(node, position);
      if (expanded || this.nodeFocus?.node === node) this.showNodeInViewport(node, false);
      if (toggleSize.hidden && toggleSize.ownerDocument.activeElement === toggleSize) {
        card.querySelector(".nmm-title").focus({ preventScroll: true });
      }
      this.requestDraw();
    });
    toggleSize.classList.add("nmm-table-size");
    const viewControls = wrapper.createDiv("nmm-block-view-controls");
    viewControls.append(toggleSize);
    this.contentPreviewButton(viewControls, "Table", () => this.showTablePreview(grid));
    wrapper.prepend(viewControls);
    const updateOverflow = () => {
      const owner = scroll.ownerDocument.defaultView;
      const style = owner.getComputedStyle(scroll);
      const limit = owner.innerHeight * parseFloat(style.getPropertyValue("--nmm-table-height-limit")) / 100;
      const fitRatio = parseFloat(style.getPropertyValue("--nmm-table-fit-ratio"));
      const fullHeight = grid.offsetHeight + scroll.offsetHeight - scroll.clientHeight;
      scroll.classList.toggle("nmm-table-fit-height", !expanded && fullHeight * fitRatio <= limit);
      const viewportWidth = this.touchUI
        ? this.contentEl.clientWidth * parseFloat(style.getPropertyValue("--nmm-table-mobile-width")) / 100
        : Infinity;
      const defaultWidth = Math.min(viewportWidth, parseFloat(style.getPropertyValue("--nmm-table-default-width")));
      const availableWidth = defaultWidth - (card.offsetWidth - scroll.offsetWidth);
      // The table fills its scrollport for display. Measure without that minimum
      // so widening the card cannot change whether the table qualifies to fit.
      let contentWidth = grid.offsetWidth;
      if (contentWidth <= scroll.clientWidth) {
        grid.classList.add("nmm-table-measure-width");
        contentWidth = grid.offsetWidth;
        grid.classList.remove("nmm-table-measure-width");
      }
      wrapper.classList.toggle("nmm-table-fit-width",
        contentWidth > availableWidth && contentWidth * fitRatio <= availableWidth + 1);

      const canWiden = card.offsetWidth + 1 < viewportWidth;
      const needsWidth = canWiden && scroll.clientWidth < scroll.scrollWidth * fitRatio;
      const needsHeight = scroll.clientHeight < scroll.scrollHeight * fitRatio;
      toggleSize.hidden = !expanded && !needsWidth && !needsHeight;
    };
    const updateSize = () => {
      wrapper.classList.toggle("nmm-table-expanded", expanded);
      const label = expanded ? "Restore table size" : "Expand table";
      toggleSize.setAttribute("aria-pressed", String(expanded));
      localize(toggleSize, { "aria-label": label, title: label });
      setIcon(toggleSize, expanded ? "minimize-2" : "maximize-2");
      updateOverflow();
    };
    updateSize();
    const resize = new ResizeObserver(updateOverflow);
    resize.observe(scroll);
    resize.observe(grid);
    this.renderers.register(() => resize.disconnect());
    void Promise.all(cellRenders).then(() => {
      if (scroll.isConnected) updateOverflow();
    });
    updateSort();
  }

  refreshInterfaceLanguage() {
    this.activeMapMenu?.hide();
    refreshLanguage(this.contentEl);
    if (this.contentPreview) refreshLanguage(this.contentPreview.modalEl);
    this.updateFocusButton();
    this.updateArrowLayerButton();
    this.updateFocusNavigation();
  }

  defaultMapZoom() {
    return MAP_ZOOM_BASE * this.settings.defaultZoomPercent / 100;
  }

  updateZoomLabel() {
    this.zoomButton.setText(Math.round(this.zoom / MAP_ZOOM_BASE * 100) + "%");
  }

  setZoom(value, event, pinchDelta) {
    if (Number.isNaN(value)) return;
    this.stopCameraPan();
    this.cameraAnchor = null;
    const next = Math.max(0.2, Math.min(3, value));
    if (this.diagnostics.enabled) {
      const now = performance.now();
      // Save before changing the transform in case the renderer resets mid-gesture.
      if (!pinchDelta || now - (this.lastZoomTrace ?? -Infinity) >= 250 || (next === .2 && next !== this.zoom)) {
        this.lastZoomTrace = now;
        this.traceMap("zoom", { target: +next.toFixed(3), input: pinchDelta ? "pinch" : "control" });
      }
    }
    if (next !== this.zoom) {
      const rect = this.canvas.getBoundingClientRect();
      const x = event ? event.clientX - rect.left : rect.width / 2;
      const y = event ? event.clientY - rect.top : rect.height / 2;
      this.pan.x = x - (x - this.pan.x) * next / this.zoom;
      this.pan.y = y - (y - this.pan.y) * next / this.zoom;
      this.zoom = next;
      this.updateZoomLabel();
    } else if (!pinchDelta?.x && !pinchDelta?.y) return;
    if (pinchDelta) {
      this.pan.x += pinchDelta.x;
      this.pan.y += pinchDelta.y;
    }
    if (pinchDelta) this.requestTouchCamera();
    else this.applyCamera();
  }

  requestTouchCamera() {
    if (this.touchCameraFrame) return;
    this.touchCameraFrame = requestAnimationFrame(() => {
      this.touchCameraFrame = 0;
      this.applyCamera(true);
    });
  }

  cancelTouchCamera() {
    if (!this.touchCameraFrame) return;
    cancelAnimationFrame(this.touchCameraFrame);
    this.touchCameraFrame = 0;
  }

  applyCamera(deferLight = false) {
    this.cancelTouchCamera();
    const anchor = this.cameraAnchor;
    const card = anchor && this.cards.get(anchor.node);
    if (card) {
      const box = this.box(card);
      this.pan = { x: anchor.x - box.left * this.zoom, y: anchor.y - box.top * this.zoom };
    }
    this.stage.style.setProperty("--nmm-hit-zoom", Math.min(this.zoom, 1));
    const overview = this.touchUI && this.zoom <= MOBILE_OVERVIEW_ZOOM;
    this.canvas.classList.toggle("nmm-mobile-overview", overview);
    // Keep the scale transform static while panning a large stage in mobile overview.
    this.stage.style.left = (overview ? this.pan.x : 0) + "px";
    this.stage.style.top = (overview ? this.pan.y : 0) + "px";
    const scale = "scale(" + this.zoom + ")";
    const transform = overview ? scale : "translate(" + this.pan.x + "px, " + this.pan.y + "px) " + scale;
    if (this.stage.style.transform !== transform) this.stage.style.transform = transform;
    if (deferLight) {
      this.focusLight.zoom = this.zoom;
      if (this.nodeFocus || this.focusLight.selection || this.focusLight.fading) this.focusLight.requestFrame();
    } else this.syncFocusLight();
  }

  requestDraw() {
    if (this.drawFrame) return;
    this.drawFrame = requestAnimationFrame(() => {
      this.drawFrame = 0;
      this.draw();
    });
  }

  box(element) {
    const origin = this.stage.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return {
      left: (rect.left - origin.left) / this.zoom,
      right: (rect.right - origin.left) / this.zoom,
      top: (rect.top - origin.top) / this.zoom,
      bottom: (rect.bottom - origin.top) / this.zoom,
      x: ((rect.left + rect.right) / 2 - origin.left) / this.zoom,
      y: ((rect.top + rect.bottom) / 2 - origin.top) / this.zoom,
    };
  }

  path(className, data, arrow = false) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("class", className);
    path.setAttribute("d", data);
    if (arrow) path.setAttribute("marker-end", "url(#" + this.markerId + ")");
    this.svg.append(path);
    return path;
  }

  updateArrowHighlights() {
    for (const endpoint of this.canvas.querySelectorAll(".nmm-arrow-source, .nmm-arrow-target")) {
      endpoint.classList.remove("nmm-arrow-source", "nmm-arrow-target");
    }
    const focused = this.svg.querySelector(".nmm-arrow-hit:focus")?.dataset.arrow;
    for (const [key, { line, topLine, label, edit, relation, source, target, handles }] of this.arrowPaths) {
      const raised = key === this.selectedArrow || (this.arrowEndpoint &&
        (this.arrowEndpoint === relation.source || this.arrowEndpoint === relation.target));
      const onTop = raised || this.arrowMode === "top" || key === this.hoveredArrow;
      const active = raised || key === this.hoveredArrow || key === focused;
      const dragging = key === this.draggedArrow;
      line.style.visibility = onTop || dragging ? "hidden" : "";
      topLine.style.visibility = onTop && !dragging ? "" : "hidden";
      if (label) label.hidden = !onTop || dragging;
      if (edit) edit.hidden = key !== this.selectedArrow || dragging || Boolean(this.nodeFocus);
      for (const handle of handles) {
        handle.style.visibility = key === this.selectedArrow && !this.draggedArrow ? "visible" : "hidden";
      }
      line.classList.toggle("nmm-arrow-active", active);
      topLine.classList.toggle("nmm-arrow-active", active);
      if (active) {
        source.classList.add("nmm-arrow-source");
        target.classList.add("nmm-arrow-target");
      }
    }
  }

  clearArrowHover() {
    clearTimeout(this.arrowHoverTimer);
    this.arrowHoverTimer = null;
    this.hoveredArrow = null;
  }

  resizeBoundary(event, index, component, bounds, side) {
    if (event.button !== 0 || this.boundaryDraft || this.arrowOrigin) return;
    event.stopPropagation();
    event.preventDefault();
    this.cancelBoundaryResize?.();
    this.stopCameraPan();
    this.cancelCanvasGesture?.();
    const doc = this.doc;
    const boundary = doc.boundaries[index];
    const original = new Set(boundary.members.map(id => doc.resolve(id)).filter(Boolean));
    const frameMembers = new Set(component);
    const canvas = this.canvas;
    const preview = this.stage.createDiv("nmm-boundary-resize-preview");
    const horizontal = side === "left" || side === "right";
    const start = horizontal ? event.clientX : event.clientY;
    const opposite = { left: "right", right: "left", top: "bottom", bottom: "top" }[side];
    const lowEdge = side === "left" || side === "top";
    let moved = false;
    let members = original;
    const move = next => {
      if (next.pointerId !== event.pointerId) return;
      const delta = (horizontal ? next.clientX : next.clientY) - start;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      const limits = { ...bounds };
      const edge = bounds[side] + delta / this.zoom;
      limits[side] = lowEdge ? Math.min(edge, bounds[opposite] - 4) : Math.max(edge, bounds[opposite] + 4);
      Object.assign(preview.style, { left: limits.left + "px", top: limits.top + "px",
        width: limits.right - limits.left + "px", height: limits.bottom - limits.top + "px" });
      members = new Set([...original].filter(node => !frameMembers.has(node) || !this.cards.has(node)));
      for (const [node, card] of this.cards) {
        const box = this.box(card);
        const inside = (range, x, y) => x >= range.left && x <= range.right && y >= range.top && y <= range.bottom;
        if (inside(limits, box.x, box.y) && (frameMembers.has(node) || !inside(bounds, box.x, box.y))) members.add(node);
        card.classList.toggle("nmm-boundary-resize-member", members.has(node));
      }
      preview.classList.toggle("nmm-boundary-empty", !members.size);
      canvas.classList.add("nmm-resizing-boundary");
    };
    const cancel = next => {
      if (next && next.pointerId !== event.pointerId) return;
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finish);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("lostpointercapture", cancel);
      this.cancelBoundaryResize = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      preview.remove();
      canvas.classList.remove("nmm-resizing-boundary");
      for (const card of this.cards.values()) card.classList.remove("nmm-boundary-resize-member");
    };
    const finish = next => {
      if (next.pointerId !== event.pointerId) return;
      move(next);
      cancel();
      if (moved && members.size && doc === this.doc &&
          (members.size !== original.size || [...members].some(node => !original.has(node)))) {
        void this.saveBoundary(doc, index, boundary.label, members);
      }
    };
    canvas.setPointerCapture(event.pointerId);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", cancel);
    canvas.addEventListener("lostpointercapture", cancel);
    this.cancelBoundaryResize = cancel;
  }

  drawBoundaries() {
    const focused = this.boundaryLabels.ownerDocument.activeElement?.dataset.boundaryLabel;
    this.boundaryBorders.replaceChildren();
    this.boundaryLabels.empty();
    if (!this.doc?.boundaries.length) return;
    const draft = this.boundaryDraft;
    const boxes = new Map([...this.cards].map(([node, card]) => [node, this.box(card)]));
    this.doc.boundaries.forEach((boundary, index) => {
      const editing = draft?.index === index;
      const members = editing ? draft.members : boundary.members.map(id => this.doc.resolve(id)).filter(Boolean);
      const active = index === this.activeBoundary || editing;
      boundaryComponents(members).forEach((component, part) => {
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const node of component) {
          const box = boxes.get(node);
          if (!box) continue;
          left = Math.min(left, box.left);
          top = Math.min(top, box.top);
          right = Math.max(right, box.right);
          bottom = Math.max(bottom, box.bottom);
        }
        if (!Number.isFinite(left)) return;
        const bounds = { left: left - 12, top: top - 7, right: right + 12, bottom: bottom + 7 };
        const partEl = this.boundaryBorders.ownerDocument.createElementNS(SVG, "g");
        partEl.classList.add("nmm-boundary-part");
        partEl.classList.toggle("nmm-boundary-active", active);
        const rect = this.boundaryBorders.ownerDocument.createElementNS(SVG, "rect");
        for (const [key, value] of Object.entries({
          x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top, rx: 12,
        })) rect.setAttribute(key, value);
        rect.classList.add("nmm-boundary-frame");
        partEl.append(rect);
        this.boundaryBorders.append(partEl);

        const label = boundary.label && this.boundaryLabels.createEl("button", {
          cls: "nmm-boundary-label", text: boundary.label,
          attr: { type: "button", "aria-pressed": String(active), title: boundary.label },
        });
        if (label) {
          label.classList.toggle("nmm-boundary-active", active);
          label.style.left = left + "px";
          label.style.top = bounds.top + "px";
          label.style.maxWidth = Math.max(100, right - left) + "px";
          label.dataset.boundaryLabel = index + "-" + part;
          label.disabled = Boolean(draft);
        }
        if (draft) return;
        const hit = rect.cloneNode(false);
        hit.classList.replace("nmm-boundary-frame", "nmm-boundary-hit");
        partEl.append(hit);
        for (const control of label ? [partEl, label] : [partEl]) {
          control.dataset.boundary = String(index);
          if (control === partEl) {
            control.setAttribute("tabindex", "0");
            control.setAttribute("role", "button");
            control.setAttribute("aria-label", boundary.label || t("Boundary"));
            control.dataset.boundaryLabel = index + "-" + part + "-frame";
          }
          control.addEventListener("contextmenu", event => {
            event.preventDefault();
            event.stopPropagation();
            if (!this.panDragged) this.boundaryMenu(index, event);
          });
          control.addEventListener("dblclick", event => {
            event.preventDefault();
            event.stopPropagation();
            this.editBoundaryLabel(this.doc, index);
          });
          control.addEventListener("click", () => {
            this.selectBoundary(index);
            control.focus({ preventScroll: true });
          });
          control.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              this.selectBoundary(index);
            } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              const box = control.getBoundingClientRect();
              this.boundaryMenu(index, { clientX: box.left, clientY: box.top }, true);
            }
          });
          if (focused === control.dataset.boundaryLabel) control.focus({ preventScroll: true });
        }
        const edit = this.toolbarIcon(this.boundaryLabels, "pencil", "Edit boundary label", () =>
          this.editBoundaryLabel(this.doc, index));
        edit.classList.add("nmm-boundary-control", "nmm-boundary-edit");
        edit.dataset.boundary = String(index);
        edit.hidden = !active;
        edit.style.left = (label ? left + label.offsetWidth + 4 : left) + "px";
        edit.style.top = bounds.top + "px";
        for (const [side, x, y] of [
          ["left", bounds.left, (top + bottom) / 2], ["right", bounds.right, (top + bottom) / 2],
          ["top", (left + right) / 2, bounds.top], ["bottom", (left + right) / 2, bounds.bottom],
        ]) {
          const label = t({ top: "Adjust top edge", bottom: "Adjust bottom edge",
            left: "Adjust left edge", right: "Adjust right edge" }[side]);
          const handle = this.boundaryLabels.createEl("button", {
            cls: "nmm-boundary-control nmm-boundary-handle",
            attr: { type: "button", title: label, "aria-label": label, tabindex: "-1" },
          });
          handle.classList.add(side === "left" || side === "right" ? "nmm-boundary-handle-x" : "nmm-boundary-handle-y");
          handle.dataset.boundary = String(index);
          handle.dataset.side = side;
          handle.hidden = !active;
          handle.style.left = x + "px";
          handle.style.top = y + "px";
          handle.addEventListener("pointerdown", event => this.resizeBoundary(event, index, component, bounds, side));
        }
      });
    });
  }

  draw() {
    this.applyCamera();
    // Move each summary branch as a whole so its own children follow the card.
    for (const group of this.groups) {
      const bounds = this.summaryBounds(group);
      if (!bounds) continue;
      const branch = group.summaryCard.parentElement;
      const offset = Number(branch.dataset.summaryOffset || 0);
      const delta = (bounds.top + bounds.bottom) / 2 - this.box(group.summaryCard).y;
      const next = offset + delta;
      branch.dataset.summaryOffset = String(next);
      branch.style.transform = "translateY(" + next + "px)";
    }
    this.drawBoundaries();
    this.drawSummaryRanges();
    const focusedArrow = this.svg.querySelector(".nmm-arrow-hit:focus")?.dataset.arrow;
    this.clearArrowHover();
    this.arrowPaths.clear();
    this.branchEdges = new Map();
    this.svg.replaceChildren();
    this.arrowOverlay.replaceChildren();
    this.arrowHandles.replaceChildren();
    this.arrowLabels.empty();
    const defs = document.createElementNS(SVG, "defs");
    const marker = document.createElementNS(SVG, "marker");
    for (const [key, value] of Object.entries({
      id: this.markerId, viewBox: "0 0 10 10", refX: "10", refY: "5",
      markerWidth: "5", markerHeight: "5", orient: "auto",
    })) marker.setAttribute(key, value);
    const tip = document.createElementNS(SVG, "path");
    tip.setAttribute("d", "M 0 0 L 10 5 L 0 10 Z");
    tip.classList.add("nmm-tip");
    marker.append(tip);
    defs.append(marker);
    this.svg.append(defs);
    for (const [node, card] of this.cards) {
      const parent = this.cards.get(node.parent);
      if (!parent || this.summaryTargets.has(node)) continue;
      const a = this.box(parent), b = this.box(card);
      this.branchEdges.set(node, this.path("nmm-branch-edge", curve(a.right, a.y, b.left, b.y)));
    }
    for (const group of this.groups) {
      const bounds = this.summaryBounds(group);
      if (!bounds) continue;
      const summary = this.box(group.summaryCard);
      const x = group.members ? bounds.right + 13 : Math.min(summary.left, bounds.right + 28) - 13;
      const y = (bounds.top + bounds.bottom) / 2;
      const connector = summary.left > x ? x + 6 : x + 14;
      const endpoint = summary.left > x ? summary.left : summary.right;
      this.path("nmm-bracket", "M " + (x - 12) + " " + bounds.top +
        " H " + (x - 6) + " Q " + x + " " + bounds.top + " " + x + " " + (bounds.top + 6) +
        " V " + (bounds.bottom - 6) + " Q " + x + " " + bounds.bottom + " " + (x - 6) + " " + bounds.bottom +
        " H " + (x - 12) + " M " + x + " " + y + " H " + connector + " V " + summary.y + " H " + endpoint);
    }
    const arrows = this.doc?.arrows || [];
    for (const relation of arrows) {
      const source = this.cards.get(this.doc.resolve(relation.source));
      const target = this.cards.get(this.doc.resolve(relation.target));
      if (!source || !target || source === target) continue;
      const d = route(this.box(source), this.box(target));
      const key = relation.source + " " + relation.target;
      const line = this.path("nmm-arrow", d, true);
      const hit = this.path("nmm-arrow-hit", d);
      const topLine = line.cloneNode();
      this.arrowOverlay.append(topLine);
      let label;
      if (relation.label) {
        const point = line.getPointAtLength(line.getTotalLength() / 2);
        label = this.arrowLabels.createEl("button", { cls: "nmm-arrow-label", text: relation.label,
          attr: { type: "button", title: t("Arrow label · Double-click to edit") } });
        label.style.left = point.x + "px";
        label.style.top = point.y + "px";
        label.addEventListener("click", () => selectArrow());
        label.addEventListener("dblclick", () => this.editArrowLabel(relation));
        label.addEventListener("contextmenu", event => {
          event.preventDefault();
          event.stopPropagation();
          this.arrowMenu(relation, event);
        });
      }
      const point = line.getPointAtLength(line.getTotalLength() / 2);
      const edit = this.toolbarIcon(this.arrowLabels, "pencil", "Edit arrow label", event => {
        event.stopPropagation();
        this.editArrowLabel(relation);
      });
      edit.classList.add("nmm-arrow-edit");
      edit.style.left = point.x + "px";
      edit.style.top = point.y + "px";
      edit.addEventListener("pointerdown", event => event.stopPropagation());
      const handles = ["source", "target"].map(endpoint => {
        const point = line.getPointAtLength(endpoint === "source" ? 0 : line.getTotalLength());
        const handle = document.createElementNS(SVG, "circle");
        handle.classList.add("nmm-arrow-handle");
        handle.dataset.endpoint = endpoint;
        handle.setAttribute("r", this.touchUI ? 10 : 5);
        handle.setAttribute("cx", point.x);
        handle.setAttribute("cy", point.y);
        handle.setAttribute("aria-label", endpoint === "source" ? t("Drag arrow start") : t("Drag arrow end"));
        handle.addEventListener("pointerdown", event => this.dragArrowEnd(event, key, relation, endpoint));
        this.arrowHandles.append(handle);
        return handle;
      });
      this.arrowPaths.set(key, { line, topLine, label, edit, relation, hit, source, target, handles });
      hit.dataset.arrow = key;
      hit.setAttribute("tabindex", "0");
      hit.setAttribute("aria-label", t("Arrow {from} to {to}", { from: relation.source, to: relation.target }));
      const enter = () => {
        if (this.hoveredArrow === key) return;
        this.clearArrowHover();
        this.updateArrowHighlights();
        const raise = () => {
          this.arrowHoverTimer = null;
          this.hoveredArrow = key;
          this.updateArrowHighlights();
        };
        if (this.arrowMode === "bottom") this.arrowHoverTimer = setTimeout(raise, 240);
        else raise();
      };
      const leave = event => {
        if (event.relatedTarget === hit || label?.contains(event.relatedTarget)) return;
        this.clearArrowHover();
        this.updateArrowHighlights();
      };
      for (const element of [hit, label]) {
        element?.addEventListener("pointerenter", enter);
        element?.addEventListener("pointerleave", leave);
      }
      hit.addEventListener("focus", () => this.updateArrowHighlights());
      hit.addEventListener("focusout", () => this.updateArrowHighlights());
      hit.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.selectedArrow = null;
          this.arrowEndpoint = null;
          this.clearArrowHover();
          hit.blur();
          this.updateArrowHighlights();
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          event.stopPropagation();
          void this.removeArrow(relation);
        }
      });
      const selectArrow = () => {
        this.selectedArrow = key;
        this.arrowEndpoint = null;
        hit.focus({ preventScroll: true });
        this.updateArrowHighlights();
      };
      hit.addEventListener("click", selectArrow);
      hit.addEventListener("dblclick", event => {
        event.preventDefault();
        event.stopPropagation();
        this.editArrowLabel(relation);
      });
      hit.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        if (!this.panDragged) this.arrowMenu(relation, event);
      });
    }
    if (!this.arrowPaths.has(this.selectedArrow)) this.selectedArrow = null;
    this.arrowPaths.get(focusedArrow)?.hit.focus({ preventScroll: true });
    if (this.nodeFocus) {
      this.updateFocusRoute();
      this.syncFocusLight();
    } else if (!this.canvas.classList.contains("nmm-selecting")) this.updateSelectionLight();
    this.updateArrowHighlights();
    this.drawDrag?.();
    this.drawDrop();
  }
}

// Shade the map with black and clear the lit areas to reveal the original pixels.
class NodeFocusLight {
  constructor(surface, stage, layer) {
    this.surface = surface;
    this.stage = stage;
    this.layer = layer;
    this.window = surface.ownerDocument.defaultView;
    this.bitmap = layer.createEl("canvas");
    this.context = this.bitmap.getContext("2d");
    this.zoom = 1;
    this.ancestors = [];
    this.paths = [];
  }

  enter(card) {
    this.clear();
    this.fade(1, FOCUS_AMBIENT);
    this.setCard(card);
  }

  setCard(card) {
    this.card = card;
    this.sync();
  }

  setSelection(cards, edges, cardByNode, followCamera) {
    if (!this.selection && !cards.length) return;
    const selection = this.selection ??= { cards: new Map(), paths: new Map(), shade: 0 };
    const chosen = new Set(cards);
    const paths = new Map();
    const Path = this.window.Path2D;
    if (chosen.size > 1) {
      for (const [node, edge] of edges ?? []) {
        const card = cardByNode.get(node);
        if (!chosen.has(card) || !chosen.has(cardByNode.get(node.parent))) continue;
        const d = edge.getAttribute("d");
        const previous = selection.paths.get(card);
        paths.set(card, previous?.d === d ? previous : { d, path: new Path(d) });
      }
    }
    for (const [key, entry] of selection.cards) entry.selected = chosen.has(key);
    for (const card of chosen) {
      if (!selection.cards.has(card)) selection.cards.set(card, { selected: true, level: 0 });
    }
    for (const [key, entry] of selection.paths) entry.selected = paths.has(key);
    for (const [key, entry] of paths) {
      selection.paths.set(key, { ...entry, selected: true, level: selection.paths.get(key)?.level ?? 0 });
    }
    selection.target = cards.length ? SELECTION_FOCUS_SHADE : 0;
    selection.time ??= this.window.performance.now();
    this.sync(followCamera);
  }

  position() {
    if (!this.bounds) return null;
    const stage = this.stage.getBoundingClientRect();
    return { ...this.bounds, stageX: stage.x, stageY: stage.y };
  }

  move(card, from) {
    const stage = this.stage.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const surface = this.surface.getBoundingClientRect();
    let duration = 0;
    if (from && !this.reducedMotion()) {
      const dx = rect.left - surface.left + rect.width / 2 - (from.x + from.width / 2 + stage.x - from.stageX);
      const dy = rect.top - surface.top + rect.height / 2 - (from.y + from.height / 2 + stage.y - from.stageY);
      duration = Math.hypot(dx, dy) / FOCUS_SPEED;
    }
    this.flight = duration ? { from, start: this.window.performance.now(), duration } : null;
    this.setCard(card);
    return duration;
  }

  reveal() {
    if (!this.bounds) return this.clear();
    this.card = this.flight = null;
    this.fade(this.ambient, 1);
    this.sync();
  }

  reducedMotion() {
    return this.window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  fade(from, to) {
    this.ambient = from;
    this.fading = { from, to, start: this.window.performance.now(), duration: this.reducedMotion() ? 0 : 540 };
  }

  sync(followCamera = this.followCamera) {
    this.followCamera = followCamera;
    if (this.selection) {
      const selection = this.selection;
      const now = this.window.performance.now();
      const immediate = this.reducedMotion() || this.surface.ownerDocument.hidden;
      const step = immediate ? 1 : Math.min(1, (now - (selection.time ?? now)) / SELECTION_FOCUS_FADE);
      selection.time = now;
      const approach = (value, target, amount) =>
        value < target ? Math.min(target, value + amount) : Math.max(target, value - amount);
      selection.shade = approach(selection.shade, selection.target, step * SELECTION_FOCUS_SHADE);
      let moving = selection.shade !== selection.target;
      for (const entries of [selection.cards, selection.paths]) {
        for (const [key, entry] of entries) {
          const target = entry.selected ? 1 : 0;
          entry.level = approach(entry.level, target, step);
          if (entry.level !== target) moving = true;
          else if (!target) entries.delete(key);
        }
      }
      if (!moving && !selection.shade) return this.clear();
      if (!moving) selection.time = undefined;
      this.paint(this.surface.getBoundingClientRect(), null, selection);
      if (moving || followCamera) this.requestFrame();
      return;
    }
    if (!this.card?.isConnected && !this.fading) return;
    const now = this.window.performance.now();
    const surface = this.surface.getBoundingClientRect();
    const card = this.card?.getBoundingClientRect();
    const target = card ? {
      x: card.left - surface.left, y: card.top - surface.top, width: card.width, height: card.height,
    } : this.bounds;
    this.bounds = target;
    if (this.flight) {
      const { from, start, duration } = this.flight;
      const progress = Math.min(1, (now - start) / duration);
      // This curve matches FOCUS_EASING so the beam and camera ease together.
      const eased = progress * progress * (3 - 2 * progress);
      const stage = this.stage.getBoundingClientRect();
      const origin = { ...from, x: from.x + stage.x - from.stageX, y: from.y + stage.y - from.stageY };
      for (const key of Object.keys(target)) target[key] = origin[key] + (target[key] - origin[key]) * eased;
      if (progress === 1) this.flight = null;
    }
    if (this.fading) {
      const { from, to, start, duration } = this.fading;
      const progress = duration ? Math.min(1, (now - start) / duration) : 1;
      this.ambient = progress === 1 ? to : from + (to - from) * (1 - (1 - progress) ** 2);
      if (progress === 1) {
        this.fading = null;
        if (to === 1) return this.clear();
      }
    }
    this.paint(surface, target);
    if (this.flight || this.fading || this.followCamera) this.requestFrame();
  }

  requestFrame() {
    if (!this.frame) this.frame = this.window.requestAnimationFrame(() => {
      this.frame = 0;
      this.sync();
    });
  }

  paint(surface, target, selection) {
    const { context, bitmap, layer } = this;
    if (!context || !surface.width || !surface.height) return;
    const scale = Math.min(2, this.window.devicePixelRatio || 1);
    const width = Math.ceil(surface.width * scale), height = Math.ceil(surface.height * scale);
    if (bitmap.width !== width) bitmap.width = width;
    if (bitmap.height !== height) bitmap.height = height;
    context.setTransform(width / surface.width, 0, 0, height / surface.height, 0, 0);
    const shade = opacity => "rgb(0 0 0 / " + opacity + ")";
    context.globalCompositeOperation = "copy";
    context.globalAlpha = selection?.shade ?? 1;
    context.fillStyle = selection ? this.window.getComputedStyle(this.layer.parentElement).backgroundColor : shade(1 - this.ambient);
    context.fillRect(0, 0, surface.width, surface.height);
    context.globalAlpha = 1;
    // Each beam removes a fraction of the remaining shade, blending overlaps smoothly.
    context.globalCompositeOperation = "destination-out";
    const spread = Math.max(48, Math.min(128, Math.min(surface.width, surface.height) * .22)) * Math.min(this.zoom, 1);
    const spotlight = (box, reach) => {
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const padding = 2 * Math.min(this.zoom, 1);
      const rx = Math.max(1, (box.width / 2 + padding) * Math.SQRT2);
      const ry = Math.max(1, (box.height / 2 + padding) * Math.SQRT2);
      const outerX = rx + reach, outerY = ry + reach;
      const inner = (selection ? 1 : .82) * Math.max(rx / outerX, ry / outerY);
      context.save();
      context.translate(x, y);
      const scale = selection ? 1 : FOCUS_BEAM_SCALE;
      context.scale(outerX * scale, outerY * scale);
      const beam = context.createRadialGradient(0, 0, inner, 0, 0, 1);
      beam.addColorStop(0, shade(1));
      beam.addColorStop(.2, shade(.91));
      beam.addColorStop(.5, shade(.5));
      beam.addColorStop(.8, shade(.09));
      beam.addColorStop(1, shade(0));
      context.fillStyle = beam;
      context.fillRect(-1, -1, 2, 2);
      context.restore();
    };
    const lightCard = (card, reach, opacity) => {
      if (selection && (!card.isConnected || !opacity)) return;
      const box = card.getBoundingClientRect();
      if (selection && (box.right < surface.left - reach * 2 - box.width || box.left > surface.right + reach * 2 + box.width ||
          box.bottom < surface.top - reach * 2 - box.height || box.top > surface.bottom + reach * 2 + box.height)) return;
      context.globalAlpha = opacity;
      spotlight({ x: box.left - surface.left, y: box.top - surface.top, width: box.width, height: box.height }, reach);
    };
    if (selection) {
      for (const [card, entry] of selection.cards) lightCard(card, spread * .55, entry.level);
    } else {
      for (const ancestor of this.ancestors) lightCard(ancestor, spread * .65, 1);
      spotlight(target, spread);
    }
    context.globalAlpha = 1;
    if (selection ? selection.paths.size : this.paths.length) {
      const paths = selection ? selection.paths.values() : this.paths.map(path => ({ path, level: 1 }));
      const stage = this.stage.getBoundingClientRect();
      context.save();
      context.translate(stage.left - surface.left, stage.top - surface.top);
      context.scale(this.zoom, this.zoom);
      context.lineCap = "round";
      const core = Math.max(2.2, 2 * this.zoom);
      for (const { path, level } of paths) {
        context.globalAlpha = level;
        for (const [width, opacity] of [[core + 5, .09], [core + 2, (.3 - .09) / (1 - .09)], [core, 1]]) {
          context.lineWidth = width / this.zoom;
          context.strokeStyle = shade(opacity);
          context.stroke(path);
        }
      }
      context.restore();
    }
    layer.hidden = false;
  }

  stopFrame() {
    if (this.frame) this.window.cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  clear() {
    this.stopFrame();
    this.card = this.flight = this.bounds = this.fading = null;
    this.selection = null;
    this.followCamera = false;
    this.layer.hidden = true;
  }
}

function isImagePaste(event) {
  return [...(event.clipboardData?.files || [])].some(file => file.type.startsWith("image/"));
}

function mixColor(from, to, amount) {
  return [0, 1, 2].map(index => from[index] + (to[index] - from[index]) * amount);
}

function luminance(color) {
  const linear = channel => {
    const value = channel / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  };
  return .2126 * linear(color[0]) + .7152 * linear(color[1]) + .0722 * linear(color[2]);
}

function contrastingColor(color, backgrounds, minimum = 3) {
  const contrast = candidate => {
    const value = luminance(candidate);
    return Math.min(...backgrounds.map(background =>
      (Math.max(value, background) + .05) / (Math.min(value, background) + .05)));
  };
  if (contrast(color) >= minimum) return color;
  let closest;
  let amount = Infinity;
  const endpoints = [[0, 0, 0], [255, 255, 255]];
  for (const endpoint of endpoints) {
    const target = Math.min(minimum + .04, contrast(endpoint));
    if (target < minimum) continue;
    let low = 0, high = 1;
    for (let step = 0; step < 12; step++) {
      const middle = (low + high) / 2;
      if (contrast(mixColor(color, endpoint, middle)) >= target) high = middle;
      else low = middle;
    }
    if (high < amount) {
      amount = high;
      closest = mixColor(color, endpoint, high);
    }
  }
  return closest ?? (contrast(endpoints[0]) >= contrast(endpoints[1]) ? endpoints[0] : endpoints[1]);
}

function docCheckDraft(doc, node, draft) {
  const check = new Document(doc.source, parseYaml);
  check.rename(check.nodes.find(item => item.line === node.line), draft);
}

function tick() {
  return new Promise(resolve => setTimeout(resolve, 50));
}

const cellCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareCells(left, right) {
  const numeric = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;
  const a = numeric.test(left), b = numeric.test(right);
  if (a && b) return Number(left) - Number(right);
  if (a !== b) return a ? -1 : 1;
  return cellCollator.compare(left, right);
}

function curve(x1, y1, x2, y2) {
  const middle = (x1 + x2) / 2;
  return "M " + x1 + " " + y1 + " C " + middle + " " + y1 + " " + middle + " " + y2 + " " + x2 + " " + y2;
}

function route(a, b) {
  const rightward = b.x >= a.x;
  const downward = b.y >= a.y;
  const x1 = rightward ? a.right : a.left;
  const x2 = rightward ? b.left : b.right;
  const y1 = downward ? a.bottom : a.top;
  const y2 = downward ? b.top : b.bottom;
  const horizontalGap = (x2 - x1) * (rightward ? 1 : -1);
  const verticalGap = (y2 - y1) * (downward ? 1 : -1);
  if (horizontalGap >= verticalGap) {
    return curve(x1, a.y, x2, b.y);
  }
  const middle = (y1 + y2) / 2;
  return "M " + a.x + " " + y1 + " C " + a.x + " " + middle + " " + b.x + " " + middle + " " + b.x + " " + y2;
}

class ReferencePreview extends Component {
  constructor(app, panel, goToNode, updateInset) {
    super();
    this.app = app;
    this.panel = panel;
    this.goToNode = goToNode;
    this.updateInset = updateInset;
    this.headerSize = 30;
  }

  async showReference(file, subpath) {
    const request = this.request = {};
    this.clearRenderer();
    const panel = this.panel;
    panel.empty();
    panel.hidden = false;
    this.updateInset();
    const widthHandle = panel.createDiv("nmm-reference-width-handle");
    this.bindSplit(widthHandle, {
      label: "Preview width", vertical: true, min: 30, max: 70,
      value: this.width ?? 46, measure: () => panel.parentElement.clientWidth,
      update: size => {
        this.width = size;
        panel.style.setProperty("--nmm-reference-width", size + "%");
      },
    });
    const header = panel.createDiv("nmm-reference-header");
    const bar = header.createDiv("nmm-reference-bar");
    localize(bar.createDiv("nmm-reference-label"), { text: "Reference preview" });
    const actions = bar.createDiv("nmm-reference-actions");
    const action = (icon, label, run) => {
      const button = actions.createEl("button", { attr: { type: "button" } });
      localize(button, { title: label, "aria-label": label });
      setIcon(button, icon);
      button.addEventListener("click", run);
      return button;
    };
    let currentLine;
    const locate = action("locate-fixed", "Go to node", () => void this.goToNode(file, currentLine));
    locate.disabled = true;
    action("x", "Close preview", () => this.close());
    const outline = header.createDiv("nmm-reference-outline");
    const title = outline.createDiv("nmm-reference-title");
    title.createEl("strong", { text: file.basename });
    const divider = panel.createDiv("nmm-reference-divider");
    this.bindSplit(divider, {
      label: "Preview split", min: 15, max: 85, value: this.headerSize,
      measure: () => panel.clientHeight - divider.offsetHeight,
      update: size => {
        this.headerSize = size;
        panel.style.setProperty("--nmm-reference-rows", "minmax(0, " + size + "fr) 18px minmax(0, " + (100 - size) + "fr)");
      },
    });
    const content = panel.createDiv("markdown-rendered nmm-reference-body");
    const source = await this.app.vault.cachedRead(file);
    if (this.request !== request) return;
    const cache = this.app.metadataCache.getFileCache(file);
    const range = subpath && cache ? resolveSubpath(cache, subpath) : null;
    currentLine = range?.start.line;
    locate.disabled = Boolean(subpath && !range);
    const headings = cache?.headings || [];
    const entries = [];
    const render = async (start, end, active, missing = false) => {
      for (const [index, button] of entries.entries()) {
        if (index === active) button.setAttribute("aria-current", "location");
        else button.removeAttribute("aria-current");
      }
      this.clearRenderer();
      const renderer = this.renderer = this.addChild(new Component());
      content.empty();
      const body = content.createDiv();
      if (missing) localize(body.createEl("p"), { text: "Section or block not found. Showing the full note." });
      await MarkdownRenderer.render(this.app, source.slice(start, end), body, file.path, renderer);
      if (this.renderer === renderer) content.scrollTop = 0;
    };
    if (headings.length) {
      const toc = localize(outline.createEl("nav", { cls: "nmm-reference-toc" }), { "aria-label": "Referenced note contents" });
      const firstLevel = Math.min(...headings.map(heading => heading.level));
      for (const [index, heading] of headings.entries()) {
        const button = toc.createEl("button", {
          text: heading.heading, attr: { type: "button", title: heading.heading },
        });
        button.style.setProperty("--nmm-toc-depth", heading.level - firstLevel);
        entries.push(button);
        button.addEventListener("click", () => {
          currentLine = heading.position.start.line;
          locate.disabled = false;
          const next = headings.find((item, position) => position > index && item.level <= heading.level);
          void render(heading.position.start.offset, next?.position.start.offset, index)
            .catch(error => new Notice("NotMindmap · " + (error?.message || String(error))));
        });
      }
    }
    content.addEventListener("click", event => {
      const link = event.target.closest("a.internal-link");
      if (!link) return openExternalMarkdownLink(event);
      event.preventDefault();
      void this.app.workspace.openLinkText(link.dataset.href || link.getAttribute("href"), file.path, true);
    });
    const end = range?.type === "heading" ? range.next?.position.start.offset : range?.end?.offset;
    const active = headings.findLastIndex(heading => heading.position.start.offset <= range?.start.offset);
    await render(range?.start.offset ?? cache?.frontmatterPosition?.end.offset ?? 0, end, active, Boolean(subpath && !range));
  }

  clearRenderer() {
    if (this.renderer) this.removeChild(this.renderer);
    this.renderer = null;
  }

  bindSplit(handle, { label, vertical = false, min, max, value, measure, update }) {
    const direction = vertical && getComputedStyle(this.panel).direction !== "rtl" ? -1 : 1;
    const coordinate = event => vertical ? event.clientX : event.clientY;
    handle.setAttribute("role", "separator");
    handle.tabIndex = 0;
    localize(handle, { title: "Drag to resize", "aria-label": label });
    handle.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    const resize = percent => {
      value = Math.max(min, Math.min(max, percent));
      handle.setAttribute("aria-valuenow", String(Math.round(value)));
      update(value);
    };
    resize(value);
    let drag;
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      const span = measure();
      if (span <= 0) return;
      const start = vertical ? this.panel.offsetWidth * 100 / span : value;
      drag = { id: event.pointerId, position: coordinate(event), value: start, span };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add("nmm-reference-resizing");
    });
    handle.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      resize(drag.value + direction * (coordinate(event) - drag.position) * 100 / drag.span);
    });
    handle.addEventListener("lostpointercapture", () => {
      drag = null;
      handle.classList.remove("nmm-reference-resizing");
    });
    handle.addEventListener("keydown", event => {
      const decrease = vertical ? "ArrowLeft" : "ArrowUp";
      const increase = vertical ? "ArrowRight" : "ArrowDown";
      if (event.key !== decrease && event.key !== increase) return;
      event.preventDefault();
      resize(value + direction * (event.key === decrease ? -5 : 5));
    });
  }

  close() {
    if (this.panel.hidden) return;
    this.request = null;
    this.clearRenderer();
    this.panel.hidden = true;
    this.panel.empty();
  }
}

class NotMindmapSettings extends PluginSettingTab {
  constructor(plugin) {
    super(plugin.app, plugin);
    this.plugin = plugin;
  }

  display() {
    this.containerEl.empty();
    this.addChoice(t("Default zoom"), t("Used when opening a new map or resetting zoom."),
      "defaultZoomPercent", ZOOM_PERCENT_OPTIONS.map(value => [value, value + "%"]), Number);
    this.addChoice(t("Reading speed"), t("Applies the next time Focus Reading starts reading a node."),
      "speechRate", SPEECH_RATE_OPTIONS.map(value => [value, value + "×"]), Number);
    this.addChoice(t("Interface language"), "", "language", Object.entries({
      auto: t("Follow Obsidian"),
      en: "English",
      zh: "简体中文",
      "zh-TW": "繁體中文",
      ja: "日本語",
      ko: "한국어",
      es: "Español",
    }));
  }

  addChoice(name, description, key, options, parse = String) {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(description)
      .addDropdown(dropdown => {
        for (const [value, label] of options) dropdown.addOption(String(value), label);
        dropdown.setValue(String(this.plugin.settings[key]));
        dropdown.onChange(async value => {
          dropdown.setDisabled(true);
          try {
            await this.plugin.updateSetting(key, parse(value));
            if (key === "language" && this.containerEl.contains(dropdown.selectEl)) this.display();
          } catch {
            dropdown.setValue(String(this.plugin.settings[key]));
            new Notice(t("Could not save the setting."));
          } finally {
            dropdown.setDisabled(false);
          }
        });
      });
  }
}

module.exports = class NotMindmap extends Plugin {
  async onload() {
    this.settings = { ...await this.loadData() };
    this.localizedCommands = new Map();
    this.settingsSave = Promise.resolve();
    if (!ZOOM_PERCENT_OPTIONS.includes(this.settings.defaultZoomPercent)) this.settings.defaultZoomPercent = DEFAULT_ZOOM_PERCENT;
    if (!SPEECH_RATE_OPTIONS.includes(this.settings.speechRate)) this.settings.speechRate = DEFAULT_SPEECH_RATE;
    const language = this.settings.language;
    if (language !== "en" && !LOCALES.includes(language)) this.settings.language = "auto";
    this.applyInterfaceLanguage();
    this.addSettingTab(new NotMindmapSettings(this));
    addIcon("nmm-boundary", '<g transform="scale(4)" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="4" stroke-dasharray="4 3"/></g>');
    addIcon("nmm-summary", '<g transform="scale(4)" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 3h3c2 0 3 1 3 3v2c0 2 1 4 4 4-3 0-4 2-4 4v2c0 2-1 3-3 3H7"/></g>');
    addIcon("nmm-arrow", '<g transform="scale(4)" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21 20 4" stroke-dasharray="3 3"/><path d="M13 4h7v7"/></g>');
    addIcon("nmm-add-child", '<g transform="scale(4)" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="9" width="5" height="6" rx="1"/><rect x="17.5" y="9" width="5" height="6" rx="1"/><path d="M8.5 12h7m-3-3 3 3-3 3"/></g>');
    addIcon("nmm-add-sibling", '<g transform="rotate(90 50 50) scale(4)" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="9" width="5" height="6" rx="1"/><rect x="17.5" y="9" width="5" height="6" rx="1"/><path d="M8.5 12h7m-3-3 3 3-3 3"/></g>');
    addIcon("nmm-add-above", '<g transform="rotate(-90 50 50) scale(4)" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="9" width="5" height="6" rx="1"/><rect x="17.5" y="9" width="5" height="6" rx="1"/><path d="M8.5 12h7m-3-3 3 3-3 3"/></g>');
    this.diagnostics = installDiagnostics(this);
    this.registerView(VIEW, leaf => new MindMapView(leaf, this.diagnostics,
      (file, line, source) => this.goToReference(file, line, source), this.settings));
    this.app.workspace.onLayoutReady(() => this.app.workspace.detachLeavesOfType(REFERENCE_VIEW));
    this.addLocalizedCommand({
      id: "open-mind-map",
      name: "Mindmap Mode",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (file?.extension !== "md") return false;
        if (!checking) void this.open(file);
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file, source, leaf) => {
      if (file.extension !== "md" || (source === "more-options" && leaf?.view.getViewType() === VIEW)) return;
      let section;
      if (source === "more-options") {
        section = "pane";
        // Obsidian exposes item sections publicly. Section order is internal and may change.
        const sections = menu.sections;
        const pane = Array.isArray(sections) ? sections.indexOf("pane") : -1;
        if (pane >= 0 && !Object.isFrozen(sections)) {
          section = "notmindmap-view-mode";
          if (!sections.includes(section)) sections.splice(pane + 1, 0, section);
        }
      }
      menu.addItem(item => {
        item.setTitle(t("Mindmap Mode (by NotMindmap)")).setIcon("git-fork").onClick(() => this.open(file, leaf));
        if (section) item.setSection(section);
      });
    }));
  }

  addLocalizedCommand(command) {
    this.localizedCommands.set(command.id, command);
    this.addCommand({ ...command, name: t(command.name) });
  }

  applyInterfaceLanguage() {
    setLanguage(this.settings.language === "auto" ? getLanguage?.() : this.settings.language);
  }

  updateSetting(key, value) {
    const save = this.settingsSave.then(async () => {
      const settings = { ...this.settings, [key]: value };
      await this.saveData(settings);
      this.settings[key] = value;
      if (key === "language") {
        this.applyInterfaceLanguage();
        for (const command of this.localizedCommands.values()) {
          this.removeCommand(command.id);
          this.addCommand({ ...command, name: t(command.name) });
        }
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) leaf.view.refreshInterfaceLanguage();
      }
    });
    this.settingsSave = save.catch(() => {});
    return save;
  }

  async goToReference(file, line, source) {
    const workspace = this.app.workspace;
    const leaf = source.view.file === file ? source :
      workspace.getLeavesOfType(VIEW).find(candidate => candidate.view.file === file) ?? workspace.getLeaf("tab");
    if (leaf.view.getViewType() !== VIEW || leaf.view.file !== file) {
      await this.open(file, leaf);
    } else {
      await workspace.revealLeaf(leaf);
    }
    if (leaf.view.getViewType() === VIEW && leaf.view.file === file) leaf.view.revealReference(line);
  }

  async open(file, leaf = this.app.workspace.getLeaf(false)) {
    try {
      if (leaf.view.getViewType() === VIEW && leaf.view.file === file) return;
      const editor = leaf.view.getViewType() === "markdown" && leaf.view.file === file ? leaf.view.editor : null;
      const line = editor?.getCursor().line;
      const saved = markdownReturn.get(leaf)?.file === file ? markdownReturn.get(leaf) : mapReturn.get(file);
      if (editor) {
        const { left, top } = editor.getScrollInfo();
        markdownScroll.set(leaf, { file, left, top });
        await leaf.view.save();
      }
      markdownReturn.delete(leaf);
      this.diagnostics.record("switch-to-map");
      await leaf.setViewState({ type: VIEW, state: { file: file.path }, active: true });
      await this.app.workspace.revealLeaf(leaf);
      if (leaf.view.file === file) leaf.view.returnFromMarkdown(saved?.file === file ? saved : null, line);
    } catch (error) {
      this.diagnostics.recordError("operation-error", error, { operation: "open-map" });
      const message = error?.message || String(error);
      new Notice("NotMindmap · " + message);
      console.error("NotMindmap: " + (error?.stack || message));
    }
  }
};
