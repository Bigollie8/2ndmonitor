import {both,used} from './lib.mjs';
// no AA: plain fill 24 ms. heavy 20s, 13s quiet break, heavy 20s, then quiet for 11 min
both('break13',{model:{fillMs:24},seconds:720,load:t=>t<20?1:t<33?.2:t<53?1:.2}); used();
