# Changelog

Check your deployed version at `https://<your-domain>/health`.

## 1.2.2 (2026-12-05)

- **Fixed an HTTP-mode heap leak** that aborted the process with
  `JavaScript heap out of memory` after a few days of steady `/mcp` traffic.
  Stateless mode builds a server per request (the transport cannot be reused).
  The constructor also registered a `process` `SIGINT` handler that closed over
  that instance and was never removed, so every server — its tools, Zod
  schemas, and Ajv validator, about 0.6MB — stayed reachable after
  `close()`. Forced GC could not reclaim them; a few thousand calls reached
  the ~2GB heap limit. Signal handling is now one listener on the long-lived
  stdio server only, and each HTTP request drops its server and transport when
  the response finishes.

## 1.2.1 (2026-09-19)

- **Menu tools read the real Menus v2 document.** `GET /menus/v2/menus`
  returns `{ menus: [...] }` with groups under `menuGroups` (nested) and items
  under `menuItems`; the tools expected a bare array of `groups`/`items`, so
  `toast_search_menu_items`, `toast_list_menu_groups` and
  `toast_get_items_by_category` threw `menus.forEach is not a function` and
  `toast_list_menus` returned the container with `count: undefined`. All of
  them now go through one `fetchMenus()` helper that unwraps the document,
  guards against a missing menus array, and walks nested groups. Both
  spellings of the group/item keys are accepted.
- **`toast_get_menu` and `toast_get_menu_item` no longer 404.** Menus v2 has
  no per-menu or per-item endpoint; they select from the document instead.
- **`toast_search_menu_items` returns each item once** with a `foundIn` list
  of the menu and group placements it appears under, since the same item guid
  sits on every menu that lists it.
- **Unit tests added** (`npm test`): fake-client tests for the menu tools,
  with a fixture shaped after a live document.

## 1.2.0 (2026-09-01)

Every fix below was found by testing against live production restaurants and is
verified by the new validation gauntlet (`npm run validate:live`), which now
passes 12/12 against a real account.

- **Item sales report rebuilt.** It previously collapsed every selection into a
  single arbitrary bucket (grouping on a field Toast never populates), reported
  discount-net prices as gross, and subtracted discounts twice. It now groups on
  the menu item reference, sums preDiscountPrice as gross, and reports price as
  net. Real per-item results for the first time.
- **Discount report counts item-level comps.** Loyalty rewards and single-item
  discounts live on the selection, not the check, and were invisible. The report
  now reconciles to manager logs to the cent, and no longer emits literal
  "undefined" discount ids.
- **Sales summary counts item-level comps** the same way, so discountAmount and
  grossSales agree with the discount report and with Toast Web.
- **Schema fix for every optional numeric parameter.** Optional numbers were
  advertised as strings and then rejected ("Expected number, received string"),
  making those parameters unreachable. The advertised schema now matches
  validation, and numeric strings from older clients are coerced.
- **Pagination is concurrent and capped.** Order-scanning tools fetch pages in
  batches of 4 with a 60-page safety cap, ending multi-minute hangs on
  customer search, loyalty, and top-customer tools. Scan windows tightened.
- **Validation gauntlet added** (`scripts/validate-live.mjs`): schema sweep of
  every read tool plus arithmetic invariants (hourly sums to the day, gross
  minus discounts equals net, discount report equals summary, item gross >= net).

## 1.1.1 (2026-08-30)

- Per-call `restaurantGuid` override fixed (auth interceptor no longer stomps
  the Toast-Restaurant-External-ID header). Multi-location queries work.
- Named locations: set `TOAST_LOCATIONS` to {"Name": "guid", ...} and every
  tool accepts location names; adds `toast_get_locations`.

## 1.1.0 (2026-08-30)

- Remote mode: streamable HTTP transport with shared-secret auth for use as a
  claude.ai custom connector. Write tools disabled by default; three-lock
  safety (env flag, dry-run default, per-call confirm_write) when enabled.

## 1.0.x (2026-08-28)

- Fixed the authentication response parsing that prevented the original
  project from ever completing a live API call, plus list endpoints
  (ordersBulk), restaurant scoping headers, the labor report, and type errors.
