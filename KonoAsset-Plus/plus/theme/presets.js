  const PRESETS = {
    default: { labelKey: "default", css: "" },
    original_pink: { labelKey: "original_pink", css: "" },
    discord: {
      labelKey: "discord",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #313338 !important; --foreground: #f2f3f5 !important;
          --card: #2b2d31 !important; --card-foreground: #f2f3f5 !important;
          --popover: #232428 !important; --popover-foreground: #f2f3f5 !important;
          --primary: #5865f2 !important; --primary-foreground: #ffffff !important;
          --secondary: #383a40 !important; --secondary-foreground: #dbdee1 !important;
          --muted: #2b2d31 !important; --muted-foreground: #949ba4 !important;
          --accent: #404249 !important; --accent-foreground: #ffffff !important;
          --border: #3f4147 !important; --input: #1e1f22 !important; --ring: #5865f2 !important;
          --sidebar: #2b2d31 !important; --sidebar-background: #2b2d31 !important;
          --sidebar-foreground: #f2f3f5 !important; --sidebar-border: #3f4147 !important;
        }
        html, body, #root { background-color: #313338 !important; color: #f2f3f5 !important; }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: #2b2d31 !important; color: #f2f3f5 !important; border-color: #3f4147 !important;
        }
      `,
    },
    amoled: {
      labelKey: "amoled",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #050608 !important; --foreground: #e6edf3 !important;
          --card: #0d1117 !important; --card-foreground: #e6edf3 !important;
          --popover: #0d1117 !important; --popover-foreground: #e6edf3 !important;
          --primary: #06b6d4 !important; --primary-foreground: #021318 !important;
          --secondary: #161b22 !important; --secondary-foreground: #c9d1d9 !important;
          --muted: #11161d !important; --muted-foreground: #8b949e !important;
          --accent: #1c2430 !important; --accent-foreground: #ffffff !important;
          --border: #21262d !important; --ring: #06b6d4 !important;
          --sidebar: #0a0d12 !important; --sidebar-background: #0a0d12 !important;
          --sidebar-foreground: #e6edf3 !important; --sidebar-border: #21262d !important;
        }
        html, body, #root { background-color: #050608 !important; color: #e6edf3 !important; }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: #0a0d12 !important; color: #e6edf3 !important; border-color: #21262d !important;
        }
      `,
    },
    sakura_dark: {
      labelKey: "sakura_dark",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #1a141b !important; --foreground: #fdf2f8 !important;
          --card: #241b26 !important; --card-foreground: #fdf2f8 !important;
          --popover: #241b26 !important; --popover-foreground: #fdf2f8 !important;
          --primary: #f472b6 !important; --primary-foreground: #1f0d16 !important;
          --secondary: #322436 !important; --secondary-foreground: #fbcfe8 !important;
          --muted: #291e2c !important; --muted-foreground: #c9a7ba !important;
          --accent: #3d2a42 !important; --accent-foreground: #ffffff !important;
          --border: #46304c !important; --ring: #f472b6 !important;
          --sidebar: #211823 !important; --sidebar-background: #211823 !important;
          --sidebar-foreground: #fdf2f8 !important; --sidebar-border: #46304c !important;
        }
        html, body, #root { background-color: #1a141b !important; color: #fdf2f8 !important; }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: #211823 !important; color: #fdf2f8 !important; border-color: #46304c !important;
        }
      `,
    },
    sakura_light: {
      labelKey: "sakura_light",
      css: `
        :root, .dark, .light {
          color-scheme: light;
          --background: #fff7fb !important; --foreground: #3b1d2e !important;
          --card: #ffffff !important; --card-foreground: #3b1d2e !important;
          --popover: #ffffff !important; --popover-foreground: #3b1d2e !important;
          --primary: #ec4899 !important; --primary-foreground: #ffffff !important;
          --secondary: #fce7f3 !important; --secondary-foreground: #831843 !important;
          --muted: #fdf2f8 !important; --muted-foreground: #9d5c79 !important;
          --accent: #fbcfe8 !important; --accent-foreground: #500724 !important;
          --border: #f5d0e6 !important; --ring: #ec4899 !important;
          --sidebar: #fdf2f8 !important; --sidebar-background: #fdf2f8 !important;
          --sidebar-foreground: #3b1d2e !important; --sidebar-border: #f5d0e6 !important;
        }
        html, body, #root { background-color: #fff7fb !important; color: #3b1d2e !important; }
        aside, nav, [data-sidebar] {
          background-color: #fdf2f8 !important; color: #3b1d2e !important; border-color: #f5d0e6 !important;
        }
      `,
    },
    cyber: {
      labelKey: "cyber",
      css: `
        :root, .dark, .light {
          color-scheme: dark;
          --background: #0b1020 !important; --foreground: #f1f5f9 !important;
          --card: rgba(18, 26, 48, 0.88) !important; --card-foreground: #f8fafc !important;
          --popover: rgba(15, 22, 42, 0.96) !important; --popover-foreground: #f8fafc !important;
          --primary: #7c3aed !important; --primary-foreground: #ffffff !important;
          --secondary: rgba(34, 46, 82, 0.92) !important; --secondary-foreground: #f1f5f9 !important;
          --muted: rgba(24, 34, 62, 0.88) !important; --muted-foreground: #cbd5e1 !important;
          --accent: rgba(124, 58, 237, 0.36) !important; --accent-foreground: #ffffff !important;
          --border: rgba(168, 85, 247, 0.44) !important; --input: rgba(30, 41, 74, 0.92) !important;
          --ring: #c084fc !important; --sidebar: #0e1428 !important;
          --sidebar-background: #0e1428 !important; --sidebar-foreground: #f1f5f9 !important;
          --sidebar-accent: rgba(124, 58, 237, 0.34) !important; --sidebar-accent-foreground: #ffffff !important;
          --sidebar-border: rgba(168, 85, 247, 0.44) !important;
        }
        html, body, #root {
          background: radial-gradient(circle at top right, #1e1b4b, #090d1a 60%) !important;
          color: #f1f5f9 !important;
        }
        aside, nav, [data-sidebar], .bg-white, .bg-zinc-50, .bg-neutral-50 {
          background-color: rgba(14, 20, 40, 0.94) !important; color: #f1f5f9 !important;
          border-color: rgba(168, 85, 247, 0.44) !important;
        }
        aside button, nav button, [data-sidebar] button, aside a, nav a {
          color: #e2e8f0 !important;
        }
        aside button:hover, nav button:hover, [data-sidebar] button:hover {
          color: #ffffff !important;
        }
        .kp-btn, .kp-tab, .kp-select, .kp-input, .kp-textarea {
          color: #f8fafc !important;
        }
        .kp-btn.primary {
          background-color: #7c3aed !important;
          border-color: #a78bfa !important;
          color: #ffffff !important;
        }
        .kp-btn.primary:hover {
          background-color: #6d28d9 !important;
          color: #ffffff !important;
        }
        .kp-btn:disabled {
          color: #cbd5e1 !important;
          opacity: 0.72 !important;
        }
        .kp-pill.muted {
          color: #e2e8f0 !important;
        }
        .kp-setting-desc, .text-muted-foreground {
          color: #cbd5e1 !important;
        }
      `,
    },
  };

  const SKY_CSS = `
    :root {
      --primary: hsl(199 89% 48%) !important;
      --primary-foreground: hsl(0 0% 100%) !important;
      --ring: hsl(199 89% 48%) !important;
      --chart-1: hsl(199 89% 48%) !important;
      --chart-2: hsl(199 85% 60%) !important;
      --chart-3: hsl(198 90% 72%) !important;
      --chart-4: hsl(204 82% 54%) !important;
      --chart-5: hsl(196 86% 78%) !important;
      --sidebar: hsl(204 65% 97.5%) !important;
      --sidebar-accent: hsl(201 70% 93%) !important;
      --sidebar-border: hsl(202 45% 89%) !important;
      --sidebar-ring: hsl(199 89% 48%) !important;
      --kap-accent: #0ea5e9 !important;
      --kap-accent-hover: #0284c7 !important;
    }
    .dark {
      --primary: hsl(199 92% 52%) !important;
      --primary-foreground: hsl(210 40% 98%) !important;
      --ring: hsl(199 92% 52%) !important;
      --chart-1: hsl(199 92% 52%) !important;
      --chart-2: hsl(199 86% 64%) !important;
      --chart-3: hsl(198 88% 74%) !important;
      --chart-4: hsl(204 80% 58%) !important;
      --chart-5: hsl(196 82% 78%) !important;
      --sidebar: hsl(209 28% 10%) !important;
      --sidebar-accent: hsl(207 28% 17%) !important;
      --sidebar-border: hsl(207 24% 19%) !important;
      --sidebar-ring: hsl(199 92% 52%) !important;
    }
    button.bg-primary, a.bg-primary {
      background-color: var(--primary) !important;
      color: var(--primary-foreground) !important;
    }
    button.bg-primary:hover, a.bg-primary:hover {
      background-color: #0284c7 !important;
    }
  `;
