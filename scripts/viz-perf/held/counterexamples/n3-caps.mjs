import {both,used} from './lib.mjs';
both('cap 30/60/30/60 each 60s',{model:{fillMs:2},timer:false,seconds:240,arrive:(c,t)=>Math.floor(t/60)%2?16.7:33.3});
both('cap 30 jitter +-50%',{model:{fillMs:2},timer:false,seconds:420,arrive:(c,t,r)=>33.3*(.5+r())});
both('50Hz after a busy spell',{model:{fillMs:2},timer:false,seconds:180,arrive:(c,t)=>t<20?60*c/2:20});used();
