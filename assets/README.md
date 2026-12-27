# Brand icons

Chaos uses the **Star-C** mascot as its mark on every shipped surface. All tracked brand icons, web
favicons, mobile Android launcher icons, launch splashes and welcome-motion marks are rendered from
one vector contour by:

```bash
node scripts/generate-chaos-brand-icons.mjs
```

Run it with Node 26 and local Google Chrome (the script resolves Playwright from
`node_modules/.pnpm` and launches `/Applications/Google Chrome.app`). The generated output covers:

- `assets/prod/`: production icons on the `#132f34` ground — full-bleed macOS/iOS 1024 PNGs, padded
  universal 1024 PNG, Windows and favicon ICOs, web icons, `logo.svg`, and the Icon Composer project
  (`app-icon.icon/icon.json` + `Assets/mascot.svg`).
- `assets/dev/`: development **blueprint** icons on `#122742` with subtle blueprint grid lines
  (`blueprint-*.png`, `.ico`, and `app-icon.icon/`).
- `assets/nightly/`: nightly **twilight** icons on `#1b1838` with a subtle crescent and starfield
  accent (`nightly-*.png`, `.ico`, and `app-icon.icon/`).
- `apps/web/public/`: production favicon, Apple touch icon and web app manifest icons.
- `apps/mobile/assets/`: Android adaptive foreground/monochrome/notification icons, the light and
  dark launch splash images (`splash/welcome-light.png`, `splash/welcome-dark.png`), and the
  transparent welcome-motion marks (`welcome-motion/mark.png`, `welcome-motion/light/mark.png`).

Each Icon Composer project uses `mascot.svg` as its foreground layer and has no upstream `text.svg`
wordmark layer. Do not edit the generated PNG or ICO files by hand; change the Star-C contour or
variant rendering in `scripts/generate-chaos-brand-icons.mjs` and rerun the script.
