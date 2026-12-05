# NotMindmap

> NotMindmap is not mindmap but markdown!

Edit your Obsidian notes as mind maps on desktop and mobile. Your Markdown defines the node hierarchy through headings, lists, and content blocks, and the map renders that structure. Switch between views as you work, with every edit saved to the same Markdown file.

![The same Obsidian note shown side by side as Markdown and as a NotMindmap mind map](assets/demo.png)

## Features

- **Boundaries.** Group related nodes and optionally label what they have in common. The boundary follows its member nodes as the map lays them out.
- **Summaries and labeled cross-links.** Capture the takeaway from a branch or a selection, and show how ideas in different branches relate. A branch summary stays visible when the branch is folded.
- **Reference previews.** Read a linked note or passage beside the map. Use the linked note's own table of contents to explore its context, then return to the branch you were reading. Each open map keeps its own preview.
- **Branch focus.** Set the rest of the map aside while reading a branch, then return to your previous view. Search also finds nodes inside folded branches.
- **Editable tables.** Compare values while keeping the header and first column in view as you scroll a large table. Edit cells, drag rows and columns, and preview a sort before saving it to Markdown.
- **Desktop and mobile.** Rearrange branches with drag-and-drop, use keyboard shortcuts on desktop, and edit Markdown formatting, LaTeX, and images in the map.

## Installation

Once listed, open **Settings → Community plugins → Browse**, search for **NotMindmap**, then select **Install** and **Enable**.

You can also copy `main.js`, `manifest.json`, and `styles.css` from the GitHub release into your vault's `.obsidian/plugins/notmindmap/` folder, then restart Obsidian and enable **NotMindmap**.

## Usage

Open a Markdown note (or copy [the demo note](Demo.md) into your vault), then run **NotMindmap: Enter mind map mode** from the command palette. Select **← Markdown** in the toolbar to switch back.

On mobile, press and hold a node or the canvas for actions.

See [development and testing](tests/README.md) to build NotMindmap from a checkout and run its regression tests.

## Why I built it

AI can help draft a document. I still want to decide how the ideas fit together. Moving, grouping, and summarizing nodes by hand helps me understand the material and remember how I organized it.

I use NotMindmap regularly to organize my own project notes and ideas. That everyday use drives what I keep refining, from the feel of dragging a branch to how easily I can pick up where I left off after switching views.
