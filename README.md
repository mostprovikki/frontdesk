# frontdesk

frontdesk reaches the owner on the phone when a coding agent on this Mac needs them.
A broker watches herdr sessions and LaunchBox runs, applies the owner's contact policy and sends a Bark push.
The owner answers on one phone page, and the broker carries that one answer back behind guards.

## Set it up

- Read the guide: `docs/setup/SETUP.md`, or open `docs/setup/setup.html` in a browser. It starts with what you let in.
- To use it: `node bin/frontdesk.mjs setup`, and later `node bin/frontdesk.mjs update`.
- The guide is written in `docs/setup/content.mjs`; `node scripts/guide.mjs` makes both files.

## Test

```bash
npm test
```

## Docs

- Design: `docs/superpowers/specs/2026-12-17-stage-a-reach-the-owner-design.md`
- Plan for the core: `docs/superpowers/plans/2026-12-17-frontdesk-core.md`
