# Clear, Hold on a card, and Stop: three phone actions

Beads: `frontdesk-9ia.5`, `frontdesk-9ia.6` and the Clear bead. The owner chose the behaviour of Stop on 2026-12-23
("Stop only on a held project's row") and asked for the rest to be built on 2026-12-30.

## Clear

- A notice (a note, a failed run, a finished bead) carries one action, `item.clear`. It closes the item and does
  nothing else. Dialogs, turns and handed-back beads never carry it.
- It passes the item's own check: open, its one-time code, an action it offers.
- The page still counts such an item as a notice, not as something that needs the owner.
- Clearing a finished bead hides its card only. Its branch stays in the list of branches that wait.

## Hold and Lift hold on a handed-back card

- The snapshot gives a LaunchBox bead item its `projectId`. The project is in the same snapshot already.
- The card shows the button of that project's row: Hold, or Lift hold, or "on hold, lift it at the Mac". It sends the
  same `project.hold` and `project.unhold`, with the same guards and the same second tap where only the Mac can lift.
- So a card whose Retry was refused because the project is held offers Lift hold beside the refusal.

## Stop

1. A held project that still has running beads lists them on its row: `runs: [{ id, title, startedAt, stopping }]`.
   A project that is not held has no `runs`, so the page offers no Stop there.
2. Stop takes two taps. The first says "Stop: tap again".
3. The answer is `project.stop` with the project, the run, and the hold time the page showed.
4. Just before it acts, the broker reads LaunchBox again. It refuses unless the project is inside the profile, is on
   hold since the time the page showed, and the run is running or queued, for a bead of that project.
5. It then calls LaunchBox's own stop, which asks the run to end at its next safe point. LaunchBox keeps unfinished work
   and hands the bead back. The project is held, so nothing starts again until the hold is lifted.
6. The row says "Stopping" until the run has ended.

A run of a job that is no bead, and a run in another project, never show and cannot be stopped.
