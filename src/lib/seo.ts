import { m } from '#/paraglide/messages.js'

const siteOrigin = 'https://oriel.akoskappel.dev'

/** `head` of a page search engines may list, at its one address without the search parameters. */
export const publicPage = (
  path: string,
  title: string,
  description: string,
) => ({
  meta: [
    ...pageMeta(title, description, { indexed: true }),
    { property: 'og:url', content: siteOrigin + path },
    { property: 'og:image', content: `${siteOrigin}/icon-512.png` },
  ],
  links: [{ rel: 'canonical', href: siteOrigin + path }],
})

/** `head` of a page inside the app, named so that tabs and screen readers tell pages apart. */
export const appPage = (title: string) => ({
  meta: pageMeta(`${title} · Oriel`, m.site_default_description()),
})

/**
 * Title, description and the link preview tags for a route's `head`. The router keeps the
 * deepest route's tag per name, so a page's values replace the root's.
 */
export function pageMeta(
  title: string,
  description: string,
  { indexed = false } = {},
) {
  return [
    { title },
    { name: 'description', content: description },
    // Notes and lists are private: only the public pages belong in search results.
    { name: 'robots', content: indexed ? 'index, follow' : 'noindex' },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
  ]
}
