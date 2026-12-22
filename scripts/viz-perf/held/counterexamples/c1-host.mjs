import {both,go,G,used,strong} from './lib.mjs';
const m={...strong,fillMs:1.43*8};
for(const timer of [true,false]) go('game ease on 60-120, off after; timer='+timer,G.patched,{model:m,seconds:420,timer,viz:{perf:null},arrive:timer?undefined:(c)=>Math.max(16.7,c*2.2),ev:(r,t,v)=>{v.perf=t>60&&t<120?{budgetMs:3,minLevel:2}:null;}});
go('budget 8>5>8',G.patched,{model:{fillMs:9},seconds:420,viz:{perf:null},ev:(r,t,v)=>{v.perf=t>60&&t<120?{budgetMs:5,minLevel:0}:null;}});
go('budget loosened 6>8',G.patched,{model:m,seconds:420,viz:{perf:null},ev:(r,t,v)=>{v.perf=t<120?{budgetMs:6,minLevel:0}:null;}});used();
