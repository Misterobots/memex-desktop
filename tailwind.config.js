/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Dynamic theme surfaces backed by CSS custom properties (--memex-color-*)
        // so built-in Codex/Claude/Memex themes and custom color overrides
        // apply live across the workspace and support Tailwind alpha modifiers.
        canvas:    "rgb(var(--memex-color-canvas, 13 18 27) / <alpha-value>)",
        surface:   "rgb(var(--memex-color-surface, 20 28 40) / <alpha-value>)",
        surface2:  "rgb(var(--memex-color-surface2, 29 40 55) / <alpha-value>)",
        surface3:  "rgb(var(--memex-color-surface3, 38 52 71) / <alpha-value>)",
        border:    "rgb(var(--memex-color-border, 43 57 75) / <alpha-value>)",
        text:      "rgb(var(--memex-color-text, 231 237 245) / <alpha-value>)",
        muted:     "rgb(var(--memex-color-muted, 160 174 192) / <alpha-value>)",
        faint:     "rgb(var(--memex-color-faint, 116 133 154) / <alpha-value>)",
        accent:    "rgb(var(--memex-color-accent, 98 212 193) / <alpha-value>)",
        accentdim: "rgb(var(--memex-color-accentdim, 63 187 168) / <alpha-value>)",
        accent2:   "rgb(var(--memex-color-accent2, 169 154 248) / <alpha-value>)",
        green:     "rgb(var(--memex-color-green, 120 201 158) / <alpha-value>)",
        yellow:    "rgb(var(--memex-color-yellow, 237 189 113) / <alpha-value>)",
        red:       "rgb(var(--memex-color-red, 233 130 141) / <alpha-value>)",
        userbubble:"rgb(var(--memex-color-userbubble, 26 38 53) / <alpha-value>)",
        terminal:  "rgb(var(--memex-color-terminal, 9 13 20) / <alpha-value>)",
      },
      fontFamily: {
        sans: ["var(--memex-font-sans, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif)"],
        mono: ["var(--memex-font-mono, 'Cascadia Code', 'Fira Code', 'SF Mono', Consolas, monospace)"],
      },
      maxWidth: {
        conversation: "min(calc(100vw - 3rem), 1120px)",
      },
    },
  },
  plugins: [],
};
