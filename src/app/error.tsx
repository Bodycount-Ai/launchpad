"use client";

/**
 * Last-resort error boundary. It deliberately shows no error message: error text can contain
 * internals or upstream content.
 */
export default function ErrorBoundary({ reset }: { error: Error; reset: () => void }) {
  return (
    <section role="alert" className="space-y-3">
      <h1 className="font-display text-4xl tracking-wide text-zinc-50 uppercase sm:text-5xl">
        Something went wrong
      </h1>
      <p className="text-sm text-zinc-400">The page could not be shown. Please try again.</p>
      <button
        type="button"
        onClick={reset}
        className="border-ink-600 hover:bg-ink-800 rounded-lg border px-3 py-1.5 text-sm text-zinc-100"
      >
        Try again
      </button>
    </section>
  );
}
