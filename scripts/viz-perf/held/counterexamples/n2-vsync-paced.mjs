import {both,used} from './lib.mjs';
const v=c=>Math.ceil(c/16.667-1e-6)*16.667;
// 60 Hz vsync. 26ms at full: level 1 is 18.8 -> still 33ms. After 100s load falls 20%: level 1 = 15ms -> 60fps
both('vsync 26ms then 20.8ms',{model:{fillMs:26},timer:false,seconds:840,arrive:v,load:t=>t<100?1:.8});used();
