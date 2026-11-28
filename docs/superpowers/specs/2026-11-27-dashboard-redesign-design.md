# OpenTraderDaily dashboard redesign — design

## Intent
Make the dashboard feel like a designed trading terminal rather than a generated one, and make it faster to read at a glance, **without changing any functionality**. The old design stays recoverable from git.

## Goals
- New shell: left page rail + always-visible account strip + Ctrl K command palette.
- One coherent visual system (type scale, colour, spacing, components) applied to every page.
- Shorter pages: important things on the first screen; secondary panels collapsible.
- Pass `/unslop` over the result.

## Non-goals
- Choosing a new landing page (deferred to the next iteration — keep opening on Agents, today's "Desk").
- Any server/API change, new feature, or removed feature.

## Anti-goals (failure even if it "works")
- A control, endpoint call, confirmation step (RESET / PROTECTED / DISCARD), safety note or rule display goes missing.
- Times shown in anything but Vancouver time.
- Colour as the only carrier of meaning (status must keep text/icon).
- External fonts/CDNs (the page must work offline; only the optional TradingView widget loads remotely, on demand).

## Constraints
Vanilla HTML/CSS/JS ES modules in `dashboard/public/`, zero dependencies, `textContent`-only rendering of data, existing keyboard/ARIA behaviour kept or improved, `prefers-reduced-motion` respected, works at 1440 and 390 wide, vendored TradingView Lightweight Charts + attribution kept.

## Approaches considered
- A — restyle only (lowest risk; keeps the 2,500px Paper Desk scroll).
- B — restyle + within-page layout.
- C — new navigation (rail / command palette).
**Picked: B + C** (user: "a new design altogether is fine; we can pull the old one from git").

## Decided with the user
- **Frame A**: left rail with pages *Paper desk, Stock analysis, Agents (old Desk), Usage, Dev* (collapses to icons on narrow screens); top **account strip**: equity + total return, day P&L, positions used / max, TradingBot state (idle / running / next cycle time), market state in Vancouver time. Strip items link to their pages. On account halt or daily-loss-limit hit the strip becomes the alert.
- **Command palette (Ctrl K / ⌘K, also a visible button)** from C: symbols (open in Stock analysis), pages, actions — run TradingBot cycle now, ask TradingBot to analyze SYMBOL, run routine 1–5, toggle TradingBot on/off, open latest run. Excludes reset, dev merge/discard and anything trade-placing.

## Builder's calls (Claude's proposals, not user-approved specifics)
- Visual language via `/unslop`: derive direction from the product (a quiet, dense trading terminal): near-black neutrals, one warm accent for focus/primary only, green/red reserved for P&L/status, mono tabular numerals for all figures, sentence-case labels (no uppercase tracked labels), fewer pills/badges (plain text + small glyph), hairline dividers instead of nested cards, a real type scale, 4/8px spacing rhythm.
- Paper desk: first screen = equity curve + positions + today strip + TradingBot status/latest cycle; mission, rules, memory, trade log, reset in collapsible sections below/right.
- Agents: agent map compact on top, console as the main area, routines in a side column.
- Usage / Dev / Stock analysis: same system, layouts tightened.

## Verification
Every existing control reachable and working against the live API (test instance on :4799); zero console errors; screenshots at 1440 and 390; keyboard: rail, palette (open, filter, arrow, Enter, Esc), tabs/forms; diff review that no API call or confirmation was dropped.
