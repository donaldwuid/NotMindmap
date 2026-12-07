"use strict";

const ID = /^[a-zA-Z0-9-]+$/;
const ARROWS = "mindmap-arrows";
const SUMMARIES = "mindmap-summaries";
const BOUNDARIES = "mindmap-boundaries";
const LEGACY_BOUNDARIES = "mindmap-outlines";
const BLOCK_ID = /(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/;
const BLOCK_START = /^(?:[-+*]\s|\d+[.)]\s|#{1,6}\s|>|`{3,}|~{3,}|<!--|%%|\^|\$\$|(?:\*\s*){3,}$|(?:-\s*){3,}$|(?:_\s*){3,}$|\[[^\]]+\]:)/;

function cells(line) {
  const parts = [];
  let part = "";
  let slashes = 0;
  for (const char of line.trim()) {
    if (char === "|" && slashes % 2 === 0) {
      parts.push(part.trim());
      part = "";
    } else {
      part += char;
    }
    slashes = char === "\\" ? slashes + 1 : 0;
  }
  parts.push(part.trim());
  if (parts[0] === "") parts.shift();
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

function tableAt(lines, index, indent) {
  if (index + 1 >= lines.length || !lines[index].includes("|")) return;
  const header = cells(lines[index]);
  const rules = cells(lines[index + 1]);
  if (header.length === 0 || header.length !== rules.length ||
      !rules.every(rule => /^:?-+:?$/.test(rule))) return;
  const rows = [header];
  let end = index + 2;
  while (end < lines.length && lines[end].startsWith(indent) &&
      lines[end].trim().includes("|") && !/^ {0,3}(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|>|~~~|`{3,}|<!--|%%)/.test(lines[end].slice(indent.length))) {
    const row = cells(lines[end]);
    // Keep extra source cells so editing a neighbor cannot discard them.
    while (row.length < header.length) row.push("");
    rows.push(row);
    end++;
  }
  return { start: index, end, indent, rows, rules };
}

function readRelations(value, key) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(key + " must be a list property.");
  return value.map(item => {
    if (key === BOUNDARIES) {
      if (!item || typeof item.label !== "string" || /[\r\n]/.test(item.label) ||
          !Array.isArray(item.members) || !item.members.length ||
          item.members.some(id => typeof id !== "string" || !ID.test(id)) ||
          Object.keys(item).some(field => !["label", "members"].includes(field))) {
        throw new Error("Invalid boundary. Use a one-line label and a list of block IDs.");
      }
      return { label: item.label, members: [...new Set(item.members)] };
    }
    if (key === ARROWS && item && typeof item === "object" && !Array.isArray(item)) {
      if (typeof item.from !== "string" || !ID.test(item.from) ||
          typeof item.to !== "string" || !ID.test(item.to) ||
          typeof item.label !== "string" || !item.label.trim() || /[\r\n]/.test(item.label) ||
          Object.keys(item).some(field => !["from", "to", "label"].includes(field))) {
        throw new Error("Invalid arrow. Use from, to, and a one-line label.");
      }
      return { source: item.from, target: item.to, label: item.label };
    }
    const match = typeof item === "string" && /^(\[[a-zA-Z0-9-]+\]|[a-zA-Z0-9-]+(?:,\s*[a-zA-Z0-9-]+)*)\s*->\s*([a-zA-Z0-9-]+)$/.exec(item);
    if (!match) throw new Error(key + " contains an invalid relation. Use source -> target.");
    const singleMember = match[1].startsWith("[");
    const ids = singleMember ? [match[1].slice(1, -1)] : match[1].split(/,\s*/);
    if (singleMember || ids.length > 1) {
      if (key !== SUMMARIES) throw new Error(key + " accepts only one source per arrow.");
      return { members: ids, target: match[2] };
    }
    return { source: match[1], target: match[2] };
  });
}

class Document {
  constructor(source, parseYaml) {
    this.source = source;
    this.parseYaml = parseYaml;
    // Preserve the ending of every original line, including mixed CRLF/LF.
    this.segments = source.split(/(\r\n|\n|\r)/);
    this.lines = this.segments.filter((_, index) => index % 2 === 0);
    this.eol = this.segments[1] || "\n";
    this.offsets = [0];
    for (let i = 0; i < this.lines.length; i++) {
      this.offsets.push(this.offsets[i] + this.lines[i].length + (this.segments[i * 2 + 1]?.length || 0));
    }
    this.edits = [];
    this.nodes = [];
    this.roots = [];
    this.byId = new Map();
    this.duplicates = new Set();
    this.reservedIds = new Set(Array.from(source.matchAll(/(?:^|\s)\^([a-zA-Z0-9-]+)(?=\s|$)/g), match => match[1]));
    this.close = /^\uFEFF?---\s*$/.test(this.lines[0])
      ? this.lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line))
      : -1;
    this.frontmatterError = null;
    this.metadata = {};
    try {
      if (/^\uFEFF?---\s*$/.test(this.lines[0]) && this.close < 0) {
        throw new Error("The note is missing its closing frontmatter delimiter.");
      }
      if (this.close > 0) {
        this.metadata = parseYaml(this.lines.slice(1, this.close).join("\n")) || {};
        if (typeof this.metadata !== "object" || Array.isArray(this.metadata)) throw new Error("Frontmatter must be a YAML mapping.");
      }
      this.arrows = readRelations(this.metadata[ARROWS], ARROWS);
      this.summaries = readRelations(this.metadata[SUMMARIES], SUMMARIES);
      this.boundaries = [
        ...readRelations(this.metadata[BOUNDARIES], BOUNDARIES),
        ...readRelations(this.metadata[LEGACY_BOUNDARIES], BOUNDARIES),
      ];
    } catch (error) {
      this.frontmatterError = error;
      this.arrows = [];
      this.summaries = [];
      this.boundaries = [];
    }
    this.parse();
  }

  parse() {
    const headings = [];
    const items = [];
    let fence;
    let comment = "";
    let math = false;
    for (let index = this.close + 1; index < this.lines.length; index++) {
      const line = this.lines[index];
      const list = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)(.*)$/.exec(line);
      const atx = /^([ ]{0,3})(#{1,6})([ \t]+)(.*)$/.exec(line);
      const fenceLine = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (fenceLine && fenceLine[1][0] === fence[0] && fenceLine[1].length >= fence.length &&
            !fenceLine[2].trim()) fence = undefined;
        continue;
      }
      if (comment) {
        if (line.includes(comment)) comment = "";
        continue;
      }
      const trimmed = line.trimStart();
      if (math) {
        if (trimmed.trimEnd() === "$$") math = false;
        continue;
      }
      if (trimmed.trimEnd() === "$$") {
        math = true;
        continue;
      }
      if (trimmed.startsWith("<!--") || trimmed.startsWith("%%")) {
        const stop = trimmed.startsWith("<!--") ? "-->" : "%%";
        if (!trimmed.slice(trimmed.startsWith("<!--") ? 4 : 2).includes(stop)) comment = stop;
        continue;
      }
      if (fenceLine) {
        fence = fenceLine[1];
        continue;
      }
      const underline = !atx && !list && /^ {0,3}([=-])\1*[ \t]*$/.exec(this.lines[index + 1] || "");
      const setext = underline && /^([ ]{0,3})(\S.*)$/.exec(line);
      const heading = atx || (setext && !/^(?:>|\^|\$\$|\|)/.test(trimmed) &&
        !/^(?:\*\s*){3,}$|^(?:[-_]\s*){3,}$/.test(trimmed) &&
        [line, setext[1], "", "", setext[2]]);
      if (heading && !(items.length && width(heading[1]) >= items.at(-1).contentIndent)) {
        const level = atx ? atx[2].length : underline[1] === "=" ? 1 : 2;
        items.length = 0;
        while (headings.length && headings.at(-1).level >= level) headings.pop();
        const node = this.addNode(index, heading, headings.at(-1), level, !atx);
        headings.push(node);
        if (node.setext) index++;
        continue;
      }
      if (list) {
        const indent = width(list[1]);
        while (items.length && indent < items.at(-1).contentIndent) items.pop();
        if (!items.length && indent >= 4) continue;
        const node = this.addNode(index, list, items.at(-1) || headings.at(-1), 0);
        items.push(node);
        const listFence = /^(`{3,}|~{3,})/.exec(list[4]);
        if (listFence) fence = listFence[1];
        else index = this.readDetail(node, index + 1) - 1;
        continue;
      }
      if (!trimmed) continue;
      const indent = line.slice(0, line.length - trimmed.length);
      while (items.length && width(indent) < items.at(-1).contentIndent) items.pop();
      const table = tableAt(this.lines, index, indent);
      if (table) {
        const idLine = this.lines[table.end]?.trim() === "" ? table.end + 1 : table.end;
        const id = /^([ \t]*)\^([a-zA-Z0-9-]+)\s*$/.exec(this.lines[idLine] || "");
        const blockId = id && width(id[1]) === width(indent) ? id[2] : undefined;
        if (items.length && !blockId) {
          items.at(-1).tables.push(table);
          index = table.end - 1;
        } else {
          const node = this.addNode(index, [line, indent, "", "", "Table"], items.at(-1) || headings.at(-1),
            0, false, { tableId: blockId });
          node.tables.push(table);
          node.tableEnd = blockId ? idLine + 1 : table.end;
          node.tableIdLine = blockId ? idLine : undefined;
          index = node.tableEnd - 1;
        }
        continue;
      }
      const parent = items.at(-1) || headings.at(-1);
      const minimum = items.at(-1)?.contentIndent ?? 0;
      if (width(indent) >= minimum + 4 || BLOCK_START.test(trimmed)) continue;
      const end = this.proseEnd(index + 1, minimum);
      const details = this.lines.slice(index + 1, end).map(text => text.trimStart());
      const last = details.length ? details.at(-1) : trimmed;
      const id = BLOCK_ID.exec(last);
      if (details.length && id) details[details.length - 1] = last.slice(0, id.index);
      const node = this.addNode(index, [line, indent, "", "", trimmed], parent, 0, false, { end, id });
      node.detail = details;
      if (details.length) node.detailRange = [index + 1, end];
      index = end - 1;
    }
  }

  addNode(line, match, parent, level, setext = false, block = {}) {
    const [, indent, marker, space, raw] = match;
    const id = block.end ? block.id : BLOCK_ID.exec(raw);
    const end = id && (!block.end || block.end === line + 1) ? id.index : raw.length;
    const title = raw.slice(0, end);
    const closing = level && !setext ? /[ \t]+#+[ \t]*$/.exec(title)?.[0] || "" : "";
    const node = {
      line, parent, children: [], tables: [], indent, marker, space,
      heading: level > 0, level, setext, paragraphEnd: block.end, titleEnd: line + (setext ? 2 : 1),
      contentIndent: width(indent + marker + space),
      id: block.tableId ?? id?.[1], raw, text: title.slice(0, title.length - closing.length), closing, detail: [],
    };
    (parent ? parent.children : this.roots).push(node);
    this.nodes.push(node);
    if (node.id) {
      if (this.byId.has(node.id)) this.duplicates.add(node.id);
      else this.byId.set(node.id, node);
    }
    return node;
  }

  readDetail(node, start) {
    const end = this.proseEnd(start, node.contentIndent);
    node.detail = this.lines.slice(start, end).map(line => line.trimStart());
    if (end > start) node.detailRange = [start, end];
    return end === start ? node.titleEnd : end;
  }

  proseEnd(start, minimum) {
    let end = start;
    while (end < this.lines.length) {
      const line = this.lines[end];
      const trimmed = line.trimStart();
      const indent = line.slice(0, line.length - trimmed.length);
      if (!trimmed || width(indent) < minimum || BLOCK_START.test(trimmed) ||
          tableAt(this.lines, end, indent) ||
          /^ {0,3}(?:=+|-+)\s*$/.test(this.lines[end + 1] || "")) break;
      end++;
    }
    return end;
  }

  editorText(node) {
    return [node.text, ...node.detail].join("\n");
  }

  resolve(id) {
    return this.duplicates.has(id) ? undefined : this.byId.get(id);
  }

  replace(start, end, text) {
    this.edits.push({ start, end, text });
  }

  replaceWith(text) {
    this.edits = [{ start: 0, end: this.source.length, text }];
  }

  rename(node, text) {
    if (node.tableEnd) throw new Error("Edit the table cells directly.");
    const [first, ...detail] = text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
    if (!first.trim() || /(?:^|\s)\^[a-zA-Z0-9-]+\s*$/.test(first)) {
      throw new Error("Enter a title on the first line. Block IDs are managed separately.");
    }
    if (node.paragraphEnd) {
      const rows = [first, ...detail].map(line => line.trimStart());
      const draft = new Document(rows.join(this.eol), this.parseYaml);
      if (draft.nodes.length !== 1 || draft.nodes[0].paragraphEnd !== rows.length || draft.nodes[0].id) {
        throw new Error("Enter a single Markdown paragraph.");
      }
      if (node.id) rows[rows.length - 1] += " ^" + node.id;
      const last = node.paragraphEnd - 1;
      this.replace(this.offsets[node.line], this.offsets[last] + this.lines[last].length,
        rows.map(line => node.indent + line).join(this.eol));
      return;
    }
    const start = this.offsets[node.line] + node.indent.length + node.marker.length + node.space.length;
    if (first !== node.text) this.replace(start, start + node.text.length, first);
    if (JSON.stringify(detail) === JSON.stringify(node.detail)) return;
    if (detail.some(line => !line.trim() || BLOCK_START.test(line.trimStart()))) {
      throw new Error("Continuation lines support inline Markdown. Use Markdown view for paragraphs, lists, and code blocks.");
    }
    const indent = node.heading ? "" : " ".repeat(node.contentIndent);
    const body = detail.map(line => indent + line.trimStart());
    if (node.detailRange) {
      const [from, to] = node.detailRange;
      const suffix = this.offsets[to] < this.source.length || this.offsets[to] > this.offsets[to - 1] + this.lines[to - 1].length ? this.eol : "";
      this.replace(this.offsets[from], this.offsets[to], body.length ? body.join(this.eol) + suffix : "");
    } else if (body.length) {
      const blank = node.heading && this.lines[node.titleEnd]?.trim() === "" &&
        node.titleEnd + 1 < this.lines.length;
      const prefix = node.heading && !blank ? this.eol : "";
      const position = node.titleEnd + (blank ? 1 : 0);
      const after = node.heading && this.lines[position]?.trim() ? this.eol : "";
      const offset = this.offsets[position] ?? this.source.length;
      const boundary = offset && !/[\r\n]$/.test(this.source.slice(0, offset)) ? this.eol : "";
      const suffix = offset < this.source.length || /[\r\n]$/.test(this.source) ? this.eol : "";
      this.replace(offset, offset, boundary + prefix + body.join(this.eol) + after + suffix);
    }
  }

  newId() {
    let id;
    do {
      id = "nmm-" + Math.random().toString(36).slice(2, 10);
    } while (this.reservedIds.has(id));
    this.reservedIds.add(id);
    return id;
  }

  ensureId(node) {
    if (node.id) {
      if (this.duplicates.has(node.id)) throw new Error("Duplicate block ID: " + node.id);
      return node.id;
    }
    node.id = this.newId();
    if (node.tableEnd) {
      const after = this.lines[node.tableEnd]?.trim() ? this.eol : "";
      this.insertAt(node.tableEnd, this.eol + node.indent + "^" + node.id + after);
      return node.id;
    }
    const line = node.paragraphEnd ? node.paragraphEnd - 1 : node.line;
    const index = this.offsets[line] + this.lines[line].trimEnd().length;
    if (node.closing) throw new Error("Remove the closing heading markers in Markdown first.");
    this.replace(index, index, " ^" + node.id);
    return node.id;
  }

  setRelations(key, entries) {
    if (this.frontmatterError) throw this.frontmatterError;
    const lines = entries.length ? [key + ":", ...entries.map(({ source, members, target, label }) => {
      const ids = members || [source];
      if (!ids.length || !ids.every(id => typeof id === "string" && ID.test(id)) ||
          (key !== BOUNDARIES && !ID.test(target))) throw new Error("Invalid block ID.");
      if (key === BOUNDARIES) return "  - label: " + JSON.stringify(label) + this.eol +
        "    members: " + JSON.stringify(ids);
      if (key === ARROWS && label) return "  - " + JSON.stringify({ from: source, to: target, label });
      const left = members?.length === 1 ? "[" + members[0] + "]" : ids.join(", ");
      return '  - "' + left + " -> " + target + '"';
    })] : [];
    const body = lines.length ? lines.join(this.eol) + this.eol : "";
    if (this.close < 0) {
      if (body) {
        const start = this.source.startsWith("\uFEFF") ? 1 : 0;
        const delimiter = "---" + this.eol;
        const pending = this.edits.find(edit => edit.start === start && edit.end === start && edit.text.startsWith(delimiter));
        if (pending) pending.text = pending.text.slice(0, -delimiter.length) + body + delimiter;
        else this.replace(start, start, delimiter + body + delimiter);
      }
      return;
    }
    const positions = [];
    for (let i = 1; i < this.close; i++) {
      if (new RegExp("^" + key + "[ \\t]*:").test(this.lines[i])) positions.push(i);
    }
    if (positions.length > 1 || (!positions.length && Object.hasOwn(this.metadata, key))) {
      throw new Error("Convert " + key + " to a plain list property in Markdown.");
    }
    if (!positions.length) {
      if (body) this.replace(this.offsets[this.close], this.offsets[this.close], body);
      return;
    }
    const first = positions[0];
    let last = first + 1;
    const indent = /^([ \t]*)-\s+\S/.exec(this.lines[last] || "")?.[1].length;
    while (last < this.close && indent !== undefined) {
      const line = this.lines[last];
      if ((key === BOUNDARIES || key === LEGACY_BOUNDARIES) && line.trim() && line.search(/\S/) > indent) {
        last++;
        continue;
      }
      if (/^[ \t]*-\s+\S/.test(line) || (key === ARROWS && /^ +(?:from|to|label)\s*:/.test(line) &&
          line.search(/\S/) > indent)) {
        last++;
      } else break;
    }
    const existing = this.parseYaml(this.lines.slice(first, last).join("\n"));
    if (JSON.stringify(existing?.[key]) !== JSON.stringify(this.metadata[key])) {
      throw new Error("Convert " + key + " to a plain list property in Markdown.");
    }
    this.replace(this.offsets[first], this.offsets[last], body);
  }

  setBoundaries(boundaries) {
    this.setRelations(BOUNDARIES, boundaries);
    if (Object.hasOwn(this.metadata, LEGACY_BOUNDARIES)) this.setRelations(LEGACY_BOUNDARIES, []);
  }

  insertAt(line, text) {
    const offset = this.offsets[line];
    const prefix = offset > 0 && !/[\r\n]$/.test(this.source.slice(0, offset)) ? this.eol : "";
    const suffix = offset < this.source.length ? this.eol : "";
    this.replace(offset, offset, prefix + text + suffix);
    return Math.min(line, this.lines.length - 1) + (prefix ? 1 : 0);
  }

  childLine(node) {
    if (node.tableEnd) throw new Error("A table cannot contain child nodes.");
    if (node.paragraphEnd) throw new Error("A paragraph cannot contain child nodes. Add a sibling or use a list item for a branch.");
    const child = node.children[0];
    if (child) return child.line;
    if (node.heading) {
      return this.nodes.find(item => item.line > node.line)?.line ??
        (this.lines.at(-1) === "" ? this.lines.length - 1 : this.lines.length);
    }
    return this.listEnd(node);
  }

  addChild(node, text, id) {
    if (node.paragraphEnd) {
      // A Markdown list item can carry the prose and own a nested list.
      const indent = node.indent;
      const childIndent = " ".repeat(width(indent) + 2);
      const rows = [indent + "- " + node.text + (node.id ? " ^" + node.id : ""),
        ...node.detail.map(line => childIndent + line),
        childIndent + "- " + text + (id ? " ^" + id : "")];
      const last = node.paragraphEnd - 1;
      this.replace(this.offsets[node.line], this.offsets[last] + this.lines[last].length, rows.join(this.eol));
      return node.paragraphEnd;
    }
    const line = this.childLine(node);
    const indent = node.heading ? "" : " ".repeat(node.contentIndent);
    const separate = node.heading && this.lines[line - 1]?.trim();
    const first = node.children[0];
    const beforeBlock = first?.paragraphEnd || first?.tableEnd;
    return this.insertAt(line, (separate ? this.eol : "") +
      indent + "- " + text + (id ? " ^" + id : "") + (beforeBlock ? this.eol : "")) + (separate ? 1 : 0);
  }

  addSibling(node, before, text) {
    if (node.heading) {
      const next = this.nodes.find(item => item.line > node.line && item.heading && item.level <= node.level);
      const line = before ? node.line : next?.line ??
        (this.lines.at(-1) === "" ? this.lines.length - 1 : this.lines.length);
      const prefix = line > this.close + 1 && this.lines[line - 1]?.trim() ? this.eol : "";
      const suffix = this.lines[line]?.trim() ? this.eol : "";
      return this.insertAt(line, prefix + "#".repeat(node.level) + " " + text + suffix) + (prefix ? 1 : 0);
    } else {
      const line = before ? node.line : this.branchEnd(node);
      const marker = /^\d/.test(node.marker) ? "1" + node.marker.at(-1) : node.marker || "-";
      const standalone = node.paragraphEnd || node.tableEnd;
      const blank = standalone && !before ? this.eol : "";
      return this.insertAt(line, blank + node.indent + marker + " " + text +
        (standalone && before ? this.eol : "")) + (blank ? 1 : 0);
    }
  }

  addSummary(node, text) {
    if (node.paragraphEnd) throw new Error("Add a child before summarizing a paragraph.");
    const source = this.ensureId(node);
    if (this.summaries.some(entry => entry.source === source)) throw new Error("This branch already has a summary.");
    // Keep the summary readable as an ordinary first child in Markdown.
    const target = this.newId();
    this.addChild(node, text, target);
    this.setRelations(SUMMARIES, [...this.summaries, { source, target }]);
    return target;
  }

  addSelectionSummary(nodes, text) {
    const ordered = [...new Set(nodes)].sort((a, b) => a.line - b.line);
    if (!ordered.length) throw new Error("Select nodes first.");
    if (ordered.length === 1) return this.addSummary(ordered[0], text);
    const host = commonAncestor(ordered) || ordered.find(node => !node.paragraphEnd && !node.tableEnd);
    if (!host) throw new Error("Select a heading or list item to hold the summary.");
    const members = ordered.map(node => this.ensureId(node));
    if (this.summaries.some(entry => JSON.stringify(entry.members) === JSON.stringify(members))) {
      throw new Error("These nodes already have a summary.");
    }
    const target = this.newId();
    this.addChild(host, text, target);
    this.setRelations(SUMMARIES, [...this.summaries, { members, target }]);
    return target;
  }

  writeTable(table, rows, rules) {
    const line = row => table.indent + "| " + row.join(" | ") + " |";
    const content = [line(rows[0]), line(rules), ...rows.slice(1).map(line)].join(this.eol);
    this.replace(this.offsets[table.start], this.offsets[table.end - 1] + this.lines[table.end - 1].length, content);
  }

  reorderTableRows(table, order) {
    const start = table.start + 2;
    for (const [index, row] of order.entries()) {
      const line = start + index;
      const value = this.lines[start + row - 1];
      if (value !== this.lines[line]) this.replace(this.offsets[line], this.offsets[line] + this.lines[line].length, value);
    }
  }

  addTable(node) {
    if (node.paragraphEnd || node.tableEnd) throw new Error("Insert a table under a heading or in a list item.");
    const indent = node.heading ? "" : " ".repeat(node.contentIndent);
    const line = node.heading
      ? node.children.find(child => child.heading)?.line ?? Math.min(this.headingEnd(node),
        this.lines.at(-1) === "" ? this.lines.length - 1 : this.lines.length)
      : Math.max(node.detailRange?.[1] ?? node.titleEnd, ...node.tables.map(table => table.end));
    const rows = ["| Column 1 | Column 2 |", "| --- | --- |", "|  |  |"];
    const before = this.lines[line - 1]?.trim() ? this.eol : "";
    const after = this.lines[line]?.trim() ? this.eol : "";
    const first = this.insertAt(line, before + rows.map(row => indent + row).join(this.eol) + after);
    return node.heading ? first + (before ? 1 : 0) : node.line;
  }

  addEmbeds(node, links, text = this.editorText(node)) {
    this.rename(node, text.trimEnd() + "\n" + links.join("\n"));
  }

  imageEmbeds(node) {
    if (node.tableEnd) return [];
    const pattern = /`+[^\n]*?`+|\\[^\n]|!\[\[([^\]\n]+)\]\]|!\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))+\)/g;
    const lines = [node.line, ...node.detail.map((_, index) => node.detailRange[0] + index)];
    return lines.flatMap(line => {
      const start = line === node.line ? node.indent.length + node.marker.length + node.space.length : 0;
      const text = line === node.line ? node.text : this.lines[line];
      return [...text.matchAll(pattern)].filter(match => match[1] !== undefined || match[2] !== undefined)
        .map(match => {
          const label = match[1] ?? match[2];
          const prefix = match[1] === undefined ? 2 : 3;
          const offset = this.offsets[line] + start + match.index + prefix;
          return { offset, label };
        });
    });
  }

  resizeImage(node, index, width) {
    const embed = this.imageEmbeds(node)[index];
    if (!embed) throw new Error("The image has changed. Try again.");
    const label = embed.label.replace(/\|\d+(?:x\d+)?$/, "");
    this.replace(embed.offset, embed.offset + embed.label.length, label + "|" + width);
  }

  headingEnd(node) {
    return this.nodes.find(candidate => candidate.line > node.line && candidate.heading &&
      candidate.level <= node.level)?.line ?? this.lines.length;
  }

  branchEnd(node) {
    return node.heading ? this.headingEnd(node) : node.paragraphEnd ?? node.tableEnd ?? this.listEnd(node);
  }

  hasUnrepresentedContent(node) {
    return this.rangeHasUnrepresentedContent(node.line, this.branchEnd(node));
  }

  rangeHasUnrepresentedContent(start, end) {
    const represented = new Set();
    const mark = (first, stop) => {
      for (let line = first; line < stop; line++) represented.add(line);
    };
    for (const item of this.nodes) {
      if (item.line < start || item.line >= end) continue;
      mark(item.line, item.titleEnd);
      if (item.detailRange) mark(...item.detailRange);
      for (const table of item.tables) mark(table.start, table.end);
      if (item.tableIdLine !== undefined) mark(item.tableIdLine, item.tableIdLine + 1);
    }
    return this.lines.slice(start, end).some((line, index) => line.trim() && !represented.has(start + index));
  }

  deletionPlan(nodes) {
    const ranges = [];
    for (const node of [...nodes].sort((a, b) => a.line - b.line)) {
      const previous = ranges.at(-1);
      if (previous && node.line < previous[1]) continue;
      ranges.push([node.line, this.branchEnd(node)]);
    }
    const removed = this.nodes.filter(item => ranges.some(([start, end]) => item.line >= start && item.line < end));
    const hidden = ranges.some(([start, end]) => this.rangeHasUnrepresentedContent(start, end));
    return { ranges, removed, hidden };
  }

  deleteBranch(node) {
    this.deleteBranches(this.deletionPlan([node]));
  }

  deleteBranches({ ranges, removed: nodes }) {
    const removed = new Set(nodes.filter(item => item.id && !this.duplicates.has(item.id)).map(item => item.id));
    const arrows = this.arrows.filter(({ source, target }) => !removed.has(source) && !removed.has(target));
    const summaries = this.summaries.flatMap(entry => {
      if (removed.has(entry.source) || removed.has(entry.target)) return [];
      if (!entry.members) return [entry];
      const members = entry.members.filter(id => !removed.has(id));
      return members.length === entry.members.length ? [entry] : members.length ? [{ ...entry, members }] : [];
    });
    if (arrows.length !== this.arrows.length) this.setRelations(ARROWS, arrows);
    if (JSON.stringify(summaries) !== JSON.stringify(this.summaries)) this.setRelations(SUMMARIES, summaries);
    const boundaries = this.boundaries.map(({ label, members }) =>
      ({ label, members: members.filter(id => !removed.has(id)) })).filter(entry => entry.members.length);
    if (JSON.stringify(boundaries) !== JSON.stringify(this.boundaries)) this.setBoundaries(boundaries);
    for (const [start, end] of ranges) this.replace(this.offsets[start], this.offsets[end], "");
  }

  copyBranches({ ranges, removed }) {
    const ids = new Set(removed.map(node => node.id).filter(id => this.resolve(id)));
    return {
      branches: ranges.map(([start, end]) => ({
        rows: this.lines.slice(start, end),
        nodes: removed.filter(node => node.line >= start && node.line < end),
        start,
      })),
      arrows: this.arrows.filter(({ source, target }) => ids.has(source) && ids.has(target)),
      summaries: this.summaries.filter(({ source, members, target }) =>
        ids.has(target) && (members || [source]).every(id => ids.has(id))),
      boundaries: this.boundaries.filter(({ members }) => members.every(id => ids.has(id))),
    };
  }

  nodeRanges(node) {
    const ranges = [[node.line, node.paragraphEnd ?? node.tableEnd ?? node.titleEnd]];
    if (!node.paragraphEnd && node.detailRange) ranges.push(node.detailRange);
    if (!node.tableEnd) for (const table of node.tables) ranges.push([table.start, table.end]);
    return ranges.sort(([a], [b]) => a - b);
  }

  copySelection(nodes) {
    const removed = [...new Set(nodes)].sort((a, b) => a.line - b.line);
    const clipboard = this.copyBranches({ ranges: [], removed });
    const copies = new Map();
    for (const node of removed) {
      const parent = copies.get(node.parent);
      const branch = parent?.branch ?? { rows: [], nodes: [], start: 0 };
      if (!parent) clipboard.branches.push(branch);
      const line = branch.rows.length;
      const copy = { ...node, line, parent: parent?.node };
      branch.nodes.push(copy);
      copies.set(node, { branch, node: copy });
      for (const [start, end] of this.nodeRanges(node)) {
        if (start > node.titleEnd && branch.rows.at(-1)?.trim()) branch.rows.push("");
        if (node.paragraphEnd) copy.paragraphEnd = line + end - start;
        if (node.tableEnd) {
          copy.tableEnd = line + end - start;
          if (node.tableIdLine !== undefined) copy.tableIdLine = line + node.tableIdLine - start;
        }
        branch.rows.push(...this.lines.slice(start, end));
      }
    }
    return clipboard;
  }

  cutSelection(nodes) {
    const selected = new Set(nodes);
    const ranges = nodes.flatMap(node => this.nodeRanges(node));
    this.deleteBranches({ ranges, removed: nodes });
    const indentation = new Map();
    for (const node of nodes.filter(node => node.marker)) {
      const reduction = node.contentIndent - width(node.indent);
      for (let line = node.line + 1; line < this.listEnd(node); line++) {
        indentation.set(line, (indentation.get(line) ?? 0) + reduction);
      }
    }
    for (const [line, reduction] of indentation) {
      if (!this.lines[line].trim() || ranges.some(([start, end]) => line >= start && line < end)) continue;
      const indent = /^[ \t]*/.exec(this.lines[line])[0];
      this.replace(this.offsets[line], this.offsets[line] + indent.length, " ".repeat(Math.max(0, width(indent) - reduction)));
    }
    const draft = new Document(this.result(), this.parseYaml);
    const remaining = this.nodes.filter(node => !selected.has(node));
    const mapped = new Map();
    if (draft.nodes.length !== remaining.length || draft.nodes.some((node, i) => {
      const original = remaining[i];
      let parent = original.parent;
      while (selected.has(parent)) parent = parent.parent;
      mapped.set(original, node);
      return node.text !== original.text || node.id !== original.id || node.parent !== mapped.get(parent);
    })) throw new Error("Cut would change the remaining Markdown structure. Use Markdown view to cut this node.");
    return draft.nodes.findLast(node => node.line < nodes[0].line)?.line ?? draft.nodes[0]?.line;
  }

  pasteBranches(target, clipboard) {
    const destination = target.heading ? 0 : target.contentIndent;
    const ids = new Map();
    const rows = [];
    const expected = [];
    for (const branch of clipboard.branches) {
      const root = branch.nodes[0];
      const base = width(root.indent);
      const byLine = new Map(branch.nodes.map(node => [node.line, node]));
      const paragraphEnds = new Map(branch.nodes.filter(node => node.paragraphEnd && node.paragraphEnd > node.line + 1)
        .map(node => [node.paragraphEnd - 1, node]));
      const tableIds = new Map(branch.nodes.filter(node => node.tableIdLine !== undefined)
        .map(node => [node.tableIdLine, node]));
      const unreferencedTableEnds = new Map(branch.nodes.filter(node => node.tableEnd && !node.id &&
        (node !== root || !target.heading)).map(node => [node.tableEnd - 1, node]));
      const pasted = new Map();
      let headingIndent = 0;
      for (const [index, text] of branch.rows.entries()) {
        const line = branch.start + index;
        const node = byLine.get(line);
        if (!node && byLine.get(line - 1)?.setext) continue;
        if ((node?.paragraphEnd || node?.tableEnd) && rows.at(-1)?.trim()) rows.push("");
        if (node?.heading) {
          headingIndent = node === root ? 0 : pasted.get(node.parent).indent + 2;
        }
        let indent = destination + headingIndent;
        let value = text;
        if (node?.heading) {
          value = "- " + node.text;
        } else if (text.trim()) {
          const whitespace = /^[ \t]*/.exec(text)[0];
          indent += width(whitespace) - (root.heading ? 0 : base) + (root.heading ? 2 : 0);
          value = text.slice(whitespace.length);
        }
        if (node?.id) {
          const id = clipboard.cut && !this.reservedIds.has(node.id) ? node.id : this.newId();
          this.reservedIds.add(id);
          if (!ids.has(node.id)) ids.set(node.id, id);
          if (!node.tableEnd && (!node.paragraphEnd || node.paragraphEnd === node.line + 1)) {
            if (!node.heading) value = value.replace(/\s+\^[a-zA-Z0-9-]+\s*$/, "");
            value += " ^" + id;
          }
        }
        const paragraph = paragraphEnds.get(line);
        if (paragraph?.id && ids.has(paragraph.id)) value = value.replace(BLOCK_ID, " ^" + ids.get(paragraph.id));
        const tableWithId = tableIds.get(line);
        if (tableWithId) value = "^" + ids.get(tableWithId.id);
        if (node) {
          const entry = { row: rows.length, indent: indent - destination, parent: pasted.get(node.parent), text: node.text };
          pasted.set(node, entry);
          expected.push(entry);
        }
        rows.push(value.trim() ? " ".repeat(Math.max(0, indent)) + value : "");
        // Pasting under a list item requires a block ID to keep a table independent.
        const tableWithoutId = unreferencedTableEnds.get(line);
        if (tableWithoutId) rows.push("", " ".repeat(destination + pasted.get(tableWithoutId).indent) + "^" + this.newId());
      }
      while (rows.at(-1) === "") rows.pop();
      rows.push("");
    }
    const line = this.childLine(target);
    const firstRoot = clipboard.branches[0].nodes[0];
    const blank = this.lines[line - 1]?.trim() && (target.heading || firstRoot.paragraphEnd || firstRoot.tableEnd);
    const first = this.insertAt(line, (blank ? this.eol : "") + rows.join(this.eol)) + (blank ? 1 : 0);
    const draft = new Document(this.result(), this.parseYaml);
    const inserted = new Map(draft.nodes.map(node => [node.line, node]));
    const parent = inserted.get(target.line);
    const actual = draft.nodes.filter(node => node.line >= first && node.line < first + rows.length);
    if (actual.length !== expected.length || expected.some(entry => {
      const node = inserted.get(first + entry.row);
      return !node || node.text !== entry.text || node.parent !==
        (entry.parent ? inserted.get(first + entry.parent.row) : parent);
    })) throw new Error("The pasted branches could not be represented under this node.");
    const arrows = clipboard.arrows.map(({ source, target, label }) => ({ source: ids.get(source), target: ids.get(target), label }));
    const summaries = clipboard.summaries.map(entry => entry.members ?
      { members: entry.members.map(id => ids.get(id)), target: ids.get(entry.target) } :
      { source: ids.get(entry.source), target: ids.get(entry.target) });
    // Write properties after checking line offsets, since frontmatter can shift the inserted nodes.
    if (arrows.length) draft.setRelations(ARROWS, [...draft.arrows, ...arrows]);
    if (summaries.length) draft.setRelations(SUMMARIES, [...draft.summaries, ...summaries]);
    const boundaries = clipboard.boundaries.map(({ label, members }) => ({ label, members: members.map(id => ids.get(id)) }));
    if (boundaries.length) draft.setBoundaries([...draft.boundaries, ...boundaries]);
    const result = draft.result();
    const final = new Document(result, this.parseYaml);
    this.replaceWith(result);
    return first + final.close - draft.close;
  }

  listEnd(node) {
    let end = node.line + 1;
    while (end < this.lines.length) {
      if (!this.lines[end].trim()) {
        let next = end + 1;
        while (next < this.lines.length && !this.lines[next].trim()) next++;
        if (next === this.lines.length || width(/^[ \t]*/.exec(this.lines[next])[0]) < node.contentIndent) break;
      } else if (width(/^[ \t]*/.exec(this.lines[end])[0]) < node.contentIndent) {
        if (!BLOCK_START.test(this.lines[end].trimStart()) && !tableAt(this.lines, end, /^[ \t]*/.exec(this.lines[end])[0]) &&
            this.lines[end - 1].trim()) throw new Error("Indent the continuation lines in Markdown before moving this list item.");
        break;
      }
      end++;
    }
    return end;
  }

  moveSelection(roots, target, placement) {
    if (roots.length === 1) return [this.move(roots[0], target, placement)];
    if (this.edits.length) throw new Error("Move branches in a fresh Markdown draft.");
    const order = placement === "before" ? roots : [...roots].reverse();
    let draft = new Document(this.source, this.parseYaml);
    const byLine = new Map(draft.nodes.map(node => [node.line, node]));
    let currentTarget = byLine.get(target.line);
    const tracked = new Map(roots.map(node => [node, byLine.get(node.line)]));
    for (const root of order) {
      const moving = tracked.get(root);
      const resultLine = draft.move(moving, currentTarget, placement);
      const next = new Document(draft.result(), this.parseYaml);
      const moved = next.nodes.find(node => node.line === resultLine);
      // Single-branch validation guarantees the rest of the tree retains its structure.
      const follow = new Map([[moving, moved]]);
      const pairs = [[draft.roots, next.roots]];
      while (pairs.length) {
        const [before, after] = pairs.pop();
        const remaining = after.filter(node => node !== moved);
        let index = 0;
        for (const prior of before) {
          if (prior === moving) continue;
          const current = remaining[index++];
          follow.set(prior, current);
          pairs.push([prior.children, current.children]);
        }
      }
      for (const [original, node] of tracked) tracked.set(original, follow.get(node));
      currentTarget = follow.get(currentTarget);
      draft = next;
    }
    const moved = roots.map(node => tracked.get(node));
    const parent = placement === "child" ? currentTarget : currentTarget.parent;
    const siblings = parent?.children || draft.roots;
    const first = siblings.indexOf(moved[0]);
    if (first < 0 || moved.some((node, index) => siblings[first + index] !== node) ||
        (placement === "before" && siblings[first + moved.length] !== currentTarget) ||
        (placement === "after" && siblings[first - 1] !== currentTarget)) {
      throw new Error("This drop cannot keep the selected branches together in Markdown.");
    }
    this.replaceWith(draft.source);
    return moved.map(node => node.line);
  }

  move(node, target, placement = "child") {
    for (let parent = target; parent; parent = parent.parent) {
      if (parent === node) throw new Error("A node cannot be moved into its own branch.");
    }
    const siblings = parent => parent?.children || this.roots;
    const from = siblings(node.parent);
    const parent = placement === "child" ? target : target.parent;
    const to = siblings(parent);
    const expected = to.filter(item => item !== node);
    const promote = !node.heading && !node.paragraphEnd && !node.tableEnd && target.heading && placement !== "child";
    const index = placement === "child" ? (node.heading ? expected.findIndex(item => item.heading) : 0) :
      expected.indexOf(target) + (placement === "after" ? 1 : 0);
    expected.splice(index < 0 ? expected.length : index, 0, node);
    const edits = this.edits.length;
    try {
      const line = this.moveBranch(node, target, placement, promote);
      const draft = new Document(this.result(), this.parseYaml);
      const matches = (actual, original) => actual.length === original.length && actual.every((item, i) => {
        const prior = original[i];
        let children = prior === parent ? expected : prior.children === from ? from.filter(child => child !== node) : prior.children;
        if (prior === node && promote) {
          children = [...children, ...node.tables.map(table => ({
            line: table.start, text: "Table", tableEnd: table.end, heading: false, children: [],
          }))];
          if (node.detail.length) {
            const [text, ...detail] = node.detail;
            children.push({ line: node.detailRange[0], text, detail, paragraphEnd: true, heading: false, children: [] });
          }
          children.sort((left, right) => left.line - right.line);
        }
        return item.heading === (prior.heading || (prior === node && promote)) &&
          Boolean(item.paragraphEnd) === Boolean(prior.paragraphEnd) &&
          Boolean(item.tableEnd) === Boolean(prior.tableEnd) &&
          (item.id === prior.id || prior === node && node.tableEnd && !node.id) && item.text === prior.text &&
          (!prior.paragraphEnd || item.detail.join("\n") === prior.detail.join("\n")) &&
          (prior !== node || item.line === line) && matches(item.children, children);
      });
      const roots = to === this.roots ? expected : from === this.roots ? from.filter(item => item !== node) : this.roots;
      if (!matches(draft.roots, roots)) throw new Error("This drop would change the Markdown outline unexpectedly.");
      return line;
    } catch (error) {
      this.edits.length = edits;
      throw error;
    }
  }

  moveBranch(node, target, placement, promote) {
    const endOfHeading = item => Math.min(this.headingEnd(item),
      this.lines.at(-1) === "" ? this.lines.length - 1 : this.lines.length);
    if (node.heading) {
      if (!target.heading) throw new Error("Move heading branches next to other headings.");
      const end = endOfHeading(node);
      const widthChange = target.level - node.level + (placement === "child" ? 1 : 0);
      const headings = new Map(this.nodes.filter(item => item.heading && item.line >= node.line && item.line < end)
        .map(item => [item.line, item]));
      if ([...headings.values()].some(item => item.level + widthChange > 6)) throw new Error("This move would exceed six heading levels.");
      const destination = placement === "before" ? target.line : placement === "after" ? endOfHeading(target) :
        target.children.find(item => item.heading)?.line ?? endOfHeading(target);
      const rows = this.lines.slice(node.line, end).map((text, index) => {
        const heading = headings.get(node.line + index);
        if (headings.get(node.line + index - 1)?.setext && widthChange) return null;
        if (heading?.setext) return widthChange ? heading.indent + "#".repeat(heading.level + widthChange) +
          " " + text.slice(heading.indent.length) : text;
        return heading ? heading.indent + "#".repeat(heading.level + widthChange) +
          text.slice(heading.indent.length + heading.level) : text;
      }).filter(text => text !== null);
      return this.relocate(node.line, end, destination, rows, true);
    }
    const start = node.line;
    const end = this.branchEnd(node);
    const line = placement === "child" ? this.childLine(target) : placement === "before" ? target.line :
      target.heading ? endOfHeading(target) : this.branchEnd(target);
    const base = promote ? node.contentIndent : width(node.indent);
    const dest = target.heading ? 0 : placement === "child" ? target.contentIndent : width(target.indent);
    const moved = this.lines.slice(start + (promote ? 1 : 0), end).map(text => {
      if (!text.trim()) return text;
      const indent = /^[ \t]*/.exec(text)[0];
      return " ".repeat(dest + width(indent) - base) + text.slice(indent.length);
    });
    const parent = placement === "child" ? target : target.parent;
    if (node.tableEnd && !node.id && parent && !parent.heading) {
      moved.push("", " ".repeat(dest) + "^" + this.newId());
    }
    if (promote) {
      // A list after a heading belongs to it. Use a heading to persist an exact sibling position.
      if (node.detail.length) moved.unshift("");
      moved.unshift("#".repeat(target.level) + " " + node.raw);
    }
    if (line !== start && line !== end && this.lines[line]?.trim() &&
        (node.paragraphEnd || node.tableEnd || (placement === "before" && (target.paragraphEnd || target.tableEnd)) ||
          (placement === "child" && (target.children[0]?.paragraphEnd || target.children[0]?.tableEnd)))) moved.push("");
    return this.relocate(start, end, line, moved,
      target.heading || !!node.paragraphEnd || !!node.tableEnd || !!target.paragraphEnd || !!target.tableEnd);
  }

  relocate(start, end, line, rows, separate) {
    if (line > start && line < end) throw new Error("The destination overlaps the original branch.");
    if (line === start || line === end) {
      const hasEnding = this.offsets[end] > this.offsets[end - 1] + this.lines[end - 1].length;
      this.replace(this.offsets[start], this.offsets[end], rows.join(this.eol) + (hasEnding ? this.eol : ""));
      return start;
    } else {
      // The blank runs on both sides meet when the branch is removed. Keep
      // the larger gap instead of adding the two together.
      let before = start;
      while (before > this.close + 1 && !this.lines[before - 1].trim()) before--;
      let removalEnd = end;
      const limit = line > end ? line : this.lines.length;
      while (removalEnd < limit && removalEnd - end < start - before &&
          this.offsets[removalEnd] < this.source.length && !this.lines[removalEnd].trim()) removalEnd++;
      this.replace(this.offsets[start], this.offsets[removalEnd], "");
      const blank = separate && this.lines[line - 1]?.trim();
      const trailing = this.offsets[line] === this.source.length && /[\r\n]$/.test(this.source);
      const inserted = this.insertAt(line, (blank ? this.eol : "") + rows.join(this.eol) + (trailing ? this.eol : ""));
      return inserted + (blank ? 1 : 0) - (line > end ? removalEnd - start : 0);
    }
  }

  result() {
    let text = this.source;
    const edits = this.edits.slice().sort((a, b) => b.start - a.start || b.end - a.end);
    for (const edit of edits) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    return text;
  }
}

function width(indent) {
  let column = 0;
  for (const char of indent) column += char === "\t" ? 4 - column % 4 : 1;
  return column;
}

function cellText(value) {
  return value.replace(/[\r\n]+/g, " ").replace(/(\\*)\|/g, (_, slashes) =>
    slashes + (slashes.length % 2 === 0 ? "\\|" : "|")).trim();
}

function selectionRoots(nodes) {
  const selected = new Set(nodes);
  return [...selected].filter(node => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (selected.has(parent)) return false;
    }
    return true;
  }).sort((a, b) => a.line - b.line);
}

function commonAncestor(nodes) {
  if (!nodes.length) return;
  const ancestors = node => {
    const chain = [];
    for (let current = node; current; current = current.parent) chain.unshift(current);
    return chain;
  };
  const chains = nodes.map(ancestors);
  let common;
  for (const [index, node] of chains[0].entries()) {
    if (!chains.every(chain => chain[index] === node)) break;
    common = node;
  }
  return common;
}

function boundaryComponents(nodes) {
  const members = new Set(nodes);
  const roots = new Map();
  const components = new Map();
  const siblings = new Map();
  for (const node of [...members].sort((a, b) => a.line - b.line)) {
    const root = members.has(node.parent) ? roots.get(node.parent) : siblings.get(node.parent) ?? node;
    roots.set(node, root);
    siblings.set(node.parent, root);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(node);
  }
  return [...components.values()];
}

module.exports = { Document, ARROWS, SUMMARIES, BOUNDARIES, cellText, commonAncestor, boundaryComponents, selectionRoots };
