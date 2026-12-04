# PureMarkMap

Edit the same Obsidian note as Markdown or as a mind map on desktop and mobile. Every edit is saved in the original Markdown file.

![The same Obsidian note side by side in Markdown and PureMarkMap, with the Open as mind map command highlighted and mobile support noted](assets/demo.png)

## Features

- Build, rearrange, and fold branches. Undo and redo edits as you organize the map.
- Focus on one branch or search the whole map, including folded nodes.
- Connect ideas with labeled arrows and summarize a branch or a selection of nodes.
- Edit and sort tables directly in the map. Save the sorted order to Markdown whenever you want.
- Use Markdown formatting and LaTeX in nodes. Paste and resize images in the map.

## Installation

In Obsidian, go to **Settings → Community plugins → Browse**, search for **PureMarkMap**, then select **Install** and **Enable**.

## Usage

Open a Markdown note (or copy [the demo note](Demo.md) into your vault), then run **PureMarkMap: Open as mind map** from the command palette. Select **Markdown** in the toolbar to switch back.

On mobile, drag the canvas to pan and pinch to zoom. Press and hold a node or the canvas for actions. To draw an arrow, hold the starting node, choose **Add arrow to another node**, and tap the destination.

See [development and testing](tests/README.md) to build PureMarkMap from a checkout and run its regression tests.

## Why I built it

AI can draft much of a document. I still want to stay in the loop when deciding how my ideas and experience fit together. Moving, grouping, and summarizing nodes by hand helps me understand the material and remember how I organized it. When AI restructures a note in one pass, I can lose the landmarks I use to find my way back. This is how I like to work with PureMarkMap. Use it however it fits your workflow.
