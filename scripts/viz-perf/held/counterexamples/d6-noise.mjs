import {both,used,strong} from './lib.mjs';
// level 1 mean cost at 97% of budget, i.e. it holds on average; noisy readings
both('noise .4',{model:{...strong,fillMs:.985*8/.7225},seconds:420,noise:.4});
both('noise .4 seed2',{model:{...strong,fillMs:.985*8/.7225},seconds:420,noise:.4,seed:2});used();
