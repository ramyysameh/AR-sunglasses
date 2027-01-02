import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// From the working directory: in jsdom tests import.meta.url is not a file address.
const snippet = (name) => readFileSync(join(process.cwd(), `extensions/tryon-button/snippets/${name}.liquid`), 'utf8')

/** The product button as Shopify outputs it: tryon_core with the shared script and styles in place. */
export const tryonCore = snippet('tryon_core').replace("{% render 'tryon_shared' %}", () => snippet('tryon_shared'))
