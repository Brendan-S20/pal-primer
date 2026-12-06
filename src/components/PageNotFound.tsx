import { Link } from "@tanstack/react-router";
import { pageTitle, useDocumentTitle } from "@/lib/page-title";

/**
 * The root 404 page. It is a <main> landmark and its h1 is the words
 * "Page not found" (the big "404" is decoration), so a screen reader that
 * jumps to the main region or lists headings lands on what the page says.
 */
export function PageNotFound() {
  // The root head says only "HoundStack"; a dead link gets its own tab title (#1197).
  useDocumentTitle(pageTitle("Page not found"));
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <p aria-hidden="true" className="text-7xl font-bold text-foreground">
          404
        </p>
        <h1 className="mt-4 text-xl font-semibold text-foreground">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </main>
  );
}
