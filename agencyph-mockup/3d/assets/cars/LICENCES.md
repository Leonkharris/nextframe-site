# Car models: licences

## car-concept.glb

- **Title:** Car Concept
- **Author:** Eric Chadwick, for Darmstadt Graphics Group GmbH (2024). It is based on "Free Concept Car 004" by Unity Fan, which was released as public domain (CC0).
- **Source:** https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept
  (file `glTF-Binary/CarConcept.glb`; the untouched original, its `LICENSE.md` and `metadata.json` are kept in `blender/assets/cars/car-concept/`)
- **Licence:** Creative Commons Attribution 4.0 International (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/legalcode
  The model's `LICENSE.md` states: "This license excludes logos and associated trademarks." The Khronos and 3D Commerce logos in the textures are therefore not covered, and they have been removed (see below).
- **Fetched:** 2026-12-11, from raw.githubusercontent.com. No sign-in, no key, no payment.
- **Attribution shown on the site:** "Credits" line in the contact panel.
- **What was changed** (`blender/_cars/car_prep.py` in headless Blender, then `blender/_cars/car_pack.py`):
  - **Parts removed:**
    - Windshield wipers and wiper base (24.8k triangles).
    - Engine, pedals, hood interior and underside, rear hatch interior.
    - Licence plate (it carried the Khronos logo) and steering-wheel emblem.
  - **Decimation (Blender Decimate, collapse):**
    - Rims to 40 %.
    - Brake calipers and seat frames to 50 %.
    - Total 213,347 → 142,694 triangles.
  - **Merged:** all parts joined into one mesh, so each car is drawn as one primitive per material.
  - **Logos painted out:**
    - Licence-plate and emblem atlas set to black.
    - Tyre sidewall colour map made plain rubber.
    - Embossed Khronos and 3D Commerce marks flattened in the sidewall normal map.
    - Generic tyre markings (DOT, treadwear) kept.
  - **Textures:**
    - Re-encoded as JPEG (q85–88).
    - 2048 px occlusion map reduced to 1024 px.
  - **Compression:**
    - Normals quantized to 8-bit and UVs that lie in 0..1 to 16-bit (`KHR_mesh_quantization`).
    - 11.2 MB → 3.7 MB.
  - **At run time (`src/cars.js`):**
    - **Scale:** scaled to 4.55 m long, and narrowed to 2.02 m in the car's own width axis only (the wheels stay round).
    - **Materials:**
      - Paints replaced by our own clearcoat paints: lime, silver, pearl white, graphite.
      - Second paint slot set to gloss black.
      - Glass replaced by dark tinted glass (no transmission pass).
      - Lamps off.
    - **Contact shadow:** a soft contact shadow is added under each car.
- **Branding:** none. This is an unbranded concept design and no make is named anywhere.

## Rejected candidates

- **three.js examples `ferrari.glb`:** the example page credits a Sketchfab user but gives no licence. The Sketchfab model page and API return "Not found", so its licence cannot be read at the source. It is also a recognisable real make (Ferrari 458). Not used.
- **Poly Haven:** its only car is `covered_car` (a car under a tarp). Not a showroom car.
- **Sketchfab originals (including Unity Fan's CC0 concept car):** downloading needs a login, so they were skipped.
