import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import { createApp } from '../server/app.js';
const run = promisify(execFile);
async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-http-'));
  const repoDir = path.join(dir, '真实临时仓库 空格 &'); await fs.mkdir(repoDir);
  const git = (args: string[]) => run('git', ['-C', repoDir, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  await git(['init','-b','main']); await fs.writeFile(path.join(repoDir,'file.txt'),'start\n'); await git(['add','.']);
  await git(['-c','user.name=Temporary Test','-c','user.email=test@example.invalid','commit','-m','initial']);
  const staticDir = path.join(dir,'dist'); await fs.mkdir(staticDir); await fs.writeFile(path.join(staticDir,'index.html'), '<!doctype html><title>Test</title>');
  const app = await createApp({ dataDir: path.join(dir,'data'), staticDir, instanceId:'test-instance', initialRepo:null });
  await new Promise<void>(resolve => app.server.listen(0,'127.0.0.1',resolve));
  const address = app.server.address() as {port:number}; const origin = `http://127.0.0.1:${address.port}`;
  async function req(route:string, method='GET', body?:unknown, headers:Record<string,string>={}) {
    return fetch(origin+route,{method,headers:{'X-Desk-Token':app.session,Origin:origin,'Content-Type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  }
  async function json(route:string, method='GET', body?:unknown) { const r=await req(route,method,body); const v=await r.json() as any; assert.equal(r.status,200,JSON.stringify(v)); return v; }
  async function close() { app.server.closeAllConnections(); await new Promise<void>(r=>app.server.close(()=>r())); await fs.rm(dir,{recursive:true,force:true}); }
  return {dir,repoDir,git,app,origin,req,json,close};
}
test('HTTP boundary: local session, Host/Origin/CSRF, size, static traversal, no secret URL', async()=>{
  const f=await fixture(); try {
    let r=await fetch(f.origin+'/health'); assert.equal(r.status,200); assert.equal((await r.json() as any).instanceId,'test-instance');
    r=await fetch(f.origin+'/api/repos'); assert.equal(r.status,401);
    r=await f.req('/api/repos','GET',undefined,{Origin:'https://evil.example'}); assert.equal(r.status,403);
    r=await f.req('/api/session','GET',undefined,{'Sec-Fetch-Site':'cross-site'}); assert.equal(r.status,403);
    r=await fetch(f.origin+'/api/repos',{method:'POST',headers:{'Content-Type':'application/json','X-Desk-Token':f.app.session},body:JSON.stringify({path:f.repoDir})}); assert.equal(r.status,403);
    r=await f.req('/api/repos','POST',{path:f.repoDir},{'X-Desk-Token':'wrong'}); assert.equal(r.status,401);
    r=await f.req('/api/repos','POST',{path:f.repoDir},{'Content-Type':'text/plain'}); assert.equal(r.status,415);
    r=await f.req('/api/repos','POST',{path:'x'.repeat(140000)}); assert.equal(r.status,413);
    const wrongHost = await new Promise<number>(resolve=>{ const req=http.request(f.origin+'/api/session',{headers:{Host:'attacker.example'}},res=>{res.resume(); resolve(res.statusCode!);}); req.end(); }); assert.equal(wrongHost,403);
    r=await f.req('/%2e%2e%2fsettings.json'); assert.notEqual(r.status,200);
    r=await fetch(f.origin+'/'); assert.equal(r.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"),true);
  } finally {await f.close();}
});
test('real repository defaults read-only; explicit management and one-use preview; no accidental index changes',async()=>{
 const f=await fixture(); try {
  const {repo}=await f.json('/api/repos','POST',{path:f.repoDir}); assert.equal(repo.managed,false); assert.equal(repo.base,'main');
  let snap=await f.json(`/api/repos/${repo.id}/snapshot`); const wt=snap.worktrees[0]; assert.equal(wt.owner,'external');
  await fs.writeFile(path.join(f.repoDir,'file.txt'),'new\n');
  const input={action:'stage',repoId:repo.id,worktreeId:wt.id,files:['file.txt']};
  let r=await f.req('/api/preview','POST',input); assert.equal(r.status,403);
  assert.equal((await f.git(['diff','--cached','--name-only'])).stdout,'');
  await f.json(`/api/repos/${repo.id}`,'PATCH',{managed:true});
  const preview=await f.json('/api/preview','POST',input);
  const results=await Promise.all([f.req('/api/execute','POST',{token:preview.token}),f.req('/api/execute','POST',{token:preview.token})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]); assert.equal((await f.git(['diff','--cached','--name-only'])).stdout.trim(),'file.txt');
  const commit=await f.json('/api/preview','POST',{action:'commit',repoId:repo.id,worktreeId:wt.id,message:'confirmed staged file',identity:{name:'Test User',email:'test@example.invalid'}});
  assert.ok(commit.files.includes('file.txt'));
  await fs.writeFile(path.join(f.repoDir,'file.txt'),'changed after preview\n');
  r=await f.req('/api/execute','POST',{token:commit.token}); assert.notEqual(r.status,200);
  assert.equal((await f.git(['rev-list','--count','HEAD'])).stdout.trim(),'1'); assert.equal((await f.git(['diff','--cached','--name-only'])).stdout.trim(),'file.txt');
  const p2=await f.json('/api/preview','POST',input);
  await f.json(`/api/repos/${repo.id}`,'PATCH',{managed:false});
  r=await f.req('/api/execute','POST',{token:p2.token}); assert.notEqual(r.status,200);
  const logs=await f.json('/api/logs'); assert.ok(logs.entries.some((v:any)=>!v.ok)); assert.ok(logs.entries.every((v:any)=>!JSON.stringify(v).includes('changed after preview')));
 } finally {await f.close();}
});
test('layout persists independently, prototypes rejected, forget keeps disk files and re-add stays read-only',async()=>{
 const f=await fixture(); try {
  const {repo}=await f.json('/api/repos','POST',{path:f.repoDir});
  const layout={positions:{repo:{x:15,y:30}},names:{repo:'本地仓库'},viewport:{x:4,y:6,zoom:0.7}};
  await f.json(`/api/repos/${repo.id}/layout`,'PUT',layout); assert.deepEqual(await f.json(`/api/repos/${repo.id}/layout`),layout);
  const r=await f.req(`/api/repos/${repo.id}/layout`,'PUT',JSON.parse('{"positions":{"__proto__":{"x":1,"y":1}},"names":{}}')); assert.equal(r.status,400);
  await f.json(`/api/repos/${repo.id}`,'DELETE'); assert.equal(await fs.readFile(path.join(f.repoDir,'file.txt'),'utf8'),'start\n'); assert.equal((await f.json('/api/repos')).repos.length,0);
  const added=await f.json('/api/repos','POST',{path:f.repoDir}); assert.equal(added.repo.managed,false);
  assert.equal((await f.git(['status','--porcelain'])).stdout,'');
 } finally {await f.close();}
});
test('real HTTP lifecycle: create -> diff -> selected stage -> commit -> ff-only merge -> verify -> safe remove',async()=>{
 const f=await fixture(); try {
  const {repo}=await f.json('/api/repos','POST',{path:f.repoDir}); await f.json(`/api/repos/${repo.id}`,'PATCH',{managed:true});
  const perform=async(input:unknown)=>{const p=await f.json('/api/preview','POST',input);const r=await f.json('/api/execute','POST',{token:p.token});assert.equal(r.ok,true,JSON.stringify(r));return p;};
  const target=path.join(f.dir,'任务 副本 & 中文');
  const creation=await perform({action:'create',repoId:repo.id,start:'main',branch:'task/http-check',path:target}); assert.ok(creation.details.join('\n').includes(target));
  let snap=await f.json(`/api/repos/${repo.id}/snapshot`);const task=snap.worktrees.find((w:any)=>w.branch==='task/http-check');const main=snap.worktrees.find((w:any)=>w.main);
  assert.equal(task.owner,'desk'); await fs.writeFile(path.join(target,'file.txt'),'verified HTTP lifecycle\n');await fs.writeFile(path.join(target,'选择 文件.txt'),'selection\n');
  const query=new URLSearchParams({worktreeId:task.id,path:'file.txt',staged:'false'}); const d=await f.json(`/api/repos/${repo.id}/diff?${query}`);assert.ok(d.text.includes('verified HTTP lifecycle'));
  await perform({action:'stage',repoId:repo.id,worktreeId:task.id,files:['file.txt','选择 文件.txt']});
  const p=await perform({action:'commit',repoId:repo.id,worktreeId:task.id,message:'HTTP acceptance',identity:{name:'Temporary Tester',email:'tester@example.invalid'}});assert.deepEqual(p.files.sort(),['file.txt','选择 文件.txt'].sort());
  await perform({action:'merge',repoId:repo.id,sourceId:task.id,targetId:main.id});
  assert.equal(await fs.readFile(path.join(f.repoDir,'file.txt'),'utf8'),'verified HTTP lifecycle\n');
  assert.equal(await fs.readFile(path.join(f.repoDir,'选择 文件.txt'),'utf8'),'selection\n');
  await perform({action:'remove',repoId:repo.id,worktreeId:task.id});
  await assert.rejects(fs.access(target)); assert.ok((await f.git(['branch','--list','task/http-check'])).stdout.includes('task/http-check'));
  snap=await f.json(`/api/repos/${repo.id}/snapshot`);assert.equal(snap.worktrees.length,1);assert.equal(snap.worktrees[0].staged,0);
 } finally {await f.close();}
});
test('successful Git write stays successful if provenance or audit storage fails',async()=>{
 const f=await fixture(); try {
  const {repo}=await f.json('/api/repos','POST',{path:f.repoDir}); await f.json(`/api/repos/${repo.id}`,'PATCH',{managed:true});
  f.app.store.recordCreated=async()=>{throw new Error('disk unavailable');};
  await fs.mkdir(path.join(f.dir,'data','operations.jsonl'));
  const target=path.join(f.dir,'completed despite log issue');
  const p=await f.json('/api/preview','POST',{action:'create',repoId:repo.id,start:'main',branch:'task/log-failure',path:target});
  const r=await f.json('/api/execute','POST',{token:p.token});
  assert.equal(r.ok,true); assert.equal(r.exitCode,0); assert.match(r.message,/已创建工作树.*来源记录保存失败/s); assert.match(r.message,/未能写入日志/);
  assert.equal(await fs.readFile(path.join(target,'file.txt'),'utf8'),'start\n');
  const snap=await f.json(`/api/repos/${repo.id}/snapshot`); assert.equal(snap.worktrees.find((w:any)=>w.branch==='task/log-failure').owner,'external');
 } finally {await f.close();}
});
