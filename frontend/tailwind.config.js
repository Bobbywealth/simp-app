/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        white: 'rgb(var(--simp-white) / <alpha-value>)',
        black: 'rgb(var(--simp-black) / <alpha-value>)',
        ink: {
          950: 'rgb(var(--simp-ink-950) / <alpha-value>)',
          900: 'rgb(var(--simp-ink-900) / <alpha-value>)',
          800: 'rgb(var(--simp-ink-800) / <alpha-value>)',
          700: 'rgb(var(--simp-ink-700) / <alpha-value>)',
          600: 'rgb(var(--simp-ink-600) / <alpha-value>)',
          500: 'rgb(var(--simp-ink-500) / <alpha-value>)',
        },
        gold: {
          DEFAULT: 'rgb(var(--simp-gold-400) / <alpha-value>)',
          50: 'rgb(var(--simp-gold-50) / <alpha-value>)',
          100: 'rgb(var(--simp-gold-100) / <alpha-value>)',
          200: 'rgb(var(--simp-gold-200) / <alpha-value>)',
          300: 'rgb(var(--simp-gold-300) / <alpha-value>)',
          400: 'rgb(var(--simp-gold-400) / <alpha-value>)',
          500: 'rgb(var(--simp-gold-500) / <alpha-value>)',
          600: 'rgb(var(--simp-gold-600) / <alpha-value>)',
          700: 'rgb(var(--simp-gold-700) / <alpha-value>)',
          800: 'rgb(var(--simp-gold-800) / <alpha-value>)',
          900: 'rgb(var(--simp-gold-900) / <alpha-value>)',
        },
      },
      fontFamily: {
        display: ['Cormorant Garamond', 'Iowan Old Style', 'Baskerville', 'Georgia', 'serif'],
        sans: ['DM Sans', 'Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Helvetica', 'sans-serif'],
      },
      boxShadow: {
        soft: 'var(--simp-shadow-soft)',
        overlay: 'var(--simp-shadow-overlay)',
      },
      backgroundImage: {
        'gold-gradient': 'var(--simp-gold-gradient)',
        'ink-radial': 'var(--simp-ink-radial)',
      },
      animation: {
        'fade-in': 'fadeIn 0.55s ease-out both',
        'fade-up': 'fadeUp 0.7s cubic-bezier(0.22, 1, 0.36, 1) both',
        'line-drift': 'lineDrift 2.8s ease-in-out infinite',
        'pulse-soft': 'pulseSoft 2.4s ease-in-out infinite',
        'sweep': 'sweep 3.4s ease-in-out infinite',
        'ring-rotate': 'ringRotate 9s linear infinite',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: 0 },
          '100%': { opacity: 1 },
        },
        fadeUp: {
          '0%': { opacity: 0, transform: 'translateY(10px)' },
          '100%': { opacity: 1, transform: 'translateY(0)' },
        },
        lineDrift: {
          '0%, 100%': { transform: 'scaleX(0.45)', opacity: '0.35' },
          '50%': { transform: 'scaleX(1)', opacity: '0.9' },
        },
        pulseSoft: {
          '0%, 100%': { transform: 'scale(1)', opacity: '0.55' },
          '50%': { transform: 'scale(1.45)', opacity: '0' },
        },
        sweep: {
          '0%': { transform: 'translateX(-110%)' },
          '100%': { transform: 'translateX(110%)' },
        },
        ringRotate: {
          '0%': { transform: 'rotate(0deg)' },
          '100%': { transform: 'rotate(360deg)' },
        },
      },
    },
  },
  plugins: [],
};
