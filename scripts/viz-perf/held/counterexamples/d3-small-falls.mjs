import {both,used,strong} from './lib.mjs';
const m={...strong,fillMs:1.43*8};
both('slow fall 15%',{model:m,seconds:480,load:t=>t<60?1:Math.max(.85,1-.15*(t-60)/120)});
both('drop 25%',{model:m,seconds:360,load:t=>t<60?1:.75});used();
