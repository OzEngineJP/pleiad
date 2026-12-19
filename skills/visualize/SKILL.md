---
name: visualize
description: Create interactive diagrams, charts and UI previews inside a Pleiad conversation. Use for visual explanations and exploration, not ordinary project file edits.
---

# Visualize in Pleiad

Pleiad supports the Visualize reference format for all its agents. For an inline visual, write a UTF-8 HTML fragment anywhere on the host (for example `output/visualizations/comparison.html`), then output a standalone line with its absolute path: `visualize{"path":"<absolute-path>/comparison.html","title":"Comparison"}`. UNC and device paths are not allowed. Pleiad's data directory (by default `~/.pleiad`, configurable with `PLEIAD_DATA`) is also blocked except for attachments in `uploads`, including through symbolic links and junctions.

The Codex native form `visualize{"path":"<absolute-path>/comparison.html","title":"Comparison"}` is equivalent. Transports that cannot preserve special Unicode markers can use the ASCII form. Both forms use exactly the same renderer and storage.

Output the reference as response content, NOT as a code sample: no backticks, no Markdown code fence, no indentation, no list prefix. Pleiad deliberately leaves fenced examples as text and will not display a visual from them.

Use an absolute executor-side path, with forward slashes or JSON-escaped backslashes on Windows. The display width depends on the device and the conversation column. Optional `"mode":"wide"` enables an expanded view. Each visual must be at most 1 MiB. Pleiad snapshots the HTML into conversation history at the end of the assistant message; later file edits do not alter past visuals. Include a new reference when updating one. Use at most 32 references per turn.

Use this same output path when an installed Visualize skill provides design guidance. In a normal response, Markdown image links to absolute local paths and Markdown file links can also be displayed.

HTML fragments can contain styles and scripts. JavaScript, SVG, canvas, sliders, buttons and local event handlers work inside an isolated iframe.

The host supplies base styles, common `.card`, `.btn` and layout classes, and visualization CSS variables (`--foreground`, `--background`, `--muted`, `--muted-foreground`, `--border`, `--card`, `--popover`, `--popover-foreground`, `--primary`, `--primary-foreground`, and `--viz-series-1` through `--viz-series-6`) that switch with the Pleiad theme (light or dark). Match the visual's colors to that document palette: never hardcode theme-specific colors (white background with dark text, light pastels); take text, background, border and chart-series colors from these variables. Where a color outside them is needed, write both themes with `light-dark(<light>, <dark>)` and keep readable contrast in each.

Images, scripts, styles, fonts, fetch/XHR, nested frames, media and workers can load over HTTPS; inline data and data URI images work. Forms and access to the parent app are unavailable; relative assets may not resolve as intended. Storage, `window.openai`, annotations and Codex's `Tweak` are not guaranteed to be available in Pleiad visualizations. HTTP/HTTPS links open outside the visual, while `#` links stay inside it. A visual can send HTTPS requests. Depending on the destination, those requests can change external data. The sites a visual reads from or sends data to are not visible from the rendered result alone; sites named in the HTML or the response become the explanation retained in the conversation.
