---
name: TechTracker
description: Institutional duty and laboratory monitoring interface
colors:
  primary: "#203F91"
  primary-foreground: "#FFFFFF"
  background: "#F5F7FB"
  foreground: "#182338"
  card: "#FFFFFF"
  card-foreground: "#182338"
  popover: "#FFFFFF"
  popover-foreground: "#182338"
  muted: "#EEF2F8"
  muted-foreground: "#526179"
  secondary: "#EEF2F8"
  border: "#DCE3EF"
  input: "#7888A0"
  ring: "#203F91"
  selected: "#E8EEF9"
  selected-foreground: "#203F91"
  sidebar: "#101827"
  sidebar-foreground: "#E8EDF5"
  sidebar-accent: "#263754"
  sidebar-accent-foreground: "#FFFFFF"
  sidebar-border: "#2A3548"
  sidebar-ring: "#8CB2FF"
  destructive: "#B42332"
  destructive-fill: "#FDECEE"
  success: "#18764B"
  success-fill: "#E8F5ED"
  warning: "#98620F"
  warning-fill: "#FFF2D8"
  info: "#203F91"
  info-fill: "#E8EEF9"
typography:
  body:
    fontFamily: "Plus Jakarta Sans, sans-serif"
  data:
    fontFamily: "JetBrains Mono, monospace"
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "9999px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
---

# Design System: TechTracker

## Overview

Canon is a restrained institutional workspace where clear hierarchy, aligned data, and familiar controls support quick, accountable work. Deep cobalt (`#203F91`) marks primary actions against a cool canvas (`#F5F7FB`), and a navy navigation rail (`#142D62`) anchors the workspace.

## Colors

Use the primary cobalt for the main action, links, and focus. The off-white canvas, white cards, slate text, and subtle borders establish hierarchy. Pair status text with its opaque fill. Green indicates credited or functioning, amber indicates pending or maintenance, red indicates rejected or repair, and blue indicates submitted or in progress. Pair every status color with a label and icon. Use the selected tokens for selected items. The dark theme uses the corresponding tokens in `src/app/globals.css`.

## Typography

Plus Jakarta Sans is the interface face. Use JetBrains Mono and tabular numerals for IDs, hours, timestamps, and other values that benefit from alignment. Preserve a clear distinction between page titles, section titles, body text, and supporting labels.

## Layout

Public and auth pages share `PublicHeader` (`BrandLogo`, `ThemeToggle`, single sign-in CTA) and centered V3 containers. Authenticated desktop views use a persistent grouped sidebar (`Workspace`, `Management`, `Governance`, `Communication`, `Account`), a compact topbar displaying the `{role} / {page}` breadcrumb with notification, theme, and account actions, and page `<h1>` titles + subtitles rendered inside `<main>`; mobile uses a primary 5-item bottom navigation bar (`Home`, `Duty`, `Tasks`, `Chat`, `More` for students) with overflow in a sheet and `env(safe-area-inset-bottom)` padding. Tables use `ResponsiveTable` (desktop `<table>`, mobile stacked cards). Forms and review actions remain usable from `320px` to `1920px` with zero horizontal overflow, and mobile interactive controls enforce a `44×44px` (`min-h-11` / `min-w-11`) minimum touch target.

## Elevation & Depth

Use surface color, thin `#DCE3EF` / `#3B4555` borders, and subtle `shadow-xs` to separate regions. Do not introduce decorative blur or glass overlays.

## Shapes

Use `12px` (`rounded-xl`) for cards, panels, dialogs, and popups; `8px` (`rounded-lg`) for buttons, inputs, triggers, and message containers; and `9999px` (`rounded-full`) for status pills and active indicators.

## Components

Use the shared shell primitives (`PageHeader`, `SectionCard`, `StatusBadge`, `EmptyState`, `KeyValue`, `ResponsiveTable`, `DataTableToolbar`, `DataTablePagination`, `StickyActionBar`, `ConfirmDialog`), `SmartDutyClock`, `PublicHeader`, and `EvidencePreview`. `EvidencePreview` handles loading, missing-file, PDF fallback, retry, and open-original states consistently across attendance and task reviews. Report filters invalidate stale snapshots and disable exports until regenerated. Provide persistent labels, visible focus, descriptive inline errors, and loading and empty states. Destructive alerts use an assertive live region; static informational callouts use a polite status. Forms preserve drafts where appropriate (clearing React state alongside `localStorage` on submit) and keep sensitive credentials out of local storage.

## Do's and Don'ts

- Keep pending and credited hours distinct, and use the product's established status vocabulary.
- Give each icon-only action an accessible name and each interactive element a visible focus state.
- Avoid decorative gradients, glassmorphism, and reliance on color alone.
- Keep dense operational screens scannable on both desktop and mobile.
