// LumiScore shell icon set — minimal subset used by the shell UI.
// Inline SVG strings returning HTML at the given pixel size; colour comes from
// `currentColor` via CSS. The larger classic icon library (src/ui/icons) was
// removed together with the classic app; add entries here as needed.

type Size = number

const svgFilled = (size: Size, body: string, extra = ''): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" ${extra}>${body}</svg>`

export const icons = {
  github: (size: Size = 16): string =>
    svgFilled(
      size,
      `<path d="M12 2C6.475 2 2 6.588 2 12.253c0 4.537 2.862 8.369 6.838 9.727.5.092.687-.222.687-.492 0-.245-.013-1.052-.013-1.912-2.512.475-3.162-.63-3.362-1.21-.113-.292-.6-1.21-1.025-1.455-.35-.192-.85-.665-.013-.677.788-.012 1.35.745 1.538 1.052.9 1.555 2.338 1.12 2.912.85.088-.665.35-1.12.638-1.376-2.225-.257-4.55-1.137-4.55-5.048 0-1.122.388-2.05 1.025-2.772-.1-.257-.45-1.31.1-2.723 0 0 .837-.272 2.75 1.06.8-.23 1.65-.345 2.5-.345s1.7.115 2.5.345c1.912-1.345 2.75-1.06 2.75-1.06.55 1.413.2 2.466.1 2.722.637.724 1.025 1.64 1.025 2.772 0 3.924-2.337 4.79-4.562 5.047.363.33.675.944.675 1.922 0 1.38-.012 2.49-.012 2.835 0 .27.188.59.688.491C19.14 20.622 22 16.777 22 12.252 22 6.588 17.525 2 12 2z"/>`,
      'aria-hidden="true"',
    ),
}
