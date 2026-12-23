import {both,used,strong} from './lib.mjs';
const m={...strong,fillMs:1.3*8};
both('period 25s +-10%',{model:m,seconds:840,load:t=>1+.1*Math.sin(2*Math.PI*t/25)});used();
