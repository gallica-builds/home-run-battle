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

Garment artwork round (2026-12-31): jerseys and pants now wear
composed canvas artwork (chest emblem, arched design wordmark,
collar/hem bands, sponsor chest print, nameplate and number printed
into the back cloth) on cylindrical UVs rewritten from rest position
in `playerModel.ts`; the painting lives in `textures.ts`
(`garmentTexture`). Catalog display names were renamed to design
names with item IDs unchanged. No new external assets or sources.

Outfit artwork round (2026-12-31): every jersey/pants/bat design is
a composed emblem illustration painted into the garment cloth
(`drawMotif`/`garmentTexture`/`batTexture` in `textures.ts`) — chest
emblem + arched design wordmark, side-panel mini emblem, thigh
emblem, side-stripe name, bat tip emblem + name down the barrel.
Nameplate and number are printed into the back of the jersey
texture (plus a small front number); no floating cards, and the
dead procedural character that carried one was removed. Scatter
prints (camo blobs, polka clusters, confetti, galaxy speckle) were
replaced with placed emblem medallions across all slots. Five new
hero sets (Kaiju Rampage, Comet Rocket, Crown Champion, Harbour
Anchor, Tiger Claw) span jersey/pants/bat/hat/shoes with set
bonuses wired in `modes.ts`. All artwork is original canvas
drawing; no new external assets or sources.

Cutout outfit round (2026-12-31): outfits are full-cutout composed
artwork (scene + emblem across front/back/sleeves for jerseys,
front panel only for pants, back plain), seeded per item so
same-family designs compose differently; design names are never
printed on cloth. Five fabric materials (ribbed knit, sport mesh,
satin sheen, cotton weave, quilted stitch) texture the artwork.
The in-app costume editor paints the flat cutout template
(back left, front right; pants front only) with brush/fill/stamps/
eraser and material choice; designs persist as validated JSON in
the profile slugger record (`customJersey`/`customPants`) via the
`saveCustomDesign` action and wrap onto the garment UVs. No new
external assets or sources.

Model loading (2026-12-31): player/crowd GLB bytes ship inside the
JS bundle as generated base64 modules (`client/src/assets/*Glb.ts`,
generated from the bundled .glb files) and parse from memory,
because fetching the .glb asset never landed in the Muse
web-space iframe (no batter/pitcher/keeper/crowd) while the share
link worked.

Face round (2026-12-31): the GLB face primitive's fixed peach
texture is replaced at runtime by a canvas head-wrap painted in
the equipped skin tone with the expression (eyes/brows/nose/
mouth/blush/jaw shading) at the model's measured UV landmarks
(`headTexture` in `textures.ts`), so face, neck and arms match.
Hat/hair domes are skull-matching ellipsoids; ear flaps join the
helmet rim; brims protrude a real shade's length; glasses, patch
and facial hair seat on the measured face surface. No new
external assets or sources.

Face proportion / jaw round (2026-12-31): facial features are
painted at head-circumference scale in the head wrap (eye centres
u 0.5±0.068, mouth ~0.05 m wide) instead of clustered in the
middle of the face, and the GLB head ellipsoid is reshaped at
load (`reshapeHead` in `playerModel.ts`) into a jaw profile that
meets the neck under a clean curve; the collar is a conical band
hugging the neck. No new external assets or sources.

Stadium vibe / particles / reticle round (2026-12-31): each park
has a scene identity (`palette.vibe` in `stadiums.ts`) — Aurora
Field animated northern-lights curtains + stars + moon over snow
peaks and pines, Harbor Day water/lighthouse/sailboats/gulls,
Mesa Sunset buttes/cacti/huge low sun, Palm Cove ocean/palms/
umbrellas, Neon Dome neon-ringed shell, Slugger Park dusk skyline.
Hit particles are additive star sparks with white-hot cores.
Reticle/pitch-box drawn at the same 0.74 m/zone-unit scale as the
ball; swipe aim clamped to AIM_LIMITS (5% of reticle stays in box).
No new external assets or sources.

Helper-bone round (2027-01-02): technique from
https://x.com/kasgamestudio/status/2138607853392773198 — forearm
twist distributed along the forearm, elbow bend split across
three helper pivots retaining thickness, shoulder helper keeping
deltoid roundness when the arm rises, finger-joint helpers
sharing the grip curl. Implemented as real runtime helper bones
added to every PlayerModel skeleton (batter, pitcher, keeper,
Duel/Career CPU) in `client/src/game/playerModel.ts`, with a
share of nearby skin weights redistributed onto them and each
helper driven at a fraction of its parent joint's rotation in
`pose()`. No new external assets.

Ajian Motion evaluated and dropped this round
(https://github.com/Ajian-Motion/ajian-motion): the licence map
in the repo (NOTICE.md) puts the engine and standalone motion
data (JSON/BVH) under MIT, with the Ajian AC02 sample character
under separate non-commercial terms, so motion-only use without
the character would be licence-safe. But the 200-preset library
(Motions/index.csv) is locomotion/manipulation (stairs, vaults,
carrying, doors, sitting) with no baseball swing or pitch, and
generating a custom swing/pitch plus retargeting it onto the
17-bone slugger rig requires running that repo's code, which
failed an execution-risk check in this environment, so no
bat/glove contact proof could be produced. Slugfest poses are
JointPose targets solved with two-bone IK precisely so hands
stay stacked on the bat handle and the ball stays in the glove;
adopting BVH retarget without a contact-proven hero test would
risk exactly that. Revisit only with a sandboxed run and a
frame-checked swing/pitch contact test.
