// Stand-in for the `server-only` marker module under Vitest. Next.js enforces the real marker
// at build time (a client import of a server-only module fails the build); unit tests just need
// the import to resolve.
export {};
