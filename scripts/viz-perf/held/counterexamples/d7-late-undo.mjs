import {both,used} from './lib.mjs';
// level 1 fits on average, level 2 is far cheaper; noisy readings push level 1 over now and then
both('late undo by noise',{model:{aa:[4,4,2,0,0],aaCost:{4:1,2:.5,0:.4},fillMs:.99*8/.7225},seconds:840,noise:.3});used();
