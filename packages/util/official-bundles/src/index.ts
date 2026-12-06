/**
 * Installation-owned bundle lists, explicit experimental package names, and the plugin manager's protected and presented packages.
 * @module @deepseek-ai/dsh-official-bundles
 */

import type { DshBundleManifest, PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest'

export {
  DEFAULT_PROFILE_BUNDLES, INSTALLATION_OWNED_PROFILE_TUPLES, ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES, PROFILE_TEMPLATES,
  RETIRED_BUNDLES, type ProfileTemplate,
} from './bundles.ts'
export { EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS } from './experimental-packages.ts'
export { EXPERIMENTAL_BUNDLES, EXTENSION_BUNDLES, HIDDEN_BUNDLES, MORE_BUNDLES, PROTECTED_PLUGINS } from './plugin-manager.ts'
export { EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS } from './experimental-packages.ts'

/** Offline discovery metadata; installation state and the requested version belong to the running host. */
export interface OfficialBundleCatalogEntry {
  /** Exact npm package name accepted by the existing bundle installer. */
  readonly packageName: string
  /** Package-owned Host platform declaration, available before installation. */
  readonly platforms?: DshBundleManifest['platforms']
  /** Package-owned localized text and a self-contained icon, embedded without provider code. */
  readonly meta: Required<Pick<PluginLocalizedMeta, 'title' | 'description' | 'icon'>>
}

export { OFFICIAL_ON_DEMAND_CATALOG } from './catalog.generated.ts'
