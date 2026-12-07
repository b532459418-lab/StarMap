# StarMap editions and licenses

StarMap is one product line with three parts. Each part has its own license and
its own repository. This page is the single place that says which is which.

| Edition | Repository | License | What it is |
| --- | --- | --- | --- |
| **StarMap** (Core / Community Edition) | [b532459418-lab/StarMap](https://github.com/b532459418-lab/StarMap) (this repository) | [MIT](../LICENSE) | Genuinely open source. A complete local-first personal world graph and 3D world atlas that keeps getting real features. |
| **StarMap Plus** | [b532459418-lab/StarMap-Plus](https://github.com/b532459418-lab/StarMap-Plus) | [PolyForm Perimeter 1.0.1](https://polyformproject.org/licenses/perimeter/1.0.1) plus a separate commercial license | Source-available advanced local features layered on top of Core. |
| **StarMap Cloud** | Private | Proprietary | Optional hosted network services: accounts, sync, sharing, social, hosting, billing. |

## How a feature is placed

The test is deliberately simple:

> Can a user, without creating an account and without a network connection,
> complete their whole personal world graph with local StarMap?

If the answer is "this capability belongs to the complete local experience", it
goes into the MIT repository. The open-source edition is a product worth using
on its own; paid editions sell *more convenience, more intelligence, and
connectivity*, never the user's own local features.

**Stays in StarMap (MIT), and keeps growing:**

- World Graph Core, Layer Engine, Layer registry, adapters
- Journey fundamentals, local editor, local data management
- Import / export, public schemas
- Cesium globe capabilities and map interaction improvements
- Basic search, basic media management
- Plugin / Layer SDK
- Bug fixes, performance, accessibility, internationalization, UI improvements

**StarMap Plus (PolyForm Perimeter 1.0.1):**

- Advanced local AI, for example turning a folder of photos into a journey, or
  recognizing places, people, and events automatically
- Cross-layer intelligence across travel, film, music, places, and people
- Semantic search and embedding-based retrieval
- AI recommendations
- Advanced visualization such as story mode, timeline movies, generated yearly
  maps, and graph visualization

**StarMap Cloud (proprietary):**

- Accounts and authentication, cloud sync, multi-device
- Friends, sharing permissions, collaboration
- Hosted media, activity feed, notifications
- Cloud AI and recommendation services
- Team and enterprise features, permissions, audit
- Subscription and billing

## Planned V0.7 launch

The first launch plans one StarMap desktop app for Windows.
The desktop app is intended to support account-free local editing, backup, and
import/export. Users can sign in within the same app and choose a library to
sync after previewing and confirming what will be uploaded. Membership applies
to the account in the same app. Installable macOS, Android, and iOS clients are
planned for later releases. The desktop app is for organizing your library.
Phone apps focus on recording on the go and viewing your trips.

The free online account is planned to include ongoing sync, standard maps,
travel records, and 100 MB of cloud storage. The planned personal membership
includes 5 GB at USD 10 per quarter or USD 30 per year. Original artwork and
photos stay on the device. The app creates smaller copies for cloud browsing.
Live Photos can include their paired motion clips. Standalone video uploads
are deferred. Canceling renewal keeps the current term's benefits. After
membership ends, existing friends, layers, and structured records stay in place
without a required retention choice. Over-limit layers become read-only in the
cloud, and new friends and media uploads are subject to free-tier limits. Local
editing and export remain available. After a 30-day grace period, cleanup removes
only the owner's R2 media copies needed to return to the free storage limit.
Users can export copies scheduled for cleanup during the grace period.

Free accounts with 180 days of no qualifying cloud activity may enter an
inactivity cleanup process. Reminder emails with local sync and export options
are scheduled 30 and seven days before cleanup. Signing in, using an active
cloud session, or syncing before cleanup resets the inactivity clock and
cancels the scheduled action.

For online maps in a self-hosted build, the deployer configures the provider
credentials and pays for their usage. The bundled offline basemap remains
available. The official installer plans to offer an explicit option to use your
own key. Platform-funded high-resolution satellite imagery and photorealistic
city 3D are planned membership features with a monthly point allowance. When
the available points are used up, the app switches to the standard map. The
features will follow separate provider authorization and metering checks.

Plus commercial licensing remains available by project. The inquiry is based on
the proposed product, delivery model, and rights the customer needs.

## Planned V0.8 sharing

Open a valid share link in a browser to see the routes, places, photos, and
trip notes the author has shared. Free accounts can create five links per
month, each valid for one, three, or seven days. Members can create 30 links
per month and can also choose one month or three months. Friends-only shares
require sign-in and permission. Private layers remain visible to their
creators, who can invite people to shared layers. The reading page uses the
standard map. Browser editing is a later option, based on how people use the
reading page and what they repeatedly try to edit.

Before public sharing opens, V0.8 plans registration and publishing safeguards,
request limits for free-account uploads and sharing, a public reporting entry,
and takedown controls for share pages and their media.

Free accounts can create 25 online layers. Personal members can create 300.
System layers and layers joined as a guest are exempt from these counts. The
later friends release plans limits of 100 mutual friends for free accounts
and 500 for personal members. Authorized members of shared layers will be
able to rate and comment.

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
