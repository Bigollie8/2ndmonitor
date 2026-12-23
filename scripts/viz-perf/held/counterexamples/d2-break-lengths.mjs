import {go,G,used} from './lib.mjs';
let bad=0,n=0;for(let b=6;b<=26;b+=1){const {r}=go('break '+b,G.patched,{model:{fillMs:24},seconds:20+b+20,load:t=>t<20?1:t<20+b?.2:1});n++;if(r.gov.fail.some(x=>x>0))bad++;}
console.log('false failure recorded in',bad,'of',n);used();
