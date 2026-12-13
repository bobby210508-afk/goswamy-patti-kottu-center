import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        clinic: {
          50: "#effaf8",
          100: "#d8f3ed",
          500: "#159a82",
          600: "#117c6b",
          700: "#126456",
          900: "#123d39"
        }
      },
      boxShadow: {
        card: "0 16px 50px -28px rgba(17, 72, 64, 0.22)"
      }
    }
  },
  plugins: []
};

export default config;
