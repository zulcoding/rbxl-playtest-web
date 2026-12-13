# .rbx fixture place

`Place.rbxl` (966 bytes) is a real, small binary place embedded by the
.rbx test fixture builder (`../makeFixture.ts`) as the
`objects/<digest>` place object, per the real archive spec
(`docs/rbx-archive-format.md`). It contains a Workspace with an
anchored Baseplate + SpawnLocation (explicit CFrame, per exporter
authoring rule) and a ServerScriptService `Main` script.

Regenerate with Rojo 7.7.1:

```sh
rojo build default.project.json -o Place.rbxl
```

Verify the Lune exporter accepts it:

```sh
lune run ../../exporter/export.luau -- Place.rbxl /tmp/out.json --deterministic
# exported Place.rbxl -> /tmp/out.json: 6 instances, 1 scripts, 0 assets, 2 warnings
```
