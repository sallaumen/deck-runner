# Station v4 — visual review contract (isolated preview)
- Audience: operator at the Steam Deck, one glance to identify work, queue, load, and blockers.
- Primary actions: inspect running/queued tests, filter project, view blockers; no mutations in this preview.
- Hierarchy: operational state > two capacity tracks > project identity and current/last result > telemetry and history.
- Direction: physical, dark precision instrument, not dashboard card collage. Neutral metal, status-colored signals, project colors only when they encode identity. Thin dividers, sharp typography, no extra decorative pills.
- Target viewports: 1280x800, 800x500. Long labels truncate with full accessible title; exact counts stay visible; keyboard focus visible; reduced motion respected.
- Interaction scenarios: normal/idle, live workload, simulated saturation, simulated disk blocker, stale/no-read/permission (read-only), partial sensors, and empty history.
- Original station art/robot remains; no additional dependency. 

## Rendered review (2026-12-10)
- 1279×800 actual CSS viewport: six projects, no horizontal/vertical overflow; continuous telemetry, two rails, chart and weekly row visible.
- 800×500: four projects per page, no horizontal/vertical overflow; task rail width ~221px; all seven readings fit. Corrected intrinsic capacity grid clipping, checked compact state after correction.
- Live: real Deck status, actual task and latest result, read-only proxy; source weekly daily snapshot.
- Saturated sample: 8 running, 16 waiting; 10 visible parcels +6; filter atlas 4 running/8 waiting; cleared via Enter; focus returns to running tab with solid outline.
- Blocked sample: 5 queued, disk restriction; storage dialog opens, cleanup disabled, Escape closes.
- Idle sample: five nominal vacancies, no phantom queued parcels, original cargo illustration, action to project list. Missing sensors honestly show dashes. Simulated history unavailable.
- Offline observed before preview restart: no signal, stale data labeled, reconnect message. 
- Static JS syntax checks passed. Reduced motion CSS exists; OS reduced-motion behavior was not independently emulated. No full automated accessibility/touch target audit, no deployment or merge; screenshots inspected in browser but not exported as persistent artifacts.
