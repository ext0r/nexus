---
version: 1
slug: "src-nexus-tray-mainwindow-xaml"
primary_target: "src/Nexus.Tray/MainWindow.xaml"
related_targets: ["src/Nexus.Tray/MainWindow.Mail.cs","src/Nexus.Tray/MainWindow.Home.cs"]
---

# Surface: Nexus desktop window (shell, Home, Inbox, launch)

Mode: Operate. Audience: the single owner, many short visits a day, on a Windows desktop indoors, often at night next to other dark tools. Job: see what needs them, read and answer mail without leaving Nexus.

Design Read: reading this as an Operate dashboard and mail client for one self-hosting owner, in the owner-pinned dark violet dashboard language, dial ENERGY 2 / RHYTHM 2 / MOTION 2.

## Direction contract

THESIS: One near-black stage where every card answers "does this need me?"; refuses the stat-row-plus-table default by leading Home with charts that carry real questions and the Inbox with an AI read of the open conversation.

OWN-WORLD: Stage #0E0E10, cards #17171A with hairline #26262B and 20px radius, Outfit for display and UI, violet #A87BFA / magenta #D63E8A / pink #E86BD8 data colors with lilac #C9B6F5 for the one highlighted bar, the N ribbon (#8F7FFF to #E8AAC4) as the identity motif. The only other gradient is the blue #6E8BFF to pink #E86BD8 border of the Conversation Summary card: it marks text written by the AI, on one element per screen.

STORY: The owner opens Nexus, sees the ribbon draw itself while their data loads, lands on Home with today's briefing, deliveries and servers, then opens Inbox, filters to For You or Needs Reply, opens a thread, reads the summary first, the original message rendered as the sender laid it out, and replies in place.

FIRST VIEWPORT: Inbox: list card left (header "Inbox" with folder, compose, accounts; chips For You / Needs Reply / Unread / Starred; Pinned and Today/Yesterday/Earlier sections), reader card right (toolbar: archive, star, reply, reply all, forward, more, search, list toggle; 30px subject; Conversation Summary card; message cards with See more; reply box pinned at the bottom).

FORM: owner-pinned references, seed: none (pinned): "copy the ui exactly and its twist for being nexus", "add renderer to email inbox and make it look like this" (Canary Mail).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Motion grammar
Focal moment: the launch loader, the N ribbon's diagonal draws between its two pillars (about 1 s), the dot lands, then the loader crossfades into the app. Supporting: pane slide on opening a thread (280 ms), list rows stagger capped at 8 rows, refresh streak. Reduced motion (the owner's PC): every one of these becomes an opacity fade of 150 to 250 ms; nothing is skipped, nothing loops.

## Unresolved
Team and Follow Up chips from the reference have no data behind them and are not shipped. Snooze has no backend and is not shipped.
