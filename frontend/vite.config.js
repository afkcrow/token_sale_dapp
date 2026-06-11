import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import basicSsl from "@vitejs/plugin-basic-ssl";

// The Solana web3.js / Anchor stack expects Node globals (Buffer, process,
// global) to exist in the browser. The polyfill plugin shims them.
//
// basicSsl() serves the dev server over HTTPS with a self-signed cert. This is
// required because Phantom (and most wallets) refuse to operate in a
// "non-secure context" — i.e. http:// on anything other than localhost. When
// the app is reached via a LAN IP (the Vite "Network" URL), only https makes
// it a secure context the wallet will connect to.
export default defineConfig({
  plugins: [
    react(),
    basicSsl(),
    nodePolyfills({
      globals: { Buffer: true, global: true, process: true },
    }),
  ],
  server: {
    // Bind to all interfaces (0.0.0.0) so a sandboxed/remote browser can reach
    // the dev server, not just loopback. Vite prints a "Network:" URL to use.
    host: true,
    port: 5173,
    strictPort: true,
  },
});
