# Compare agents — design

Date: 2026-12-20. Roadmap: *Later (Part 1)* → **Compare agents** — ask several
agents the same question and diff the answers (`agentInvoke` fan-out).

## Intent

A user who keeps more than one agent (the `nimbus.agents` setting: a support
agent, a code agent, a terse one…) cannot tell which suits a question without
asking each in turn and comparing by eye. This command asks two to four agents
the same question at once and shows the answers side by side, with a diff of
any two.

## Goals

- *Compare Agents…* (`nimbus.compareAgents`, palette and the Agents view's
  title bar): a question, then two to four agents, then one gated send, then a
  read-only `Compare — <question>.md` tab with each answer under its agent.
- *Diff two answers* from that result: VS Code's diff view between two of the
  answers.

## Non-goals

- Streaming. The answers arrive whole (`agentInvoke`, `stream: false`); a
  per-agent stream into one tab is a later polish.
- Sessions or follow-ups: each answer is one-shot, no `sessionId`.
- Ranking or judging the answers with a model.
- Editor context (selection, file). The question is what the user types; a
  selection pre-fills the input box, and nothing else is attached.

## Anti-goals

- N modals for N agents. The pre-flight gate is asked **once**, for the one
  text that goes to every agent, and its preview names every agent.
- A failed or empty answer hiding the others: each agent's outcome is its own.
- A send through a connection other than the one the gate cleared.

## Design

### Picking

1. The question: an input box, pre-filled with a single-line-or-not editor
   selection when there is one (at most 4,000 characters, like Quick Ask's
   limit — the builder reuses the existing question validation).
2. The agents: a multi-select Quick Pick of the `nimbus.agents` setting's
   entries (label, `id` as description), plus *Default agent* (no `agent`
   option sent). Two to four must be chosen; fewer or more says so and stops.
   With fewer than two configured agents the pick still offers *Default agent*
   and the configured one, and an *Add an agent id…* item that takes an id typed
   into an input box (validated against `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`).

### Sending

- A new gate kind, `"compare"`: skippable (*Always send here*), its own skip
  key, because the text is what the user typed but goes to several agents.
  `EgressMeta.action` is *Compare Agents*, `inputs` lists the agents by label.
- A new entry point in `src/egress/gated-client.ts`,
  `gateRawFanOut(client, gate, kind)` returning
  `(input, agents, meta, progressTitle?) => Promise<FanOutResult[]>`: one
  `gate.check`, then `agentInvoke(input, { stream: false, agent?, timeoutMs:
  120_000 })` for every agent **in parallel**, each settled on its own
  (`{ agent, ok: true, value } | { agent, ok: false, error }`). It throws
  `EgressCancelled` when the preview is declined and calls nothing. It is the
  only new `.agentInvoke(` site, inside the file the choke-point test allows.
- The client is resolved after the preview clears (as the pre-mortem does), so
  a reconnect during the modal sends through the live one; none → not
  connected, nothing sent.
- A cancellable progress notification, *Asking N agents…*; cancel abandons the
  wait (the requests already sent run on) and says so.

### The tab

`Compare — <safeTitlePart(question)>.md`, read-only:

- the question as a fenced block;
- per agent, in the order picked: `## <label>` (escaped), then the reply as
  Markdown — exactly as Quick Ask shows a reply — or *No reply*, or *Failed:*
  plus a fixed sentence by error class (timeout, not connected, other; the
  Gateway's message is never shown or logged, since it may echo the prompt).
- the elapsed time of each.

After the tab opens, a non-blocking message offers *Diff Two Answers* when at
least two agents replied; it picks two (pre-chosen when exactly two replied)
and opens `vscode.diff` between two read-only virtual documents named after
the agents.

### Code

- `src/compare/`: pure `picks.ts` (agent items, the id validation, the 2–4
  rule), `render.ts` (the tab, error classes), `commands.ts` over injected deps
  (`CommandUi`, the gated fan-out, settings' agents, `openDiff`). No `vscode`.
- `src/egress/`: the `"compare"` kind in `preflight.ts`, `gate.ts`'s skippable
  set and `skip-store.ts`'s keys; `gateRawFanOut` in `gated-client.ts`.
- `extension.ts`: registration; the diff through the existing diff opener.

## Approaches considered

1. **One gate check, parallel non-streaming calls, one tab** (chosen).
2. **N Quick Asks, one per agent.** N modals and N tabs; nothing to diff.
3. **Streaming each agent into its own column (webview).** A new webview for a
   comparison is heavy; the diff view already exists.

## Left to the builder

Message wording beyond the sentences above, the elapsed-time format, and the
virtual-document scheme for the diff.
