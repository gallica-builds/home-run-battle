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
  the same Blender pipeline, instanced per part.

Stadium, boards and effects are original procedural geometry in
`client/src/game/renderer.ts`. No other third-party assets.
