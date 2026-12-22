import {readFileSync} from 'node:fs';
// Written by the independent reviewer of the held candidate (22 December 2026). Each
// script prints what the original governor and the candidate do in one scenario.
// Run one at a time: node scripts/viz-perf/held/counterexamples/<name>.mjs
const P=new URL('../../',import.meta.url);
export const {rig,prng,costAt}=await import(new URL('rig.mjs',P));
const rd=f=>readFileSync(new URL(f,P),'utf8').replace(/\r\n/g,'\n');
export const G={orig:rd('fixtures/governor-kit.js'),patched:rd('held/governor-memory.candidate.js')};
let frames=0; export const used=()=>console.log('frames simulated',frames);
export const strong={aa:[4,4,2,0,0],aaCost:{4:1,2:.65,0:.45}};
// arrive(cost,t) -> frame ms when no timer
export function go(name,block,{model,seconds,timer=true,load=()=>1,noise=0,seed=1,budget=8,arrive,fps=60,ev,viz}){
  const r=rig(block,{opts:{budgetMs:budget},timer,viz}),rand=prng(seed),mv=[];let last=0,t=0,low=0;
  while(t<seconds){ const c=costAt(r.gov.level,r.gov.scale,model)*load(t); r.hw.gpu=c*(1+noise*(rand()*2-1));
    if(ev)ev(r,t,viz); const dt=arrive?arrive(c,t,rand)/1000:1/fps; r.frame(dt); frames++; t+=dt;
    if(r.gov.step!==last){mv.push(`${t.toFixed(0)}s:${last}>${r.gov.step}`);last=r.gov.step;} }
  console.log(`${name}: end L${r.gov.step} moves ${mv.length} [${mv.length>24?mv.slice(0,10).join(' ')+' ... '+mv.slice(-6).join(' '):mv.join(' ')}] fail=${JSON.stringify(Array.from(r.gov.fail||[]).map(x=>x&&+x.toFixed(2)))} paced=${r.gov.paced} upWait=${r.gov.upWait}`);
  return {r,mv};
}
export const both=(n,o)=>{for(const k of ['orig','patched'])go(n+' '+k,G[k],typeof o==='function'?o():o);};
