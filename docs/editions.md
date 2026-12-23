# StarMap editions and licenses

This guide explains where a feature belongs and which license covers it.
It describes the boundaries between editions. For availability on a particular
platform, check the release notes for that build.

| Edition | Repository | License | What it is |
| --- | --- | --- | --- |
| **StarMap** (Core / Community Edition) | [b532459418-lab/StarMap](https://github.com/b532459418-lab/StarMap) (this repository) | [MIT](../LICENSE) | Genuinely open source. A complete local-first personal world graph and 3D world atlas that keeps getting real features. |
| **StarMap Plus** | [b532459418-lab/StarMap-Plus](https://github.com/b532459418-lab/StarMap-Plus) | [PolyForm Perimeter 1.0.1](https://polyformproject.org/licenses/perimeter/1.0.1) plus a separate commercial license | Source-available advanced local features layered on top of Core. |
| **StarMap Cloud** | Private | Proprietary | Optional hosted network services: accounts, sync, sharing, social, hosting, billing. |

## How a feature is placed

The test is deliberately simple:

> Can a user, without creating an account and without a network connection,
> complete their whole personal world graph with local StarMap?

A capability needed to manage a personal world graph locally belongs in
Core. Local data stays usable without a subscription. Optional local
extensions belong in Plus. StarMap runs hosted services in Cloud.

**Stays in StarMap (MIT), and keeps growing:**

- World Graph Core, Layer Engine, Layer registry, adapters
- Journey fundamentals, local editor, local data management
- Import, export, public schemas, local backups and recovery
- Map and globe interaction, local search and media management
- Local fields, content blocks, templates, views and public interfaces for
  user-provided agents
- Plugin / Layer SDK
- Bug fixes, performance, accessibility, internationalization, UI improvements

**StarMap Plus (PolyForm Perimeter 1.0.1):**

- Optional local extensions and compatibility with data they produce
- The existing World Graph Loop and Custom Layers & Schema extensions
- Commercial licensing inquiries for use cases that need additional rights

**StarMap Cloud (proprietary):**

- Accounts, multi-device sync and media storage
- Sharing, scoped collaboration, follows and public discovery
- Remote access for user-provided agents, with permission checks
- Hosted AI, automation, metered map services and billing

## Local data and optional services

Local layers have no subscription limit. Cloud quotas apply to layers the
account owns and selects for sync. A bookmark or an invitation to collaborate
does not transfer ownership. Creating a personal layer on someone else's map
uses a slot when that layer syncs. Edits made as a collaborator count toward
the map owner's storage.

Viewing a shared map, forwarding a link and making a copy require different
permissions. A link only grants access to the permitted view. A copy that the
owner allows you to keep can become an independent layer in your library.
See [R15 data exchange](data-exchange.md) for the local export and import
workflow.

A user-provided agent can work within the access its user grants. Remote
operations also depend on the user's current map permissions and service
entitlements. Hosted AI and paid map services are separate from running
your own model.

If a subscription ends, users retain local editing, export and retrieval of
their own data. A quota can pause new uploads or synced layers. A subscription
ending alone does not trigger deletion of originals.

Plus commercial licensing is separate from a hosted subscription. See the
[Plus commercial guide](https://github.com/b532459418-lab/StarMap-Plus/blob/main/COMMERCIAL.md)
for project-specific inquiries.

## What the licenses actually mean

- **MIT** allows use, copying, modification, distribution, sublicensing, and
  sale. Every version of this repository is and stays MIT; nothing is
  relicensed retroactively. Contributions follow inbound = outbound, see
  [CONTRIBUTING.md](../CONTRIBUTING.md).
- **PolyForm Perimeter 1.0.1** is *not* a "no commercial use" license. Any
  purpose is permitted except providing to others a product that competes with
  the software. Using StarMap Plus inside your company, modifying it, or
  self-hosting it for yourself is allowed. Forking it into a competing product
  or service is not. Uses not permitted under PolyForm Perimeter 1.0.1 may be
  available under a separate commercial license from the StarMap-Plus
  repository. Perimeter is source-available, not OSI open source, because it
  restricts a field of use.
- **StarMap Cloud** is a commercial service. Its source is private.

## Version boundary

| Range | Meaning |
| --- | --- |
| StarMap 0.3.x and earlier | Historical MIT releases, shared history with upstream [Aisland-SJL/StarMap](https://github.com/Aisland-SJL/StarMap) |
| StarMap 0.4.0 and later | Independent MIT Core / Community releases from this repository |
| StarMap Plus 0.1.0 and later | PolyForm Perimeter 1.0.1 |
| StarMap Cloud | Proprietary service |

## Names and logos

The code licenses do not cover the StarMap name or logo. See
[TRADEMARK.md](../TRADEMARK.md).
