# Data Plan

No external data sources: the artifact is populated by user input and
its own actions (profile, Gold Balls, stats in `app.db`).

3D models are authored GLB assets bundled with the client:

- `client/src/assets/player.glb` — skinned player body + bat prop.
  Body: "Baseball Player" by player.dev
  (https://player.dev/free-3d-models/), CC BY 4.0, credited in the
  in-game How-to-play panel. Bat split from the same model; glove
  modelled in Blender. Pipeline: `art/blender/build_models.py`
  (source model in `art/source/player-source.glb` in the repo).
- `client/src/assets/crowd-fan.glb` — seated crowd fan modelled in
  the same Blender pipeline, merged into one instanced mesh per
  LOD tier (full fan near, armless far) with per-instance colours.

Customization geometry the GLB does not carry (hats, hairstyles,
glasses, eye patches, facial hair, expressions, wristbands,
sponsor patch, back number, bat silhouettes, tape wrap) is
parametric, sized from the player model's own measurements, in
`client/src/game/accessories.ts`, `playerModel.ts` and
`renderer.ts`. The GLB's built-in cap/hair are hidden because the
cap brim is modelled at eye level. Kit designs are canvas pattern
textures (`textures.ts`); sponsor brands are fictional (`brands.ts`).

Stadium, boards and effects are original procedural geometry in
`client/src/game/renderer.ts`. No other third-party assets.

Outfit render sets (wave, dragon, sunrise, planet, bamboo, bolt,
lava, frost jerseys/pants/bats) were designed from generated
concept sheets kept in the private repo at `reference/outfits/`
(media.image_gen, 2026-12-30); the in-game artwork is original
canvas pattern drawing in `client/src/game/textures.ts` derived
from those renders. No scraped imagery.

Keeper (catcher) and the Duel/Career CPU PiP slugger reuse the same
bundled authored player GLB (catcher role + mini-scene clone); mask,
chest protector and shin guards are simple in-scene gear geometry.
No new external assets or data sources this round.
