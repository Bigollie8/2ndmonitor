import {both,used} from './lib.mjs';
const a=(c,t)=>Math.max(16.7,c);
// card busy for 40s (45ms at full), idle, then a 3s busy spell right after the first raise, then idle
both('late spell',()=>{let up=-1;return{model:{fillMs:10},timer:false,seconds:600,arrive:(c,t)=>a(t<40?c*4.5:(up>0&&t-up<3)?c*6:c),ev:(r,t)=>{if(up<0&&t>40&&r.gov.sinceUp<1)up=t;}}});used();
