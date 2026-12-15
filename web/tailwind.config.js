/** KebSEND web theme. Build with `npm run build:css` (outputs public/style.css). */
// "Graphite" palette: neutral greys, one KebSEND orange accent, light and dark mode.
// The old token names (navy, blue, ember, teal, gold, cream, night) are kept so existing markup restyles in place:
//   navy/blue = graphite greys (text, dark buttons), ember = orange (main actions),
//   teal = green (success), gold = amber (warnings), cream = light greys, night = dark-mode surfaces.
const graphite = {
  50: '#F7F7F8', 100: '#F1F1F3', 200: '#E7E7EA', 300: '#D4D4D8', 400: '#A1A1AA',
  500: '#71717A', 600: '#52525B', 700: '#3F3F46', 800: '#27272A', 900: '#0F0F12', 950: '#09090B'
}

module.exports = {
  content: ['./public/**/*.{html,js}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        blue: graphite,
        navy: { ...graphite, DEFAULT: '#0F0F12' },
        ember: {
          50: '#FFF4ED', 100: '#FFE6D5', 200: '#FECCAA', 300: '#FDAC74', 400: '#FB8A3C',
          500: '#F25C05', 600: '#DB4F04', 700: '#B43C06', 800: '#8F320C', 900: '#74290D', DEFAULT: '#F25C05'
        },
        teal: {
          50: '#ECFDF3', 100: '#D1FADF', 200: '#A6F4C5', 300: '#6CE9A6', 400: '#32D583',
          500: '#12B76A', 600: '#039855', 700: '#067647', 800: '#05603A', 900: '#054F31', DEFAULT: '#12B76A'
        },
        gold: { 50: '#FFFAEB', 100: '#FEF0C7', 200: '#FEDF89', 300: '#FEC84B', 400: '#FDB022', 500: '#F79009', 600: '#DC6803', 700: '#B54708', DEFAULT: '#F79009' },
        cream: { 50: '#FAFAFB', 100: '#F4F4F5', 200: '#E7E7EA', 300: '#D4D4D8' },
        ink: '#6B6B76',
        night: { 800: '#1F1F23', 850: '#18181B', 900: '#111113', 950: '#09090B' }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace']
      },
      boxShadow: {
        soft: '0 1px 2px rgba(16,16,20,.06)',
        chip: '0 1px 2px rgba(16,16,20,.06), 0 4px 12px rgba(16,16,20,.06)',
        ember: 'none'
      }
    }
  },
  plugins: [require('daisyui')],
  daisyui: {
    logs: false,
    themes: [
      {
        light: {
          primary: '#F25C05', 'primary-content': '#ffffff',
          secondary: '#0F0F12', 'secondary-content': '#ffffff',
          accent: '#F25C05', 'accent-content': '#ffffff',
          neutral: '#0F0F12', 'neutral-content': '#ffffff',
          'base-100': '#ffffff', 'base-200': '#F7F7F8', 'base-300': '#E7E7EA', 'base-content': '#0F0F12',
          info: '#52525B', success: '#12B76A', 'success-content': '#ffffff', warning: '#F79009', error: '#E5484D', 'error-content': '#ffffff',
          '--rounded-box': '0.75rem', '--rounded-btn': '0.5rem', '--rounded-badge': '9999px',
          '--btn-text-case': 'none', '--animation-btn': '0.15s'
        }
      },
      {
        dark: {
          primary: '#FF7A1A', 'primary-content': '#0B0B0C',
          secondary: '#F4F4F5', 'secondary-content': '#0F0F12',
          accent: '#FF7A1A', 'accent-content': '#0B0B0C',
          neutral: '#1F1F23', 'neutral-content': '#F4F4F5',
          'base-100': '#111113', 'base-200': '#09090B', 'base-300': '#232327', 'base-content': '#F4F4F5',
          info: '#A1A1AA', success: '#32D583', 'success-content': '#052e16', warning: '#FDB022', error: '#F06A6E', 'error-content': '#ffffff',
          '--rounded-box': '0.75rem', '--rounded-btn': '0.5rem', '--rounded-badge': '9999px',
          '--btn-text-case': 'none', '--animation-btn': '0.15s'
        }
      }
    ]
  }
}
