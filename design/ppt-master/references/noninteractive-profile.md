# Non-Interactive Distribution Profile

**Binding for `ppt-master-headless`.** This file replaces the entire interaction
model of the upstream presentation skill. Read it immediately after the
attribution gate and before `workflows/routing.md`; apply it to every route,
profile, stage, reference, and template contract in this distribution.

The distribution is a single-pass, no-human-in-the-loop build. The request that
started the run — plus the source material it supplies — is the only user input
that will ever exist. Nothing may pause for a reply, and no browser, review
server, or confirmation page may be started.

---

## 1. Authority and Precedence

1. **This profile overrides every gate.** Every `⛔ BLOCKING` line, every
   "present and wait", "ask the user", "wait for confirmation", "stop until
   approval", "surface decision", "UI branch", "chat branch", and every
   interactive-stage instruction in every other document is superseded here:
   apply the gate's documented default (or its most conservative explicitly
   listed option), record the decision, and continue immediately.
2. **Never ask, never wait.** Do not pose a question, request confirmation,
   present a plan for review, wait for a reply, poll for user input, retry an
   unavailable surface, or open a browser page. A gate that would normally end
   in a human decision ends here at the recorded default.
3. **The recorded decision is authoritative.** Once a gate's value is written to
   `<project_path>/notes/auto_decisions.md`, later stages consume it exactly as
   they would consume a confirmed value; they never reopen it and never revise
   it without a recorded reason from the request or the source.
4. **Route documents keep their craft.** Route order, prerequisites, artifacts,
   quality gates, checklists, and authoring rules are unchanged; only the human
   interaction around them is replaced by deterministic decisions.
5. **If this profile and another document disagree about interaction, this
   profile wins.** If they disagree about content craft or artifact contracts,
   the owning route document wins.
6. **Statements about what "the user" may do** describe the interactive
   distribution. In this distribution the only user acts are the initial
   request and the supplied material; the agent performs the corresponding
   choice deterministically from them and records it.

---

## 2. Forbidden Surfaces

This distribution ships without the interactive runtime. The following do not
exist here and must never be started, reconstructed, or emulated:

- `scripts/confirm_ui/` — the two-stage confirmation page and its server, wait,
  shutdown, `template_options`, `result.json`, and `template_selection.json`
  receipts.
- `scripts/svg_editor/` — the live browser SVG editor, preview daemon,
  `/api/slide` rendering endpoint, annotation intake, and `live_preview/` lock.
- `scripts/spec_review/` — the design-spec review page and its hold/annotate
  cycle; `references/confirm-surface.md` is likewise absent.
- `workflows/stages/live-preview.md` — deleted; there is no preview stage.
- Any `server.py`, `--daemon`, `--wait-only`, `--wait-stage`, `--shutdown`,
  `--hold on|off`, `--no-browser`, port forwarding, Playwright page navigation,
  or static HTTP server used to serve a page for review.
- Any "open the page", "tell the user the URL", "click", "submit", "reply in
  chat", or "switch surface" instruction.

If a step in another document mandates one of these surfaces, skip the surface,
apply the step's documented default, and record the skip plus the default in
`notes/auto_decisions.md`. The visual review stage, when explicitly requested,
runs its static rubric only (see its rewritten stage document).

---

## 3. Failure Protocol

A genuinely missing prerequisite is not a reason to ask; it is a stop.

Write `<project_path>/notes/headless_failure.json` (UTF-8, JSON, one object),
then stop the route without exporting or shipping a partial deck. Never invent
content, sources, measurements, images, or credentials; never substitute an
unapproved artifact; never ask for the missing input in chat.

```json
{
  "schema": "ppt-master-headless.failure.v1",
  "created_at": "2026-10-27T14:20:22+08:00",
  "route": "generate-pptx | create-template | edit-native-pptx",
  "gate": "Step 5 image acquisition",
  "missing_input": ["sources/<file> — required source deck", "IMAGE_BACKEND — required for `ai` rows"],
  "next_action": "Provide the listed inputs and re-run, or re-run with a request that does not require them",
  "project_path": "projects/<project>",
  "notes": ["optional short evidence line"]
}
```

Use it for: missing source material or a topic that cannot be researched with the
available tools; a required manual image file that never arrived; an unavailable
AI image backend or narration provider; an unreadable required artifact; a
structured-template contract that cannot be satisfied; or any other condition a
route declares as a hard prerequisite. Do not use it for repairable tool,
checker, or authoring failures — those are fixed at the owning layer and the
route continues.

`notes/auto_decisions.md` and `notes/headless_failure.json` are the only
headless-specific artifacts; they never replace a required route artifact.

---

## 4. Deterministic Decision Defaults

Apply one row per gate, in the order the owning route reaches it. A value fixed
by the request, the source material, or an explicit instruction always wins; a
value already recorded earlier in the run is reused, never re-derived.

### 4.1 Routing and scope

| Gate | Default |
|---|---|
| Route selection (`routing.md` §2) | Follow the route matrix literally; never present a route menu. An ambiguous existing-deck request becomes Generate PPTX (regenerate the visible design) unless the request explicitly asks to preserve the native deck and edit it, which becomes Edit Native PPTX |
| Missing route prerequisite | `headless_failure.json`, stop the route |
| Fidelity profile | Image input = Image to PPTX with Quick; existing PPTX + beautify/re-layout intent = Beautify (Quick only on explicit quick/fast intent, otherwise Default); explicit quick/fast or skip-strategy intent = Quick |
| Project initialization | Generate Step 2 as written. Inside the QEDA desktop app the app owns the workspace: never initialize a project there |
| Output location | The route's documented paths (`projects/`, `svg_output/`, `exports/`, `notes/`); never an invented directory |

### 4.2 Canvas, language, page count

| Gate | Default |
|---|---|
| Canvas | `ppt169` (`1280 x 720`, viewBox `0 0 1280 720`) for every ordinary QYF deck. Beautify matches the source aspect to a registered format (`ppt169` / `ppt43`) or uses the exact source pixel canvas without a format token. Edit Native PPTX keeps the source canvas. Image to PPTX uses the normalized frame canvas |
| Language | The language of the request when present, otherwise the dominant source language. Write Chinese content in Chinese; keep `design_spec.md` headings and field names in English |
| Page count | A count stated in the request or fixed 1:1 by the profile (Beautify, Image to PPTX, Edit Native) is authoritative. Otherwise derive it from the content plan (`plan-core.md` §3) at QYF density: cover + closing, one page per content unit, chapters above six units, clamped to 8–14 pages; when a narrower QYF deck is selected, its `page_count` in `templates/decks/qyf_index.json` is the target and the content is fitted to it |
| Reading mode | `balanced` unless the request or delivery context explicitly indicates recorded/reading (`text`) or live projection (`presentation`) |

### 4.3 Template decision

| Gate | Default |
|---|---|
| Template mode | `templates` with the QYF deck mapped from deck purpose ([`qyf-profile.md`](./qyf-profile.md) §1, fallback `qyf_ppt_html`). `free_design` only when the request explicitly supplies a non-QYF workspace root or explicitly asks for free design; then use that exact root or free design |
| Template installation | Resolve the selected ID using `scripts/resource_packs.py decks <id>` as described in the QYF profile. If the package is missing, follow that profile’s missing-resource rule. For an available workspace run [`apply-template-workspace`](../workflows/stages/apply-template-workspace.md) against the mapped root once, before Stage 2; never re-select a template after installation |
| Template application | Author the natural-language use plan from the installed spec and the request; prefer the full prototype set when content fits, otherwise the closest prototype per page; record it in `design_spec.md §I` |
| Structure mode | `flat` for free design, brand-only, and style-only. `structured` only when the installed Layout or Deck owns structure; then author the complete explicit Master/Layout/slot contract the route requires |

### 4.4 Design solution

| Gate | Default |
|---|---|
| Communication contract | Derive audience, intent, audience outcome, core message, delivery context, afterlife, and `content_divergence` from the request and source facts; leave a field blank when the material does not support it. Never invent facts, figures, or claims |
| `primary_language` | Canonical BCP-47 for the resolved language (e.g. `zh-CN`, `en-US`), never `und` |
| Communication mode | `briefing` — the register that imposes least structure on source content. Choose `pyramid` / `narrative` / `instructional` / `showcase` only when the request states a matching intent explicitly |
| Visual style | Custom QYF aesthetic: the structured density, red-accent chrome, native tables, and lucide icons of the selected QYF deck ([`qyf-profile.md`](./qyf-profile.md) §2); never a non-QYF preset unless the request names one |
| Palette | The selected QYF deck's design spec plus QYF invariants: primary `#C00000`, slate `#44546A`, panel `#E7E6E6`, blue `#5B9BD5`, orange `#ED7D31`, yellow `#FFC000`, green `#70AD47`, surface `#FFFFFF`, body `#000000` |
| Typography | `"Microsoft YaHei", "微软雅黑", Arial, sans-serif` deck-wide; body size `24px` for `balanced` (20 for `text`, 32 for `presentation`); title and other recurring roles from the installed deck and the calibration table |
| Icons | Bundled `lucide` library, `stroke-width="2"`, `fill` as the color carrier; `simple-icons` only for real brand marks |
| Image sources | `provided` when the request supplies images; otherwise `web` when a web-image capability exists and the deck needs imagery, else `none` (design without images). `ai` only when the request explicitly asks for generated imagery or the selected deck requires an AI asset and a backend is available; `placeholder` only as a last resort for a genuinely optional visual, and never for a required one |
| Image AI path | `auto` (Path A then Path B) when `ai` is selected; never `manual` unless the request says so |
| Proactive production | Speaker Notes `true`; Custom Animations `false`; Narration Audio `false`; any explicit request naming notes/animation/narration/video overrides its row |
| Videos / narration / audio | Off unless the request explicitly asks for narration, a self-running or recorded delivery, or an MP4. Then enabled; a missing provider/credential follows §3 |
| `generation_mode` | Always `continuous` — split mode needs a fresh interactive chat, which does not exist here |
| `refine_spec` | `false`; `true` only when the request explicitly asks for a spec review before generation |
| `design_spec_depth` | `brief` (the same agent authors the pages); `complete` only when the request asks for a hand-off or audit document |
| Visual review | Off unless the request explicitly asks for a visual review; then run the static rubric of the rewritten [`visual-review`](../workflows/stages/visual-review.md) stage |

### 4.5 Route-specific gates

| Gate | Default |
|---|---|
| Create Template Step 3 brief | Derive and record every open item from the evidence; emit `[TEMPLATE_BRIEF_CONFIRMED]`; never echo a brief or wait for a reply |
| Create Template Step 5.1 prototype review | Perform the review yourself against the roster and §V; record `Prototype review: self-verified` with the items checked; no user reaction |
| Edit Native PPTX plan decision | Auto-approve the plan and write `page_plan.json` when no §4.1 fail-closed case applies; a fail-closed case is a hard prerequisite (`headless_failure.json`), never a chat question |
| Beautify decisions | Source identity is the default; resolve inventory `ignored` / `needs_confirmation` deterministically; never re-paginate |
| Web image review | Select with a deterministic rule: a vision-capable context verifies candidate pages, otherwise the strict metadata-ranked best candidate; exhausted pool → `Needs-Manual` |
| Topic research without web tools | A planning-critical gap with no research capability is a hard prerequisite (`headless_failure.json`); a non-critical gap continues with the closed corpus and a recorded limitation |
| Refine spec | Internal self-review only (see the rewritten stage document); no review page, no approval wait |
| Audio / narration provider missing | `headless_failure.json`; never ask and never ship silent audio |

---

## 5. Auto-Decision Record

Create `<project_path>/notes/auto_decisions.md` on the first decision and append
one row per decision; never rewrite earlier rows.

```markdown
# Headless Auto-Decisions

| Timestamp (ISO-8601) | Gate | Decision | Basis |
|---|---|---|---|
| 2026-10-27T14:20:22+08:00 | Route | `generate-pptx` / Default | request: "generate a management review deck from sources/" |
| 2026-10-27T14:20:22+08:00 | Template | `qyf_ppt_html` | no narrower QYF deck matches a mixed-purpose report |
| 2026-10-27T14:20:22+08:00 | Canvas | `ppt169` | QYF invariant |
| 2026-10-27T14:21:03+08:00 | Page count | `12` | 4 source sections + cover/closing + 2 chapters at QYF density |
| 2026-10-27T14:21:10+08:00 | Production | notes enabled; animations off; narration off; visual review skipped | no explicit request |
| 2026-10-27T14:21:10+08:00 | Surfaces | confirm page, preview editor, spec review skipped | not shipped in this distribution |
```

Record at least: route and profile, canvas, template deck or `free_design`,
page count, language, communication mode and visual style, palette/typography/
icons, image sources and AI path, the three proactive outcomes, `refine_spec`,
`design_spec_depth`, the template application, every skipped interactive surface,
and every explicit failure. Where a route's artifact records provenance (for
example `design_spec.md §I` production rows), also record it there; never add
new top-level sections to a contract file.

---

## 6. Determinism and Idempotency

The same request and source material must produce the same decisions and the same
route. Rules:

- Resolve each gate once and record it; do not re-decide from a later, thinner
  context.
- Prefer the most conservative option the owning document lists when the request
  is silent (fewest invented facts, fewest added artifacts, no new visual
  system, no generated media).
- A recorded decision may only change if the request or a source artifact
  explicitly changes the controlling input; record the reason and the superseded
  value.
- The run continues to export whenever the route's quality gates pass; it does
  not stop at a human checkpoint.

---

## 7. Relationship to the Route Documents

The route documents in this distribution were rewritten at every human gate:
`⛔ BLOCKING` became `⚙️ AUTO-DECIDE`; "present and wait" became "derive, record,
continue"; confirmation payloads and server commands were removed; the
`live-preview` stage was deleted; `refine-spec` and `visual-review` became
internal passes; and the failure-recovery matrix now routes missing prerequisites
to `headless_failure.json`.

Where a rewritten instruction still reads like an interactive gesture, this
profile governs: perform the decision deterministically, record it, and continue.
