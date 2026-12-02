# Дизайн-промпт для MyNeuroTranslate

Промпт ниже рассчитан на дизайн-инструмент или дизайн-ориентированную LLM
(Figma AI, v0, Lovable, Claude, ChatGPT и т. п.). Приложите к промпту скриншоты
из этой папки: `popup-full-light.png`, `popup-empty-light.png`,
`popup-full-dark.png`, `options-light.png`.

---

## Prompt

You are a senior product designer with strong taste in compact, high-density
desktop tools, editorial typography, and accessible interaction design. Redesign
the browser extension **MyNeuroTranslate** end to end. The attached screenshots
show the current build: use them only as an inventory of features, states, and
content — **do not treat them as visual references**. The current UI is
functional but visually generic, cramped, and inconsistent. Start the visual
language from scratch.

### Product

MyNeuroTranslate translates web pages and arbitrary text in Chrome and Firefox.
It can show a page bilingually (original plus translation) or replace the
original text. It supports direct API providers (Anthropic, OpenAI, Gemini,
OpenRouter, Ollama, custom OpenAI-compatible) and local engines (Codex,
OpenCode) through a native bridge. Translation results are cached, spending is
tracked, and users can set daily/monthly limits. Interface languages: Russian
and English.

Audience: people who read foreign-language articles, documentation, forums, and
shops; technically comfortable users; privacy-conscious users who may run local
models. They use the extension in short, frequent bursts while browsing.

The product should feel like a calm, precise reading tool — not a chatbot, not a
generic SaaS dashboard, and not an AI demo. Desired qualities: trustworthy,
quiet, editorial, tactile, fast, and legible. The UI should disappear into the
reading task.

### Current product surfaces

1. **Popup** (380 px wide, the main surface).
   - Page-translation block: translate page / show original, display mode
     (bilingual / replace), retranslate, per-site rule (manual / always / never).
   - Text translation: target language select, settings icon, source textarea,
     detected language, Translate and Clear actions.
   - Translation result: language label, copy, swap languages, streaming
     progress, inline errors, bridge-install instructions, limit confirmation.
   - Footer: today's and this month's spending; warning state when over limit.
   - States: loading, no provider configured, ready/empty, translating, result,
     error, bridge missing, limit warning, page translation unavailable.
2. **Options page** (960–1200 px wide, sidebar + content).
   - Sections: Providers, Languages, Display, Sites, Glossary, Cache, Spending
     and limits, About, Get started.
   - Provider profile list and editor: preset, API address, key, model picker
     with search, effort, test connection, local bridge status.
   - Tables/forms for glossary, usage history, site rules, cache statistics.
3. **Onboarding** (5 steps): language, connection and model, display, limit,
   first translation.
4. **On-page indicator**: floating compact status pill over the page with
   progress, cost, done/error, retry, and show-original actions. Translated
   blocks are rendered inline in bilingual or replacement mode.

### Problems to solve

- The popup has no clear hierarchy: page translation, text translation, result,
  usage, and settings all compete at the same visual level.
- Controls use one visual language for different jobs. Segmented choices look
  like buttons, text actions look like pills, and primary/secondary actions are
  hard to distinguish.
- The page-translation card contains controls nested inside controls; it reads
  as a toolbar pile rather than a clear two-step flow.
- The result is visually weak and separated by a hairline; it should be the
  most readable element after translation.
- The 380 px canvas is cramped. Spacing, type scale, and control heights feel
  accidental rather than systematic.
- The options page looks like a generic admin form with large empty areas,
  weak section rhythm, and an unclear destructive-action treatment.
- Status communication (streaming, limits, bridge missing, permission revoked)
  is bolted on instead of integrated into the flow.
- The visual identity is generic: system font, sage accent, rounded boxes, no
  memorable typographic or spatial idea.

### Design goals

- Create a distinctive but restrained identity suitable for a reading tool.
  Consider an editorial/technical direction: strong type hierarchy, generous
  negative space, fine rules, a warm neutral surface, and one confident accent.
- Make the popup scannable in under two seconds: what page am I on, what will be
  translated, what is the primary action, and what is the result.
- Preserve the order: page translation first, then text translation, then
  result. Do not turn the popup into a tabbed dashboard unless you can prove it
  is faster for the two primary jobs.
- Design a coherent component system used consistently across popup, options,
  onboarding, and the on-page indicator.
- Make every state intentional: empty, loading, streaming, success, error,
  permission missing, limit exceeded.
- Keep Russian and English equally comfortable. Cyrillic must not look like an
  afterthought; test long labels and long model names.

### Hard constraints

- Popup width: 380 px (up to 400 px only if clearly justified). No horizontal
  scrolling. Vertical scrolling is acceptable, but primary actions must be
  visible without hunting.
- Options page: responsive between 960 and 1280 px; sidebar 180–220 px.
- Light and dark themes via `prefers-color-scheme`. Both must feel designed, not
  inverted.
- WebExtension environment: no remote fonts, no CDN assets, no external images.
  Use a system font stack or a locally bundled variable font. Icons must be
  inline SVG.
- WCAG AA: 4.5:1 for body text, 3:1 for large text and UI boundaries, visible
  keyboard focus, semantic contrast in disabled states, reduced-motion support.
- Desktop pointer first, but controls should remain comfortable at 32–36 px;
  primary buttons may be 40–44 px.
- Do not bake UI text into images. All labels must be real text so they can be
  localized.
- Keep the feature set. You may change layout, grouping, hierarchy, and visual
  treatment, but do not remove page translation, display modes, site rules,
  text translation, copy/swap, usage, or settings.

### Visual direction

Aim for a tool that feels crafted and slightly editorial:

- Typography: a clear display/body pairing or one excellent variable family.
  Use weight, size, and spacing rather than many colors. Consider tabular
  numerals for token counts and costs.
- Color: warm neutral canvas, crisp surface, one accent for primary action and
  focus, a separate calm informational tone, and a restrained danger tone.
  Avoid purple-blue AI gradients, glassmorphism, neon, and decorative blobs.
- Shape: pick a radius system and commit to it. Avoid everything being a pill.
  Use borders and rules to create structure; shadows only for true elevation
  such as modals and the floating indicator.
- Density: compact but breathable. Establish an 8 px spacing rhythm with 4 px
  half-steps. Align labels, controls, and result text to a clear grid.
- Motion: subtle, fast, purposeful. Streaming progress should feel alive but
  never distracting.

### Required deliverables

1. **One cohesive visual direction**, not a menu of unrelated styles. You may
   show two accent/type variations inside that direction.
2. **Design tokens**: color roles (light/dark), type scale, spacing scale,
   radii, border widths, elevation, focus ring, motion durations/easing.
3. **Component sheet** with variants and states: primary/secondary/ghost/danger
   buttons, icon button, select, textarea, segmented control, card, inline
   status, progress, modal, tabs, table, tooltip, toast.
4. **High-fidelity popup screens** at 380 px:
   - ready/empty with page translation available;
   - page translation active plus text translation result;
   - translating/streaming;
   - error and bridge-missing states;
   - limit confirmation;
   - no-provider state.
   Provide light and dark versions.
5. **Options page**: providers list/editor, one form-heavy section, one
   table-heavy section (usage or glossary). Show sidebar, content header,
   actions, empty state, and destructive confirmation.
6. **Onboarding**: one representative step and the step indicator.
7. **On-page indicator**: progress, done, error, and restore states at real size.
8. **Interaction notes**: hierarchy rationale, control behavior, keyboard/focus
   behavior, responsive rules, and what happens in each state.
9. If your tool exports code, output a self-contained HTML/CSS prototype using
   semantic markup and CSS custom properties. Do not introduce a UI framework or
   external dependencies.

### Quality bar

Before finishing, check:

- Is the primary action obvious in every state?
- Can a user tell page translation and text translation apart immediately?
- Does the result read better than the input chrome around it?
- Are all controls visually distinct by role, not just by label?
- Do light and dark themes have equal craft?
- Do long Russian strings, long model names, and long translations still work?
- Are errors, progress, limits, and permission states integrated rather than
  appended?
- Does the options page feel like the same product as the popup?
- Would this look credible next to Linear, Arc, Readwise, or a well-designed
  documentation tool — without copying them?

Return the design as a clear, presentable case: direction and rationale first,
then tokens, components, screens, and implementation notes.

---

## Что приложить к промпту

- `docs/design-review/popup-full-light.png` — основной экран с активным
  переводом страницы и результатом перевода текста.
- `docs/design-review/popup-empty-light.png` — пустое состояние.
- `docs/design-review/popup-full-dark.png` — тёмная тема.
- `docs/design-review/options-light.png` — страница настроек.
- `docs/design-review/options-dark.png` — настройки в тёмной теме.
