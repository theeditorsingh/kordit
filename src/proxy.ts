import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Sends signed-out visitors to /login, people without a username to /onboarding,
 * and signed-in people away from /login. (Next.js 16 calls this file "proxy";
 * it was middleware.ts before.)
 */
export async function proxy(req: NextRequest) {
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  // A revoked session leaves an empty token behind, so require a user id
  const isAuth = !!(token && (token.id || token.sub));
  const { pathname, search } = req.nextUrl;
  const isAuthPage = pathname.startsWith("/login");
  const isOnboardingPage = pathname.startsWith("/onboarding");

  if (isAuthPage) {
    return isAuth ? NextResponse.redirect(new URL("/", req.url)) : NextResponse.next();
  }

  if (!isAuth) {
    return NextResponse.redirect(new URL(`/login?from=${encodeURIComponent(pathname + search)}`, req.url));
  }

  // Force onboarding if they don't have a username
  if (!token.username && !isOnboardingPage) {
    return NextResponse.redirect(new URL("/onboarding", req.url));
  }

  // Don't let them back to onboarding if they already have a username
  if (token.username && isOnboardingPage) {
    return NextResponse.redirect(new URL("/", req.url));
  }

  return NextResponse.next();
}

export const config = {
  // Everything except API routes, static files and images.
  // /share/<token> is the read-only public board link, open without signing in.
  // /offline.html is the service worker's fallback page.
  matcher: ["/((?!api|share/|offline\\.html$|_next/static|_next/image|favicon.ico|.*\\.svg$|.*\\.png$|.*\\.jpg$|.*\\.jpeg$|.*\\.gif$|.*\\.ico$|.*\\.webp$|manifest\\.json$|sw\\.js$).*)"],
};
