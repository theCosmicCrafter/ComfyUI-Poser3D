# Bundled character assets

The bundled bodies are offline poseable figures generated from MakeHuman Community's CC0 base mesh, default skeleton, default skin weights, and CC0 macrodetail morph targets. They do not contain or derive from the previously bundled third-party segmented mannequin meshes.

Pinned upstream commit: `a8bc2d54ff0ac92e78ff71431b1023eda42bf482`

## Included variants

| File | Use | Vertices | Joints | SHA-256 |
| --- | --- | ---: | ---: | --- |
| `body_female.glb` | Default stylized female mannequin | 13,380 | 49 | `c67672cf5189b468247e853e0c62bbcf717552bb21f9f1b4ef3c09e09578fc40` |
| `body_male.glb` | Default stylized male mannequin | 13,380 | 49 | `77121e0f0bfb8f31199c3b23b07cb98bf480b7ddb8432dbcdd021b981a840942` |
| `body_female_realistic.glb` | Optional realistic female body | 13,380 | 49 | `3a0c0c76d790e6cc6221aa2bfedc5fe0490106d24b7e9d206b7cb1ba396da152` |
| `body_male_realistic.glb` | Optional realistic male body | 13,380 | 49 | `8325061adc3333f7ee03ef074bd8fd838b64556801bcb59f65ed8774ae82d11e` |
| `body_child.glb` | Smooth adjustable child-size mannequin | 13,380 | 49 | `38bb794d3e8dfbdbb0a9d9f231c12a2bcc01a9ffb7f1272eecbc85591feefabe` |
| `figure.glb` | Neutral compatibility figure | 13,380 | 19 | `bfd8b1888cf4d8c05a3f2b66ebb14e62be0ac6f112e32718c773c7ef8c890ca7` |

The default stylized bodies use the same proportions and rig as the realistic variants, then suppress localized facial, nipple, and sexual surface relief so they read as smooth pose mannequins. The realistic adult variants preserve the natural MakeHuman surface detail. The four adult variants average the Caucasian, Asian, and African young-adult macrodetail targets rather than copying one ethnicity-specific face.

`body_child.glb` averages all six Caucasian/Asian/African female/male child macrodetail targets into one sex-neutral child mannequin, then applies the same smoothing process. It is intentionally smooth and non-anatomical, is offered only as a stylized posing/layout body for non-sexual scenes, and has no realistic child counterpart.

## Sources

Core CC0 inputs:

- `https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/3dobjs/base.obj` — SHA-256 `8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c`
- `https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/rigs/default.mhskel` — SHA-256 `99f179bce0aa850b45d4191a1d0d234c5851f881c057439470ded3bddf729a24`
- `https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/rigs/default_weights.mhw` — SHA-256 `0f3641d651ae3d00ad6b4ccee43142edb109d3bd909d27d9e4139ef1beed8625`

Macrodetail morph inputs, all below `makehuman/data/targets/macrodetails/` in the same pinned repository:

- `caucasian-female-young.target` — `118379f6e8ba9266247fdb8788a20e1df40a239f97ced0b9905bcbcc74f6e820`
- `asian-female-young.target` — `095fe79694fa19e1fe98d93009ec116199bd524e081c640351a10eccf2cca1eb`
- `african-female-young.target` — `92d61eeb3c164b421fd5a7c3537ee45e7e1a51de4d49bf312e19c3df2be1d8fc`
- `caucasian-male-young.target` — `70e228ba7164737dae664454394536fc5935fa48d333c1a97d77e2dc6eacc5f5`
- `asian-male-young.target` — `ed2e8c191cb6b87b4a2d97c80486acb2604fa549316c7aa2a738a5d5a14334dc`
- `african-male-young.target` — `894abc1fbb3d28543a51fef16f89d5d4bdf9aa2e1534413339811a3d47818b7d`

Child macrodetail morph inputs, also below `makehuman/data/targets/macrodetails/`:

- `caucasian-female-child.target` — `17fc408839c0a407bf4efd96d9af7eebcdf20d74698659f3597b0647ed6b147e`
- `asian-female-child.target` — `a4fffea45a475a24a0a7332dac28a07dfd60a9af9eb50b61ed5abd1178197f75`
- `african-female-child.target` — `f88b8f252df8a9a3f35f78e1664983e9a30756bca1e454afce39438296eb7b41`
- `caucasian-male-child.target` — `401b9b0349c88dc7aacb81e71f67daf747fecde0f7fd7f3f6e10fb2ce5586d1e`
- `asian-male-child.target` — `c1b56e9cc549cd7c463f407557d7adceaa217b528c600d34c19df98bc3d6472e`
- `african-male-child.target` — `5b89c85ed7ba9984b5e57a5844b10eb74ab7fcfa79f77a5a3ec697dd860969ed`

Localized CC0 morph-index inputs used only to identify the patches smoothed in the stylized variants:

- `makehuman/data/targets/breast/nipple-size-decr.target` — `af1a11c39faaef789dc0c9e9a88f9dc2f703df460a07a0c17a7d849dbd268d5c`
- `makehuman/data/targets/pelvis/bulge-decr.target` — `a4c13aee1da6179ffe61f2a64af464e4254b9a75128929837fc694a39359ec80`

## Rebuilding the detailed variants

`tools/build_body_assets.py` is the offline, deterministic builder used for the four detailed adult variants and the child mannequin. It is a development utility, not a runtime dependency. Place the pinned files above in one source directory, verify their hashes, then run:

```bash
python tools/build_body_assets.py --source-dir /path/to/pinned-makehuman-inputs --output-dir assets/characters
```

The release assets were validated by rebuilding all five detailed variants byte-for-byte to the SHA-256 values in the table. `figure.glb` is a legacy neutral compatibility figure generated from the same CC0 base mesh, rig, and weights with only the 19 core body joints retained.

License: Creative Commons CC0 1.0 Universal, as stated in the upstream asset headers and the pinned MakeHuman repository license (`https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/LICENSE.md`) and asset license (`https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/LICENSE.ASSETS.md`). No proprietary reference assets are included.
