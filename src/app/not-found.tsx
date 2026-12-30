import Link from "next/link";

export default function NotFound() {
  return (
    <section className="mx-auto max-w-md space-y-4 py-16 text-center">
      <p className="text-pop font-mono text-sm font-semibold">404</p>
      <h1 className="font-display text-4xl tracking-wide text-zinc-50 uppercase sm:text-5xl">
        Not found
      </h1>
      <p className="text-sm text-zinc-400">That page or token does not exist on Base.</p>
      <Link
        href="/"
        prefetch={false}
        className="border-ink-600 bg-ink-850 hover:border-accent/60 inline-block rounded-lg border px-4 py-2 text-sm font-semibold text-zinc-100"
      >
        Back to all tokens
      </Link>
    </section>
  );
}
