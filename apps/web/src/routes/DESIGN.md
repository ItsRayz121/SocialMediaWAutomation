---
version: alpha
name: Quilark landing
description: The signed-out home page (`/`, Landing.tsx + styles/landing.css). Calm, plain and exact, like the app itself.
colors:
  paper: "#f4f6f3"
  surface: "#fff"
  surface-2: "#eaeee9"
  ink: "#18201d"
  ink-2: "#4a5550"
  ink-3: "#5e6863"
  line: "#dde2de"
  pine: "#1e6b55"
  pine-ink: "#fff"
  pine-hover: "#175643"
  pine-soft: "#dcebe5"
  mark: "#f3e66a"
  danger: "#b3261e"
typography:
  display:
    fontFamily: Schibsted Grotesk Variable
    fontSize: 64px        # hero h1 at 1440, measured; clamp() down on phones
    fontWeight: 700
    lineHeight: 1.02
    letterSpacing: -0.035em
  heading:
    fontFamily: Schibsted Grotesk Variable
    fontSize: 40px        # .lp-h2 = clamp(1.75rem, 3.2vw, 2.5rem)
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: -0.025em
  body:
    fontFamily: Schibsted Grotesk Variable
    fontSize: 18px        # hero sub; section ledes 17px
    fontWeight: 400
    lineHeight: 1.6
rounded:
  mark: 2px
  card: 20px
  window: 24px
  pill: 999px
spacing:
  page-max: 1120px
  gutter: 20px
  section-phone: 56px
motion:
  soft:
    duration: 500-1000ms
    timingFunction: cubic-bezier(.16, 1, .3, 1)
  reveal:
    duration: 800ms
    timingFunction: cubic-bezier(.22, 1, .28, 1)
components:
  button-primary:
    backgroundColor: "{colors.pine}"
    textColor: "{colors.pine-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.pill}"
  button-quiet:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
---

# Quilark landing

## Overview
For people who post news to their social accounts and don't want the posts to sound machine-written.
The page shows the product doing its one job, not a list of features: in the hero, a draft's slop
score drops from 58 to 0 as the flagged phrases get struck out. Then a Telegram card asks for
approval. Everything else (three steps, the networks table, questions, closing call) backs that one moment.

## Colors
The app's own tokens, so the page looks like the product it sells. **Pine** is the only accent. It
marks the one action ("Create a free account"), the tab that's on, and the networks-table column you
need nothing for. **Mark** (yellow) is kept for flagged phrases and the hero's highlight stroke, never
for buttons. Findings that are fixed turn **ink-3** (no opacity, so they still pass AA).

## Typography
One family, Schibsted Grotesk (variable, self-hosted). Headings are bold with tight tracking and are
balanced (`text-wrap: balance`); body text is pretty-wrapped. The font has `›` but no `→`, so arrows
in copy are written as `›`.

## Layout
Max width 1120px with a 20px gutter. Sections are centred and stacked. On phones they pad 56px (the
closing call 72px). The phone isn't the desktop stacked: finding hints are hidden, the networks
table collapses to one line per network, and the Telegram card sits below the window, not on it.

## Elevation & Depth
Mostly flat. Two raised objects: the app window (soft long shadow) and the Telegram card (a solid
panel with its own shadow). The header gets a hairline and a small shadow once the page scrolls
under it.

## Shapes
Pills for every button and the tab switch, 24px for the window, 20px for boxes such as the networks
table, 2px for text marks.

## Motion & Micro-interaction
- **Hero:** the title's words tip in, the sub and buttons unblur, the window drops in, the highlight
  stroke draws, the slop score rolls down as phrases are struck, and the Telegram card rises.
- **Replay:** a button runs the hero again.
- **Sections:** each reveals once (rise and unblur, 800ms, staggered 100ms).
- **Buttons:** press to 0.98.
- **Reduced motion:** every reveal and animation is turned off and the end state is shown.
- **Never:** nothing loops.

## Voice & Content Strategy
Short and plain: one idea per line, a bold lead on each point. Use real network names and the real
limits ("Posts within 5 min."). Never promise what the app doesn't do. Explanations live in `/help`,
not on this page.

## Components
- `.lp-btn-go`: the one primary action.
- `.lp-btn-quiet`: every other button.
- The topbar shows Sign in only (the primary action is in the hero).
- Accordion questions (`details`).
- The networks table, with a lit "nothing needed" column from 680px up.

## Do's and Don'ts
- Do keep exactly one pine button per screen.
- Do keep the demo's text real. Its phrases are ones the slop lint truly flags.
- Don't add a second accent colour, gradients or glows.
- Don't use `→` (the font lacks it) or put long explanations on this page.
- Don't let the Telegram card cover the window on any width.

## Second pass (2026-12-20)
Each section is now its library part set in with stir's take.mjs and dressed with the app's tokens, under a `.scope-*`
wrapper in `styles/landing.css` (the hero window's own UI lives in `styles/landing-demo.css`). Header: frosted 72 px bar
with a burger and full-screen menu on phones (ref-256 #1). Questions: an accessible accordion, a small label as the
section title, ruled paper behind it on wide screens (ref-256 #4). Footer: brand blurb, three link columns, a legal row and
a line pointing to GitHub Issues (ref-257 #7). Titles: Schibsted Grotesk 600, reading text 400 in grey (ref-337 #18).
