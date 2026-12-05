# Nexus design system

Derived from the shipped desktop app (`src/Nexus.Tray/Theme.xaml`, `Charts.cs`, `LucideIcon.cs`) and the web console spec layer (`apps/api/src/modules/web/styles.ts`, server branch). Owner spec of 2026-12-05.

Dial: ENERGY 2 / RHYTHM 2 / MOTION 2.

## Surfaces

| Token | Value | Use |
|---|---|---|
| Stage | `#0F0F12` | window and page background |
| Surface / Sidebar | `#16161A` + 1px `#FFFFFF` at 6% | sidebar (flush with the frame, right hairline only) and primary cards |
| SurfaceRaised | `#1D1D22` + 1px white at 5% | nested cards, inputs, chips |
| RowSelected / active pill | `#242429` + inset top line white at 6% | open nav item, selected list row, checked chip |
| Popover | `#1E1E24` + 1px white at 8%, radius 12, soft drop shadow | every menu |
| Card hover | hairline to white at 12% over 150 ms | every `Card` |

Radii: cards 20, nested cards 14, buttons and nav 12, chips and icon badges 10, primary button full pill.

## Type

Plus Jakarta Sans (OFL), static 400 / 500 / 600 on desktop, one variable file on the web. The greeting is 44 px, weight 500, tracking -0.02em (drawn by `TrackedText`, because TextBlock has no letter-spacing). Card titles 25 px. Body 13 to 14 px.

Text `#F4F4F6`, secondary `#B4B4BC`, labels `#8A8A93` (4.51:1 on `#242429`, the darkest surface it sits on).

## Color

One accent, violet `#8F7BFE` (text `#A99BFF`), from the logo's ribbon. The status colors (green, amber, red) mark only real states.
- Primary button: gradient `#7A5CE6` to `#5F40CF` at 95%, white text (4.67:1 at the light stop), a white 25% top line, and a `#A855F7` glow on hover.
- Ambient glow: `#A855F7` at 8%, radial, along the top of the Today board only.
- AI-written text: the Conversation Summary border `#6E8BFF` to `#E86BD8`.
- Accent presets (Settings, per PC, `Accents.cs`): Violet (default), Emerald, Amber, Ice Blue. Each swaps the accent, accent text, badge solid, primary gradient and glow; the button solid carries white text at 4.67 / 5.48 / 5.02 / 5.93 :1. Charts and the avatar ribbon stay in the brand violet-magenta.

## Icons

Lucide (ISC) only, generated into `LucidePaths.cs` from lucide-static 1.87.0; on the web, inline SVG. Stroke 1.5 px at every size (the geometry is scaled, not the stroke). Sizes: 16 inline and in buttons, 18 in nav and tiles, 20 in card headers. They rest at `#7C7C85` and turn `#F4F4F6` on hover or when active. Icon buttons are 36 px glass squares: white at 4% fill, white at 6% border, radius 10.

## Charts

- Donut: the largest slice runs magenta `#D946EF` into lavender `#C4B5FD`; the second is violet; Other is fine diagonal hatching; 1 px stems in each slice's color sit beside the percentages.
- This PC: fine CPU bars that fade from full color at the centre line to nearly clear at the tips, with GPU as a smoothed line.
- Recent mail: rounded-top bars, lilac `#C4B5FD` to violet `#7C5CE6`; read mail is stacked on top as hatching in the same width, over gridlines at white 6%.

## Motion

- Launch: the N ribbon draws (about 1 s), then crossfades into the app.
- Hover: 150 ms fades on every control and card border. Press: scale 0.98. Menus fade in (160 to 200 ms); they do not move, so reduced motion changes nothing there. Focus rings appear only for keyboard focus.
- Reduced motion: transitions become fades, and nothing loops.
- Alerts: a card past a threshold gets a 1.5 px amber (#F59E0B) or red (#EF4444) edge that pulses three times once, then holds; static under reduced motion.

## Menus over pickers

Choices (snooze times, reminder times, folders) open as the dark Popover menu from a glass button; the system ComboBox is not used, because its chrome ignores the theme.
