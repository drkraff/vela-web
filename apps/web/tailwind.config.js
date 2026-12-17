/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        vela: {
          bg: "#0F0F0F",
          surface: "#181818",
          card: "#1E1E1E",
          elevated: "#262626",
          border: "#2E2E2E",
          borderStrong: "#3F3F3F",
          accent: "#FF6B2C",
          accentHover: "#FF7D45",
          accentSoft: "rgba(255, 107, 44, 0.14)",
          warning: "#E2A64B",
          warningSoft: "rgba(226, 166, 75, 0.16)",
          danger: "#E35D5D",
          dangerSoft: "rgba(227, 93, 93, 0.16)",
          success: "#6FCF97",
          successSoft: "rgba(111, 207, 151, 0.14)",
          text: "#FFFFFF",
          muted: "#A8A8A8",
          dim: "#7A7A7A",
        },
      },
      borderRadius: {
        card: "18px",
        pill: "9999px",
        sheet: "24px",
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "Inter",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
