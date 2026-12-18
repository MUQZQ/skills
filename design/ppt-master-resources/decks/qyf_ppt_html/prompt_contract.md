# QYF 2.0 Template Hard Constraints

These rules are mandatory for every deck whose selected template uses the QYF skill profile, including derived templates such as management reports, technical blueprints, client proposals, project reviews, product reviews, and knowledge sharing decks. The registry entry may change the content focus, but it must not change the QYF master visual system.

## Global Contract

- Canvas: every SVG page must use the 16:9 canvas `viewBox="0 0 1280 720"`.
- Primary theme color: `#C00000`. Do not replace the theme with an unrelated palette.
- Typography: use `"Microsoft YaHei", "微软雅黑", Arial, sans-serif` for Chinese text unless the copied template page already specifies a more exact stack.
- Build new pages by copying the closest page from the selected template preview deck first, then replace or adapt content inside that page structure.
- Do not start from a blank white page. Do not invent a new background, logo, title system, card language, or decorative system.
- Keep the visual density of the selected template. QYF pages are compact, structured, and suitable for internal business/technical reporting.

## Content Page Master Chrome

For normal content pages, preserve this shared chrome unless the user explicitly asks to edit the master:

- `qyf-master-bg`: `qyf_bg.png`, `x=0.07`, `y=0`, `width=1279.87`, `height=720`, `preserveAspectRatio="none"`, `opacity=0.5`.
- `qyf-master-bg-softener`: white overlay, `x=0`, `y=0`, `width=1280`, `height=720`, `fill="#FFFFFF"`, `opacity=0.5`.
- `qyf-master-redbar`: red title marker, `x=0.07`, `y=16.53`, `width=8`, `height=37.67`, `fill="#C00000"`.
- `qyf-master-title`: title text, `x=17.2`, `y=44.7`, `font-size=26.67`, bold, `fill="#C00000"`.
- `qyf-master-logo`: lower-right company mark, `x=1140.19`, `y=670.16`, `width=115.68`, `height=31.37`.

The title marker and title text must stay visually tight. Do not create a boxed title or move the title far away from the red marker unless the copied template page already uses that page type.

## Page-Type Rules

- Cover pages must reuse the QYF cover treatment: `qyf_bg.png` at `opacity=0.5`; `qyf_cover_ring.png` at `opacity=0.3`; preserve the mountain/wave visual language and confidentiality footer.
- TOC pages must reuse the QYF directory layout and restrained red accents.
- Chapter pages must reuse the horizontal red band structure from the chapter template page.
- Ending pages must reuse the QYF ending structure and company identity.
- Business architecture, technical architecture, process, roadmap, table, KPI, risk, and summary pages should adapt the matching component page from the preview deck rather than creating a new diagram style.

## Icon Rules

- Use the bundled `lucide` icon library for generic icons in QYF-derived decks. Do not hand-draw custom icon paths unless no bundled icon can reasonably express the concept.
- Reference icons with `<use data-icon="lucide/<icon-name>" .../>`; the runtime will embed them during SVG finalization and PPTX export.
- Use `fill="#C00000"` for primary/accent icons and `fill="#44546A"` or `fill="#666666"` for supporting icons. For stroke-style libraries, `fill` is still the canonical color carrier; do not write `stroke` as the only color.
- Keep `stroke-width="2"` unless a page needs a deliberately lighter or heavier icon weight. If changing weight, use one value deck-wide.
- Do not mix generic icons from `chunk-filled`, `tabler-filled`, `tabler-outline`, `lucide`, or `phosphor-duotone` in a QYF-derived deck. `simple-icons` is only allowed for real brand/product logos.
- Useful lucide names for QYF business/technical reports include: `chart-line`, `chart-bar`, `trending-up`, `server`, `database`, `cloud`, `cpu`, `workflow`, `layers`, `shield-check`, `circle-check`, `triangle-alert`, `users`, `building-2`, `file-text`, `presentation`, `settings`, `route`, `target`, `rocket`, `lightbulb`, `calendar-days`, `clipboard-check`.

## Editing Rules

- When editing an existing page, preserve all master elements unless the user's request targets them directly.
- When a selected SVG element id, `data-edit-target`, or `data-edit-annotation` marker is present, edit that exact element first.
- Keep existing backgrounds, footer marks, and company logos aligned to the copied template geometry.
- If a request conflicts with the master contract, keep the deck visually stable and mention the conflict in the Agent response.
