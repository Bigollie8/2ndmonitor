import {both,used} from './lib.mjs';
// no timer. card overloaded (45 ms at full) for 40 s, then 10 ms for the rest
both('busy 40s then idle',{model:{fillMs:10},timer:false,seconds:840,load:t=>t<40?4.5:1,arrive:c=>Math.max(16.7,c)});used();
