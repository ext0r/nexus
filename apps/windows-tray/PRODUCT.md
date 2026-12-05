# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

Two native clients share one design language: the Windows desktop app (WPF, `apps/windows-tray`) and the iPhone app (SwiftUI, `ios` branch). Each keeps its platform's own affordances (window chrome and keyboard on Windows, navigation and gestures on iOS).

## Users

The owner first: one person who runs Nexus on their own VPS and opens it many times a day to see what needs them across mail, deliveries, their PC and their servers. Later, other people who self-host their own Nexus once the project is open-sourced; they will each be the single owner of their own instance.

## Product Purpose

Nexus is a private command center. It brings every mail account, package tracking, live PC hardware status, server health, security events and an AI assistant into one place, and lets each module feed the others (mail creates packages, the assistant reads across all of it). Success is opening Nexus and knowing in seconds what needs attention, then acting on it without switching apps.

## Positioning

Self-hosted and owner-only: the data stays on the owner's VPS, the assistant runs read-only unless the owner confirms an action, and the same backend drives the desktop app, the iPhone app and the web console.

## Operating Context

- Desktop app lives in the Windows tray, refreshes every minute, and doubles as the PC agent for remote control (screenshot, lock, close app).
- iPhone app is sideloaded; urgent alerts reach the phone through ntfy, not APNs.
- AI runs through OpenRouter (Qwen first). Email content is untrusted input to the model.
- Morning briefing at 8:00; urgent-email triage on every new message.

## Capabilities and Constraints

- Mail: Gmail and Outlook (read, search, star, archive, delete to provider trash, reply, compose); IMAP is read-only.
- AI conversation summary of an opened email runs automatically on open (owner's choice, 2026-12-04); it never has tools.
- Packages, PC metrics and history, XCC server metrics and services, security audit log.
- Not built yet: reminders, calendar, vault, server actions, live remote desktop, voice. No surface may show these as working.

## Brand Commitments

- Name: Nexus. Logo: the "N" ribbon, periwinkle #8F7FFF to pink #E8AAC4 diagonal, with a pink dot (assets in the repo and the owner's Downloads).
- Visual reference the owner made binding for the app shell and Home (2026-12-04): a dark purple dashboard reference (sidebar with workspace block, search with shortcut chip, MAIN MENU sections, user footer, "Welcome, <name>" title, quick-action tiles, donut / waveform / stacked-bar chart cards, a task board, an Inboxes column with quick reply). The owner asked for it to be copied as closely as possible, with a Nexus twist.
- Inbox reference the owner made binding (2026-12-04): a Canary-Mail-style reader (filter chips, sectioned list, toolbar, gradient-bordered AI Conversation Summary card, message cards with See more).
- Written visual spec the owner made binding (2026-12-05): layered charcoal surfaces, Plus Jakarta Sans, Lucide icons only, violet gradient pill buttons, accent theme presets (Violet, Emerald, Amber, Ice Blue), dark popover menus, and the four-phase feature plan (profile sync, command palette, alerts, server actions, package timeline, snooze, AI drafts, reminders, focus mode, scratchpad).

## Evidence on Hand

Real data only: the owner's mail, packages, PC and server metrics from the live API. No testimonials, customer logos or statistics exist; none may be invented. People in mail are shown with initial avatars (no photos are available).

## Product Principles

1. One glance answers "what needs me?"; everything else is a click away.
2. Modules talk to each other; a card always leads to the place you act on it.
3. The owner confirms anything that changes the world (send, delete, PC actions).
4. Show real data or an honest empty state, never filler.
5. Built to be self-hosted by others: no hard-coded owner details in the clients.

## Accessibility & Inclusion

The owner's PC reports reduced motion: motion must fade or shorten rather than disappear entirely, and nothing loops forever. Every control keyboard-reachable with a visible focus ring and an accessible name.
