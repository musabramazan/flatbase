---
name: "Flatbase Data Studio — Design System"
description: "Industrial Swiss-grid developer design system pairing stark monochrome tonal surface layering, generous whitespace, and a single surgical red accent with restrained dot-matrix telemetry."
---

## Overview

Flatbase Data Studio is a developer-focused Backend-as-a-Service (BaaS) and headless CMS running on Cloudflare Workers, D1 (SQLite), and R2. Its interface is engineered for daily schema inspection, record editing, and edge telemetry—calm, legible, and high-signal without enterprise SaaS clutter.

The visual language adapts Nothing OS hardware minimalism to a precision developer workbench: a quiet tonal surface ladder, generous whitespace, tactile mechanical controls, monospace data readouts, and restrained dot-matrix display numerals reserved strictly for high-level telemetry and section headers. A single surgical crimson accent (`#D71921`) marks live state, active focus, and primary hardware-inspired triggers.

## Colors

The palette pairs pure achromatic slate-graphite neutrals with a single surgical crimson accent (`#D71921`). Both a signature dark theme (default for the workbench) and a crisp light theme are defined with WCAG AA (>= 4.5:1) foreground contrast on every surface pair.

- **Surgical Accent (`accent` / `primary-container`):** `#D71921` is reserved for live telemetry LEDs, active navigation markers, and primary hardware CTAs. Never use it for decorative backgrounds or large fills.
- **Monochrome Surfaces:** Dark mode uses deep graphite layers (`#0D0E15` → `#12131A` → `#1A1B22` → `#1E1F26` → `#292931`), avoiding pure `#000000` halation. Light mode uses crisp off-white and cool paper steps (`#FFFFFF` → `#FBF8FF` → `#F4F2FD` → `#EEEDF7`).
- **Semantic Status:** `success`, `warning`, and `error` communicate worker health, D1 query status, and R2 sync state only—always paired with a text label or icon.

```yaml
colors:
  accent: "#D71921"
  light:
    primary: "#AE0012"
    on-primary: "#FFFFFF"
    primary-container: "#D71921"
    on-primary-container: "#FFECEA"
    secondary: "#A93530"
    on-secondary: "#FFFFFF"
    secondary-container: "#FD7368"
    on-secondary-container: "#6F080C"
    tertiary: "#00598D"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#0072B3"
    on-tertiary-container: "#E7F1FF"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FBF8FF"
    on-background: "#1A1B22"
    surface: "#FBF8FF"
    surface-dim: "#DAD9E3"
    surface-bright: "#FBF8FF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F4F2FD"
    surface-container: "#EEEDF7"
    surface-container-high: "#E8E7F1"
    surface-container-highest: "#E3E1EC"
    on-surface: "#1A1B22"
    surface-variant: "#E3E1EC"
    on-surface-variant: "#46464E"
    outline: "#76767F"
    outline-variant: "#C6C5CF"
    inverse-surface: "#2F3038"
    inverse-on-surface: "#F1EFFA"
    inverse-primary: "#FFB4AC"
    shadow: "#000000"
    scrim: "#000000"
    success: "#006E2F"
    on-success: "#FFFFFF"
    success-container: "#6BFF8F"
    on-success-container: "#002109"
    warning: "#855300"
    on-warning: "#FFFFFF"
    warning-container: "#FFDDB8"
    on-warning-container: "#2A1700"
  dark:
    primary: "#FFB4AC"
    on-primary: "#690007"
    primary-container: "#D71921"
    on-primary-container: "#FFECEA"
    secondary: "#FFB4AC"
    on-secondary: "#680208"
    secondary-container: "#881D1B"
    on-secondary-container: "#FF9990"
    tertiary: "#97CBFF"
    on-tertiary: "#003354"
    tertiary-container: "#0072B3"
    on-tertiary-container: "#E7F1FF"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#12131A"
    on-background: "#E3E1EC"
    surface: "#12131A"
    surface-dim: "#12131A"
    surface-bright: "#383941"
    surface-container-lowest: "#0D0E15"
    surface-container-low: "#1A1B22"
    surface-container: "#1E1F26"
    surface-container-high: "#292931"
    surface-container-highest: "#33343C"
    on-surface: "#E3E1EC"
    surface-variant: "#46464E"
    on-surface-variant: "#C6C5CF"
    outline: "#909099"
    outline-variant: "#46464E"
    inverse-surface: "#E3E1EC"
    inverse-on-surface: "#2F3038"
    inverse-primary: "#C00015"
    shadow: "#000000"
    scrim: "#000000"
    success: "#4AE176"
    on-success: "#003915"
    success-container: "#005321"
    on-success-container: "#6BFF8F"
    warning: "#FFB95F"
    on-warning: "#472A00"
    warning-container: "#653E00"
    on-warning-container: "#FFDDB8"
```

## Typography

A three-role typographic system balances industrial character with developer-grade legibility:

- **Dot-Matrix Display (`Doto`):** Used exclusively for KPI numerals, high-level specimen headers, and status telemetry readouts. Never used in data table cells, form inputs, or body paragraphs.
- **UI & Navigation (`Instrument Sans`):** Razor-sharp neo-grotesque for page titles, navigation, table cells, forms, and inspector labels.
- **Technical Monospace (`Red Hat Mono`):** Used for record IDs, ISO/relative timestamps, D1 SQL snippets, MCP URIs, and keyboard shortcuts. All numeric readouts carry `tabular-nums`.

```yaml
typography:
  display-lg:
    fontFamily: "Doto"
    fontSize: 44px
    fontWeight: 700
    lineHeight: 48px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Doto"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.25px
  display-md:
    fontFamily: "Doto"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 40px
    letterSpacing: -0.5px
  display-md-mobile:
    fontFamily: "Doto"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 32px
    letterSpacing: -0.25px
  display-sm:
    fontFamily: "Doto"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: 0px
  headline-lg:
    fontFamily: "Instrument Sans"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 30px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Instrument Sans"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.2px
  headline-sm:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: -0.1px
  body-lg:
    fontFamily: "Instrument Sans"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0px
  label-md:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.4px
  mono-md:
    fontFamily: "Red Hat Mono"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Red Hat Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

The application shell uses a sculpted, floating Swiss-grid layout with `12px` outer inset padding and `12px` gaps between shell containers (`sidebar`, `top utility bar`, `main canvas`, and `inspector drawer`). The left navigation sidebar supports two states: **expanded** (`240px`) with brand title, section headers, collection counts, and a collapse toggle (`left_panel_close`), and **collapsed icon-rail** (`64px`) with centered icons, active tonal pill + surgical red dot indicator, and an expand toggle (`left_panel_open`). The top utility bar is `56px` tall, and the fluid main canvas is bounded to `1440px` desktop viewports. All spacing follows a strict `4px` base grid (`4px`, `8px`, `12px`, `16px`, `24px`, `32px`). Dense data tables use `40px` row height with `12px` horizontal cell padding; inspector drawers use a `380px`–`400px` floating right-hand panel differentiated by a tonal surface step rather than a static border.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 24px
```

## Elevation & Depth

Flatbase Data Studio rejects heavy drop shadows, glassmorphism, and boxed outlines in favor of a **quiet tonal surface ladder** and **generous whitespace**. Hierarchy comes from layered background fills and sculpted floating gaps rather than `1px` borders: the workspace canvas sits at `surface-container-lowest` (`#0D0E15`), the floating app shell (sidebar and top bar) at `surface` (`#12131A`), primary panels, table containers, and floating drawers at `surface-container-low` (`#1A1B22`), KPI tiles, secondary buttons, filter pills, inputs, and table headers at `surface-container` (`#1E1F26`), and active selections or command palettes at `surface-container-high` (`#292931`). Crisp edge cues (`primary` or `outline-variant`) are reserved strictly for keyboard focus and active selection states. No backdrop blur is used.

## Shapes

Geometry is sculpted and consistent across every tier: major layout containers—including the collapsible sidebar, top utility bar, right-hand inspector drawer, floating modals, command palette, specimen sections, and data table wrappers—use `16px` (`rounded-xl`) soft corners. Cards, KPI tiles, and nested action panels use `12px` (`rounded-lg`). Interactive controls, buttons, inputs, and top-bar utility pills use `8px` (`rounded-md`), micro keycaps use `4px` (`rounded-sm`), and `9999px` (`rounded-full`) is reserved strictly for hardware-inspired toggle switches, status pills, and telemetry dots.

```yaml
rounded:
  sm: 4px
  DEFAULT: 6px
  md: 8px
  lg: 12px
  xl: 16px
  full: 9999px
```

## Motion & Micro-interaction

Motion is crisp, mechanical, and zero-bounce. Interactive state changes (hover, toggle snap, row highlight, sidebar rail collapse) complete within `100ms` so the workbench feels immediate. Drawers and command palettes enter with a fast deceleration curve (`180ms`) and exit cleanly (`120ms`). Decorative looping animations are prohibited; only genuine live-worker telemetry indicators may update state.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 180ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 120ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, technical, and calm. Write for engineers shipping production systems—never use marketing buzzwords or exclamation marks.
- **Capitalisation:** Sentence case for headings, buttons, and table headers (`New item`, `Recent activity`); uppercase `label-sm` only for micro-telemetry tags (`D1 SQLITE`, `R2 BUCKET`, `LIVE`).
- **Action Labels:** Verb + noun (`Create item`, `Copy connection URI`, `Save changes`, `Filter status`).
- **Numbers & Timestamps:** Always use `tabular-nums` and `Red Hat Mono` for IDs (`prj_01J9X8K2M4`), ISO/relative timestamps (`2026-12-24 12:04 UTC`), and storage/request counts (`42.8 GB`, `1.28M`).

## Component Anatomy

- **Sidebar (Collapsible):** Floating `rounded-xl` rail in `surface` (`#12131A`). Expanded (`240px`) displays brand mark, collapse button (`left_panel_close`), labeled navigation groups, and collection counts; collapsed (`64px`) displays brand dot, expand button (`left_panel_open`), centered `40px x 40px` `rounded-lg` icon targets with an active surgical-red dot indicator, and compact `LIVE` telemetry footer.
- **Buttons:** Primary (`bg-dark-primary-container text-dark-on-primary-container` surgical red), Secondary (`bg-dark-surface-container hover:bg-dark-surface-container-high text-dark-on-surface` softly filled tonal surface, no static border), Ghost (`text-dark-on-surface-variant hover:bg-dark-surface-container`). Height `32px` compact / `36px` standard, `8px` (`rounded-md`) radius.
- **Switches:** Hardware-inspired pill track (`40px x 22px`, `rounded-full`) with a crisp circular thumb (`16px`), `bg-dark-primary-container` when active and `bg-dark-surface-container-highest` when inactive (no outer border).
- **Pills & Status Badges:** `rounded-full` softly filled tonal surface (`bg-dark-surface-container`, or `bg-dark-surface-container-high` when active) with a `6px` status LED dot + `label-md` text (`Active`, `Draft`, `Archived`, `Synced`).
- **Inputs & Search:** `36px` height, softly filled `bg-dark-surface-container-lowest` (or `bg-dark-surface-container-low` in toolbars), `8px` (`rounded-md`) radius, `border border-transparent focus:border-dark-primary` so crisp edge cues appear only on keyboard focus.
- **Data Tables:** `rounded-xl` container in `surface-container-low`, `40px` row height, `surface-container` header fill, no boxed cells or heavy horizontal rules—rows separate via clean padding, subtle `hover:bg-dark-surface-container` states, and `bg-dark-surface-container` for selected rows, with `Red Hat Mono` for IDs and timestamps.
- **Drawers:** `380px`–`400px` floating right-hand inspector (`rounded-xl`, `overflow-hidden`) differentiated by `bg-dark-surface-container-low` against the `surface-container-lowest` workspace (no outer border), sticky header and footer in `surface-container`, and generous padding.
- **Command Palette:** `560px` centered floating surface (`rounded-xl`, `surface-container-high`), no outer border, `36px` search input in `surface-container`, grouped `Collections` / `Actions` / `Telemetry` rows with `rounded-md` active highlight in `surface-container` and `Cmd+K` / `↵` keycaps.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Drawer** → `@components/drawer.html` — `drawer-left`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
- **Toggle** → `@components/toggle.html` — `toggle-standard`, `toggle-label`, `toggle-description`
