# NotMindmap

> NotMindmap is not mindmap but markdown!

<a href="https://ko-fi.com/donaldwuid"><img src="assets/ko-fi.png" alt="Buy me a coffee on Ko-fi" height="36"></a>

Edit your Obsidian notes as mind maps on desktop and mobile. Your Markdown defines the node hierarchy through headings, lists, and content blocks, and the map renders that structure. Switch between views as you work, with every edit saved to the same Markdown file.

![One Markdown file and its mind map view, connected by the Mindmap Mode command](assets/demo.png)

Along with smooth everyday mind map editing, here’s what stands out.

## Standout features

- **Desktop and mobile.** Use keyboard shortcuts and drag-and-drop on desktop, or touch gestures and long-press menus on mobile. Move selected branches together to reorganize related ideas in one edit.
- **Editable tables.** Compare values while keeping the header and first column in view. Edit cells, drag rows and columns, and preview a sort before saving it to Markdown. Tables grow to fit modest overflow in either direction. On mobile, table cards fit within the map viewport width. Tables with substantial overflow can expand in place and return to their original size.

  ![Editable tables demo](assets/features/tables.gif)
- **Summaries.** Capture the takeaway from one or more branches, including their descendants. Select a summary and drag its range handles to adjust the covered sibling branches. A branch summary stays visible when the branch is folded.

  ![Summaries demo](assets/features/summaries.gif)
- **Labeled cross-links.** Explain how ideas in separate branches relate, with labels edited directly in the map. Each idea keeps its place in the Markdown hierarchy.

  ![Create a cross-link, then edit and save its label](assets/features/cross-links.gif)
- **Boundaries.** Group related nodes and label what they have in common. The boundary follows its member nodes as the map lays them out.

  ![Create a boundary, then edit and save its label](assets/features/boundaries.gif)
- **Node markers.** Mark ratings, priorities, progress, verification status, and numbered steps with prominent corner icons whose emoji stay directly in the Markdown text. Click an icon to replace or remove it.
  ![Add a node marker, replace it from the corner icon, and track progress](assets/features/markers.gif)
- **Tasks, Callouts, and code blocks.** Check off tasks, keep warnings and explanations in native Obsidian Callouts, and edit fenced code in place with whitespace preserved. All are stored directly in the note body.
- **Reference previews.** Read a linked note or passage beside the map, with a table of contents for navigating the reference.

  ![Reference previews demo](assets/features/reference-preview.gif)
- **Focus Selection.** Highlight one or more nodes and trace their paths to the root while the full map stays visible and editable. Compare ideas across branches with their surrounding context in view.

  ![Select two nodes and highlight their paths across branches](assets/features/focus-selection.gif)
- **Focus Reading.** Follow the document one node at a time with a moving spotlight. Use the arrows or WASD to navigate between nodes and continue across branches. Open links and expand the current table while reading. When you exit, the map stays where you left it. Click a lit ancestor to return to it. Use **Space** to keep reading a branch before moving to the next, and **Shift+Space** to revisit the last node you read. You can also listen with a compatible offline system voice. Use **Focus Branch** to view a single subtree.

  ![Follow the spotlight through the document and return to a lit ancestor](assets/features/focus.gif)

## Installation

Once listed, open **Settings → Community plugins → Browse**, search for **NotMindmap**, then select **Install** and **Enable**.

You can also copy `main.js`, `manifest.json`, and `styles.css` from the GitHub release into your vault's `.obsidian/plugins/notmindmap/` folder, then restart Obsidian and enable **NotMindmap**.

## Usage

Open a Markdown note (or copy [the demo note](Demo.md) into your vault), then choose **Mindmap Mode (by NotMindmap)** from the note menu or **NotMindmap: Mindmap Mode** from the command palette. Use the **Back to Markdown** button in the toolbar to switch back.

Use the toolbar to add a child or sibling, including while editing a node. New nodes follow the surrounding headings, paragraphs, or lists. Use the node menu to change a text node’s Markdown format. Adding a child to prose converts the parent to a list, with a temporary restore icon at the child’s lower-left edge that places the child below as another paragraph. On mobile, double-tap node text to edit or press and hold for more actions. Tap away to save an edit. Use the chevron next to **Expand all** to show a fixed number of levels. On mobile, the toolbar uses one row and fits as many control groups as space allows, with folding and search first. Find the remaining controls under **More**.

See [development and testing](tests/README.md) to build NotMindmap from a checkout and run its regression tests.

## Why I built it

AI can help draft a document. I still want to decide how the ideas fit together. Moving, grouping, and summarizing nodes by hand helps me understand the material and remember how I organized it.

I use NotMindmap regularly to organize my own project notes and ideas. That everyday use drives what I keep refining, from the feel of dragging a branch to how easily I can pick up where I left off after switching views.

## Support

If NotMindmap is useful to you, consider buying me a coffee. Your support helps me maintain and improve the project.

[Buy me a coffee](https://ko-fi.com/donaldwuid)
