# Workbench workflow prototype

**Throwaway UI around a real engine.** This prototype answers issue #10: can a learner open a bundled example, edit and compile it, inspect a graph or verification witness, and save/reopen a personal copy without confusing it with the bundled source?

Run:

```sh
npm install
npm run prototype
```

Then open `prototype/workbench.html` directly in a browser. The generated file includes the TypeScript engine and application code, so it needs neither a web server nor Java. It makes no external requests and uses no frontend framework; this prototype does not decide issue #9.

## What to try

- Open each of the four compiler-checked examples from the homepage or model library.
- Edit FSP and observe the stale-graph state, then compile. Invalid source replaces the graph with a line/column diagnostic.
- Use original, minimized, and determinized graph views. Interactive layout pauses above 180 states, while DOT export and analysis still use the complete graph.
- Choose enabled actions to build a trace, or run safety/progress/livelock/FLTL analysis and load a witness onto the trace tape. Step, play, seek, or replay a cycle.
- Edit and save a bundled example. The original remains unchanged and a copy appears under **Local models**. Draft source and local models use the clearly named `ltsa-ts-workbench-prototype-v1` local-storage key.
- Import or export `.fsp`; export the complete LTS as DOT or the visible graph as SVG.
- Expand **Guided prototype walkthroughs** for deadlock inspection, invalid-source recovery, and local-copy persistence. Every walkthrough button dispatches the same real action as the corresponding free-play control.

The pure workflow reducer and domain examples are in `workbench.js`; `workbench.template.html` is the disposable visual shell. `build.mjs` only inlines those files and the browser engine bundle into the shareable HTML artifact.

## Feedback still needed

The prototype does not settle editor/LSP capabilities, frontend framework, production Worker ownership, final graph layout, responsive information architecture, or acceptance gates. It also is not a production persistence format. Those choices remain with issues #8, #9, and #11 after the workflow is evaluated.
