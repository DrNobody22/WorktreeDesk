#!/usr/bin/env node
/** Build a self-contained ARM64 Flutter Mac app with the installed Apple CLT. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {flutterSdk, flutterEnv, nodeRuntime} from './flutter-tools.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const project=path.join(root,'flutter_app');
const {values}=parseArgs({options:{output:{type:'string'},'include-local-settings':{type:'boolean',default:false}}});
const sdk=await flutterSdk(root);
const flutter=path.join(sdk,'bin','flutter');
const bundle=path.resolve(root,values.output || 'Worktree Desk Flutter.app');
if(!bundle.endsWith('.app'))throw new Error('输出路径必须以 .app 结尾。');
const marker='worktree-desk-flutter.json';
const bundleId='local.louis.worktree-desk.flutter';
const buildRootHash=createHash('sha256').update(root).digest('hex');
const packageInfo=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
const version=packageInfo.version;
const env=flutterEnv(root);
const run=(command,args,options={})=>execFileSync(command,args,{cwd:project,env,stdio:'inherit',...options});
if(process.platform!=='darwin'||process.arch!=='arm64')throw new Error('此构建脚本面向 Apple 芯片 Mac。');
try{await fs.access(flutter);}catch{throw new Error('请安装 Flutter SDK，或设置 FLUTTER_ROOT。参见 flutter_app/README.md。');}
const runtime=await nodeRuntime();
async function verifyExisting(){
  const st=await fs.lstat(bundle).catch(()=>null);if(!st)return;
  const old=await fs.readFile(path.join(bundle,'Contents','Resources',marker),'utf8').then(JSON.parse).catch(()=>null);
  if(st.isSymbolicLink()||!st.isDirectory()||old?.bundleId!==bundleId||(old?.buildRootHash!==buildRootHash&&old?.root!==root))throw new Error(`同名应用来源无法确认，已保留：${bundle}`);
}
await verifyExisting();
run(process.execPath,[path.join(root,'node_modules','typescript','bin','tsc'),'-p',path.join(root,'tsconfig.server.json')]);
run(flutter,['pub','get']);
run(flutter,['precache','--macos']);
run(flutter,['assemble','--output=build/native','-dTargetPlatform=darwin','-dBuildMode=release','-dDarwinArchs=arm64','-dTargetFile=lib/main.dart','release_macos_bundle_flutter_assets']);
const engine=path.join(sdk,'bin','cache','artifacts','engine','darwin-x64-release','FlutterMacOS.xcframework','macos-arm64_x86_64','FlutterMacOS.framework');
const appFramework=path.join(project,'build','native','App.framework');
await fs.mkdir(path.dirname(bundle),{recursive:true});
const stagingDirectory=await fs.mkdtemp(path.join(path.dirname(bundle),'.worktree-flutter-'));
const stage=path.join(stagingDirectory,path.basename(bundle));
const contents=path.join(stage,'Contents');
const resources=path.join(contents,'Resources');
const backend=path.join(resources,'backend');
const cache=await fs.mkdtemp(path.join(os.tmpdir(),'worktree-flutter-swift-'));
const xml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
try {
  await fs.mkdir(path.join(contents,'MacOS'),{recursive:true});
  await fs.mkdir(path.join(contents,'Frameworks'),{recursive:true});
  await fs.mkdir(path.join(backend,'scripts'),{recursive:true});
  await fs.mkdir(path.join(backend,'runtime'),{recursive:true});
  // ditto preserves framework version symlinks and resource layout.
  run('/usr/bin/ditto',[engine,path.join(contents,'Frameworks','FlutterMacOS.framework')]);
  run('/usr/bin/ditto',[appFramework,path.join(contents,'Frameworks','App.framework')]);
  run('/usr/bin/xcrun',['swiftc','-O','-D','WORKTREE_DESK_STANDALONE','-target','arm64-apple-macos13.0','-module-cache-path',cache,
    '-F',path.dirname(engine),'-framework','Cocoa','-framework','FlutterMacOS','-framework','UniformTypeIdentifiers',
    '-Xlinker','-rpath','-Xlinker','@executable_path/../Frameworks',
    path.join(project,'native','Host.swift'),path.join(project,'macos','Runner','AppDelegate.swift'),path.join(project,'macos','Runner','GitSupport.swift'),path.join(project,'macos','Runner','MainFlutterWindow.swift'),
    '-o',path.join(contents,'MacOS','WorktreeDesk')]);
  await fs.cp(path.join(root,'dist-server'),path.join(backend,'dist-server'),{recursive:true});
  await fs.copyFile(path.join(root,'scripts','flutter-backend.mjs'),path.join(backend,'scripts','flutter-backend.mjs'));
  await fs.copyFile(runtime.executable,path.join(backend,'runtime','node'));
  await fs.chmod(path.join(backend,'runtime','node'),0o755);
  await fs.copyFile(runtime.license,path.join(backend,'runtime','NODE_LICENSE'));
  await fs.writeFile(path.join(backend,'package.json'),JSON.stringify({private:true,type:'module'}));
  await fs.copyFile(path.join(sdk,'LICENSE'),path.join(resources,'FLUTTER_LICENSE'));
  // Sharing builds are empty. Importing local settings is an explicit personal-build option.
  const seed=values['include-local-settings'] ? await fs.readFile(path.join(root,'.worktree-desk','settings.json'),'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;}) : null;
  if(seed){const settings=JSON.parse(seed);settings.repos=settings.repos.map(repo=>({...repo,managed:false}));await fs.mkdir(path.join(backend,'defaults'));await fs.writeFile(path.join(backend,'defaults','settings.json'),JSON.stringify(settings,null,2),{mode:0o600});}
  run('/usr/bin/xcrun',['swift','-module-cache-path',cache,path.join(project,'native','Icon.swift'),path.join(resources,'WorktreeDesk.icns')]);
  const info={CFBundleIconFile:'WorktreeDesk.icns',CFBundleIdentifier:bundleId,CFBundleName:'Worktree Desk',CFBundleDisplayName:'Worktree Desk',CFBundleExecutable:'WorktreeDesk',CFBundlePackageType:'APPL',CFBundleShortVersionString:version,CFBundleVersion:'1',LSMinimumSystemVersion:'13.0',NSHighResolutionCapable:true,NSPrincipalClass:'NSApplication',NSDocumentsFolderUsageDescription:'读取您选择的本地 Git 仓库，写入需要在应用内单独启用并逐项确认。',NSDownloadsFolderUsageDescription:'保存您导出的工作树全景 PDF。'};
  await fs.writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${Object.entries(info).map(([k,v])=>`<key>${k}</key>${typeof v==='boolean'?`<${v}/>`:`<string>${xml(v)}</string>`}`).join('')}</dict></plist>\n`);
  const flutterVersion=JSON.parse(execFileSync(flutter,['--version','--machine'],{cwd:project,env,encoding:'utf8'})).frameworkVersion;
  await fs.writeFile(path.join(resources,marker),JSON.stringify({bundleId,buildRootHash,version,flutter:flutterVersion,architecture:'arm64',includesLocalSettings:!!seed}));
  for(const target of [path.join(backend,'runtime','node'),path.join(contents,'Frameworks','FlutterMacOS.framework'),path.join(contents,'Frameworks','App.framework'),stage])run('/usr/bin/codesign',['--force','--sign','-',target]);
  run('/usr/bin/codesign',['--verify','--deep','--strict',stage]);
  await verifyExisting();
  const previous=path.join(stagingDirectory,'previous.app');
  const hasOld=!!await fs.lstat(bundle).catch(()=>null);
  if(hasOld)await fs.rename(bundle,previous);
  try{await fs.rename(stage,bundle);}catch(e){if(hasOld)await fs.rename(previous,bundle);throw e;}
  if(hasOld)await fs.rm(previous,{recursive:true,force:true});
  console.log(`已构建 Flutter Mac 应用：${bundle}`);
}finally{
  // Retain the backup if an interrupted/failed replacement could not restore it.
  const backup=path.join(stagingDirectory,'previous.app');
  if(await fs.lstat(backup).catch(()=>null)){
    await fs.rm(stage,{recursive:true,force:true});
    console.warn(`旧应用备份已保留：${backup}`);
  }else await fs.rm(stagingDirectory,{recursive:true,force:true});
  await fs.rm(cache,{recursive:true,force:true});
}
