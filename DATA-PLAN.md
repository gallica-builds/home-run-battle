# Data Plan

No external data sources for game state: the artifact is populated by user
input and its own actions (profile, Gold Balls, stats in `app.db`).

## Bundled 3D asset (build-time)

- Rigged player model: "Baseball Player" by vinish.dev, CC BY 4.0
  (recoloured per slugger look; credit shown in the menu).
  - Source page: https://vinish.dev/free-3d-models/athletes
  - Model file bundled at `client/src/assets/baseball-player.glb`
    (17-bone skinned skeleton, bat skinned to the right hand; swing and
    windup are procedural IK poses on that skeleton).
  - License: https://creativecommons.org/licenses/by/4.0/
- Sources checked and not used: Mint CC0 baseball models (static, unrigged),
  Sketchfab baseball players (display-only / paid / account-gated),
  Quaternius / Poly Pizza (no rigged baseball player found),
  Coyotelikes 3D Baseball Kit on itch.io (paid; free sample is a fielder).
