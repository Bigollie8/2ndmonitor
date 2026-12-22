import {both,used} from './lib.mjs';
// busy, idle at 60, cap 30 lands 1s after the raise for 60s, 60 again, busy 10s, idle
both('cap after raise',()=>{let up=-1;return{model:{fillMs:2},timer:false,seconds:600,ev:(r,t)=>{if(up<0&&t>5&&r.gov.sinceUp<1)up=t;},arrive:(c,t)=>{if(t<3)return c*15;if(up<0||t<up+1)return 16.7;if(t<up+61)return 33.3;if(t<up+100)return 16.7;if(t<up+103)return 15*c;return 16.7;}}});used();
