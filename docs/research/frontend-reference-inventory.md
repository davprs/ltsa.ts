# Supplied frontend reference inventory

- **Research for:** [ltsa.ts#9](https://github.com/davprs/ltsa.ts/issues/9)
- **Parent map:** [ltsa.ts#1](https://github.com/davprs/ltsa.ts/issues/1)
- **Evidence snapshot:** 2026-12-08
- **Status:** Inventory complete. These are design/content references, not evidence of an existing application stack.

## Source set

The supplied `/home/dcrisant/Documents/ltsa.ts/references` directory contains exactly four files:

1. `ltsa_web_design_system.md` — the “LTSA Web — Crisp Lab Paper” visual specification.
2. `ltsa.ts_overview_fsp_principles.html` — a static overview mockup.
3. `ltsa.ts_overview_fsp_principles (1).html` — a near-duplicate overview with a different FSP Principles call-to-action link.
4. `ltsa.ts_fsp_lts_concepts_guide.html` — a static FSP/LTS educational guide.

There are no package manifests, lockfiles, application TypeScript/JavaScript sources, build configurations, or browser tests. No Angular, Svelte, React, Vue, or other application framework version can be inferred.

## Reusable observed material

The design-system specification provides:

- light and dark color tokens, including diagnostics and local-save states (`ltsa_web_design_system.md`, lines 12–101);
- Space Grotesk, Geist, and Space Mono typography and scales (lines 103–196);
- a balanced three-pane workbench concept and a 4/8 px spacing grid (lines 198–211);
- opaque tonal surfaces, one-pixel outlines, minimal shadows, and no glassmorphism (lines 213–219);
- radii and motion tokens, including 220 ms trace transitions and `prefers-reduced-motion` guidance (lines 221–255);
- terminology for compilation, traces, exports, diagnostics, and local saves (lines 257–263).

The overview and guide contain reusable layout ideas, static component snippets, educational text, and candidate FSP examples. The guide covers action prefix/recursion, choice, `STOP`/`END`, sequential and parallel composition, guards, conditionals, labelling/relabeling/hiding, safety, progress, and deadlock (`ltsa.ts_fsp_lts_concepts_guide.html`, lines 239–396).

The two overview files differ at lines 264–267: one links to `../reference/FspConceptsGuide.html`; the other links to `../ide/LtsaIdeStudio.html`.

## Observed implementation limitations

- Every HTML file loads Tailwind through an **unversioned CDN URL** with runtime configuration (line 5 and following configuration). There is no compiled local stylesheet.
- Fonts and Material Symbols are hosted remotely (lines 150–151). The pages therefore lose their principal styling and icons without network access.
- There is no Monaco, CodeMirror, other editor, graph library, renderer-neutral graph document, Worker, JSON-RPC, or LSP implementation.
- There is no persistence code. “Local storage active” and automatic-persistence claims are static markup/copy, not observed behavior.
- There is no service worker, offline bundle, GitHub Pages workflow, base-path configuration, or Chrome acceptance suite.
- “Live language server,” trace animation, SVG/Graphviz DOT export, and example state counts are mockup claims, not verified functionality.
- The design specification lists component sticker sheets under `components/`, but those files were not supplied.
- The referenced `home/LtsaWebHomepage.html`, `ide/LtsaIdeStudio.html`, and `reference/FspConceptsGuide.html` targets do not exist at the supplied relative locations.
- Although the design specification requests reduced-motion behavior, the supplied HTML does not implement it.

## Consequence for the stack decision

The references support adopting a visual system, documentation drafts, and conceptual homepage/guide/workbench navigation. They do not select an application framework, editor, renderer, persistence library, Worker bundler, or deployment architecture.

Copying the HTML unchanged would conflict with offline/`file://` and deterministic-build requirements. Production implementation must compile styles locally, self-host fonts, replace remote icons, verify educational examples and claims, and add the actual engine, language, analysis, graph, persistence, and acceptance behavior.

The resulting decisions are recorded in [ADR 0006](../adr/0006-browser-runtime-and-frontend-stack.md).
