import {both,used,strong} from './lib.mjs';
const m={...strong,fillMs:1.43*8};
both('resize -8%',{model:m,seconds:420,load:t=>t<60?1:.92,ev:(r,t)=>{r.hw.width=t<60?1920:1766;}});
both('alternate 60s 1/.45',{model:m,seconds:480,load:t=>Math.floor(t/60)%2?.45:1});used();
