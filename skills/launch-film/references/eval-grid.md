# Launch Film Evaluation Grid

Grade every cut directly against the fresh studio reference sheets pulled for this run (default benchmark: Claude's airy full-window kinetic style), paired with the lead model's full-audio watch.

## 5 Axes (Score 1 to 10 Each)

| Axis | 9 to 10 (Studio Launch) | 5 to 6 (Dev Demo) | 1 to 4 (Cut / Pivot) |
| --- | --- | --- | --- |
| **1. Hook & Momentum** | Immediate visual interest and energy; pulls you straight into a live world without sluggish ramps or generic hero chrome. | Clean opening that takes too long to move or parks on one shot. | Static title card, logo intro, or slow screencast. |
| **2. Story & Taste** | One cohesive real-world project or human scenario; causal flow (`but`/`therefore`), withheld `2 + 2` payoff, retellable in one sentence; zero feature checklists or reference knockoffs. | Decent premise that drifts into disconnected controls or over-explains the joke. | Feature tour, SaaS checklist, or reference clone. |
| **3. Framing & Motion Parity** | Matches studio reference breathing room and dynamism: crisp floating `1.0x` app windows, brief `1.4x to 1.8x` push-ins only on focal actions, fluid lateral pans/pull-outs, lively multi-cursor energy, cohesive palette. | Good art trapped in cramped `3x` macro zooms, static parked framings, or stiff slide-deck fades. | Claustrophobic crops, jerky camera, mismatched styles, or static mockups. |
| **4. Real Product Proof** | Real mounted product UI performing authentic actions with immediate visual payoff and clean continuity on every transition. | Real UI works, but slow dead pauses or cluttered layout blunt the payoff. | Faked UI, blank flashes, clipped text, broken controls, or continuity errors. |
| **5. Audio & Close** | Original upbeat score with natural ending and tactile Foley (`-14.0 LUFS`, `<= -2.0 dBTP`), clean sparse closing lockup matching the landing page's first click. | Clean loudness with generic or synthetic Foley, or cluttered closing card. | Clipping (`> -1.0 dBTP`), harsh brittle noise, abrupt audio cuts, or broken close. |

## Blockers (Automatic No-Ship)

Reject any cut with one or more real defects:

1. Blank or flash frames, clipped text, broken controls, or continuity glitches across cuts.
2. Faked product UI where real mounted UI was promised, or visible dev chrome (`nextjs-portal`, debug HUDs, stray toasts).
3. Audio clipping (`> -1.0 dBTP`), harsh/broken Foley, missing audio, or an unwatched master.
4. Verbatim reference slogan or gag knockoff.

## Stop Rule

- **Ship (master at 60 fps):** Blind Opus Critic `>= 8/10` overall, zero blockers, and clean Neon full-audio watch.
- **Iterate (`v1` to `v3` max):** Send only the Top 3 surgical timestamped fixes (picture + audio merged) to the same persistent builder thread. Drop or pivot if a cut gains `< +1` point across two rounds.

## Blind Reviewer Output Format

```markdown
Overall: X/10
Verdict: Ship | Iterate | Pivot

| Axis | Score | Evidence (timestamp / frame) |
| --- | --- | --- |
| 1. Hook & Momentum | X/10 | ... |
| 2. Story & Taste | X/10 | ... |
| 3. Framing & Motion Parity | X/10 | ... |
| 4. Real Product Proof | X/10 | ... |
| 5. Audio & Close | X/10 (lockup + meters only if muted) | ... |

Blockers: none (or bulleted list with exact timestamps)

Top 3 Surgical Fixes (highest score leverage first):
1. [t=..s] ...
2. [t=..s] ...
3. [t=..s] ...
```
