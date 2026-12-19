#!/usr/bin/env node
/** Fixture slice22 (ADR-0059): tiga pad di-tween Position/Color/
 * Transparency (satu ber-DelayTime) oleh script server; capture
 * deterministik memperlihatkan pose akhir. */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const instances = [];
const vector = (v) => ({ $type: 'Vector3', value: v });
const color = (v) => ({ $type: 'Color3', value: v });
const cf = (p) => ({ $type: 'CFrame', value: { position: p, rotation: [1,0,0,0,1,0,0,0,1] } });
const c255 = (r,g,b) => [r/255,g/255,b/255];
function add(parentId,key,className,name,properties){
  const id = parentId ? `${parentId}/${key}` : key;
  instances.push({id,className,name,parentId,...(properties&&{properties})});
  return id;
}
add(null,'game','DataModel','DataModel');
add('game','workspace','Workspace','Workspace',{Gravity:196.2,FallenPartsDestroyHeight:-500});
add('game','lighting','Lighting','Lighting',{ClockTime:12,Brightness:2,
  Ambient:color([.35,.35,.38]),OutdoorAmbient:color([.35,.35,.38]),
  EnvironmentDiffuseScale:0,EnvironmentSpecularScale:0,GlobalShadows:false});
add('game','sss','ServerScriptService','ServerScriptService');
const world='game/workspace';
add(world,'floor','Part','Lantai',{Anchored:true,CFrame:cf([0,-.4,0]),Size:vector([40,.8,24]),
  Color:color(c255(26,28,38))});
add(world,'spawn','SpawnLocation','SpawnLocation',{Anchored:true,CFrame:cf([0,.5,9]),
  Size:vector([6,1,6]),Color:color(c255(90,90,100))});
for (const [key,name,x,tint] of [['pad-a','TweenPadA',-8,c255(255,140,0)],
  ['pad-b','TweenPadB',0,c255(0,200,140)],['pad-c','TweenPadC',8,c255(0,180,255)]]) {
  add(world,key,'Part',name,{Anchored:true,CFrame:cf([x,1,0]),Size:vector([3,2,3]),Color:color(tint)});
}
const scriptId = add('game/sss','tween','Script','TweenFixture');
const source = `
local TweenService = game:GetService("TweenService")
local a = workspace:WaitForChild("TweenPadA")
local b = workspace:WaitForChild("TweenPadB")
local c = workspace:WaitForChild("TweenPadC")
TweenService:Create(a, TweenInfo.new(0.8, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
  { Position = Vector3.new(-8, 7, 0) }):Play()
TweenService:Create(b, TweenInfo.new(0.8, Enum.EasingStyle.Linear),
  { Color = Color3.fromRGB(255, 60, 200), Transparency = 0.35 }):Play()
local delayed = TweenService:Create(c,
  TweenInfo.new(0.5, Enum.EasingStyle.Back, Enum.EasingDirection.Out, 0, false, 0.3),
  { Position = Vector3.new(8, 5, 0) })
delayed:Play()
print("tween-fixture", tostring(delayed.PlaybackState),
  TweenService:GetValue(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.Out))
`;
const bundle={schemaVersion:1,meta:{gameName:'TweenFixture',exportedAt:'1970-01-01T00:00:00Z',
  exporterVersion:'fixture-generator-1',sourceRbxl:'synthetic (tools/fixtures/make-tween-fixture.mjs)'},
  instances,scripts:[{instanceId:scriptId,runContext:'server',source}],assets:[],warnings:[]};
const out=fileURLToPath(new URL('test/fixtures/tween-bundle.json',new URL('../../',import.meta.url)));
writeFileSync(out,`${JSON.stringify(bundle,null,2)}\n`);
console.log(`wrote ${out}: ${instances.length} instance`);
