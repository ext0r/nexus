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

OWN-WORLD (owner spec 2026-12-05, supersedes the first pass): layered charcoal, stage #0F0F12, sidebar and cards #16161A on a 6% white hairline that brightens to 12% on hover, nested cards and inputs #1D1D22 on a 5% hairline, popovers #1E1E24. The sidebar is flush with the window frame (no outer border). Plus Jakarta Sans throughout; the greeting is weight 500 at -0.02em. Text #F4F4F6, labels #8A8A93, icons #7C7C85 turning #F4F4F6 on hover or when active. Lucide icons only, 1.5 px stroke at 16-20 px. Active nav is a #242429 pill with a lit top edge. One violet accent (#8F7BFE, from the logo). Primary actions are a violet gradient pill (#7A5CE6 to #5F40CF, white text 4.67:1) with a lit top edge and a hover glow. Ambient glow (#A855F7 at 8%) only along the top of the Today board. Charts: magenta-to-lavender donut arc with fine hatching for Other and 1 px stems beside the figures; fine CPU bars fading from the centre line; mail bars lilac to violet with rounded tops, read stacked as hatching, over 6% gridlines. The Conversation Summary border (#6E8BFF to #E86BD8) marks AI-written text. The N ribbon mark is the identity motif.

Recorded overrides (antislop R-37, owner kept them by naming them in the spec): Lucide as the single icon set (R-04), the violet gradient pill buttons (R-01, R-11), the purple ambient glow (R-13, capped at the Today board plus the primary button's hover), and a sparkle on the AI reply button (R-04, Phase 4).

STORY: The owner opens Nexus, sees the ribbon draw itself while their data loads, lands on Home with today's briefing, deliveries and servers, then opens Inbox, filters to For You or Needs Reply, opens a thread, reads the summary first, the original message rendered as the sender laid it out, and replies in place.

FIRST VIEWPORT: Inbox: list card left (header "Inbox" with folder, compose, accounts; chips For You / Needs Reply / Unread / Starred; Pinned and Today/Yesterday/Earlier sections), reader card right (toolbar: archive, star, reply, reply all, forward, more, search, list toggle; 30px subject; Conversation Summary card; message cards with See more; reply box pinned at the bottom).

FORM: owner-pinned references, seed: none (pinned): "copy the ui exactly and its twist for being nexus", "add renderer to email inbox and make it look like this" (Canary Mail), then the 2026-12-05 written spec (surfaces, type, icons, buttons, charts, menus).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Motion grammar
Focal moment: the launch loader, the N ribbon's diagonal draws between its two pillars (about 1 s), the dot lands, then the loader crossfades into the app. Supporting: pane slide on opening a thread (280 ms), list rows stagger capped at 8 rows, refresh streak, 150 ms hover fades on every control and card border, 0.98 press scale, menus rise 6 px as they fade in. Reduced motion (the owner's PC): every one of these becomes an opacity fade of 150 to 250 ms; nothing is skipped, nothing loops.

## Unresolved
Team and Follow Up chips from the reference have no data behind them and are not shipped. Snooze has no backend and is not shipped.
