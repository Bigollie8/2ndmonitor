import {go,G,rig,used,strong} from './lib.mjs';
// how long after a raise does the undo land when readings arrive only every 6th/12th frame at 30 fps?
for(const lag of [3,6,12]) for(const over of [1.01,1.03,1.1]){let k=0;go(`lag ${lag} L1=${over}B`,G.patched,{model:{aa:[4,4,2,0,0],aaCost:{4:1,2:.6,0:.4},fillMs:over*8/.7225},seconds:120,fps:30,ev:r=>{r.hw.ready=(k++%lag)===0;}});}used();
