"use strict";

const { FileView, ItemView, Notice, Plugin, MarkdownRenderer, Component, Modal, SuggestModal, Menu, Platform, parseLinktext, parseYaml, resolveSubpath, setIcon } = require("obsidian");
const { Document, ARROWS, SUMMARIES, cellText, commonAncestor } = require("./markdown");

const VIEW = "pure-mark-map";
const REFERENCE_VIEW = "pure-mark-map-reference";
const SVG = "http://www.w3.org/2000/svg";
const HOLD_MS = 500;
const TOUCH_SLOP = 9;
const ARROW_MODES = {
  bottom: "Bottom",
  top: "Top",
};
const markdownReturn = new WeakMap();
const markdownScroll = new WeakMap();
let branchClipboard;
let nextView = 0;

class MindMapView extends FileView {
  constructor(leaf) {
    super(leaf);
    this.navigation = true;
    this.markerId = "pmm-arrow-" + nextView++;
    this.collapsed = new Set();
    this.selected = new Set();
    this.tableSorts = new Map();
    this.cards = new Map();
    this.arrowMode = "bottom";
    this.arrowPaths = new Map();
    this.groups = [];
    this.version = 0;
    this.readSequence = 0;
    this.appliedRead = 0;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.pending = Promise.resolve();
    this.undoStack = [];
    this.redoStack = [];
    this.touchPoints = new Map();
  }

  getViewType() { return VIEW; }
  getDisplayText() { return this.file?.basename || "PureMarkMap"; }
  getIcon() { return "git-fork"; }
  canAcceptExtension(extension) { return extension === "md"; }

  async onOpen() {
    this.contentEl.addClass("pmm");
    this.touchUI = Platform.isMobile || this.contentEl.ownerDocument.defaultView.matchMedia("(pointer: coarse)").matches;
    this.contentEl.classList.toggle("pmm-touch", this.touchUI);
    this.toolbar = this.contentEl.createDiv("pmm-toolbar");
    const markdown = this.button(this.toolbar, "Markdown", () => this.openMarkdown(), "Back to Markdown");
    markdown.classList.add("pmm-markdown-button");
    setIcon(markdown.createSpan("pmm-toolbar-icon"), "file-text");
    markdown.prepend(markdown.lastElementChild);

    const editing = this.toolbar.createDiv({ cls: "pmm-tool-group", attr: { role: "group", "aria-label": "Edit history" } });
    this.undoButton = this.toolbarIcon(editing, "undo-2", "Undo", () => this.stepHistory(false));
    this.redoButton = this.toolbarIcon(editing, "redo-2", "Redo", () => this.stepHistory(true));
    this.updateHistoryButtons();

    const navigation = this.toolbar.createDiv({ cls: "pmm-tool-group", attr: { role: "group", "aria-label": "Navigation" } });
    this.toolbarIcon(navigation, "search", "Find nodes", () => this.findNode());
    this.backButton = this.toolbarIcon(navigation, "arrow-left", "Back to previous view", () => this.restoreView("searchReturn"));
    this.backButton.hidden = true;
    this.exitFocusButton = this.button(navigation, "Exit branch focus", () => this.restoreView("branchReturn"));
    this.exitFocusButton.hidden = true;
    const zoom = this.toolbar.createDiv({ cls: "pmm-tool-group pmm-zoom-tools", attr: { role: "group", "aria-label": "Canvas" } });
    this.toolbarIcon(zoom, "locate-fixed", "Recenter map", () => this.recenter());
    this.button(zoom, "−", () => this.setZoom(this.zoom / 1.15), "Zoom out");
    this.zoomButton = this.button(zoom, "100%", () => this.setZoom(1), "Reset zoom");
    this.button(zoom, "+", () => this.setZoom(this.zoom * 1.15), "Zoom in");
    const view = this.toolbar.createDiv({ cls: "pmm-tool-group pmm-view-tools", attr: { role: "group", "aria-label": "View state" } });
    this.arrowModeButton = this.button(view, "", () => {
      const menu = new Menu();
      this.addArrowModeItems(menu);
      const rect = this.arrowModeButton.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom });
    }, "Arrow display mode");
    this.arrowModeButton.classList.add("pmm-arrow-mode-button");
    this.arrowModeButton.setAttribute("aria-haspopup", "menu");
    this.updateArrowModeButton();
    const touchTools = this.toolbar.createDiv("pmm-tool-group pmm-touch-tools");
    const more = this.toolbarIcon(touchTools, "ellipsis", "Map actions", () => {
      const box = more.getBoundingClientRect();
      this.canvasMenu({ clientX: box.left, clientY: box.bottom }, true);
    });
    this.touchHint = this.toolbar.createSpan({ cls: "pmm-touch-hint", attr: { role: "status" } });
    this.touchCancel = this.button(this.toolbar, "Cancel", () => this.resetTouchMode());
    this.touchCancel.classList.add("pmm-touch-cancel");
    this.touchCancel.hidden = true;
    this.status = this.toolbar.createSpan("pmm-status");
    this.status.setAttribute("role", "status");
    this.canvas = this.contentEl.createDiv({ cls: "pmm-canvas", attr: { "data-ignore-swipe": "true" } });
    this.canvas.tabIndex = -1;
    this.canvas.addEventListener("pointerdown", event => {
      this.lastCanvasPointer = event.pointerType;
      if (event.pointerType === "touch") this.startTouch(event);
      else this.startCanvasGesture(event);
    });
    this.canvas.addEventListener("pointermove", event => this.moveTouch(event));
    this.canvas.addEventListener("pointerup", event => this.endTouch(event));
    this.canvas.addEventListener("pointercancel", event => this.endTouch(event, true));
    this.canvas.addEventListener("lostpointercapture", event => this.endTouch(event, true));
    this.canvas.addEventListener("touchstart", event => {
      if (event.touches.length > 1 && this.touchGesture) {
        clearTimeout(this.touchHold);
        this.touchGesture.pinched = true;
        this.touchGesture.held = false;
      }
    }, { passive: true });
    this.canvas.addEventListener("click", event => {
      if (this.suppressTouchClick && (event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents)) {
        this.suppressTouchClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.canvas.addEventListener("contextmenu", event => {
      if (!event.isTrusted || event.target.closest("input, textarea, [contenteditable]")) return;
      if (event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents ||
          this.lastCanvasPointer === "touch") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.canvas.addEventListener("contextmenu", event => {
      if (event.defaultPrevented || event.target.closest(".pmm-card")) return;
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
    this.surface = this.canvas.createDiv("pmm-surface");
    this.stage = this.surface.createDiv("pmm-stage");
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.classList.add("pmm-lines");
    this.stage.append(this.svg);
    this.tree = this.stage.createDiv("pmm-tree");
    this.arrowOverlay = document.createElementNS(SVG, "svg");
    this.arrowOverlay.classList.add("pmm-lines", "pmm-arrow-overlay");
    this.stage.append(this.arrowOverlay);
    this.arrowLabels = this.stage.createDiv("pmm-arrow-labels");
    this.registerDomEvent(this.tree.ownerDocument.defaultView, "keydown", event => {
      const shortcut = event.key.toLowerCase();
      const onNode = event.target.matches?.(".pmm-title") && this.tree.contains(event.target);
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
          else new Notice("PureMarkMap · Select one node to paste into.");
        } else if (shortcut === "x") void this.deleteNodes(this.doc, nodes, true);
        else this.copyNodes(this.doc, nodes);
        return;
      }
      if (event.key === "Delete" && event.target === this.canvas && this.selected.size &&
          !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void this.deleteNodes(this.doc, [...this.selected]);
        return;
      }
      if (event.target.closest?.(".pmm") === this.contentEl && !event.target.closest("input, textarea, [contenteditable]") &&
          (event.ctrlKey || event.metaKey) && !event.altKey && ["z", "y"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void this.stepHistory(event.shiftKey || event.key.toLowerCase() === "y");
        return;
      }
      if (event.key === "Enter" && event.target.matches?.(".pmm-cell") && this.tree.contains(event.target)) {
        event.stopImmediatePropagation();
        event.preventDefault();
        event.target.dispatchEvent(new Event("pure-mark-map-edit"));
        return;
      }
      const title = event.target.closest?.(".pmm-title");
      if (title !== event.target || !this.tree.contains(title)) return;
      const node = [...this.cards].find(([, card]) => card === title.closest(".pmm-card"))?.[0];
      if (node) this.handleNodeKey(event, title, node);
    }, true);
    this.observer = new ResizeObserver(() => this.requestDraw());
    this.observer.observe(this.tree);
    this.observer.observe(this.canvas);
    this.register(() => this.observer.disconnect());
    this.registerEvent(this.app.vault.on("modify", file => {
      if (file === this.file) void this.reload();
    }));
  }

  async onLoadFile(file) {
    this.collapsed.clear();
    this.selected.clear();
    this.tableSorts.clear();
    this.pan = { x: 0, y: 0 };
    await this.reload(file);
  }

  async onUnloadFile() {
    this.stopCameraPan();
    this.clearArrowHover();
    this.version++;
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearTouch();
    this.clearRenderers();
    this.doc = null;
    this.undoStack.length = this.redoStack.length = 0;
    this.updateHistoryButtons();
    this.branchFocus = this.branchReturn = this.searchReturn = this.cameraAnchor = null;
    this.backButton.hidden = this.exitFocusButton.hidden = true;
    this.selectedArrow = null;
    this.arrowEndpoint = null;
    this.arrowPaths.clear();
    this.tree?.empty();
    this.svg?.replaceChildren();
    this.arrowOverlay?.replaceChildren();
    this.arrowLabels?.empty();
  }

  async onClose() {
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
      file, view: this.captureView(), node: node && (node.id ?? node.line),
      nodes: this.doc.nodes, branchReturn: this.branchReturn,
    };
    markdownReturn.set(this.leaf, saved);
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

  returnFromMarkdown(saved, line) {
    if (!this.doc) return;
    const atCursor = () => this.doc.nodes.findLast(node => node.line <= line);
    if (!saved) {
      const node = atCursor();
      if (node) this.revealNode(node, true);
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
    this.markdownView = restore(saved.view);
    this.restoreView("markdownView");
    this.revealNode(atCursor() || remap(saved.node), true);
  }

  startTouch(event) {
    if (event.button !== 0) return;
    this.suppressTouchClick = false;
    const target = event.target;
    const handle = target.closest(".pmm-table-grip, .pmm-image-handle");
    if (handle || target.closest("input, textarea, [contenteditable]")) return;
    if (!this.touchPoints.size && target.closest("button, a") &&
        !target.closest(".pmm-arrow-label")) return;

    this.stopCameraPan();
    const point = { x: event.clientX, y: event.clientY };
    this.touchPoints.set(event.pointerId, point);
    if (this.touchPoints.size > 1) {
      clearTimeout(this.touchHold);
      this.suppressTouchClick = true;
      this.touchGesture.pinched = true;
      this.touchGesture.held = false;
      this.dropPreview = null;
      this.drawDrop();
      return;
    }
    const card = target.closest(".pmm-card");
    const node = [...this.cards].find(([, element]) => element === card)?.[0];
    const onArrow = target.closest(".pmm-arrow-hit, .pmm-arrow-label");
    const gesture = this.touchGesture = { start: point, target, dragged: false };
    if (this.arrowOrigin || this.touchMode === "move" || target.closest(".pmm-table-wrap")) return;
    gesture.openMenu = () => {
      if (!target.isConnected) return;
      const position = { clientX: point.x, clientY: point.y };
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
      const from = Math.hypot(previous.x - other.x, previous.y - other.y);
      const to = Math.hypot(point.x - other.x, point.y - other.y);
      if (from > 0) this.setZoom(this.zoom * to / from,
        { clientX: (previous.x + other.x) / 2, clientY: (previous.y + other.y) / 2 });
    } else {
      if (!gesture.dragged && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < TOUCH_SLOP) return;
      clearTimeout(this.touchHold);
      this.suppressTouchClick = true;
      if (this.touchMode === "move") {
        gesture.dragged = true;
        this.previewDrop(event);
        return;
      }
    }
    const origin = gesture.dragged || gesture.pinched ? previous : gesture.start;
    const ratio = gesture.pinched ? 0.5 : 1;
    gesture.dragged = true;
    this.cameraAnchor = null;
    this.pan.x += (point.x - origin.x) * ratio;
    this.pan.y += (point.y - origin.y) * ratio;
    this.applyCamera();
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
    if (gesture.canceled || gesture.pinched || gesture.held) {
      this.suppressTouchClick = true;
      if (this.dropPreview) {
        this.dropPreview = null;
        this.drawDrop();
      }
      if (!gesture.canceled && !gesture.pinched && gesture.held) {
        // Let the browser finish dispatching the touch-generated click before opening Obsidian's menu.
        this.touchMenu = setTimeout(() => gesture.openMenu(), 0);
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
    if (gesture.dragged) return;
    if (!gesture.target.closest(".pmm-card, .pmm-arrow-hit, .pmm-arrow-label")) {
      const editor = this.canvas.ownerDocument.activeElement;
      if (editor?.matches("input, textarea") && this.canvas.contains(editor)) editor.blur();
      if (!this.touchMode) {
        this.selected.clear();
        this.selectedArrow = this.arrowEndpoint = null;
        this.updateSelection();
        this.updateArrowHighlights();
      }
    }
  }

  clearTouch() {
    clearTimeout(this.touchHold);
    clearTimeout(this.touchMenu);
    this.touchPoints.clear();
    this.touchGesture = null;
    this.resetTouchMode();
  }

  setTouchMode(mode, hint) {
    this.touchMode = mode;
    this.touchHint.setText(hint);
    this.touchCancel.hidden = false;
  }

  resetTouchMode() {
    if (this.touchMode === "move") this.clearDrop();
    this.touchMode = null;
    this.touchHint.setText("");
    this.touchCancel.hidden = true;
    this.cancelDrag?.();
  }

  startCanvasGesture(event) {
    const onArrow = event.target.closest(".pmm-arrow-hit, .pmm-arrow-label");
    if (event.button === 0 && !onArrow && (this.selectedArrow || this.arrowEndpoint)) {
      this.selectedArrow = null;
      this.arrowEndpoint = null;
      this.svg.querySelector(".pmm-arrow-hit:focus")?.blur();
      this.updateArrowHighlights();
    }
    if (![0, 2].includes(event.button) || event.target.closest(".pmm-card, .pmm-fold") ||
        (event.button === 0 && onArrow) || this.arrowOrigin) return;
    this.stopCameraPan();
    this.cancelCanvasGesture?.();
    const canvas = this.canvas;
    const pan = event.button === 2;
    const origin = { x: event.clientX, y: event.clientY, left: this.pan.x, top: this.pan.y };
    if (pan) this.panDragged = false;
    const rect = pan ? null : this.surface.createDiv("pmm-marquee");
    let dragged = false;
    if (!pan && !(event.shiftKey || event.ctrlKey || event.metaKey)) this.selected.clear();
    const move = next => {
      if (next.pointerId !== event.pointerId) return;
      if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) > 3) dragged = true;
      if (pan) {
        this.cameraAnchor = null;
        const dx = next.clientX - origin.x;
        const dy = next.clientY - origin.y;
        this.panDragged = dragged;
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
      const picked = [...this.cards].filter(([, card]) => {
        const box = card.getBoundingClientRect();
        return box.left < right && box.right > left && box.top < bottom && box.bottom > top;
      }).map(([node]) => node);
      this.selected = new Set([...initial, ...picked]);
      this.updateSelection();
    };
    const initial = [...this.selected];
    const cancel = () => {
      canvas.classList.remove("pmm-panning", "pmm-selecting");
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("lostpointercapture", cancel);
      canvas.removeEventListener("pointerup", stop);
      canvas.removeEventListener("pointercancel", cancel);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      rect?.remove();
      this.cancelCanvasGesture = null;
    };
    const stop = next => {
      if (next.pointerId !== event.pointerId) return;
      move(next);
      cancel();
      const editor = canvas.ownerDocument.activeElement;
      if (!pan && !dragged && editor?.matches(".pmm-inline-edit") && canvas.contains(editor)) {
        editor.blur();
      }
      if (!pan && dragged) canvas.focus({ preventScroll: true });
    };
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add(pan ? "pmm-panning" : "pmm-selecting");
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("lostpointercapture", cancel);
    canvas.addEventListener("pointerup", stop);
    canvas.addEventListener("pointercancel", cancel);
    this.cancelCanvasGesture = cancel;
    this.updateSelection();
  }

  onCanvasWheel(event) {
    if (!event.ctrlKey && event.target.closest("textarea")) return;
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
    this.addSelectionMenuItem(menu);
    if (touch) menu.addItem(item => item.setTitle(this.touchMode === "select" ? "Finish selecting" : "Select multiple nodes")
      .onClick(() => this.touchMode === "select" ? this.resetTouchMode() :
        this.setTouchMode("select", "Tap nodes to select them, then hold to open actions.")));
    menu.addItem(item => item.setTitle("Collapse all").onClick(() => this.setAllFolds(true)));
    menu.addItem(item => item.setTitle("Expand all").onClick(() => this.setAllFolds(false)));
    menu.addSeparator();
    this.addArrowModeItems(menu);
    if (this.branchReturn) menu.addItem(item => item.setTitle("Exit branch focus").onClick(() => this.restoreView("branchReturn")));
    if (this.searchReturn) menu.addItem(item => item.setTitle("Back to previous view").onClick(() => this.restoreView("searchReturn")));
    menu.addSeparator();
    menu.addItem(item => item.setTitle("Recenter map").onClick(() => this.recenter()));
    menu.addItem(item => item.setTitle("Zoom in").onClick(() => this.setZoom(this.zoom * 1.15, event)));
    menu.addItem(item => item.setTitle("Zoom out").onClick(() => this.setZoom(this.zoom / 1.15, event)));
    menu.addItem(item => item.setTitle("Reset zoom").onClick(() => this.setZoom(1)));
    this.showMapMenu(menu, event, touch);
  }

  showMapMenu(menu, event, touch) {
    if (touch) menu.showAtPosition({ x: event.clientX, y: event.clientY });
    else menu.showAtMouseEvent(event);
  }

  addArrowModeItems(menu) {
    for (const [mode, label] of Object.entries(ARROW_MODES)) {
      menu.addItem(item => item.setTitle("Arrows: " + label).setChecked(this.arrowMode === mode).onClick(() => {
        this.arrowMode = mode;
        this.updateArrowModeButton();
        this.draw();
      }));
    }
  }

  updateArrowModeButton() {
    const text = "Arrows: " + ARROW_MODES[this.arrowMode];
    this.arrowModeButton.setText(text);
    this.arrowModeButton.setAttribute("aria-label", text);
    setIcon(this.arrowModeButton.createSpan("pmm-toolbar-icon"), "chevron-down");
  }

  toolbarIcon(parent, icon, label, action) {
    const button = this.button(parent, "", action, label);
    button.classList.add("pmm-icon-button");
    setIcon(button, icon);
    return button;
  }

  recenter() {
    this.stopCameraPan();
    this.cameraAnchor = null;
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

  updateSelection() {
    for (const [node, card] of this.cards) {
      const selected = this.selected.has(node);
      card.classList.toggle("pmm-selected", selected);
      for (const button of card.querySelectorAll(":scope > .pmm-node-actions > .pmm-selected-action")) {
        button.hidden = !selected;
      }
    }
  }

  addSelectionMenuItem(menu) {
    const nodes = [...this.selected];
    if (nodes.length < 2) return;
    const doc = this.doc;
    const members = nodes.filter(node => !this.summaryTargets.has(node));
    if (members.length > 1) menu.addItem(item => item.setTitle("Summarize selected nodes (" + members.length + ")")
      .onClick(() => this.summarizeSelection(doc, members)));
    menu.addItem(item => item.setTitle("Copy selected branches").onClick(() => this.copyNodes(doc, nodes)));
    menu.addItem(item => item.setTitle("Cut selected branches").onClick(() => this.deleteNodes(doc, nodes, true)));
    menu.addItem(item => item.setTitle("Delete selected nodes (" + nodes.length + ")")
      .onClick(() => this.deleteNodes(doc, nodes)));
    menu.addSeparator();
  }

  async summarizeSelection(doc, nodes) {
    const added = await this.mutate(updated => updated.addSelectionSummary(
      nodes.map(node => this.nodeIn(updated, doc, node)), "Node summary"));
    const title = this.cards.get(added)?.querySelector(".pmm-title");
    if (title) this.editNode(title, added);
  }

  focusNode(node) {
    const title = this.cards.get(node)?.querySelector(".pmm-title");
    if (!title) return;
    this.selected = new Set([node]);
    this.updateSelection();
    title.focus({ preventScroll: true });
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
      this.render(new Document(source, parseYaml));
    } catch (error) {
      if (version === this.version && sequence >= this.appliedRead) this.showError(error);
    }
  }

  updateHistoryButtons() {
    this.undoButton.disabled = !this.undoStack.length;
    this.redoButton.disabled = !this.redoStack.length;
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
      await this.app.vault.process(file, current => {
        if (current === expected) return source;
        conflict = true;
        return current;
      });
      if (this.file !== file || this.version !== version) return;
      if (conflict) {
        this.undoStack.length = this.redoStack.length = 0;
        new Notice("PureMarkMap · The note changed outside the mind map. Editing history was cleared.");
      } else {
        to.push(from.pop());
      }
      this.updateHistoryButtons();
      await this.reload(file);
      if (!conflict && this.doc?.source === source) this.revealNode(this.resolveNode(redo ? entry.afterFocus : entry.beforeFocus));
    }).catch(error => this.showError(error));
    return this.pending;
  }

  mutate(apply, anchor) {
    const file = this.file;
    const version = this.version;
    const next = this.pending.then(async () => {
      if (!file || file !== this.file || version !== this.version) throw new Error("The active note has changed.");
      const displayed = this.doc;
      const beforeFocus = this.historyFocus(displayed);
      const position = anchor && this.cards.get(anchor)?.getBoundingClientRect();
      let before;
      let focus;
      let written;
      await this.app.vault.process(file, current => {
        before = current;
        const updated = new Document(current, parseYaml);
        focus = apply(updated);
        written = updated.result();
        return written;
      });
      if (file !== this.file || version !== this.version) return false;
      const originalFocus = before === displayed?.source ? anchor?.id ?? anchor?.line ?? beforeFocus : undefined;
      const afterFocus = typeof originalFocus === "number" && before !== written && focus === undefined ?
        undefined : focus ?? originalFocus;
      this.recordHistory(before, written, originalFocus, afterFocus);
      await this.reload(file);
      const focused = typeof focus === "string" ? this.doc?.resolve(focus) :
        Number.isInteger(focus) && this.doc?.source === written ? this.doc.nodes.find(node => node.line === focus) : undefined;
      if (focused) this.cards.get(focused)?.querySelector(".pmm-title")?.focus({ preventScroll: true });
      if (position && focused) this.keepPosition(focused, position);
      return focused || true;
    }).catch(error => {
      this.showError(error);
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

  restoreView(slot) {
    const saved = this[slot];
    if (!saved || !this.doc) return;
    this[slot] = null;
    if (slot === "branchReturn") this.searchReturn = null;
    this.cameraAnchor = null;
    const valid = key => typeof key === "string" || saved.source === this.doc.source;
    this.collapsed = new Set(saved.collapsed.filter(valid));
    this.branchFocus = valid(saved.branch) ? this.resolveNode(saved.branch) : null;
    this.selected = new Set(saved.selected.filter(valid).map(key => this.resolveNode(key)).filter(Boolean));
    this.zoom = saved.zoom;
    this.pan = saved.pan;
    this.zoomButton.setText(Math.round(this.zoom * 100) + "%");
    this.backButton.hidden = !this.searchReturn;
    this.render(this.doc, false);
  }

  focusBranch(node) {
    if (!this.doc || !this.cards.has(node)) return;
    this.branchReturn ??= this.searchReturn || this.captureView();
    this.searchReturn = null;
    this.backButton.hidden = true;
    this.branchFocus = node;
    this.cameraAnchor = null;
    this.collapsed.delete(node.id ?? node.line);
    this.render(this.doc, false);
    this.recenter();
    this.focusNode(node);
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
        el.createDiv({ text: node.text || "Empty node" });
        const trail = [];
        for (let item = node.parent; item; item = item.parent) trail.unshift(item.text);
        if (trail.length) el.createDiv({ cls: "pmm-search-trail", text: trail.join(" / ") });
      }
      onChooseSuggestion(node) {
        if (doc !== view.doc) return;
        view.searchReturn ??= view.captureView();
        view.backButton.hidden = false;
        view.revealNode(node);
      }
    }(this.app);
    picker.setPlaceholder("Search nodes and tables");
    picker.open();
  }

  revealNode(node, keepCamera = false) {
    if (!node) return;
    this.stopCameraPan();
    this.cameraAnchor = null;
    if (!this.cards.has(node)) {
      const visited = new Set();
      for (let item = node; item && !visited.has(item);) {
        visited.add(item);
        this.collapsed.delete(item.id ?? item.line);
        const summary = this.doc.summaries.find(entry => entry.target === item.id && item.id);
        item = summary ? (summary.members ?
          commonAncestor(summary.members.map(id => this.doc.resolve(id)).filter(Boolean)) : this.doc.resolve(summary.source)) : item.parent;
      }
      this.render(this.doc, false);
      if (!this.cards.has(node) && this.branchFocus) {
        this.branchFocus = null;
        this.render(this.doc, false);
      }
    }
    const card = this.cards.get(node);
    if (!card) return;
    const box = this.box(card);
    if (keepCamera) {
      const shift = (start, end, size, pan) => {
        const margin = Math.min(72, size * .12);
        const low = start * this.zoom + pan;
        const high = end * this.zoom + pan;
        if (high - low > size - 2 * margin) {
          return low < margin || low > size - margin ? margin - low : 0;
        }
        return Math.max(margin - low, 0) + Math.min(size - margin - high, 0);
      };
      this.panCameraTo({
        x: this.pan.x + shift(box.left, box.right, this.canvas.clientWidth, this.pan.x),
        y: this.pan.y + shift(box.top, box.bottom, this.canvas.clientHeight, this.pan.y),
      });
    } else {
      this.pan = { x: this.canvas.clientWidth / 2 - box.x * this.zoom,
        y: this.canvas.clientHeight / 2 - box.y * this.zoom };
      this.applyCamera();
    }
    this.focusNode(node);
    this.highlightNode(node);
  }

  stopCameraPan() {
    if (!this.cameraPan) return;
    const { animation, timer } = this.cameraPan;
    const transform = this.stage.ownerDocument.defaultView.getComputedStyle(this.stage).transform;
    const matrix = new DOMMatrix(transform);
    this.pan = { x: matrix.e, y: matrix.f };
    clearTimeout(timer);
    animation.cancel();
    this.cameraPan = null;
    this.applyCamera();
  }

  panCameraTo(target) {
    if (target.x === this.pan.x && target.y === this.pan.y) return;
    const owner = this.canvas.ownerDocument.defaultView;
    const from = this.stage.style.transform;
    this.pan = target;
    this.applyCamera();
    if (owner.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = this.stage.animate([{ transform: from }, { transform: this.stage.style.transform }],
      { duration: 200, easing: "cubic-bezier(.22,.61,.36,1)" });
    const timer = setTimeout(() => {
      animation.cancel();
      this.cameraPan = null;
    }, 240);
    this.cameraPan = { animation, timer };
  }

  animateFeedback(element, frames, duration) {
    if (element && !element.ownerDocument.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      element.animate(frames, { duration, easing: "ease-out" });
    }
  }

  highlightNode(node) {
    this.animateFeedback(this.cards.get(node), [
      { outline: "2px solid var(--pmm-line)", outlineOffset: "2px" },
      { outline: "2px solid transparent", outlineOffset: "5px" },
    ], 280);
    this.animateFeedback(this.branchEdges.get(node), [
      { stroke: "var(--pmm-line)", strokeWidth: 2.4 },
      { stroke: "var(--pmm-branch-stroke)", strokeWidth: "var(--pmm-branch-width)" },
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
    if (!found || updated.editorText(found) !== displayed.editorText(node)) throw new Error("The node has changed. Try again.");
    return found;
  }

  showError(error) {
    const message = error?.message || String(error);
    console.error("PureMarkMap: " + (error?.stack || message));
    new Notice("PureMarkMap · " + message);
  }

  button(parent, label, action, title = label) {
    const button = parent.createEl("button", { text: label, attr: { title, "aria-label": title, type: "button" } });
    button.addEventListener("click", action);
    return button;
  }

  render(doc, preservePosition = true) {
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearTouch();
    this.clearDrop();
    const oldDoc = this.doc;
    const active = this.tree.ownerDocument.activeElement;
    const focused = [...this.cards].find(([, card]) => card.contains(active))?.[0];
    const anchor = focused || [...this.selected][0] || this.branchFocus || oldDoc?.roots[0];
    const position = preservePosition && this.cards.get(anchor)?.getBoundingClientRect();
    this.cameraAnchor = null;
    const follow = node => {
      if (doc === oldDoc) return node;
      if (node.id) return doc.resolve(node.id);
      const original = oldDoc.lines[node.line];
      const candidates = doc.nodes.filter(candidate => doc.lines[candidate.line] === original);
      return candidates.length === 1 ? candidates[0] : candidates.find(candidate => candidate.line === node.line);
    };
    this.selected = new Set([...this.selected].map(follow).filter(Boolean));
    if (this.branchFocus) this.branchFocus = follow(this.branchFocus);
    if (oldDoc && oldDoc !== doc) {
      this.collapsed = new Set([...this.collapsed].map(key => {
        const previous = typeof key === "string" ? oldDoc.resolve(key) : oldDoc.nodes.find(node => node.line === key);
        const next = previous && follow(previous);
        return next && (next.id ?? next.line);
      }).filter(key => key !== undefined));
    }
    this.clearRenderers();
    this.renderers = this.addChild(new Component());
    this.doc = doc;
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
    const ignored = doc.arrows.filter(entry => !doc.resolve(entry.source) || !doc.resolve(entry.target)).length;
    this.status.setText(doc.frontmatterError?.message ||
      (broken + ignored ? (broken + ignored) + " relations refer to missing or invalid nodes." : ""));
    if (doc.roots.length === 0) this.tree.createDiv({ cls: "pmm-empty", text: "Add a heading or list item in Markdown." });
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
    this.exitFocusButton.hidden = !this.branchReturn;
    this.selected = new Set([...this.selected].filter(node => this.cards.has(node)));
    this.updateSelection();
    if (anchor && position) this.keepPosition(follow(anchor), position);
    this.draw();
    if (focused) this.cards.get(follow(focused))?.querySelector(".pmm-title")?.focus({ preventScroll: true });
  }

  renderBranch(parent, node) {
    if (this.cards.has(node)) return;
    const branch = parent.createDiv("pmm-branch");
    const card = this.renderCard(branch, node, false);
    const children = node.children.filter(child => !this.summaryTargets.has(child));
    const summaries = this.summaryByNode.get(node) || [];
    const key = node.id || node.line;
    const collapsed = this.collapsed.has(key);
    let column;
    if (children.length && !collapsed) {
      column = branch.createDiv("pmm-children");
      for (const child of children) this.renderBranch(column, child);
    }
    if (summaries.length) {
      const list = branch.createDiv("pmm-summary-list");
      for (const group of summaries) this.renderSummary(list, group,
        column || card.querySelector(".pmm-fold") || card);
    }
  }

  renderSummary(parent, group, fallback) {
    if (this.cards.has(group.target)) return;
    const branch = parent.createDiv("pmm-branch pmm-summary-branch");
    const summaryCard = this.renderCard(branch, group.target, true);
    this.groups.push({ ...group, fallback, summaryCard });
    const children = group.target.children.filter(child => !this.summaryTargets.has(child));
    if (children.length && !this.collapsed.has(group.target.id ?? group.target.line)) {
      const detail = branch.createDiv("pmm-children");
      for (const child of children) this.renderBranch(detail, child);
    }
  }

  editSummaryMembers(target) {
    const doc = this.doc;
    const relation = doc.summaries.find(entry => entry.target === target.id);
    if (!relation) return;
    const source = doc.resolve(relation.source);
    const selected = new Set(relation.members ? relation.members.map(id => doc.resolve(id)) :
      source?.children.filter(node => !this.summaryTargets.has(node)) || []);
    const modal = new Modal(this.app);
    modal.setTitle("Edit summary members");
    modal.contentEl.createEl("p", { text: "Choose the nodes this summary should cover. Saving uses the selected nodes." });
    const filter = modal.contentEl.createEl("input", { attr: { type: "search", placeholder: "Filter nodes", "aria-label": "Filter nodes" } });
    const list = modal.contentEl.createDiv("pmm-member-list");
    const rows = [];
    for (const node of doc.nodes) {
      if (this.summaryTargets.has(node)) continue;
      const trail = [];
      for (let item = node; item && item !== target; item = item.parent) trail.unshift(item);
      if (trail[0]?.parent === target) continue;
      const label = trail.map(item => item.text).join(" / ");
      const row = list.createEl("label");
      const check = row.createEl("input", { attr: { type: "checkbox" } });
      check.checked = selected.has(node);
      row.createSpan({ text: label });
      check.addEventListener("change", () => {
        if (check.checked) selected.add(node);
        else selected.delete(node);
        save.disabled = !selected.size;
      });
      rows.push({ row, label: label.toLocaleLowerCase() });
    }
    filter.addEventListener("input", () => {
      const query = filter.value.trim().toLocaleLowerCase();
      for (const { row, label } of rows) row.hidden = !label.includes(query);
    });
    const controls = modal.contentEl.createDiv("modal-button-container");
    this.button(controls, "Cancel", () => modal.close());
    const save = this.button(controls, "Save members", async () => {
      save.disabled = true;
      const result = await this.mutate(updated => {
        this.nodeIn(updated, doc, target);
        const current = updated.summaries.find(entry => entry.target === target.id);
        if (JSON.stringify(current) !== JSON.stringify(relation)) throw new Error("The summary has changed.");
        const members = [...selected].sort((a, b) => a.line - b.line)
          .map(node => updated.ensureId(this.nodeIn(updated, doc, node)));
        updated.setRelations(SUMMARIES, updated.summaries.map(entry => entry === current ?
          { members, target: target.id } : entry));
        return target.id;
      });
      if (result) modal.close();
      else save.disabled = !selected.size;
    });
    save.disabled = !selected.size;
    modal.open();
  }

  hiddenCount(node) {
    return node.children.reduce((count, child) => this.summaryTargets.has(child) ? count :
      count + 1 + this.hiddenCount(child), 0);
  }

  setAllFolds(collapsed) {
    if (!this.doc) return;
    const keys = collapsed ? this.doc.nodes
      .filter(node => node.children.some(child => !this.summaryTargets.has(child)))
      .map(node => node.id ?? node.line) : [];
    this.collapsed = new Set(keys);
    for (const saved of [this.branchReturn, this.searchReturn]) {
      if (saved) saved.collapsed = keys;
    }
    const anchor = this.branchFocus || this.doc.roots.find(node => this.cards.has(node));
    const position = this.cards.get(anchor)?.getBoundingClientRect();
    this.render(this.doc, false);
    this.keepPosition(anchor, position);
  }

  toggleFold(node) {
    const position = this.cards.get(node)?.getBoundingClientRect();
    const key = node.id || node.line;
    const expanded = this.collapsed.has(key);
    if (expanded) this.collapsed.delete(key);
    else this.collapsed.add(key);
    this.render(this.doc, false);
    this.keepPosition(node, position);
    const card = this.cards.get(node);
    card?.querySelector(".pmm-title")?.focus({ preventScroll: true });
    const changed = expanded ? card?.parentElement.querySelector(":scope > .pmm-children") : card?.querySelector(".pmm-fold");
    this.animateFeedback(changed, [{ opacity: .35 }, { opacity: 1 }], 145);
    if (expanded) for (const child of node.children) {
      this.animateFeedback(this.branchEdges.get(child), [{ opacity: .35 }, { opacity: 1 }], 145);
    }
  }

  renderCard(parent, node, summary) {
    const doc = this.doc;
    const card = parent.createDiv({ cls: "pmm-card" + (summary ? " pmm-summary" : "") });
    if (!node.parent && !summary) card.classList.add("pmm-root");
    card.dataset.node = String(this.count++);
    this.cards.set(node, card);
    const actions = card.createDiv("pmm-node-actions");
    const count = this.hiddenCount(node);
    const collapsed = this.collapsed.has(node.id ?? node.line);
    if (count) {
      const fold = this.button(actions, collapsed ? String(count) : "‹", () => this.toggleFold(node),
        collapsed ? "Show " + count + " hidden nodes" : "Collapse branch");
      fold.classList.add(collapsed ? "pmm-fold" : "pmm-hover-fold");
      fold.setAttribute("aria-expanded", String(!collapsed));
      if (!collapsed && !this.touchUI) {
        fold.hidden = true;
        card.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") fold.hidden = false; });
        card.addEventListener("pointerleave", event => { if (event.pointerType !== "touch") fold.hidden = true; });
      }
    }
    if (!collapsed && !node.paragraphEnd) {
      this.button(actions, "+", () => this.createChildNode(node), "Add child").classList.add("pmm-selected-action");
    }
    actions.addEventListener("contextmenu", event => event.stopPropagation());
    const row = card.createDiv("pmm-node-row");
    const title = row.createDiv({
      cls: "pmm-title",
      attr: { tabindex: "0", role: "button", title: "Double-click or F2 to edit" +
        (node.paragraphEnd ? "" : " · Tab for child") +
        (summary ? "" : " · Enter for next sibling · Shift+Enter for previous sibling") },
    });
    const rendered = title.createDiv("pmm-node-text");
    const formatted = [node.text, ...node.detail].join("  \n");
    const embeds = doc.imageEmbeds(node);
    void this.renderMarkdown(formatted || "Empty node", rendered).then(() => {
      if (this.doc !== doc || !rendered.isConnected || !embeds.length) return;
      const images = [...rendered.querySelectorAll("img")];
      if (images.length !== embeds.length) return;
      images.forEach((img, index) => this.addImageResizeHandle(img, index, doc, node));
    });
    title.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch" && this.arrowOrigin === node && event.button === 0 && !event.target.closest("input, textarea, a")) {
        event.preventDefault();
        title.setPointerCapture(event.pointerId);
        const finish = next => {
          if (next.pointerId !== event.pointerId) return;
          const hit = title.ownerDocument.elementFromPoint(next.clientX, next.clientY)?.closest(".pmm-card");
          const target = [...this.cards].find(([candidate, element]) => candidate !== node && element === hit)?.[0];
          if (target) {
            this.finishArrow(doc, node, target);
          }
        };
        title.addEventListener("pointerup", finish, { once: true });
      }
    });
    title.addEventListener("dblclick", event => {
      if (event.target.closest("a, .pmm-image-handle")) return;
      const caret = title.ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY);
      // Plain titles share their offsets with the textarea. Markdown markup can change them.
      const offset = !node.detail.length && rendered.textContent === node.text &&
        rendered.contains(caret?.startContainer) && caret.startContainer.nodeType === Node.TEXT_NODE
        ? caret.startOffset : undefined;
      this.editNode(title, node, false, offset);
    });
    card.addEventListener("click", event => {
      if (event.target.closest("table, button, input, textarea, a, .pmm-table-wrap")) return;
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
      if (!event.defaultPrevented && isImagePaste(event)) this.pasteImages(event, node);
    });
    card.addEventListener("contextmenu", event => {
      if (event.target.closest("textarea, input, a, .pmm-table-wrap")) return;
      event.preventDefault();
      event.stopPropagation();
      this.nodeMenu(node, event);
    });
    if (!summary) {
      title.draggable = !this.touchUI;
      title.addEventListener("dragstart", event => {
        if (this.arrowOrigin || event.target !== title || !event.dataTransfer) { event.preventDefault(); return; }
        this.moving = { node, doc };
        event.dataTransfer.setData("text/plain", node.text);
        event.dataTransfer.effectAllowed = "move";
      });
      title.addEventListener("dragend", () => this.clearDrop());
    }
    for (const table of node.tables) this.renderTable(card, node, table);
    return card;
  }

  renderMarkdown(text, parent) {
    const renderer = this.renderers;
    const done = MarkdownRenderer.render(this.app, text, parent, this.file.path, renderer).catch(error => {
      if (renderer !== this.renderers || !parent.isConnected || error?.name === "AbortError") return;
      parent.setText(text);
      console.error("PureMarkMap Markdown: " + (error?.stack || error?.message || String(error)));
    });
    parent.addEventListener("click", event => {
      const link = event.target.closest("a.internal-link");
      if (link) {
        event.preventDefault();
        const target = link.dataset.href || link.getAttribute("href");
        void this.openReference(target, event.ctrlKey || event.metaKey).catch(error => this.showError(error));
      }
    });
    return done;
  }

  async openReference(link, newTab) {
    const sourcePath = this.file.path;
    const { workspace, metadataCache } = this.app;
    const { path, subpath } = parseLinktext(link);
    const file = path ? metadataCache.getFirstLinkpathDest(path, sourcePath) : this.file;
    if (newTab || file?.extension !== "md") {
      await workspace.openLinkText(link, sourcePath, true);
      return;
    }
    const leaf = workspace.getLeavesOfType(REFERENCE_VIEW)[0] || workspace.getRightLeaf(true);
    if (!leaf) {
      await workspace.openLinkText(link, sourcePath, true);
      return;
    }
    await leaf.setViewState({ type: REFERENCE_VIEW, active: false });
    await leaf.view.showReference(file, subpath);
    await workspace.revealLeaf(leaf);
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
        element.createDiv({ cls: "pmm-search-trail", text: result.file.path });
      }
      onChooseSuggestion(result) { onPick(result); }
      onClose() { super.onClose(); queueMicrotask(onClose); }
    }(this.app);
    picker.setPlaceholder("Find a note · use # for headings or #^ for block IDs");
    picker.open();
  }

  addImageResizeHandle(image, index, doc, node) {
    const frame = image.ownerDocument.createElement("span");
    frame.className = "pmm-image-frame";
    image.before(frame);
    frame.append(image);
    const handle = frame.createEl("button", { cls: "pmm-image-handle", attr: {
      type: "button", title: "Drag to resize image", "aria-label": "Drag to resize image", tabindex: "-1",
    } });
    handle.addEventListener("dragstart", event => event.preventDefault());
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || this.arrowOrigin) return;
      event.preventDefault();
      event.stopPropagation();
      const original = image.getBoundingClientRect().width / this.zoom;
      if (!original) return;
      const initialStyle = image.getAttribute("style");
      const zoom = this.zoom;
      const cardStyle = getComputedStyle(image.closest(".pmm-card"));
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
          void this.mutate(updated => updated.resizeImage(this.nodeIn(updated, doc, node), index, width));
        }
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", finish);
      handle.addEventListener("lostpointercapture", finish);
    });
  }

  dropAt(x, y) {
    const dragged = this.moving?.node;
    if (!dragged) return;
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
    for (const [node, card] of this.cards) {
      if (dragged.heading && !node.heading) continue;
      let ancestor = node;
      while (ancestor && ancestor !== dragged) ancestor = ancestor.parent;
      if (ancestor) continue;
      const b = card.getBoundingClientRect();
      const cy = (b.top + b.bottom) / 2;
      const step = 19 * this.zoom;
      const canHaveChild = !node.paragraphEnd && (!dragged.heading || node.level < 6);
      // The middle of a card is a direct child target. Its upper and lower
      // edges still serve as sibling insertion points.
      if (canHaveChild && x >= b.left && x <= b.right && Math.abs(y - cy) < b.height / 4) {
        return { node, placement: "child", score: 0 };
      }
      if (!this.summaryTargets.has(node) && !(dragged.paragraphEnd && node.heading)) {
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
    this.svg.querySelector(".pmm-drop-guide")?.remove();
    if (!this.dropPreview) return;
    const { node, placement } = this.dropPreview;
    const a = this.box(this.cards.get(node));
    if (placement === "child") {
      const x = a.right + 19;
      this.path("pmm-drop-guide pmm-drop-child", "M " + a.right + " " + a.y + " H " + x +
        " M " + x + " " + (a.y - 6) + " v 12");
    } else {
      const y = placement === "before" ? a.top - 6 : a.bottom + 6;
      this.path("pmm-drop-guide pmm-drop-sibling", "M " + (a.left + 4) + " " + y + " H " + (a.right - 4));
    }
  }

  clearDrop() {
    this.moving = null;
    this.dropPreview = null;
    this.svg?.querySelector(".pmm-drop-guide")?.remove();
  }

  commitDrop(event) {
    if (!this.moving) return;
    event.preventDefault();
    const move = this.moving;
    const drop = this.dropAt(event.clientX, event.clientY);
    this.clearDrop();
    if (!drop) return;
    void this.mutate(updated => {
      return updated.move(this.nodeIn(updated, move.doc, move.node), this.nodeIn(updated, move.doc, drop.node), drop.placement);
    }, move.node).then(node => { if (node) this.highlightNode(node); });
  }

  handleNodeKey(event, title, node) {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key !== "Delete" && event.key !== "Enter" && event.key !== "F2" &&
        (event.key !== "Tab" || event.shiftKey || node.paragraphEnd)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.key === "Delete") {
      if (!event.repeat) void this.deleteNodes(this.doc, this.selected.has(node) ? [...this.selected] : [node]);
    } else if (event.key === "F2") this.editNode(title, node);
    else if (event.key === "Tab") void this.createChildNode(node);
    else void this.addSibling(node, event.shiftKey);
  }

  copyNodes(doc, nodes) {
    try {
      branchClipboard = doc.copyBranches(doc.deletionPlan(nodes));
      new Notice("PureMarkMap · Copied " + branchClipboard.branches.length + " branch(es).");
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

  deleteNodes(doc, nodes, cut = false) {
    let plan;
    try {
      plan = doc.deletionPlan(nodes);
    } catch (error) {
      this.showError(error);
      return;
    }
    const remove = async () => {
      const clipboard = cut && { ...doc.copyBranches(plan), cut: true };
      const result = await this.mutate(updated => {
        if (updated.source !== doc.source) throw new Error("The note has changed. Try again.");
        updated.deleteBranches(plan);
        const draft = new Document(updated.result(), parseYaml);
        return draft.nodes.findLast(item => item.line < plan.ranges[0][0])?.line ?? draft.nodes[0]?.line;
      }, nodes[0]);
      if (result) {
        if (clipboard) branchClipboard = clipboard;
        this.selected.clear();
        this.updateSelection();
        if (result === true) this.canvas.focus({ preventScroll: true });
        else if (cut) this.focusNode(result);
      }
    };
    const count = plan.removed.length;
    if (count <= 10 && !plan.hidden) return remove();
    const modal = new Modal(this.app);
    const action = cut ? "Cut" : "Delete";
    modal.setTitle(count > 10 ? action + " " + count + " nodes?" : action + " branch?");
    const message = count > 10 ? "This will remove " + count + " nodes from the note, including their descendants." : "";
    const hidden = plan.hidden ? "Markdown hidden in the mind map will also be removed from the note." : "";
    modal.contentEl.createEl("p", { text: [message, hidden].filter(Boolean).join(" ") });
    const controls = modal.contentEl.createDiv("modal-button-container");
    const cancel = this.button(controls, "Cancel", () => modal.close());
    const confirm = this.button(controls, action + (nodes.length > 1 ? " nodes" : " branch"), () => {
      modal.close();
      void remove();
    });
    confirm.addClass("mod-warning");
    modal.open();
    cancel.focus();
  }

  editNode(title, node, insertReference = false, caret) {
    if (title.querySelector("textarea")) return;
    const doc = this.doc;
    const original = title.firstElementChild;
    const card = this.cards.get(node);
    const rect = card.getBoundingClientRect();
    card.style.width = card.offsetWidth + "px";
    original.hidden = true;
    const previous = doc.editorText(node);
    const input = title.createEl("textarea", { attr: {
      "aria-label": "Node text",
      title: "Tab for child · Enter for sibling · Ctrl/Cmd+K for a note link · Ctrl+Enter or Shift+Enter for a line break · Esc to cancel",
    } });
    input.classList.add("pmm-inline-edit");
    input.value = previous;
    const resize = () => {
      input.style.height = "0px";
      input.style.height = input.scrollHeight + "px";
    };
    input.rows = 1;
    resize();
    input.addEventListener("input", resize);
    this.keepPosition(node, rect);
    let finished = false;
    let pickingReference = false;
    const owner = input.ownerDocument.defaultView;
    let editControls;
    const release = () => {
      owner.removeEventListener("keydown", onKey, true);
      editControls?.remove();
    };
    const finish = async (save, placement, restoreFocus = false) => {
      if (finished) return;
      finished = true;
      let changed;
      if (save && (input.value !== previous || placement)) {
        if (placement === "child") this.collapsed.delete(node.id || node.line);
        changed = await this.mutate(updated => {
          const current = this.nodeIn(updated, doc, node);
          if (input.value !== previous) updated.rename(current, input.value);
          if (!placement) return current.id ?? current.line;
          // Reparse the draft before finding insertion points for the new node.
          const draft = new Document(updated.result(), parseYaml);
          const origin = current.id ? draft.resolve(current.id) : draft.nodes.find(item => item.line === current.line);
          if (!origin) throw new Error("Could not locate the edited node.");
          const line = placement === "child" ? draft.addChild(origin, "New node") :
            draft.addSibling(origin, false, "New node");
          updated.replaceWith(draft.result());
          return line;
        }, placement ? undefined : node);
        if (!changed && title.isConnected) {
          finished = false;
          if (restoreFocus) input.focus();
          return;
        }
      }
      release();
      input.remove();
      original.hidden = false;
      card.style.removeProperty("width");
      if (restoreFocus && this.doc) {
        const updated = changed && changed !== true ? changed :
          node.id ? this.doc.resolve(node.id) : this.doc.nodes.find(item => item.line === node.line);
        const next = this.focusNode(updated);
        if (next && placement) {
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
        const placement = event.key === "Tab" && !event.shiftKey && !node.paragraphEnd ? "child" :
          event.key === "Enter" && !this.summaryTargets.has(node) ? "sibling" : undefined;
        void finish(event.key !== "Escape", placement, true);
      }
    };
    owner.addEventListener("keydown", onKey, true);
    input.addEventListener("blur", () => { if (!pickingReference) void finish(true); });
    if (this.touchUI) {
      editControls = title.createDiv("pmm-touch-edit");
      this.button(editControls, "Link", insertLink, "Insert note link");
      this.button(editControls, "Cancel", () => void finish(false, undefined, true));
      this.button(editControls, "Done", () => void finish(true, undefined, true));
      editControls.addEventListener("pointerdown", event => event.preventDefault());
    }
    input.addEventListener("paste", event => {
      if (!isImagePaste(event)) return;
      if (!input.value.trim()) return;
      finished = true;
      const draft = input.value;
      release();
      input.remove();
      original.hidden = false;
      card.style.removeProperty("width");
      this.pasteImages(event, node, draft);
    });
    input.focus();
    if (insertReference) {
      input.setSelectionRange(input.value.length, input.value.length);
      insertLink();
    } else if (Number.isInteger(caret)) input.setSelectionRange(caret, caret);
    else input.select();
  }

  async createChildNode(node) {
    const doc = this.doc;
    this.collapsed.delete(node.id || node.line);
    const added = await this.mutate(updated => updated.addChild(this.nodeIn(updated, doc, node), "New node"));
    const title = this.focusNode(added);
    if (title) {
      this.editNode(title, added);
      this.highlightNode(added);
    }
  }

  async addSibling(node, before) {
    if (this.summaryTargets.has(node)) return;
    const doc = this.doc;
    const added = await this.mutate(updated => updated.addSibling(this.nodeIn(updated, doc, node), before, "New node"));
    const title = this.focusNode(added);
    if (title) {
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
      new Notice("PureMarkMap · Paste the image in Markdown, then reopen the mind map.");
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
    if (!file || !doc?.nodes.includes(node)) throw new Error("The node has changed. Paste again.");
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
      if (!editor || view.file !== file) throw new Error("Could not open the Markdown editor for this note.");
      baseline = editor.getValue();
      if (baseline.replace(/\r\n?/g, "\n") !== doc.source.replace(/\r\n?/g, "\n")) {
        throw new Error("The note has changed. Paste again.");
      }
      const marker = "pure-mark-map-clipboard-" + crypto.randomUUID();
      const end = editor.offsetToPos(baseline.length);
      // Keep the staging text in the editor until native paste inserts its Markdown.
      const requestSave = view.requestSave;
      view.requestSave = () => {};
      resumeSaving = () => { view.requestSave = requestSave; };
      editor.replaceRange("\n\n" + marker + "\n", end);
      editor.setCursor(editor.offsetToPos(editor.getValue().length));
      staging = true;
      const target = view.contentEl.querySelector(".cm-content");
      if (!target) throw new Error("Obsidian's Markdown paste target is unavailable.");
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      const offset = baseline.length + marker.length + 3;
      const readLinks = () => editor.getValue().slice(offset).match(/!\[\[[^\r\n]+?\]\]|!\[[^\r\n]*?\]\([^\r\n]+?\)(?=\s|$)/g) || [];
      const expires = Date.now() + 5000;
      while (readLinks().length < data.files.length && Date.now() < expires) await tick();
      if (readLinks().length < data.files.length) throw new Error("Obsidian did not return all image links.");
      if (await vault.read(file) !== doc.source || this.file !== file ||
          !editor.getValue().startsWith(baseline + "\n\n" + marker + "\n")) {
        throw new Error("The note changed during paste. Check the image links in Markdown.");
      }
      const links = readLinks();
      if (links.length < data.files.length) throw new Error("Obsidian did not return all image links.");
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
      if (staging && editor?.getValue().startsWith(baseline + "\n\npure-mark-map-clipboard-")) {
        editor.setValue(baseline);
      }
      resumeSaving?.();
      leaf.detach();
      if (this.file === file) {
        workspace.setActiveLeaf(this.leaf, { focus: true });
        const current = node.id ? this.doc?.resolve(node.id) : this.doc?.nodes.find(item => item.line === node.line);
        this.cards.get(current)?.querySelector(".pmm-title")?.focus({ preventScroll: true });
      }
    }
  }

  nodeMenu(node, event, touch = false) {
    const { Menu } = require("obsidian");
    const doc = this.doc;
    const menu = new Menu();
    this.addSelectionMenuItem(menu);
    if (touch && this.touchMode !== "select") menu.addItem(item => item.setTitle("Select multiple nodes")
      .onClick(() => this.setTouchMode("select", "Tap nodes to select them, then hold to open actions.")));
    const card = this.cards.get(node);
    menu.addItem(item => item.setTitle("Edit node").onClick(() => this.editNode(card.querySelector(".pmm-title"), node)));
    if (touch && !this.summaryTargets.has(node)) menu.addItem(item => item.setTitle("Move node").onClick(() => {
      this.resetTouchMode();
      this.moving = { node, doc };
      this.setTouchMode("move", "Drag to place this node. Pinch to adjust the view.");
    }));
    menu.addItem(item => item.setTitle("Insert note link").onClick(() => this.editNode(card.querySelector(".pmm-title"), node, true)));
    if (!node.paragraphEnd) menu.addItem(item => item.setTitle("Add child").onClick(() => this.createChildNode(node)));
    menu.addItem(item => item.setTitle("Focus branch").onClick(() => this.focusBranch(node)));
    if (!this.summaryTargets.has(node)) {
      menu.addItem(item => item.setTitle("Add sibling above").onClick(() => this.addSibling(node, true)));
      menu.addItem(item => item.setTitle("Add sibling below").onClick(() => this.addSibling(node, false)));
    }
    if (this.hiddenCount(node)) {
      const folded = this.collapsed.has(node.id || node.line);
      menu.addItem(item => item.setTitle(folded ? "Expand branch" : "Collapse branch").onClick(() => this.toggleFold(node)));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle("Add arrow to another node").onClick(() => this.chooseArrowTarget(node, undefined, touch)));
    if (!node.paragraphEnd) menu.addItem(item => item.setTitle("Insert table").onClick(async () => {
      const saved = await this.mutate(updated => {
        updated.addTable(this.nodeIn(updated, doc, node));
      });
      if (!saved) return;
      const current = node.id ? this.doc.resolve(node.id) : this.doc.nodes.find(item => item.line === node.line);
      const tables = this.cards.get(current)?.querySelectorAll(".pmm-table");
      const cell = tables?.[tables.length - 1]?.querySelector(".pmm-cell");
      cell?.focus();
      cell?.dispatchEvent(new Event("pure-mark-map-edit"));
    }));
    const existing = node.id && doc.summaries.find(entry => entry.source === node.id);
    if (this.summaryTargets.has(node)) {
      menu.addItem(item => item.setTitle("Edit summary members").onClick(() => this.editSummaryMembers(node)));
      menu.addItem(item => item.setTitle("Remove summary").onClick(() => this.mutate(updated => {
        this.nodeIn(updated, doc, node);
        updated.setRelations(SUMMARIES, updated.summaries.filter(entry => entry.target !== node.id));
      })));
    } else {
      if (existing) {
        menu.addItem(item => item.setTitle("Remove summary").onClick(() => this.mutate(updated => {
          this.nodeIn(updated, doc, node);
          updated.setRelations(SUMMARIES, updated.summaries.filter(entry =>
            entry.source !== existing.source || entry.target !== existing.target));
        })));
      } else if (this.selected.size < 2 && !node.paragraphEnd) {
        menu.addItem(item => item.setTitle("Summarize this branch").onClick(async () => {
          this.collapsed.delete(node.id || node.line);
          const added = await this.mutate(updated => updated.addSummary(this.nodeIn(updated, doc, node), "Branch summary"));
          const title = this.cards.get(added)?.querySelector(".pmm-title");
          if (title) this.editNode(title, added);
        }));
      }
    }
    for (const relation of doc.arrows.filter(entry => entry.source === node.id || entry.target === node.id)) {
      const source = doc.resolve(relation.source)?.text || relation.source;
      const target = doc.resolve(relation.target)?.text || relation.target;
      menu.addItem(item => item.setTitle("Remove arrow · " + source + " → " + target)
        .onClick(() => this.removeArrow(relation)));
    }
    if (this.selected.size < 2 || !this.selected.has(node)) {
      menu.addSeparator();
      menu.addItem(item => item.setTitle("Copy branch").onClick(() => this.copyNodes(doc, [node])));
      menu.addItem(item => item.setTitle("Cut branch").onClick(() => this.deleteNodes(doc, [node], true)));
      menu.addItem(item => item.setTitle(node.children.length ? "Delete node and descendants" : "Delete node")
        .onClick(() => this.deleteNodes(doc, [node])));
    }
    if (this.selected.size < 2 && !node.paragraphEnd) menu.addItem(item => item.setTitle("Paste as child")
      .setDisabled(!branchClipboard).onClick(() => this.pasteNodes(doc, node)));
    if (event) this.showMapMenu(menu, event, touch);
    else {
      const rect = card.getBoundingClientRect();
      menu.showAtPosition({ x: rect.right - 18, y: rect.bottom });
    }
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
    this.canvas.classList.add("pmm-connecting");
    const surface = this.canvas;
    const card = this.cards.get(node);
    card.classList.add("pmm-target");
    let target;
    let drag;
    let x, y;
    const update = () => {
      if (x === undefined) return;
      if (!drag?.isConnected) drag = this.path("pmm-drag", "", true);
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
      const hit = surface.ownerDocument.elementFromPoint(x, y)?.closest(".pmm-card");
      target = [...this.cards].find(([candidate, element]) => candidate !== node && hit === element)?.[0];
      update();
    };
    const escape = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.cancelDrag?.();
      }
    };
    const clear = event => {
      if (!event.target.closest(".pmm-card")) this.cancelDrag?.();
    };
    surface.addEventListener("pointermove", move);
    surface.addEventListener("click", clear);
    surface.ownerDocument.addEventListener("keydown", escape, true);
    this.drawDrag = update;
    this.cancelDrag = () => {
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("click", clear);
      surface.ownerDocument.removeEventListener("keydown", escape, true);
      surface.classList.remove("pmm-connecting");
      card.classList.remove("pmm-target");
      drag?.remove();
      this.arrowOrigin = null;
      this.arrowReplacement = null;
      this.cancelDrag = null;
      this.drawDrag = null;
      if (this.touchMode === "arrow") this.resetTouchMode();
    };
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
        if (!updated.arrows.some(entry => same(entry, replaced))) throw new Error("The arrow has changed.");
        if (same(replaced, { source, target })) return;
        if (updated.arrows.some(entry => same(entry, { source, target }))) throw new Error("That arrow already exists.");
        updated.setRelations(ARROWS, updated.arrows.map(entry => same(entry, replaced) ? { ...entry, source, target } : entry));
      } else if (!updated.arrows.some(entry => same(entry, { source, target }))) {
        updated.setRelations(ARROWS, [...updated.arrows, { source, target }]);
      }
    });
  }

  arrowMenu(relation, event, touch = false) {
    const menu = new Menu();
    menu.addItem(item => item.setTitle(relation.label ? "Edit label" : "Add label")
      .onClick(() => this.editArrowLabel(relation)));
    if (relation.label) menu.addItem(item => item.setTitle("Remove label")
      .onClick(() => this.setArrowLabel(relation, "")));
    menu.addSeparator();
    for (const [endpoint, fixed] of [["source", relation.target], ["target", relation.source]]) {
      const node = this.doc.resolve(fixed);
      menu.addItem(item => item.setTitle(endpoint === "source" ? "Change arrow start" : "Change arrow end")
        .onClick(() => {
          if (!this.cards.has(node)) this.revealNode(node);
          if (!this.cards.has(node)) return;
          this.chooseArrowTarget(node, { endpoint, relation }, touch);
        }));
    }
    menu.addItem(item => item.setTitle("Remove arrow").onClick(() => this.removeArrow(relation)));
    this.showMapMenu(menu, event, touch);
  }

  setArrowLabel(relation, value) {
    this.selectedArrow = relation.source + " " + relation.target;
    this.arrowEndpoint = null;
    return this.mutate(updated => {
      const current = updated.arrows.find(entry => entry.source === relation.source && entry.target === relation.target);
      if (!current || current.label !== relation.label) throw new Error("The arrow has changed.");
      const { source, target } = current;
      const replacement = value ? { source, target, label: value } : { source, target };
      updated.setRelations(ARROWS, updated.arrows.map(entry => entry === current ? replacement : entry));
    });
  }

  editArrowLabel(relation) {
    const modal = new Modal(this.app);
    modal.setTitle(relation.label ? "Edit arrow label" : "Add arrow label");
    const form = modal.contentEl.createEl("form");
    const input = form.createEl("input", { cls: "pmm-arrow-label-input", attr: { type: "text", "aria-label": "Arrow label" } });
    input.value = relation.label || "";
    const controls = form.createDiv("modal-button-container");
    this.button(controls, "Cancel", () => modal.close());
    const save = controls.createEl("button", { text: "Save label", attr: { type: "submit" } });
    save.disabled = !input.value.trim();
    input.addEventListener("input", () => { save.disabled = !input.value.trim(); });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      if (await this.setArrowLabel(relation, input.value.trim())) modal.close();
      else save.disabled = !input.value.trim();
    });
    modal.open();
    input.focus();
    input.select();
  }

  renderTable(card, node, table) {
    const doc = this.doc;
    const wrapper = card.createDiv("pmm-table-wrap");
    const grid = wrapper.createEl("table", { cls: "pmm-table" });
    const headers = grid.createEl("thead");
    const body = grid.createEl("tbody");
    const selected = { row: 0, col: 0 };
    const controls = wrapper.createDiv("pmm-table-tools");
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
      if (!candidate) throw new Error("The table has changed. Try again.");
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
      const focusTable = focusCard?.querySelectorAll(".pmm-table")[node.tables.indexOf(table)];
      const cell = focusTable?.querySelector('tr[data-source-row="' + r + '"]')?.cells[c]?.firstElementChild;
      cell?.focus();
      if (cell && startEditing) cell.dispatchEvent(new Event("pure-mark-map-edit"));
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
      grid.classList.remove("pmm-table-dragging");
    };
    const dragHandle = (cell, axis, index) => {
      const title = axis === "row" ? "Drag to move row" : "Drag to move column";
      const handle = cell.createSpan({ cls: "pmm-table-grip pmm-table-grip-" + axis,
        attr: { draggable: String(!this.touchUI), title, "aria-label": title } });
      setIcon(handle, axis === "row" ? "grip-vertical" : "grip-horizontal");
      handle.addEventListener("dragstart", event => {
        event.stopPropagation();
        if (editing || !event.dataTransfer) { event.preventDefault(); return; }
        tableDrag = { axis, index };
        grid.classList.add("pmm-table-dragging");
        event.dataTransfer.setData("text/plain", title);
        event.dataTransfer.effectAllowed = "move";
      });
      handle.addEventListener("dragend", finishTableDrag);
      handle.addEventListener("pointerdown", event => {
        if (event.pointerType !== "touch" || editing || tableDrag) return;
        event.preventDefault();
        tableDrag = { axis, index };
        grid.classList.add("pmm-table-dragging");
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
      dropClass = "pmm-table-drop-" + tableDrag.axis + (before ? "-before" : "-after");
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
      const { Menu } = require("obsidian");
      const menu = new Menu();
      const current = sort();
      if (current) {
        menu.addItem(item => item.setTitle("Apply sort to Markdown").onClick(() => edit([...order], true)));
        menu.addItem(item => item.setTitle("Restore Markdown order").onClick(() => {
          this.tableSorts.delete(sortKey);
          updateSort();
        }));
      } else {
        menu.addItem(item => item.setTitle("Click a column header to sort").setDisabled(true));
      }
      if (event.type === "contextmenu") menu.showAtMouseEvent(event);
      else {
        const rect = event.currentTarget.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom });
      }
    };
    wrapper.addEventListener("contextmenu", event => {
      if (editing || event.target.closest("input, a")) return;
      event.preventDefault();
      event.stopPropagation();
      showTableMenu(event);
    });
    wrapper.addEventListener("focusin", () => wrapper.classList.add("pmm-table-active"));
    wrapper.addEventListener("focusout", event => {
      if (!wrapper.contains(event.relatedTarget)) wrapper.classList.remove("pmm-table-active");
    });
    table.rows.forEach((row, r) => {
      const tr = (r === 0 ? headers : body).createEl("tr");
      tr.dataset.sourceRow = String(r);
      rowElements[r] = tr;
      row.slice(0, table.rules.length).forEach((value, c) => {
        const td = tr.createEl(r === 0 ? "th" : "td");
        const cell = td.createDiv({ cls: "pmm-cell", attr: { tabindex: "0", role: "button", title: "Double-click or press Enter to edit" } });
        if (value) this.renderMarkdown(value.replace(/\\\|/g, "|"), cell);
        cell.addEventListener("focusin", () => Object.assign(selected, { row: r, col: c }));
        const begin = () => {
          if (editing) return;
          editing = true;
          const input = td.createEl("input", { value, attr: { "aria-label": "Row " + (r + 1) + ", column " + (c + 1) } });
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
        cell.addEventListener("pure-mark-map-edit", begin);
        if (r === 0) {
          if (!this.touchUI) cell.addEventListener("click", event => {
            if (event.detail === 1 && !event.target.closest("a")) changeSort(c);
          });
          sortButtons[c] = this.button(td, "↕", () => changeSort(c), "Sort by column " + (c + 1));
          sortButtons[c].classList.add("pmm-sort");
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
    updateSort();
  }

  setZoom(value, event) {
    this.stopCameraPan();
    this.cameraAnchor = null;
    const next = Math.max(0.2, Math.min(3, value));
    const rect = this.canvas.getBoundingClientRect();
    const x = event ? event.clientX - rect.left : rect.width / 2;
    const y = event ? event.clientY - rect.top : rect.height / 2;
    this.pan.x = x - (x - this.pan.x) * next / this.zoom;
    this.pan.y = y - (y - this.pan.y) * next / this.zoom;
    this.zoom = next;
    this.zoomButton.setText(Math.round(this.zoom * 100) + "%");
    this.applyCamera();
  }

  applyCamera() {
    const anchor = this.cameraAnchor;
    const card = anchor && this.cards.get(anchor.node);
    if (card) {
      const box = this.box(card);
      this.pan = { x: anchor.x - box.left * this.zoom, y: anchor.y - box.top * this.zoom };
    }
    this.stage.style.transform = "translate(" + this.pan.x + "px, " + this.pan.y + "px) scale(" + this.zoom + ")";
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
    for (const endpoint of this.canvas.querySelectorAll(".pmm-arrow-source, .pmm-arrow-target")) {
      endpoint.classList.remove("pmm-arrow-source", "pmm-arrow-target");
    }
    const focused = this.svg.querySelector(".pmm-arrow-hit:focus")?.dataset.arrow;
    for (const [key, { line, topLine, label, relation, source, target }] of this.arrowPaths) {
      const raised = key === this.selectedArrow || (this.arrowEndpoint &&
        (this.arrowEndpoint === relation.source || this.arrowEndpoint === relation.target));
      const onTop = raised || this.arrowMode === "top" || key === this.hoveredArrow;
      const active = raised || key === this.hoveredArrow || key === focused;
      line.style.visibility = onTop ? "hidden" : "";
      topLine.style.visibility = onTop ? "" : "hidden";
      if (label) label.hidden = !onTop;
      line.classList.toggle("pmm-arrow-active", active);
      topLine.classList.toggle("pmm-arrow-active", active);
      const marker = "url(#" + this.markerId + (active ? "-active" : "") + ")";
      line.setAttribute("marker-end", marker);
      topLine.setAttribute("marker-end", marker);
      if (active) {
        source.classList.add("pmm-arrow-source");
        target.classList.add("pmm-arrow-target");
      }
    }
  }

  clearArrowHover() {
    clearTimeout(this.arrowHoverTimer);
    this.arrowHoverTimer = null;
    this.hoveredArrow = null;
  }

  draw() {
    this.applyCamera();
    const focusedArrow = this.svg.querySelector(".pmm-arrow-hit:focus")?.dataset.arrow;
    this.clearArrowHover();
    this.arrowPaths.clear();
    this.branchEdges = new Map();
    this.svg.replaceChildren();
    this.arrowOverlay.replaceChildren();
    this.arrowLabels.empty();
    const defs = document.createElementNS(SVG, "defs");
    const marker = document.createElementNS(SVG, "marker");
    for (const [key, value] of Object.entries({
      id: this.markerId, viewBox: "0 0 10 10", refX: "10", refY: "5",
      markerWidth: "5", markerHeight: "5", orient: "auto",
    })) marker.setAttribute(key, value);
    const tip = document.createElementNS(SVG, "path");
    tip.setAttribute("d", "M 0 0 L 10 5 L 0 10 Z");
    tip.classList.add("pmm-tip");
    marker.append(tip);
    defs.append(marker);
    const activeMarker = marker.cloneNode(true);
    activeMarker.id = this.markerId + "-active";
    activeMarker.firstElementChild.classList.add("pmm-tip-active");
    defs.append(activeMarker);
    this.svg.append(defs);
    for (const [node, card] of this.cards) {
      const parent = this.cards.get(node.parent);
      if (!parent || this.summaryTargets.has(node)) continue;
      const a = this.box(parent), b = this.box(card);
      this.branchEdges.set(node, this.path("pmm-branch-edge", curve(a.right, a.y, b.left, b.y)));
    }
    for (const { members, fallback, summaryCard } of this.groups) {
      const cards = (members || []).map(node => this.cards.get(node)).filter(Boolean);
      const visible = cards.length ? cards : fallback ? [fallback] : [];
      if (!visible.length) continue;
      const boxes = visible.map(card => this.box(card));
      const bounds = { top: Math.min(...boxes.map(box => box.top)), bottom: Math.max(...boxes.map(box => box.bottom)) };
      const summary = this.box(summaryCard);
      const x = members && cards.length ? Math.max(...boxes.map(box => box.right)) + 13 :
        Math.min(summary.left, ...boxes.map(box => box.right + 28)) - 13;
      const y = Math.max(bounds.top, Math.min(bounds.bottom, summary.y));
      const connector = summary.left > x ? x + 6 : x + 14;
      const endpoint = summary.left > x ? summary.left : summary.right;
      this.path("pmm-bracket", "M " + (x - 12) + " " + bounds.top +
        " H " + (x - 6) + " Q " + x + " " + bounds.top + " " + x + " " + (bounds.top + 6) +
        " V " + (bounds.bottom - 6) + " Q " + x + " " + bounds.bottom + " " + (x - 6) + " " + bounds.bottom +
        " H " + (x - 12) + " M " + x + " " + y + " H " + connector + " V " + summary.y + " H " + endpoint);
      if (members && cards.length) {
        for (const box of boxes) this.path("pmm-summary-member",
          "M " + box.right + " " + box.y + " H " + x);
      }
    }
    const arrows = this.doc?.arrows || [];
    for (const relation of arrows) {
      const source = this.cards.get(this.doc.resolve(relation.source));
      const target = this.cards.get(this.doc.resolve(relation.target));
      if (!source || !target || source === target) continue;
      const d = route(this.box(source), this.box(target));
      const key = relation.source + " " + relation.target;
      const line = this.path("pmm-arrow", d, true);
      const hit = this.path("pmm-arrow-hit", d);
      const topLine = line.cloneNode();
      this.arrowOverlay.append(topLine);
      let label;
      if (relation.label) {
        const point = line.getPointAtLength(line.getTotalLength() / 2);
        label = this.arrowLabels.createEl("button", { cls: "pmm-arrow-label", text: relation.label,
          attr: { type: "button", title: "Arrow label · Double-click to edit" } });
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
      this.arrowPaths.set(key, { line, topLine, label, relation, hit, source, target });
      hit.dataset.arrow = key;
      hit.setAttribute("tabindex", "0");
      hit.setAttribute("aria-label", "Arrow " + relation.source + " to " + relation.target);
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
      hit.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        if (!this.panDragged) this.arrowMenu(relation, event);
      });
    }
    if (!this.arrowPaths.has(this.selectedArrow)) this.selectedArrow = null;
    this.arrowPaths.get(focusedArrow)?.hit.focus({ preventScroll: true });
    this.updateArrowHighlights();
    this.drawDrag?.();
    this.drawDrop();
  }
}

function isImagePaste(event) {
  return [...(event.clipboardData?.files || [])].some(file => file.type.startsWith("image/"));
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

class ReferenceView extends ItemView {
  getViewType() { return REFERENCE_VIEW; }
  getDisplayText() { return "Mind map reference"; }
  getIcon() { return "file-text"; }

  async showReference(file, subpath) {
    if (this.renderer) this.removeChild(this.renderer);
    const renderer = this.renderer = this.addChild(new Component());
    const panel = this.contentEl;
    panel.empty();
    panel.addClass("pmm-reference");
    const header = panel.createDiv("pmm-reference-header");
    header.createEl("strong", { text: file.basename });
    const open = header.createEl("button", { text: "Open note", attr: { type: "button" } });
    open.addEventListener("click", () => {
      void this.app.workspace.openLinkText(file.path + (subpath || ""), file.path, true);
    });
    const content = panel.createDiv("markdown-rendered pmm-reference-body");
    const source = await this.app.vault.cachedRead(file);
    if (this.renderer !== renderer) return;
    const cache = this.app.metadataCache.getFileCache(file);
    const range = subpath && cache ? resolveSubpath(cache, subpath) : null;
    if (subpath && !range) content.createEl("p", { text: "Section or block not found. Showing the full note." });
    const end = range?.type === "heading" ? range.next?.position.start.offset : range?.end?.offset;
    const excerpt = range ? source.slice(range.start.offset, end) : source.slice(cache?.frontmatterPosition?.end.offset || 0);
    await MarkdownRenderer.render(this.app, excerpt, content, file.path, renderer);
    panel.scrollTop = 0;
    content.addEventListener("click", event => {
      const link = event.target.closest("a.internal-link");
      if (!link) return;
      event.preventDefault();
      void this.app.workspace.openLinkText(link.dataset.href || link.getAttribute("href"), file.path, true);
    });
  }

  async onClose() {
    if (this.renderer) this.removeChild(this.renderer);
    this.renderer = null;
  }
}

module.exports = class PureMarkMap extends Plugin {
  onload() {
    this.registerView(VIEW, leaf => new MindMapView(leaf));
    this.registerView(REFERENCE_VIEW, leaf => new ReferenceView(leaf));
    this.addCommand({
      id: "open-mind-map",
      name: "Open as mind map",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (file?.extension !== "md") return false;
        if (!checking) void this.open(file);
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (file.extension === "md") {
        menu.addItem(item => item.setTitle("PureMarkMap · Open as mind map").setIcon("git-fork").onClick(() => this.open(file)));
      }
    }));
  }

  async open(file) {
    try {
      const leaf = this.app.workspace.getLeaf(false);
      if (leaf.view.getViewType() === VIEW && leaf.view.file === file) return;
      const editor = leaf.view.getViewType() === "markdown" && leaf.view.file === file ? leaf.view.editor : null;
      const line = editor?.getCursor().line;
      const saved = markdownReturn.get(leaf);
      if (editor) {
        const { left, top } = editor.getScrollInfo();
        markdownScroll.set(leaf, { file, left, top });
        await leaf.view.save();
      }
      markdownReturn.delete(leaf);
      await leaf.setViewState({ type: VIEW, state: { file: file.path }, active: true });
      await this.app.workspace.revealLeaf(leaf);
      if (leaf.view.file === file) leaf.view.returnFromMarkdown(saved?.file === file ? saved : null, line);
    } catch (error) {
      const message = error?.message || String(error);
      new Notice("PureMarkMap · " + message);
      console.error("PureMarkMap: " + (error?.stack || message));
    }
  }
};
