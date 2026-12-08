import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // OAuth discovery for MCP clients (RFC 8414 and RFC 9728).
  rewrites: async () => [
    { source: "/.well-known/oauth-authorization-server", destination: "/api/oauth/metadata/authorization-server" },
    { source: "/.well-known/oauth-authorization-server/api/mcp", destination: "/api/oauth/metadata/authorization-server" },
    { source: "/.well-known/oauth-protected-resource", destination: "/api/oauth/metadata/protected-resource" },
    { source: "/.well-known/oauth-protected-resource/api/mcp", destination: "/api/oauth/metadata/protected-resource" },
  ],
};

export default nextConfig;
