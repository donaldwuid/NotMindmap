"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { Document, boundaryComponents, selectionRoots } = require("../markdown");
const plain = source => new Document(source, JSON.parse);

test("turn prose into a list item only when adding its first child", () => {
  const source = "# Root\r\n\r\nFirst **line**.\r\nSecond line. ^body\r\n\r\n- Sibling\r\n";
  const doc = plain(source);
  assert.equal(doc.result(), source);
  const line = doc.addChild(doc.resolve("body"), "Child");
  const saved = plain(doc.result());
  assert.equal(doc.result(), "# Root\r\n\r\n- First **line**. ^body\r\n  Second line.\r\n  - Child\r\n\r\n- Sibling\r\n");
  assert.equal(saved.editorText(saved.resolve("body")), "First **line**.\nSecond line.");
  assert.equal(saved.resolve("body").children[0].line, line);
  assert.deepEqual(saved.roots[0].children.map(node => node.text), ["First **line**.", "Sibling"]);
  const eof = plain("Plain text");
  eof.addChild(eof.roots[0], "Child");
  assert.equal(eof.result(), "- Plain text\n  - Child");
});

test("merge selected siblings and split descendants under unrelated parents", () => {
  const doc = plain("# Root\n\n- Left\n  - Child\n- Right\n  - Another child\n- Third\n");
  const [root, left, child, right, other, third] = doc.nodes;
  assert.deepEqual(boundaryComponents([third, right, left]), [[left, right, third]]);
  assert.deepEqual(boundaryComponents([other, child, right, left]), [[left, child, right, other]]);
  assert.deepEqual(boundaryComponents([root, child, other]), [[root], [child], [other]]);
  assert.deepEqual(boundaryComponents(doc.nodes), [doc.nodes]);
});

test("move multiple branches in document order without adding block IDs", () => {
  const source = "# Root\n\n- A\n  - A1\n- Target\n  - Existing\n- B\n  - B1\n";
  for (const [placement, expected] of [
    ["before", ["A", "B", "Target"]],
    ["after", ["Target", "A", "B"]],
    ["child", ["Target"]],
  ]) {
    const doc = plain(source);
    const [root, a, a1, target, existing, b] = doc.nodes;
    const lines = doc.moveSelection(selectionRoots([b, a1, a]), target, placement);
    const saved = plain(doc.result());
    assert.deepEqual(saved.roots[0].children.map(node => node.text), expected);
    const moved = lines.map(line => saved.nodes.find(node => node.line === line));
    assert.deepEqual(moved.map(node => [node.text, node.children[0].text]), [["A", "A1"], ["B", "B1"]]);
    const savedTarget = saved.nodes.find(node => node.text === target.text);
    assert.deepEqual(savedTarget.children.map(node => node.text),
      placement === "child" ? ["A", "B", existing.text] : [existing.text]);
    assert.doesNotMatch(saved.source, /\^nmm-/);
  }
});

test("discard a multi-branch move if a later branch cannot be dropped", () => {
  const source = "# A\n\n## Target\n\n# B\n";
  const doc = plain(source);
  const [a, target, b] = doc.nodes;
  assert.throws(() => doc.moveSelection([a, b], target, "child"), /own branch/);
  assert.equal(doc.result(), source);
});

test("preserve existing block IDs and use nmm for new references", () => {
  const doc = plain("# Root\n\n- Existing ^custom-block\n- New\n");
  assert.equal(doc.ensureId(doc.resolve("custom-block")), "custom-block");
  const newId = doc.ensureId(doc.roots[0].children[1]);
  assert.match(newId, /^nmm-[a-z0-9]+$/);
  const saved = plain(doc.result());
  assert.equal(saved.resolve("custom-block").text, "Existing");
  assert.equal(saved.resolve(newId).text, "New");
});

test("show ordinary paragraphs in source order and move them between list items", () => {
  const source = "# Root\r\n\r\nIntro.\r\n\r\n- One\r\n\r\nFirst line.\r\nSecond line. ^body\r\n\r\n- Two\r\n- Three\r\n";
  const doc = plain(source);
  const root = doc.roots[0];
  assert.deepEqual(root.children.map(node => node.text), ["Intro.", "One", "First line.", "Two", "Three"]);
  const body = doc.resolve("body");
  assert.equal(doc.editorText(body), "First line.\nSecond line.");
  assert.equal(doc.result(), source);
  const line = doc.move(body, root.children.at(-1), "before");
  const edited = plain(doc.result());
  assert.equal(edited.resolve("body").line, line);
  assert.match(edited.source, /- Two\r\n\r\nFirst line\.\r\nSecond line\. \^body\r\n\r\n- Three/);
  edited.rename(edited.resolve("body"), "Revised.\nStill prose.");
  const revised = plain(edited.result());
  assert.equal(revised.editorText(revised.resolve("body")), "Revised.\nStill prose.");
});

test("show standalone tables after prose and keep list tables inside their item", () => {
  const source = "# Title\r\n\r\nBody.\r\n\r\n| Name |\r\n| --- |\r\n| Alpha |\r\n\r\n- Item\r\n\r\n  | Nested |\r\n  | --- |\r\n  | Beta |\r\n";
  const doc = plain(source);
  const [heading] = doc.roots;
  assert.deepEqual(heading.children.map(node => node.text), ["Body.", "Table", "Item"]);
  const [body, table, item] = heading.children;
  assert.equal(body.tables.length, 0);
  assert.equal(heading.tables.length, 0);
  assert.deepEqual(table.tables[0].rows, [["Name"], ["Alpha"]]);
  assert.deepEqual(item.tables[0].rows, [["Nested"], ["Beta"]]);
  assert.equal(doc.result(), source);
  assert.equal(doc.hasUnrepresentedContent(heading), false);
});

test("move and copy standalone table nodes without losing their rows or anchors", () => {
  const source = "# Section\n\nBody.\n\n| Name |\n| --- |\n| Alpha |\n\n- Target ^target\n";
  const doc = plain(source);
  const [heading] = doc.roots;
  const [, table, target] = heading.children;
  const line = doc.move(table, target);
  const moved = plain(doc.result());
  const nested = moved.nodes.find(node => node.line === line);
  assert.equal(nested.parent, moved.resolve("target"));
  assert.deepEqual(nested.tables[0].rows, table.tables[0].rows);
  assert.match(nested.id, /^nmm-/);
  assert.equal(moved.hasUnrepresentedContent(moved.roots[0]), false);

  const clipboard = moved.copyBranches(moved.deletionPlan([nested]));
  const destination = moved.pasteBranches(moved.roots[0], clipboard);
  const pasted = plain(moved.result());
  const copy = pasted.nodes.find(node => node.line === destination);
  assert.equal(copy.parent, pasted.roots[0]);
  assert.notEqual(copy.id, nested.id);
  assert.deepEqual(copy.tables[0].rows, table.tables[0].rows);

  const original = plain(source);
  const originalHeading = original.roots[0];
  const exported = original.copyBranches(original.deletionPlan([originalHeading]));
  original.pasteBranches(original.resolve("target"), exported);
  const reloaded = plain(original.result());
  const [branch] = reloaded.resolve("target").children;
  assert.deepEqual(branch.children.map(node => node.text), ["Body.", "Table", "Target"]);
  assert.deepEqual(branch.children[1].tables[0].rows, table.tables[0].rows);
});

test("keep a paragraph distinct when adding list nodes, moving it into a list, or copying it", () => {
  const source = "# Root\n\nIntro.\n\n- Target ^target\n  - Nested\n\nFirst line.\nSecond line. ^body\n";
  const doc = plain(source);
  doc.addChild(doc.roots[0], "New node");
  const updated = plain(doc.result());
  assert.deepEqual(updated.roots[0].children.map(node => node.text), ["New node", "Intro.", "Target", "First line."]);

  const destination = updated.move(updated.resolve("body"), updated.resolve("target"));
  const moved = plain(updated.result());
  const original = moved.resolve("body");
  assert.equal(original.line, destination);
  assert.equal(original.parent, moved.resolve("target"));
  assert.match(moved.source, /- Target \^target\n\n  First line\.\n  Second line\. \^body\n\n  - Nested/);

  const clipboard = moved.copyBranches(moved.deletionPlan([original]));
  const line = moved.pasteBranches(moved.roots[0], clipboard);
  const pasted = plain(moved.result());
  const copy = pasted.nodes.find(node => node.line === line);
  assert.equal(copy.parent, pasted.roots[0]);
  assert.notEqual(copy.id, original.id);
  assert.equal(pasted.editorText(copy), "First line.\nSecond line.");
  assert.equal(pasted.resolve("body").parent, pasted.resolve("target"));
});

test("repeatedly move paragraphs and list items past each other without growing blank lines", () => {
  const source = "# Root\r\n\r\n- First ^first\r\n\r\nBody. ^body\r\n\r\n- Second ^second\r\n- Third ^third\r\n\r\n\r\n## Keep spacing\r\n";
  const moves = [["body", "third", "before"], ["body", "second", "before"],
    ["third", "body", "before"], ["third", "second", "after"]];
  let text = source;
  for (let round = 0; round < 5; round++) {
    for (const [from, to, placement] of moves) {
      const doc = plain(text);
      doc.move(doc.resolve(from), doc.resolve(to), placement);
      text = doc.result();
      assert.doesNotMatch(text.slice(0, text.indexOf("## Keep spacing"))
        .replace(/\r\n\r\n\r\n$/, ""), /(?:\r\n){3}/);
      assert.ok(text.endsWith("\r\n\r\n\r\n## Keep spacing\r\n"));
    }
  }
});

test("keep code and display math out of the heading tree", () => {
  const source = "# Code\n\n````markdown\n- ````\n# Example\n````\n\n$$\n# Equation\n$$\n\n# Next\n";
  const doc = plain(source);
  assert.deepEqual(doc.nodes.map(node => node.text), ["Code", "Next"]);
  assert.equal(doc.result(), source);
  assert.equal(doc.hasUnrepresentedContent(doc.nodes[0]), true);
  doc.deleteBranch(doc.nodes[0]);
  assert.equal(doc.result(), "# Next\n");
});

test("parse and edit Setext headings without splitting their underlines", () => {
  const source = "Overview\r\n========\r\n\r\nDetails\r\n-------\r\n\r\nIntro.\r\n";
  const doc = plain(source);
  const [root, details] = doc.nodes;
  assert.equal(root.level, 1);
  assert.equal(details.level, 2);
  assert.equal(details.parent, root);
  assert.deepEqual(details.children.map(node => node.text), ["Intro."]);
  assert.equal(doc.hasUnrepresentedContent(root), false);
  assert.equal(doc.result(), source);
  doc.rename(details, "Renamed");
  doc.addTable(details);
  const updated = plain(doc.result());
  assert.equal(updated.nodes[1].text, "Renamed");
  assert.equal(updated.lines[updated.nodes[1].line + 1], "-------");
  assert.equal(updated.nodes[1].children.at(-1).tables.length, 1);

  const bare = plain("Overview\n========\n\nDetails\n-------\n");
  bare.rename(bare.nodes[1], "Details\nNew paragraph.");
  assert.equal(bare.result(), "Overview\n========\n\nDetails\n-------\n\nNew paragraph.\n");

  const moved = plain(source + "\r\n# Other\r\n\r\n## Nested\r\n");
  moved.move(moved.nodes[0], moved.nodes.find(node => node.text === "Nested"));
  const result = moved.result();
  assert.deepEqual(plain(result).nodes.map(node => [node.level, node.text]), [
    [1, "Other"], [2, "Nested"], [3, "Overview"], [4, "Details"], [0, "Intro."],
  ]);
  assert.match(result, /#### Details\r\n\r\nIntro\./);
});

test("move an ID-free branch with its descendants and retain CRLF", () => {
  const doc = plain("# Root\r\n\r\n- Alpha\r\n  - Nested\r\n- Beta\r\n- Gamma\r\n");
  const node = name => doc.nodes.find(item => item.text === name);
  const destination = doc.move(node("Alpha"), node("Gamma"), "after");
  const result = doc.result();
  assert.equal(result, "# Root\r\n\r\n- Beta\r\n- Gamma\r\n- Alpha\r\n  - Nested\r\n");
  assert.equal(plain(result).nodes.find(item => item.line === destination).text, "Alpha");
});

test("move a list branch to either side of a heading and preserve its Markdown content", () => {
  const source = "# Root\r\n\r\n## Markdown ^md\r\n\r\n- Move ^move\r\n  Detail.\r\n\r\n  | A |\r\n  | --- |\r\n  | A1 |\r\n\r\n  - Nested ^nested\r\n\r\n## Mind map ^map\r\n\r\n- Keep here\r\n";
  for (const placement of ["before", "after"]) {
    const doc = plain(source);
    const line = doc.move(doc.resolve("move"), doc.resolve("map"), placement);
    const result = doc.result();
    const updated = plain(result);
    const moved = updated.resolve("move");
    assert.deepEqual(updated.roots[0].children.map(node => node.id),
      placement === "before" ? ["md", "move", "map"] : ["md", "map", "move"]);
    assert.equal(moved.line, line);
    assert.equal(moved.level, 2);
    assert.deepEqual(moved.children.map(node => node.text), ["Detail.", "Table", "Nested"]);
    assert.equal(moved.children[1].tables.length, 1);
    assert.equal(updated.resolve("nested").parent, moved);
    assert.equal(updated.resolve("map").children[0].text, "Keep here");
    assert.ok(result.includes("## Move ^move\r\n\r\nDetail.\r\n\r\n| A |\r\n| --- |\r\n| A1 |\r\n\r\n- Nested ^nested"));
  }
});

test("nest a heading after the target's direct list items", () => {
  const doc = plain("# Target\n\n- Keep here\n\n# Move\n\n- Move too\n");
  const [target, , branch] = doc.nodes;
  const line = doc.move(branch, target);
  const result = doc.result();
  assert.equal(result, "# Target\n\n- Keep here\n\n## Move\n\n- Move too\n");
  const [root] = plain(result).roots;
  assert.deepEqual(root.children.map(node => node.text), ["Keep here", "Move"]);
  assert.equal(root.children[1].line, line);
  assert.equal(root.children[1].children[0].text, "Move too");
});

test("reorder data rows without changing the header, alignment, or cell spelling", () => {
  const original = "# Root\n\n- Table\n\n  | A | B |\n  | :--- | ---: |\n  | first  | x\\|y |\n  | second | z |\n\n- Next\n";
  const doc = plain(original);
  doc.reorderTableRows(doc.nodes[1].tables[0], [2, 1]);
  assert.equal(doc.result(), original.replace("  | first  | x\\|y |\n  | second | z |",
    "  | second | z |\n  | first  | x\\|y |"));
});

test("enumerate image embeds in source order and resize only the chosen image", () => {
  const doc = plain("# Root\n\n- Show `![[example.png]]` and ![[first.png|80x40]]\n  ![Second|120](second.png)\n");
  const node = doc.nodes[1];
  assert.deepEqual(doc.imageEmbeds(node).map(embed => embed.label), ["first.png|80x40", "Second|120"]);
  doc.resizeImage(node, 1, 160);
  assert.equal(doc.result(), "# Root\n\n- Show `![[example.png]]` and ![[first.png|80x40]]\n  ![Second|160](second.png)\n");
});
