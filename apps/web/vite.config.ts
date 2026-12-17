import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "apple-touch-icon.png", "icon-192.png", "icon-512.png"],
      manifest: {
        name: "Vela",
        short_name: "Vela",
        description: "Voice-to-quote for solo trade contractors",
        theme_color: "#141414",
        background_color: "#141414",
        display: "standalone",
        orientation: "portrait",
        scope: "/",
        start_url: "/",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
        shortcuts: [
          {
            name: "Record a quote",
            short_name: "Record",
            description: "Jump straight into voice recording a new quote",
            url: "/record",
            icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }],
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,ico,png,svg,webmanifest}"],
        globIgnores: ["**/html2canvas*", "**/purify*"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [
          /^\/auth/,
          /^\/onboarding/,
          /^\/catalog/,
          /^\/quotes/,
          /^\/rate-card/,
          /^\/voice/,
          /^\/q\//,
          /^\/feedback/,
          /^\/health/,
          /^\/ready/,
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      "/auth": "http://localhost:3000",
      "/onboarding": "http://localhost:3000",
      "/catalog": "http://localhost:3000",
      "/quotes": "http://localhost:3000",
      "/rate-card": "http://localhost:3000",
      "/voice": "http://localhost:3000",
      "/q": "http://localhost:3000",
      "/feedback": "http://localhost:3000",
      "/health": "http://localhost:3000",
      "/ready": "http://localhost:3000",
    },
  },
});
