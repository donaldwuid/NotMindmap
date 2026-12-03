---
tags: [pure-mark-map]
mindmap-arrows:
  - "pmm-markdown -> pmm-mind-map"
mindmap-summaries:
  - "pmm-mind-map -> pmm-view-summary"
---

# PureMarkMap

## Purpose

PureMarkMap lets you edit the same note as Markdown or as a mind map. Markdown is the source of truth.

| Question | Answer |
| --- | --- |
| What is stored in the note? | Lists define the tree. Block IDs and frontmatter record arrows and summaries. Tables and LaTeX live in the Markdown body. |

## Why I built it

- **AI can draft most of a document.** I still want to stay in the loop when deciding how ideas and lessons fit together.
- I prefer to edit the map myself. Grouping, moving, and summarizing ideas helps me understand them and remember how I got there.
- When AI rewrites the whole structure at once, I can lose the landmarks I used to make sense of it. Editing the map by hand is a practice I value. You can use the plugin however you like.

## Markdown ^pmm-markdown

- **A single editable file** holds the outline, content, and relationships.

## Mind map ^pmm-mind-map

- **Edit the outline.** Double-click a node, then press **Tab** for a child or **Enter** for a sibling.
- **Trace a relationship.** Hover the dashed arrow from **Markdown** to **Mind map** to highlight both endpoints.
- **Edit rich content.** Double-click a table cell to edit it, or click the **Example** sort button. **Apply sort to Markdown** saves the new order.

  | Example | Stored as |
  | --- | --- |
  | Table | Markdown rows |
  | Formula $E=mc^2$ | LaTeX math |
  | Emphasis | Markdown formatting |

- One note, two editing views ^pmm-view-summary
  - Fold **Mind map** to see the summary stay visible.
