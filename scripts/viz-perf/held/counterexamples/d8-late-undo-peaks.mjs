import {both,used} from './lib.mjs';
// a 3 s loud passage every 30 s takes level 1 over budget; level 2 stays under half
both('3s peak every 30s',{model:{aa:[4,4,2,0,0],aaCost:{4:1,2:.5,0:.4},fillMs:.9*8/.7225},seconds:840,load:t=>t%30<3?1.25:1});used();
