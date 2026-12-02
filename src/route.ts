export const CENTRAL_PREFIX = "beheer/"

export type Route =
  | { readonly kind: "team"; readonly token: string }
  | { readonly kind: "central"; readonly token: string }

export function parseRoute(hash: string): Route {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash
  return fragment.startsWith(CENTRAL_PREFIX)
    ? { kind: "central", token: fragment.slice(CENTRAL_PREFIX.length) }
    : { kind: "team", token: fragment }
}

export function appBase(location: { readonly origin: string; readonly pathname: string }) {
  return `${location.origin}${location.pathname}`
}

export function shareLink(base: string, token: string) {
  return `${base}#${token}`
}
