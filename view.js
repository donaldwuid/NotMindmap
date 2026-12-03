"use strict";

const { FileView, Notice, Plugin, MarkdownRenderer, Component, parseYaml } = require("obsidian");
const { Document, ARROWS, SUMMARIES, cellText, commonAncestor } = require("./markdown");

const VIEW = "pure-mark-map";
const SVG = "http://www.w3.org/2000/svg";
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
    this.foldAnchors = new Map();
    this.showArrows = true;
    this.arrowPaths = new Map();
    this.groups = [];
    this.version = 0;
    this.readSequence = 0;
    this.appliedRead = 0;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.pending = Promise.resolve();
  }

  getViewType() { return VIEW; }
  getDisplayText() { return this.file?.basename || "PureMarkMap"; }
  getIcon() { return "git-fork"; }
  canAcceptExtension(extension) { return extension === "md"; }

  async onOpen() {
    this.contentEl.addClass("pmm");
    this.toolbar = this.contentEl.createDiv("pmm-toolbar");
    const editing = this.toolbar.createDiv("pmm-tool-group");
    this.button(editing, "Markdown", () => this.openMarkdown());
    this.status = this.toolbar.createSpan("pmm-status");
    const zoom = this.toolbar.createDiv("pmm-tool-group pmm-zoom-tools");
    this.button(zoom, "−", () => this.setZoom(this.zoom / 1.15), "Zoom out");
    this.zoomButton = this.button(zoom, "100%", () => this.setZoom(1), "Reset zoom");
    this.button(zoom, "+", () => this.setZoom(this.zoom * 1.15), "Zoom in");
    this.canvas = this.contentEl.createDiv("pmm-canvas");
    this.canvas.addEventListener("pointerdown", event => this.startCanvasGesture(event));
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
    this.registerDomEvent(this.tree.ownerDocument.defaultView, "keydown", event => {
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
    this.version++;
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearRenderers();
    this.doc = null;
    this.selectedArrow = null;
    this.hoveredArrow = null;
    this.arrowPaths.clear();
    this.tree?.empty();
    this.svg?.replaceChildren();
  }

  async onClose() {
    this.version++;
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearRenderers();
    if (this.drawFrame) cancelAnimationFrame(this.drawFrame);
  }

  clearRenderers() {
    if (this.renderers) this.removeChild(this.renderers);
    this.renderers = null;
  }

  async openMarkdown() {
    await this.pending;
    if (this.file) await this.leaf.setViewState({ type: "markdown", state: { file: this.file.path }, active: true });
  }

  startCanvasGesture(event) {
    const onArrow = event.target.closest(".pmm-arrow-hit");
    if (event.button === 0 && !onArrow && this.selectedArrow) {
      this.selectedArrow = null;
      this.svg.querySelector(".pmm-arrow-hit:focus")?.blur();
      this.updateArrowHighlights();
    }
    if (![0, 2].includes(event.button) || event.target.closest(".pmm-card, .pmm-fold") ||
        (event.button === 0 && onArrow) || this.arrowOrigin) return;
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
      const picked = [...this.cards].filter(([node, card]) => {
        const box = card.getBoundingClientRect();
        return !this.summaryTargets.has(node) && box.left < right && box.right > left && box.top < bottom && box.bottom > top;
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
    event.preventDefault();
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.canvas.clientHeight : 1;
    if (event.ctrlKey) this.setZoom(this.zoom * Math.exp(-event.deltaY * scale / 420), event);
    else {
      this.pan.x -= event.deltaX * scale;
      this.pan.y -= event.deltaY * scale;
      this.applyCamera();
    }
  }

  canvasMenu(event) {
    const { Menu } = require("obsidian");
    const menu = new Menu();
    this.addSelectionMenuItem(menu);
    menu.addItem(item => item.setTitle("Recenter map").onClick(() => this.recenter()));
    menu.addItem(item => item.setTitle(this.showArrows ? "Hide arrows" : "Show arrows").onClick(() => {
      this.showArrows = !this.showArrows;
      this.requestDraw();
    }));
    menu.addSeparator();
    menu.addItem(item => item.setTitle("Zoom in").onClick(() => this.setZoom(this.zoom * 1.15, event)));
    menu.addItem(item => item.setTitle("Zoom out").onClick(() => this.setZoom(this.zoom / 1.15, event)));
    menu.addItem(item => item.setTitle("Reset zoom").onClick(() => this.setZoom(1)));
    menu.showAtMouseEvent(event);
  }

  recenter() {
    const root = this.doc?.roots.map(node => this.cards.get(node)).find(Boolean);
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
    for (const [node, card] of this.cards) card.classList.toggle("pmm-selected", this.selected.has(node));
  }

  addSelectionMenuItem(menu) {
    const nodes = [...this.selected];
    if (nodes.length < 2) return;
    const doc = this.doc;
    menu.addItem(item => item.setTitle("Summarize selected nodes (" + nodes.length + ")")
      .onClick(() => this.summarizeSelection(doc, nodes)));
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
    this.selected = this.summaryTargets.has(node) ? new Set() : new Set([node]);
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

  mutate(apply) {
    const file = this.file;
    const next = this.pending.then(async () => {
      if (!file || file !== this.file) throw new Error("The active note has changed.");
      let focus;
      let written;
      await this.app.vault.process(file, current => {
        const updated = new Document(current, parseYaml);
        focus = apply(updated);
        written = updated.result();
        return written;
      });
      await this.reload(file);
      const focused = typeof focus === "string" ? this.doc?.resolve(focus) :
        Number.isInteger(focus) && this.doc?.source === written ? this.doc.nodes.find(node => node.line === focus) : undefined;
      if (focused) this.cards.get(focused)?.querySelector(".pmm-title")?.focus();
      return focused || true;
    }).catch(error => {
      this.showError(error);
      return false;
    });
    this.pending = next;
    return next;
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

  render(doc) {
    this.cancelDrag?.();
    this.cancelCanvasGesture?.();
    this.clearDrop();
    const oldDoc = this.doc;
    const active = this.tree.ownerDocument.activeElement;
    const focused = [...this.cards].find(([, card]) => card.querySelector(".pmm-title") === active)?.[0];
    const follow = node => {
      if (doc === oldDoc) return node;
      if (node.id) return doc.resolve(node.id);
      const original = oldDoc.lines[node.line];
      const candidates = doc.nodes.filter(candidate => doc.lines[candidate.line] === original);
      return candidates.length === 1 ? candidates[0] : candidates.find(candidate => candidate.line === node.line);
    };
    this.selected = new Set([...this.selected].map(follow).filter(Boolean));
    this.clearRenderers();
    this.renderers = this.addChild(new Component());
    this.doc = doc;
    this.cards.clear();
    this.foldAnchors.clear();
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
    for (const root of doc.roots) {
      if (!summaryTargets.has(root)) this.renderBranch(this.tree, root);
    }
    for (const group of summaryByNode.get(null) || []) this.renderSummary(this.tree, group);
    this.selected = new Set([...this.selected].filter(node => this.cards.has(node) && !this.summaryTargets.has(node)));
    this.updateSelection();
    this.draw();
    if (focused) this.cards.get(follow(focused))?.querySelector(".pmm-title")?.focus({ preventScroll: true });
  }

  renderBranch(parent, node) {
    const branch = parent.createDiv("pmm-branch");
    const card = this.renderCard(branch, node, false);
    const children = node.children.filter(child => !this.summaryTargets.has(child));
    const summaries = this.summaryByNode.get(node) || [];
    const key = node.id || node.line;
    const collapsed = this.collapsed.has(key);
    let column;
    if (children.length && collapsed) {
      const count = this.hiddenCount(node);
      column = branch.createDiv("pmm-fold-slot");
      const pill = this.button(column, String(count), () => this.toggleFold(node), "Show " + count + " hidden nodes");
      pill.classList.add("pmm-fold");
      pill.setAttribute("aria-expanded", "false");
      this.foldAnchors.set(node, pill);
    } else if (children.length) {
      column = branch.createDiv("pmm-children");
      for (const child of children) this.renderBranch(column, child);
    }
    if (summaries.length) {
      const list = branch.createDiv("pmm-summary-list");
      for (const group of summaries) this.renderSummary(list, group, column || card);
    }
  }

  renderSummary(parent, group, fallback) {
    const branch = parent.createDiv("pmm-branch pmm-summary-branch");
    const summaryCard = this.renderCard(branch, group.target, true);
    this.groups.push({ ...group, fallback, summaryCard });
    if (group.target.children.length) {
      const detail = branch.createDiv("pmm-summary-detail");
      for (const child of group.target.children) {
        if (!this.summaryTargets.has(child)) this.renderBranch(detail, child);
      }
    }
  }

  hiddenCount(node) {
    return node.children.reduce((count, child) => this.summaryTargets.has(child) ? count :
      count + 1 + this.hiddenCount(child), 0);
  }

  toggleFold(node) {
    const key = node.id || node.line;
    if (this.collapsed.has(key)) this.collapsed.delete(key);
    else this.collapsed.add(key);
    this.render(this.doc);
    this.cards.get(node)?.querySelector(".pmm-title")?.focus({ preventScroll: true });
  }

  renderCard(parent, node, summary) {
    const doc = this.doc;
    const card = parent.createDiv({ cls: "pmm-card" + (summary ? " pmm-summary" : "") });
    if (!node.parent && !summary) card.classList.add("pmm-root");
    card.dataset.node = String(this.count++);
    this.cards.set(node, card);
    const row = card.createDiv("pmm-node-row");
    const title = row.createDiv({
      cls: "pmm-title",
      attr: { tabindex: "0", role: "button", title: summary ? "Double-click or F2 to edit · Tab for child" :
        "Double-click or F2 to edit · Tab for child · Enter for next sibling · Shift+Enter for previous sibling" },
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
    const edit = () => this.editNode(title, node);
    title.addEventListener("pointerdown", event => {
      if (this.arrowOrigin === node && event.button === 0 && !event.target.closest("input, textarea, a")) {
        event.preventDefault();
        title.setPointerCapture(event.pointerId);
        const finish = next => {
          if (next.pointerId !== event.pointerId) return;
          const hit = title.ownerDocument.elementFromPoint(next.clientX, next.clientY)?.closest(".pmm-card");
          const target = [...this.cards].find(([candidate, element]) => candidate !== node && element === hit)?.[0];
          if (target) {
            this.cancelDrag?.();
            this.saveArrow(doc, node, target);
          }
        };
        title.addEventListener("pointerup", finish, { once: true });
      }
    });
    title.addEventListener("dblclick", event => {
      if (!event.target.closest("a, .pmm-image-handle")) edit();
    });
    card.addEventListener("click", event => {
      if (event.target.closest("table, button, input, textarea, a, .pmm-table-wrap")) return;
      if (this.arrowOrigin) {
        const origin = this.arrowOrigin;
        this.cancelDrag?.();
        if (origin !== node) this.saveArrow(doc, origin, node);
        return;
      }
      if (summary) {
        this.focusNode(node);
        return;
      }
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        if (this.selected.has(node)) this.selected.delete(node);
        else this.selected.add(node);
      } else if (this.selected.size < 2 || !this.selected.has(node)) {
        this.selected = new Set([node]);
      }
      this.updateSelection();
      title.focus({ preventScroll: true });
    });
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
      title.draggable = true;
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
        void this.app.workspace.openLinkText(link.dataset.href || link.getAttribute("href"), this.file.path, true);
      }
    });
    return done;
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
    const gap = (point, low, high) => Math.max(low - point, 0, point - high);
    const offer = (node, placement, score, ghost, parent) => {
      if (score > 90 * this.zoom || (best && score >= best.score)) return;
      best = { node, placement, score, ghost, parent };
    };
    for (const [node, card] of this.cards) {
      if (dragged.heading && !node.heading) continue;
      let ancestor = node;
      while (ancestor && ancestor !== dragged) ancestor = ancestor.parent;
      if (ancestor) continue;
      const b = card.getBoundingClientRect();
      const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
      const step = 19 * this.zoom;
      if (!this.summaryTargets.has(node) && dragged.heading === node.heading) {
        const before = y < cy;
        const edge = before ? b.top : b.bottom;
        offer(node, before ? "before" : "after", Math.hypot(y - edge, gap(x, b.left, b.right) * 1.5),
          { x: cx, y: edge + (before ? -step / 2 : step / 2) }, node.parent);
      }
      if (dragged.heading && node.level >= 6) continue;
      const outward = x - b.right;
      const score = Math.hypot(Math.abs(outward - step) + Math.max(0, -outward) * 0.75,
        gap(y, b.top, b.bottom) * 1.3 + Math.abs(y - cy) * 0.18);
      offer(node, "child", score, { x: b.right + step, y: cy, vertical: true }, node);
    }
    return best;
  }

  previewDrop(event) {
    if (!this.moving) return;
    event.preventDefault();
    this.dropPreview = this.dropAt(event.clientX, event.clientY);
    if (event.dataTransfer) event.dataTransfer.dropEffect = this.dropPreview ? "move" : "none";
    this.drawDrop();
  }

  drawDrop() {
    this.svg.querySelector(".pmm-drop-guide")?.remove();
    if (!this.dropPreview) return;
    const { parent, ghost } = this.dropPreview;
    const stage = this.stage.getBoundingClientRect();
    const x = (ghost.x - stage.left) / this.zoom, y = (ghost.y - stage.top) / this.zoom;
    const from = this.cards.get(parent);
    let line = "";
    if (from) {
      const a = this.box(from);
      line = curve(a.right, a.y, x, y);
    }
    this.path("pmm-drop-guide", line + (ghost.vertical ?
      " M " + x + " " + (y - 12) + " v 24" :
      " M " + (x - 16) + " " + y + " h 32"));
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
      updated.move(this.nodeIn(updated, move.doc, move.node), this.nodeIn(updated, move.doc, drop.node), drop.placement);
    });
  }

  handleNodeKey(event, title, node) {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key !== "Delete" && event.key !== "Enter" && event.key !== "F2" &&
        (event.key !== "Tab" || event.shiftKey)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.key === "Delete") {
      if (!event.repeat) void this.deleteNode(this.doc, node);
    } else if (event.key === "F2") this.editNode(title, node);
    else if (event.key === "Tab") void this.createChildNode(node);
    else void this.addSibling(node, event.shiftKey);
  }

  deleteNode(doc, node) {
    return this.mutate(updated => {
      const current = this.nodeIn(updated, doc, node);
      updated.deleteBranch(current);
      const draft = new Document(updated.result(), parseYaml);
      return draft.nodes.findLast(item => item.line < current.line)?.line ?? draft.nodes[0]?.line;
    });
  }

  editNode(title, node) {
    if (title.querySelector("textarea")) return;
    const doc = this.doc;
    const original = title.firstElementChild;
    original.hidden = true;
    const previous = doc.editorText(node);
    const input = title.createEl("textarea", { attr: {
      "aria-label": "Node text",
      title: "Tab for child · Enter for sibling · Ctrl+Enter or Shift+Enter for line break · Esc to cancel",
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
    let finished = false;
    const owner = input.ownerDocument.defaultView;
    const release = () => owner.removeEventListener("keydown", onKey, true);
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
        });
        if (!changed && title.isConnected) {
          finished = false;
          if (restoreFocus) input.focus();
          return;
        }
      }
      release();
      input.remove();
      original.hidden = false;
      if (restoreFocus && this.doc) {
        const updated = changed && changed !== true ? changed :
          node.id ? this.doc.resolve(node.id) : this.doc.nodes.find(item => item.line === node.line);
        const next = this.focusNode(updated);
        if (next && placement) this.editNode(next, updated);
        else next?.focus({ preventScroll: true });
      }
    };
    const onKey = event => {
      if (event.target !== input) {
        if (!input.isConnected) release();
        return;
      }
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter" && event.key !== "Escape" && event.key !== "Tab") return;
      event.stopImmediatePropagation();
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        event.preventDefault();
        input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
        resize();
      } else {
        event.preventDefault();
        const placement = event.key === "Tab" && !event.shiftKey ? "child" :
          event.key === "Enter" && !this.summaryTargets.has(node) ? "sibling" : undefined;
        void finish(event.key !== "Escape", placement, true);
      }
    };
    owner.addEventListener("keydown", onKey, true);
    input.addEventListener("blur", () => void finish(true));
    input.addEventListener("paste", event => {
      if (!isImagePaste(event)) return;
      if (!input.value.trim()) return;
      finished = true;
      const draft = input.value;
      release();
      input.remove();
      original.hidden = false;
      this.pasteImages(event, node, draft);
    });
    input.focus();
    input.select();
  }

  async createChildNode(node) {
    const doc = this.doc;
    this.collapsed.delete(node.id || node.line);
    const added = await this.mutate(updated => updated.addChild(this.nodeIn(updated, doc, node), "New node"));
    const title = this.focusNode(added);
    if (title) this.editNode(title, added);
  }

  async addSibling(node, before) {
    if (this.summaryTargets.has(node)) return;
    const doc = this.doc;
    const added = await this.mutate(updated => updated.addSibling(this.nodeIn(updated, doc, node), before, "New node"));
    const title = this.focusNode(added);
    if (title) this.editNode(title, added);
  }

  pasteImages(event, node, draft) {
    event.preventDefault();
    event.stopPropagation();
    if (this.pasting) return;
    const data = new DataTransfer();
    const images = [...event.clipboardData.files].filter(file => file.type.startsWith("image/"));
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
    const renamePlugin = this.app.plugins?.plugins?.["obsidian-paste-image-rename"];
    const attachments = new Map();
    const vault = this.app.vault;
    const created = vault.on("create", attachment => {
      if (attachment.extension && attachment.extension !== "md") attachments.set(attachment, attachment.path);
    });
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
      // Temporary paste content stays in CodeMirror until we know the final attachment paths.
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
      // Keep the real Markdown editor active while Paste Image Rename owns its dialog.
      while (renamePlugin?.modals?.some(modal => attachments.has(modal.src))) await tick();
      // Renaming starts asynchronously when the renaming dialog closes.
      let last = readLinks().join("\n");
      const quiet = Date.now() + 1200;
      for (let steady = 0; steady < 5 && Date.now() < quiet;) {
        await tick();
        const state = readLinks().join("\n") + [...attachments.keys()].map(attachment => attachment.path).join("\n");
        steady = state === last ? steady + 1 : 0;
        last = state;
      }
      const settled = readLinks().map(link => {
        for (const [attachment, originalPath] of attachments) {
          if (attachment.path === originalPath) continue;
          const name = originalPath.split("/").at(-1);
          if (link.includes(name) || link.includes(encodeURIComponent(name))) {
            return "!" + this.app.fileManager.generateMarkdownLink(attachment, file.path);
          }
        }
        return link;
      });
      // Apply the edit in the same editor that handled the paste so link renames and
      // the editor's write queue are ordered with the final Markdown save.
      if (!editor.getValue().startsWith(baseline + "\n\n" + marker + "\n") ||
          await vault.read(file) !== doc.source) {
        throw new Error("The note changed during paste. Check the image links in Markdown.");
      }
      const updated = new Document(doc.source, parseYaml);
      updated.addEmbeds(this.nodeIn(updated, doc, node), settled, draft);
      editor.setValue(updated.result());
      staging = false;
      resumeSaving();
      await view.save();
      await this.reload(file);
    } finally {
      vault.offref(created);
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

  nodeMenu(node, event) {
    const { Menu } = require("obsidian");
    const doc = this.doc;
    const menu = new Menu();
    this.addSelectionMenuItem(menu);
    const card = this.cards.get(node);
    menu.addItem(item => item.setTitle("Edit node").onClick(() => this.editNode(card.querySelector(".pmm-title"), node)));
    menu.addItem(item => item.setTitle("Add child").onClick(() => this.createChildNode(node)));
    if (!this.summaryTargets.has(node)) {
      menu.addItem(item => item.setTitle("Add sibling above").onClick(() => this.addSibling(node, true)));
      menu.addItem(item => item.setTitle("Add sibling below").onClick(() => this.addSibling(node, false)));
    }
    if (this.hiddenCount(node) && !this.summaryTargets.has(node)) {
      const folded = this.collapsed.has(node.id || node.line);
      menu.addItem(item => item.setTitle(folded ? "Expand branch" : "Collapse branch").onClick(() => this.toggleFold(node)));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle("Add arrow to another node").onClick(() => this.chooseArrowTarget(node)));
    menu.addItem(item => item.setTitle("Insert table").onClick(async () => {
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
      } else if (this.selected.size < 2) {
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
    menu.addSeparator();
    menu.addItem(item => item.setTitle(node.children.length ? "Delete node and descendants" : "Delete node")
      .onClick(() => this.deleteNode(doc, node)));
    if (event) menu.showAtMouseEvent(event);
    else {
      const rect = card.getBoundingClientRect();
      menu.showAtPosition({ x: rect.right - 18, y: rect.bottom });
    }
  }

  removeArrow(relation) {
    return this.mutate(updated => updated.setRelations(ARROWS, updated.arrows.filter(entry =>
      entry.source !== relation.source || entry.target !== relation.target)));
  }

  chooseArrowTarget(node) {
    this.cancelDrag?.();
    this.arrowOrigin = node;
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
      drag.setAttribute("d", route(origin, destination));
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
      this.cancelDrag = null;
      this.drawDrag = null;
    };
  }

  saveArrow(doc, origin, destination) {
    void this.mutate(updated => {
      const source = updated.ensureId(this.nodeIn(updated, doc, origin));
      const target = updated.ensureId(this.nodeIn(updated, doc, destination));
      if (!updated.arrows.some(entry => entry.source === source && entry.target === target)) {
        updated.setRelations(ARROWS, [...updated.arrows, { source, target }]);
      }
    });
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
      if (editing) return;
      const current = sort();
      if (current?.col === col && current.direction === -1) this.tableSorts.delete(sortKey);
      else this.tableSorts.set(sortKey, { col, direction: current?.col === col ? -1 : 1 });
      updateSort();
    };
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
        cell.addEventListener("pure-mark-map-edit", begin);
        if (r === 0) {
          cell.addEventListener("click", event => {
            if (event.detail === 1 && !event.target.closest("a")) changeSort(c);
          });
          sortButtons[c] = this.button(td, "↕", () => changeSort(c), "Sort by column " + (c + 1));
          sortButtons[c].classList.add("pmm-sort");
        }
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

  arrowAnchor(node) {
    if (this.cards.has(node)) return this.cards.get(node);
    for (let parent = node?.parent; parent; parent = parent.parent) {
      const pill = this.foldAnchors.get(parent);
      if (pill) return pill;
    }
  }

  updateArrowHighlights() {
    for (const endpoint of this.canvas.querySelectorAll(".pmm-arrow-source, .pmm-arrow-target")) {
      endpoint.classList.remove("pmm-arrow-source", "pmm-arrow-target");
    }
    const focused = this.svg.querySelector(".pmm-arrow-hit:focus")?.dataset.arrow;
    for (const [key, { line, source, target }] of this.arrowPaths) {
      const active = key === this.hoveredArrow || key === this.selectedArrow || key === focused;
      line.classList.toggle("pmm-arrow-active", active);
      line.setAttribute("marker-end", "url(#" + this.markerId + (active ? "-active" : "") + ")");
      if (active) {
        source.classList.add("pmm-arrow-source");
        target.classList.add("pmm-arrow-target");
      }
    }
  }

  draw() {
    this.applyCamera();
    const focusedArrow = this.svg.querySelector(".pmm-arrow-hit:focus")?.dataset.arrow;
    this.hoveredArrow = null;
    this.arrowPaths.clear();
    this.svg.replaceChildren();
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
      this.path("pmm-branch-edge", curve(a.right, a.y, b.left, b.y));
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
    const arrows = this.showArrows ? this.doc?.arrows || [] : [];
    for (const relation of arrows) {
      const source = this.arrowAnchor(this.doc.resolve(relation.source));
      const target = this.arrowAnchor(this.doc.resolve(relation.target));
      if (!source || !target || source === target) continue;
      const d = route(this.box(source), this.box(target));
      const key = relation.source + " " + relation.target;
      const line = this.path("pmm-arrow", d, true);
      const hit = this.path("pmm-arrow-hit", d);
      this.arrowPaths.set(key, { line, hit, source, target });
      hit.dataset.arrow = key;
      hit.setAttribute("tabindex", "0");
      hit.setAttribute("aria-label", "Arrow " + relation.source + " to " + relation.target);
      hit.addEventListener("pointerenter", () => {
        this.hoveredArrow = key;
        this.updateArrowHighlights();
      });
      hit.addEventListener("pointerleave", () => {
        if (this.hoveredArrow === key) this.hoveredArrow = null;
        this.updateArrowHighlights();
      });
      hit.addEventListener("focus", () => this.updateArrowHighlights());
      hit.addEventListener("focusout", () => this.updateArrowHighlights());
      hit.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.selectedArrow = null;
          this.hoveredArrow = null;
          hit.blur();
          this.updateArrowHighlights();
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          event.stopPropagation();
          void this.removeArrow(relation);
        }
      });
      hit.addEventListener("click", () => {
        this.selectedArrow = key;
        hit.focus({ preventScroll: true });
        this.updateArrowHighlights();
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

module.exports = class PureMarkMap extends Plugin {
  onload() {
    this.registerView(VIEW, leaf => new MindMapView(leaf));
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
      await leaf.setViewState({ type: VIEW, state: { file: file.path }, active: true });
      await this.app.workspace.revealLeaf(leaf);
    } catch (error) {
      const message = error?.message || String(error);
      new Notice("PureMarkMap · " + message);
      console.error("PureMarkMap: " + (error?.stack || message));
    }
  }
};
